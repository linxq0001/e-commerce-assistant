import type { JobRecord } from "@commerce/contracts";
import type { SchemaDatabase } from "../db/schema-db.js";
import {
  markCollectionConnectionNeedsLogin,
  markCollectionConnectionVerified,
} from "../modules/collection/connections.js";
import type { SourcePlatform } from "../modules/collection/types.js";
import { sourcePlatforms } from "../modules/collection/types.js";
import {
  finishRefreshRun,
  finishSyncRun,
  markConnection as markLogisticsConnection,
  markInboundExportStatus,
  recordBindResults,
} from "../modules/logistics/store.js";
import type {
  LogisticsInboundExportStatus,
  LogisticsSystem,
  ShopmellBindItemResult,
} from "../modules/logistics/types.js";
import { logisticsSystems } from "../modules/logistics/types.js";
import {
  recordPublishingOperation,
} from "../modules/publishing/publishing-operation-log.js";
import { shiftUsDateKey } from "../modules/settlement/order-sync-schedule.js";
import {
  upsertDailyProductTrafficMetrics,
  type DailyProductTrafficItemInput,
} from "../modules/settlement/product-daily-store.js";
import {
  ingestMarketingExecutionFailure,
  ingestMarketingExecutionResult,
  ingestMarketingInspectionResult,
} from "../modules/marketing/ingestion.js";
import type { SheinOpenApiClient } from "../modules/store/openapi/types.js";
import {
  applyStoreConnectionCheck,
  type ConnectionCheckOutcome,
} from "../modules/store/recovery.js";
import { setStoreConnectionStatus } from "../modules/store/stores.js";

export interface WorkerDomainDatabases {
  collectionDb?: SchemaDatabase;
  storeDb?: SchemaDatabase;
  logisticsDb?: SchemaDatabase;
  publishingDb?: SchemaDatabase;
  settlementDb?: SchemaDatabase;
  selectionDb?: SchemaDatabase;
  marketingDb?: SchemaDatabase;
  sheinOpenApi?: SheinOpenApiClient;
}

export interface DomainSyncSummary {
  handled: boolean;
  domain?: "collection" | "store" | "logistics" | "publishing" | "selection" | "settlement" | "marketing";
  action?: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function isSourcePlatform(value: unknown): value is SourcePlatform {
  return typeof value === "string" && (sourcePlatforms as readonly string[]).includes(value);
}

function isLogisticsSystem(value: unknown): value is LogisticsSystem {
  return typeof value === "string" && (logisticsSystems as readonly string[]).includes(value);
}

const DEFAULT_RECOVERY_BACKOFF = { baseMs: 15_000, maxMs: 300_000 };

export async function dispatchWorkerJobCompletion(
  dbs: WorkerDomainDatabases,
  job: JobRecord,
  result: Record<string, unknown>,
  now: Date,
): Promise<DomainSyncSummary> {
  const payload = asRecord(job.payload);
  const timestamp = now.toISOString();

  switch (job.type) {
    case "collection.connect": {
      if (!dbs.collectionDb) return { handled: false };
      const platform = payload.platform;
      if (!isSourcePlatform(platform)) return { handled: false };
      const status = asString(result.status);
      if (status === "connected") {
        await markCollectionConnectionVerified(dbs.collectionDb, platform, now);
      } else if (status === "needs_login") {
        await markCollectionConnectionNeedsLogin(dbs.collectionDb, platform);
      }
      return { handled: true, domain: "collection", action: "connection_synced" };
    }

    case "collection.batch.run": {
      if (!dbs.collectionDb) return { handled: false };
      const batchId = asString(payload.batchId);
      const items = Array.isArray(result.items) ? result.items : [];
      for (const rawItem of items) {
        const item = asRecord(rawItem);
        const itemId = asString(item.itemId);
        const status = asString(item.status);
        if (!itemId || !status) continue;
        if (
          status === "succeeded"
          || status === "duplicate"
          || status === "failed"
          || status === "needs_login"
          || status === "interrupted"
          || status === "cancelled"
        ) {
          await dbs.collectionDb.execute(
            `
              UPDATE collection_items
              SET status = $1,
                source_product_id = COALESCE($2, source_product_id),
                error_code = $3,
                error_detail = $4,
                updated_at = $5
              WHERE item_id = $6
            `,
            [
              status,
              asString(item.sourceProductId) ?? null,
              asString(item.errorCode) ?? null,
              asString(item.errorDetail) ?? null,
              timestamp,
              itemId,
            ],
          );
        }
      }
      if (batchId) {
        const batchStatus = asString(result.batchStatus);
        if (batchStatus) {
          await dbs.collectionDb.execute(
            `UPDATE collection_batches SET status = $1, updated_at = $2 WHERE batch_id = $3`,
            [batchStatus, timestamp, batchId],
          );
        }
      }
      return { handled: true, domain: "collection", action: "batch_items_synced" };
    }

    case "store.connect":
    case "store.connection.recovery": {
      if (!dbs.storeDb) return { handled: false };
      const storeId = asString(payload.storeId);
      if (!storeId) return { handled: false };
      const recoveryId = asString(payload.recoveryId);
      const rawStatus = asString(result.status);
      const detailCode = asString(result.detailCode);
      if (
        recoveryId
        && (rawStatus === "connected"
          || rawStatus === "waiting_login"
          || rawStatus === "identity_mismatch"
          || rawStatus === "needs_attention"
          || rawStatus === "proxy_unavailable")
      ) {
        const outcome: ConnectionCheckOutcome = {
          status: rawStatus,
          ...(detailCode ? { detailCode } : {}),
        };
        await applyStoreConnectionCheck(
          dbs.storeDb,
          recoveryId,
          outcome,
          now,
          DEFAULT_RECOVERY_BACKOFF,
          { clearReopenRequest: true },
        );
      } else if (rawStatus === "connected" || rawStatus === "needs_login") {
        await setStoreConnectionStatus(dbs.storeDb, storeId, rawStatus);
      }
      return { handled: true, domain: "store", action: "store_connection_synced" };
    }

    case "logistics.connect_system": {
      if (!dbs.logisticsDb) return { handled: false };
      const system = payload.system;
      if (!isLogisticsSystem(system)) return { handled: false };
      const status = result.status === "connected" ? "connected" : "needs_login";
      await markLogisticsConnection(dbs.logisticsDb, system, status, now);
      return { handled: true, domain: "logistics", action: "connection_synced" };
    }

    case "logistics.sync_run": {
      if (!dbs.logisticsDb) return { handled: false };
      const runId = asString(payload.runId);
      if (!runId) return { handled: false };
      const rawStatus = asString(result.status);
      const finalStatus =
        rawStatus === "completed"
        || rawStatus === "completed_with_errors"
        || rawStatus === "needs_login"
        || rawStatus === "failed"
          ? rawStatus
          : "completed";
      await finishSyncRun(
        dbs.logisticsDb,
        runId,
        finalStatus,
        {
          sourceCount: asNumber(result.sourceCount),
          linkedCount: asNumber(result.linkedCount),
          updatedCount: asNumber(result.updatedCount),
          unchangedCount: asNumber(result.unchangedCount),
          pendingCount: asNumber(result.pendingCount),
          errorCount: asNumber(result.errorCount),
        },
        now,
        asString(result.errorDetail),
      );
      return { handled: true, domain: "logistics", action: "sync_run_finished" };
    }

    case "logistics.import_inbound": {
      if (!dbs.logisticsDb) return { handled: false };
      const exportId = asString(payload.exportId);
      if (!exportId) return { handled: false };
      const rawStatus = asString(result.importStatus);
      const nextStatus: LogisticsInboundExportStatus =
        rawStatus === "imported" || rawStatus === "import_failed" || rawStatus === "generated"
          ? rawStatus
          : "imported";
      await markInboundExportStatus(
        dbs.logisticsDb,
        exportId,
        nextStatus,
        asString(result.detail) ?? null,
        now,
      );
      return { handled: true, domain: "logistics", action: "inbound_export_synced" };
    }

    case "logistics.bind_run": {
      if (!dbs.logisticsDb) return { handled: false };
      const bindId = asString(payload.bindId);
      if (!bindId) return { handled: false };
      const rawItems = Array.isArray(result.items) ? result.items : [];
      const items: ShopmellBindItemResult[] = rawItems
        .map((entry) => {
          const item = asRecord(entry);
          const status = asString(item.status);
          const normalizedStatus: ShopmellBindItemResult["status"] =
            status === "bound" || status === "already_bound" || status === "skipped"
              ? status
              : "failed";
          const spu = asString(item.spu);
          const matchedSku0 = asString(item.matchedSku0);
          const matchedSpsku = asString(item.matchedSpsku);
          return {
            orderNo: asString(item.orderNo) ?? "",
            orderSku: asString(item.orderSku) ?? "",
            ...(spu ? { spu } : {}),
            ...(matchedSku0 ? { matchedSku0 } : {}),
            ...(matchedSpsku ? { matchedSpsku } : {}),
            status: normalizedStatus,
            detail: asString(item.detail) ?? "",
          };
        })
        .filter((item) => item.orderNo.length > 0);
      const counts = await recordBindResults(dbs.logisticsDb, bindId, items, now);
      const status =
        asString(result.status)
        ?? (counts.failedCount > 0 ? "completed_with_errors" : "completed");
      await dbs.logisticsDb.execute(
        `
          UPDATE logistics_bind_runs
          SET status = $1,
            total_item_count = $2,
            bound_count = $3,
            already_bound_count = $4,
            failed_count = $5,
            skipped_count = $6,
            error_detail = $7,
            fulfill_summary = $8,
            completed_at = $9,
            updated_at = $10
          WHERE bind_id = $11
        `,
        [
          status,
          counts.totalItemCount,
          counts.boundCount,
          counts.alreadyBoundCount,
          counts.failedCount,
          counts.skippedCount,
          asString(result.errorDetail) ?? null,
          asString(result.fulfillSummary) ?? null,
          timestamp,
          timestamp,
          bindId,
        ],
      );
      return { handled: true, domain: "logistics", action: "bind_run_finished" };
    }

    case "logistics.refresh_run": {
      if (!dbs.logisticsDb) return { handled: false };
      const refreshId = asString(payload.refreshId);
      if (!refreshId) return { handled: false };
      const rawStatus = asString(result.status);
      const finalStatus =
        rawStatus === "completed"
        || rawStatus === "completed_with_errors"
        || rawStatus === "needs_login"
        || rawStatus === "failed"
          ? rawStatus
          : "completed";
      await finishRefreshRun(
        dbs.logisticsDb,
        refreshId,
        finalStatus,
        {
          checkedExportCount: asNumber(result.checkedExportCount),
          checkedOrderCount: asNumber(result.checkedOrderCount),
          updatedOrderCount: asNumber(result.updatedOrderCount),
          shopmellUpdatedCount: asNumber(result.shopmellUpdatedCount),
          errorCount: asNumber(result.errorCount),
        },
        now,
        asString(result.errorDetail),
      );
      return { handled: true, domain: "logistics", action: "refresh_run_finished" };
    }

    case "publishing.batch.publish": {
      if (!dbs.publishingDb) return { handled: false };
      const entityId = asString(result.batchId) ?? asString(payload.idempotencyKey) ?? job.id;
      await recordPublishingOperation(
        dbs.publishingDb,
        "publishing_batch_job_completed",
        "platform_draft_batch",
        entityId,
        {
          jobId: job.id,
          status: asString(result.status) ?? "succeeded",
          attemptIds: Array.isArray(result.attemptIds) ? result.attemptIds : [],
        },
        now,
      );
      return { handled: true, domain: "publishing", action: "batch_publish_completed" };
    }

    case "store.product_analytics": {
      if (!dbs.settlementDb) return { handled: false };
      const storeId = asString(payload.storeId);
      const dateUs = asString(result.dateUs);
      if (!storeId || !dateUs || !/^\d{4}-\d{2}-\d{2}$/.test(dateUs)) {
        return { handled: false };
      }
      const storeName = asString(result.storeName) ?? asString(payload.storeName) ?? storeId;
      const rawItems = Array.isArray(result.items) ? result.items : [];
      if (result.storeId !== storeId || !rawItems.length || (payload.dateUs && (
        dateUs !== payload.dateUs || result.period7dEnd !== dateUs || result.period7dStart !== shiftUsDateKey(dateUs, -6)
        || result.externalStoreId !== payload.externalStoreId || result.siteUsed !== "shein-us"
        || result.totalSkcs !== rawItems.length
      ))) return { handled: false };
      const nullableNum = (v: unknown): number | null =>
        typeof v === "number" && Number.isFinite(v) ? v : null;
      const items: DailyProductTrafficItemInput[] = rawItems.flatMap((entry) => {
        const row = asRecord(entry);
        const skc = asString(row.skc);
        if (!skc) return [];
        const spu = asString(row.spu);
        const productCode = asString(row.productCode);
        const title = asString(row.title);
        const imageUrl = asString(row.imageUrl);
        return [
          {
            skc,
            ...(spu ? { spu } : {}),
            ...(productCode ? { productCode } : {}),
            ...(title ? { title } : {}),
            ...(imageUrl ? { imageUrl } : {}),
            impressions1d: nullableNum(row.impressions1d),
            clicks1d: nullableNum(row.clicks1d),
            ctr1dPct: nullableNum(row.ctr1dPct),
            addToCart1d: nullableNum(row.addToCart1d),
            visitors1d: nullableNum(row.visitors1d),
            impressions7d: nullableNum(row.impressions7d),
            clicks7d: nullableNum(row.clicks7d),
            ctr7dPct: nullableNum(row.ctr7dPct),
            addToCart7d: nullableNum(row.addToCart7d),
            visitors7d: nullableNum(row.visitors7d),
          },
        ];
      });
      if (new Set(items.map((item) => item.skc)).size !== rawItems.length) return { handled: false };
      await upsertDailyProductTrafficMetrics(dbs.settlementDb, {
        dateUs,
        storeId,
        storeName,
        items,
        now,
      });
      return { handled: true, domain: "settlement", action: "product_analytics_synced" };
    }

    case "marketing.shein.inspect": {
      if (!dbs.marketingDb) return { handled: false };
      await ingestMarketingInspectionResult({
        marketingDb: dbs.marketingDb,
        ...(dbs.storeDb ? { storeDb: dbs.storeDb } : {}),
        ...(dbs.publishingDb ? { publishingDb: dbs.publishingDb } : {}),
        ...(dbs.selectionDb ? { selectionDb: dbs.selectionDb } : {}),
        ...(dbs.sheinOpenApi ? { sheinOpenApi: dbs.sheinOpenApi } : {}),
        jobPayload: payload,
        result,
        now,
      });
      return { handled: true, domain: "marketing", action: "inspection_ingested" };
    }

    case "marketing.shein.execute_discount": {
      if (!dbs.marketingDb) return { handled: false };
      await ingestMarketingExecutionResult({
        marketingDb: dbs.marketingDb,
        jobId: job.id,
        jobPayload: payload,
        result,
        now,
      });
      return { handled: true, domain: "marketing", action: "discount_execution_ingested" };
    }

    default:
      return { handled: false };
  }
}

export async function dispatchWorkerJobFailure(
  dbs: WorkerDomainDatabases,
  job: JobRecord,
  errorCode: string,
  errorDetail: string,
  now: Date,
): Promise<DomainSyncSummary> {
  if (job.status !== "failed") {
    return { handled: false };
  }
  const payload = asRecord(job.payload);
  const timestamp = now.toISOString();

  switch (job.type) {
    case "logistics.import_inbound": {
      if (!dbs.logisticsDb) return { handled: false };
      const exportId = asString(payload.exportId);
      if (!exportId) return { handled: false };
      await markInboundExportStatus(
        dbs.logisticsDb,
        exportId,
        "import_failed",
        `${errorCode}: ${errorDetail}`,
        now,
      );
      return { handled: true, domain: "logistics", action: "inbound_export_failed" };
    }

    case "logistics.sync_run": {
      if (!dbs.logisticsDb) return { handled: false };
      const runId = asString(payload.runId);
      if (!runId) return { handled: false };
      await finishSyncRun(
        dbs.logisticsDb,
        runId,
        "failed",
        {
          sourceCount: 0,
          linkedCount: 0,
          updatedCount: 0,
          unchangedCount: 0,
          pendingCount: 0,
          errorCount: 1,
        },
        now,
        `${errorCode}: ${errorDetail}`,
      );
      return { handled: true, domain: "logistics", action: "sync_run_failed" };
    }

    case "logistics.refresh_run": {
      if (!dbs.logisticsDb) return { handled: false };
      const refreshId = asString(payload.refreshId);
      if (!refreshId) return { handled: false };
      await finishRefreshRun(
        dbs.logisticsDb,
        refreshId,
        "failed",
        {
          checkedExportCount: 0,
          checkedOrderCount: 0,
          updatedOrderCount: 0,
          shopmellUpdatedCount: 0,
          errorCount: 1,
        },
        now,
        `${errorCode}: ${errorDetail}`,
      );
      return { handled: true, domain: "logistics", action: "refresh_run_failed" };
    }

    case "logistics.bind_run": {
      if (!dbs.logisticsDb) return { handled: false };
      const bindId = asString(payload.bindId);
      if (!bindId) return { handled: false };
      await dbs.logisticsDb.execute(
        `
          UPDATE logistics_bind_runs
          SET status = 'failed', error_detail = $1, completed_at = $2, updated_at = $3
          WHERE bind_id = $4
        `,
        [`${errorCode}: ${errorDetail}`, timestamp, timestamp, bindId],
      );
      return { handled: true, domain: "logistics", action: "bind_run_failed" };
    }

    case "publishing.batch.publish": {
      if (!dbs.publishingDb) return { handled: false };
      const entityId = asString(payload.idempotencyKey) ?? job.id;
      await recordPublishingOperation(
        dbs.publishingDb,
        "publishing_batch_job_failed",
        "platform_draft_batch",
        entityId,
        {
          jobId: job.id,
          errorCode,
          errorDetail,
        },
        now,
      );
      return { handled: true, domain: "publishing", action: "batch_publish_failed" };
    }

    case "marketing.shein.execute_discount": {
      if (!dbs.marketingDb) return { handled: false };
      await ingestMarketingExecutionFailure({
        marketingDb: dbs.marketingDb,
        jobId: job.id,
        jobPayload: payload,
        errorCode,
        errorDetail,
        now,
      });
      return { handled: true, domain: "marketing", action: "discount_execution_failed" };
    }

    default:
      return { handled: false };
  }
}
