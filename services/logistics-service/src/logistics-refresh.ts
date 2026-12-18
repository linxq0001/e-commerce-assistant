import type { AsyncDatabaseQueryable } from "@commerce/service-runtime";
import { writeInboundWorkbookFile } from "./inbound-excel.js";
import {
  finishRefreshRun,
  linkOrder,
  listAllInboundExportsWithPath,
  listExportOrderPurchaseNos,
  listOrderLinks,
  markConnection,
  startRefreshRun,
  updateInboundExportRows,
} from "./logistics-store.js";
import { LogisticsLoginRequiredError } from "./logistics-sync.js";
import type {
  LogisticsAutomation,
  LogisticsInboundExport,
  LogisticsInboundExportRow,
  ProcurementLogistics,
  ProcurementLogisticsClient,
  ProcurementLogisticsTarget,
  ShopmellWaybillUpdateInput,
} from "./logistics-types.js";

const SHOPMELL_RETRYABLE_STATUSES = new Set(["pending", "failed", "needs_login", "not_editable"]);

export interface RunLogisticsRefreshOptions {
  logisticsClient: ProcurementLogisticsClient;
  automation: LogisticsAutomation;
  now: () => Date;
}

export async function runLogisticsRefresh(
  database: AsyncDatabaseQueryable,
  refreshId: string,
  options: RunLogisticsRefreshOptions,
): Promise<void> {
  if (!(await startRefreshRun(database, refreshId, options.now()))) return;

  const counts = {
    checkedExportCount: 0,
    checkedOrderCount: 0,
    updatedOrderCount: 0,
    shopmellUpdatedCount: 0,
    errorCount: 0,
  };

  try {
    const exportsList = await listAllInboundExportsWithPath(database);
    counts.checkedExportCount = exportsList.length;

    if (exportsList.length === 0) {
      await finishRefreshRun(database, refreshId, "completed", counts, options.now());
      return;
    }

    const allOrderNos = [...new Set(exportsList.flatMap((record) => record.rows.map((row) => row.orderNo)))];
    counts.checkedOrderCount = allOrderNos.length;
    if (allOrderNos.length === 0) {
      await finishRefreshRun(database, refreshId, "completed", counts, options.now());
      return;
    }

    const [storedPurchaseNos, existingLinks] = await Promise.all([
      listExportOrderPurchaseNos(database, allOrderNos),
      listOrderLinks(database, allOrderNos),
    ]);

    const targets: ProcurementLogisticsTarget[] = [];
    for (const record of exportsList) {
      for (const row of record.rows) {
        const purchaseOrderNo = resolvePurchaseOrderNo(row, storedPurchaseNos);
        targets.push({
          orderNo: row.orderNo,
          ...(purchaseOrderNo ? { purchaseOrderNo } : {}),
        });
      }
    }

    const freshByOrderNo = await options.logisticsClient.queryByOrders(targets);
    if (options.logisticsClient.mode === "browser") {
      await markConnection(database, "miaoshou", "connected", options.now());
    }

    const refreshTimestamp = options.now();
    const refreshIso = refreshTimestamp.toISOString();
    const stagedExports: Array<{
      record: LogisticsInboundExport & { filePath: string };
      rows: LogisticsInboundExportRow[];
      dirty: boolean;
    }> = [];
    const shopmellUpdatesByOrder = new Map<string, ShopmellWaybillUpdateInput>();

    for (const record of exportsList) {
      let fileChanged = false;
      let metadataChanged = false;
      const nextRows: LogisticsInboundExportRow[] = [];
      const siblingPlansByPurchaseNo = collectUniqueSiblingPlans(record.rows, storedPurchaseNos, existingLinks);

      for (const row of record.rows) {
        const fresh = freshByOrderNo.get(row.orderNo);
        const purchaseOrderNo = resolvePurchaseOrderNo(row, storedPurchaseNos, fresh);
        const linkedPlanNo = row.shopmellPlanNo
          ?? existingLinks.get(row.orderNo)?.planNo
          ?? (purchaseOrderNo ? siblingPlansByPurchaseNo.get(purchaseOrderNo) ?? null : null);

        let nextRow: LogisticsInboundExportRow = {
          ...row,
          ...(purchaseOrderNo && !row.purchaseOrderNo ? { purchaseOrderNo } : {}),
          ...(linkedPlanNo && !row.shopmellPlanNo ? { shopmellPlanNo: linkedPlanNo } : {}),
        };
        if (
          (purchaseOrderNo && !row.purchaseOrderNo) ||
          (linkedPlanNo && !row.shopmellPlanNo)
        ) {
          metadataChanged = true;
        }

        if (hasLogisticsUpgrade(row, fresh)) {
          const previousTracking = row.previousTracking || row.tracking;
          nextRow = {
            ...nextRow,
            carrier: fresh!.carrier,
            tracking: fresh!.tracking,
            previousTracking,
            logisticsUpdatedAt: refreshIso,
          };
          fileChanged = true;
          metadataChanged = true;
          counts.updatedOrderCount += 1;

          if (record.importStatus === "imported") {
            nextRow.shopmellSyncStatus = "pending";
            nextRow.shopmellSyncDetail = "采购物流已更新，待回写 ShopMell。";
          }
        }

        if (
          record.importStatus === "imported" &&
          (nextRow.shopmellSyncStatus ? SHOPMELL_RETRYABLE_STATUSES.has(nextRow.shopmellSyncStatus) : false)
        ) {
          shopmellUpdatesByOrder.set(nextRow.orderNo, {
            orderNo: nextRow.orderNo,
            ...(purchaseOrderNo ? { purchaseOrderNo } : {}),
            ...(nextRow.previousTracking ? { previousTracking: nextRow.previousTracking } : {}),
            planNo: nextRow.shopmellPlanNo ?? linkedPlanNo,
            carrier: nextRow.carrier,
            tracking: nextRow.tracking,
          });
        }

        nextRows.push(nextRow);
      }

      if (fileChanged) {
        await writeInboundWorkbookFile(record.filePath, nextRows);
      }
      await updateInboundExportRows(
        database,
        record.exportId,
        nextRows,
        refreshTimestamp,
        options.now(),
      );
      stagedExports.push({
        record,
        rows: nextRows,
        dirty: fileChanged || metadataChanged,
      });
    }

    const pendingUpdates = [...shopmellUpdatesByOrder.values()];
    if (pendingUpdates.length > 0) {
      if (!options.automation.syncShopmellWaybills) {
        const errorDetail = "当前环境未配置 ShopMell 运单回写能力。";
        await applyShopmellFailure(
          database,
          stagedExports,
          pendingUpdates.map((item) => item.orderNo),
          "failed",
          errorDetail,
          refreshTimestamp,
          options.now,
        );
        counts.errorCount += pendingUpdates.length;
        await finishRefreshRun(database, refreshId, "completed_with_errors", counts, options.now(), errorDetail);
        return;
      }

      let results;
      try {
        results = await options.automation.syncShopmellWaybills(pendingUpdates);
      } catch (error) {
        if (error instanceof LogisticsLoginRequiredError && error.system === "shopmell") {
          await markConnection(database, "shopmell", "needs_login", options.now());
          await applyShopmellFailure(
            database,
            stagedExports,
            pendingUpdates.map((item) => item.orderNo),
            "needs_login",
            error.message,
            refreshTimestamp,
            options.now,
          );
          counts.errorCount += pendingUpdates.length;
          await finishRefreshRun(database, refreshId, "needs_login", counts, options.now(), error.message);
          return;
        }
        const message = error instanceof Error ? error.message : "ShopMell 运单回写失败。";
        await applyShopmellFailure(
          database,
          stagedExports,
          pendingUpdates.map((item) => item.orderNo),
          "failed",
          message,
          refreshTimestamp,
          options.now,
        );
        counts.errorCount += pendingUpdates.length;
        await finishRefreshRun(database, refreshId, "completed_with_errors", counts, options.now(), message);
        return;
      }
      await markConnection(database, "shopmell", "connected", options.now());
      const resultByOrder = new Map(results.map((item) => [item.orderNo, item]));
      const syncedAt = options.now().toISOString();

      for (const staged of stagedExports) {
        let rowUpdated = false;
        let synced = 0;
        let errors = 0;
        const updatedRows = await Promise.all(staged.rows.map(async (row) => {
          const result = resultByOrder.get(row.orderNo);
          if (!result) return row;
          rowUpdated = true;
          if (result.planNo) {
            const po = row.purchaseOrderNo || storedPurchaseNos.get(row.orderNo) || row.previousTracking || row.tracking;
            await linkOrder(database, row.orderNo, po, result.planNo, options.now());
          }
          if (result.status === "synced") {
            synced += 1;
            const next: LogisticsInboundExportRow = {
              ...row,
              shopmellPlanNo: result.planNo ?? row.shopmellPlanNo ?? null,
              shopmellSyncStatus: "synced",
              shopmellSyncDetail: result.detail ?? "已同步更新 ShopMell 运单信息。",
              shopmellSyncedAt: syncedAt,
            };
            delete next.previousTracking;
            return next;
          }
          if (result.status === "ambiguous" || result.status === "failed") {
            errors += 1;
          }
          return {
            ...row,
            ...(result.planNo ? { shopmellPlanNo: result.planNo } : {}),
            shopmellSyncStatus: result.status,
            shopmellSyncDetail: result.detail ?? null,
          };
        }));
        if (rowUpdated) {
          await updateInboundExportRows(
            database,
            staged.record.exportId,
            updatedRows,
            refreshTimestamp,
            options.now(),
          );
          counts.shopmellUpdatedCount += synced;
          counts.errorCount += errors;
        }
      }
    }

    await finishRefreshRun(
      database,
      refreshId,
      counts.errorCount > 0 ? "completed_with_errors" : "completed",
      counts,
      options.now(),
    );
  } catch (error) {
    if (error instanceof LogisticsLoginRequiredError) {
      await markConnection(database, error.system, "needs_login", options.now());
      await finishRefreshRun(database, refreshId, "needs_login", counts, options.now(), error.message);
      return;
    }
    const message = error instanceof Error ? error.message : "未知物流刷新错误。";
    await finishRefreshRun(database, refreshId, "failed", counts, options.now(), message);
  }
}

export function hasLogisticsUpgrade(
  current: Pick<LogisticsInboundExportRow, "carrier" | "tracking">,
  fresh: ProcurementLogistics | undefined,
): boolean {
  if (!fresh) return false;
  const freshCarrier = fresh.carrier.trim();
  const freshTracking = fresh.tracking.trim();
  if (!freshCarrier || !freshTracking) return false;
  if (freshCarrier === "xxx") return false;
  return freshCarrier !== current.carrier.trim() || freshTracking !== current.tracking.trim();
}

function resolvePurchaseOrderNo(
  row: LogisticsInboundExportRow,
  storedPurchaseNos: Map<string, string>,
  fresh?: ProcurementLogistics,
): string | undefined {
  const fromRow = row.purchaseOrderNo?.trim();
  if (fromRow) return fromRow;
  const fromStore = storedPurchaseNos.get(row.orderNo)?.trim();
  if (fromStore) return fromStore;
  const fromFresh = fresh?.purchaseNos[0]?.trim();
  if (fromFresh) return fromFresh;
  if (row.carrier.trim() === "xxx" && /^\d{12,}$/.test(row.tracking.trim())) {
    return row.tracking.trim();
  }
  return undefined;
}

function collectUniqueSiblingPlans(
  rows: LogisticsInboundExportRow[],
  storedPurchaseNos: Map<string, string>,
  existingLinks: Map<string, { orderNo: string; purchaseOrderNo: string; planNo: string }>,
): Map<string, string> {
  const candidates = new Map<string, Set<string>>();
  for (const row of rows) {
    const po = resolvePurchaseOrderNo(row, storedPurchaseNos);
    const planNo = row.shopmellPlanNo ?? existingLinks.get(row.orderNo)?.planNo;
    if (!po || !planNo) continue;
    const set = candidates.get(po) ?? new Set<string>();
    set.add(planNo);
    candidates.set(po, set);
  }
  const unique = new Map<string, string>();
  for (const [po, plans] of candidates.entries()) {
    if (plans.size === 1) {
      unique.set(po, [...plans][0]!);
    }
  }
  return unique;
}

async function applyShopmellFailure(
  database: AsyncDatabaseQueryable,
  stagedExports: Array<{
    record: LogisticsInboundExport & { filePath: string };
    rows: LogisticsInboundExportRow[];
  }>,
  orderNos: string[],
  status: "needs_login" | "failed",
  detail: string,
  refreshedAt: Date,
  now: () => Date,
): Promise<void> {
  const targetSet = new Set(orderNos);
  for (const staged of stagedExports) {
    let changed = false;
    const updatedRows = staged.rows.map((row) => {
      if (!targetSet.has(row.orderNo)) return row;
      changed = true;
      return {
        ...row,
        shopmellSyncStatus: status,
        shopmellSyncDetail: detail,
      };
    });
    if (changed) {
      await updateInboundExportRows(database, staged.record.exportId, updatedRows, refreshedAt, now());
    }
  }
}
