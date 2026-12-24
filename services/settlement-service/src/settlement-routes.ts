import { sendJson, type AsyncLocalServiceExtension, type AsyncServiceDatabase } from "@commerce/service-runtime";
import { parseForwarderLedgerRows, requireForwarderLedger } from "./forwarder-ledger.js";
import { parseOfficialOrderRows } from "./official-orders.js";
import { buildOrderProfitReport } from "./order-profit.js";
import { SettlementRequestError } from "./settlement-errors.js";
import { readEncodedHeader, readRequestBytes, readRequestJson, readUploadedFileName, sendSettlementError } from "./settlement-http.js";
import { extendSettlementOpenApi } from "./settlement-openapi.js";
import { matchSettlementRoute } from "./settlement-route-directory.js";
import type { SelectionPricing, SelectionPricingSource } from "./selection-pricing.js";
import {
  contentDigest,
  importForwarderReceipts,
  importOfficialOrderLines,
  listForwarderReceipts,
  listOfficialOrderLines,
  listSettlementImports,
  listOrderSyncRuns,
  listOrderSyncStatuses,
  listReturnCases,
  migrateSettlement,
} from "./settlement-store.js";
import { readFirstWorksheetRows } from "./xlsx.js";
import { createOrderSyncController, type OrderSyncController } from "./order-sync.js";
import type { StoreCommerceSource } from "./store-commerce-client.js";

export interface SettlementServiceExtensionDependencies {
  selectionPricing: SelectionPricingSource;
  now: () => Date;
  storeCommerce?: StoreCommerceSource;
}

export interface SettlementServiceExtension extends AsyncLocalServiceExtension {
  tickOrderSync(): Promise<boolean>;
}

export function createSettlementServiceExtension(
  dependencies: SettlementServiceExtensionDependencies,
): SettlementServiceExtension {
  let openedDatabase: AsyncServiceDatabase | undefined;
  const orderSync: OrderSyncController | undefined = dependencies.storeCommerce
    ? createOrderSyncController(() => openedDatabase, dependencies.storeCommerce, dependencies.now)
    : undefined;
  return {
    tickOrderSync: () => orderSync?.tick() ?? Promise.resolve(false),
    migrateDatabase: async (database) => {
      await migrateSettlement(database);
      await database.execute(`
        UPDATE order_sync_runs SET status = 'failed', error_detail = '服务重启前同步未完成。',
          completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE status IN ('queued', 'running')
      `);
      openedDatabase = database;
    },
    extendOpenApi: extendSettlementOpenApi,
    handleRequest: async (request, response, database) => {
      const url = new URL(request.url ?? "/", "http://settlement-service.local");
      const route = matchSettlementRoute(request.method, url.pathname);
      if (!route) return false;

      if (route.id === "listSettlementImports") {
        try {
          sendJson(response, 200, { items: await listSettlementImports(database, 100) });
        } catch (error) {
          sendSettlementError(response, error);
        }
        return true;
      }

      if (route.id === "listOrderSyncStatuses") {
        sendJson(response, 200, { items: await listOrderSyncStatuses(database) });
        return true;
      }

      if (route.id === "listOrderSyncRuns") {
        sendJson(response, 200, { items: await listOrderSyncRuns(database) });
        return true;
      }

      if (route.id === "createOrderSyncRun") {
        try {
          if (!orderSync) throw new SettlementRequestError("sync_unavailable", "店铺订单同步未配置。", 409);
          const body = await readRequestJson(request);
          if (typeof body.storeId !== "string" || !body.storeId.trim()) {
            throw new SettlementRequestError("invalid_request", "请选择要同步的店铺。", 400);
          }
          const created = await orderSync.trigger(body.storeId.trim());
          sendJson(response, created.reused ? 200 : 202, created);
        } catch (error) {
          if (error instanceof SettlementRequestError) sendSettlementError(response, error);
          else sendSettlementError(response, new SettlementRequestError(
            "sync_unavailable", error instanceof Error ? error.message : "无法创建同步任务。", 409,
          ));
        }
        return true;
      }

      if (route.id === "listReturns") {
        const storeId = url.searchParams.get("storeId")?.trim() || undefined;
        sendJson(response, 200, { items: await listReturnCases(database, storeId) });
        return true;
      }

      if (route.id === "importOfficialOrders") {
        try {
          const bytes = await readRequestBytes(request);
          const fileName = readUploadedFileName(request, "official-orders.xlsx");
          const storeId = readEncodedHeader(request, "x-store-id");
          const storeName = readEncodedHeader(request, "x-store-name");
          if (!storeId || !storeName) {
            throw new SettlementRequestError(
              "invalid_request",
              "Select the target store before importing official orders.",
              400,
            );
          }
          const lines = parseOfficialOrderRows(readFirstWorksheetRows(bytes));
          if (lines.length === 0) {
            throw new SettlementRequestError("unsupported_file", "The order export does not contain any order lines.", 400);
          }
          const result = await importOfficialOrderLines(
            database,
            { storeId, storeName },
            lines,
            fileName,
            contentDigest(bytes),
            dependencies.now(),
          );
          sendJson(response, result.idempotent ? 200 : 201, result);
        } catch (error) {
          sendSettlementError(response, error);
        }
        return true;
      }

      if (route.id === "importForwarderLedger") {
        try {
          const bytes = await readRequestBytes(request);
          const fileName = readUploadedFileName(request, "forwarder-ledger.xlsx");
          const now = dependencies.now();
          const parsed = requireForwarderLedger(
            parseForwarderLedgerRows(readFirstWorksheetRows(bytes), fileName, now.getFullYear()),
          );
          if (parsed.receipts.length === 0) {
            throw new SettlementRequestError("unsupported_file", "The ledger does not contain any received rows.", 400);
          }
          const result = await importForwarderReceipts(
            database,
            parsed.receipts,
            fileName,
            parsed.receivedLabel,
            contentDigest(bytes, `${parsed.forwarderCode}:${parsed.receivedLabel}`),
            now,
          );
          sendJson(response, result.idempotent ? 200 : 201, result);
        } catch (error) {
          sendSettlementError(response, error);
        }
        return true;
      }

      if (route.id === "getOrderProfitReport") {
        try {
          let pricingUnavailable = false;
          const allowMissingPricing = url.searchParams.get("allowMissingPricing") === "true";
          const summaryOnly = url.searchParams.get("view") === "summary";
          const [selections, officialLines, receipts, imports] = await Promise.all([
            dependencies.selectionPricing.listSelectionPricing().catch(() => {
              if (!allowMissingPricing) {
                throw new SettlementRequestError(
                  "selection_service_unavailable",
                  "选品服务暂时不可用，无法计算采购成本和收益。",
                  502,
                );
              }
              pricingUnavailable = true;
              return [] as SelectionPricing[];
            }),
            listOfficialOrderLines(database),
            listForwarderReceipts(database),
            summaryOnly ? Promise.resolve([]) : listSettlementImports(database, 100),
          ]);
          const report = buildOrderProfitReport({
            officialLines,
            receipts,
            selections,
            imports,
          });
          if (summaryOnly) {
            sendJson(response, 200, {
              summary: report.summary,
              parameters: report.parameters,
              ...(pricingUnavailable ? { pricingUnavailable } : {}),
            });
          } else {
            sendJson(response, 200, pricingUnavailable ? { ...report, pricingUnavailable } : report);
          }
        } catch (error) {
          sendSettlementError(response, error);
        }
        return true;
      }

      return false;
    },
  };
}
