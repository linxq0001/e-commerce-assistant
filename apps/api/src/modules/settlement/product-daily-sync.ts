import type { SchemaDatabase } from "../../db/schema-db.js";
import {
  getUsPacificTMinusOneCutoff,
  latestProductCatalogSyncSlot,
} from "./order-sync-schedule.js";
import type { ReturnCaseWithItems } from "./order-summary-report.js";
import {
  StoreCommerceError,
  type SelectionPricing,
  type SettlementSelectionPricingPort,
  type SettlementStoreCommercePort,
} from "./ports.js";
import { computeDailyProductOpenApiMetrics } from "./product-daily-report.js";
import {
  createProductCatalogSyncRun,
  ensureProductCatalogSyncStatus,
  finishProductCatalogSyncRun,
  getProductCatalogSyncRun,
  hasScheduledProductCatalogSyncSince,
  listStoreOnlineProducts,
  replaceStoreOnlineProducts,
  startProductCatalogSyncRun,
  upsertDailyProductOpenApiMetrics,
} from "./product-daily-store.js";
import {
  listForwarderReceipts,
  listOfficialOrderLines,
  listReturnCases,
} from "./store.js";

export interface ProductCatalogSyncController {
  tick(): Promise<boolean>;
  trigger(storeId: string): Promise<{ runId: string; reused: boolean }>;
  triggerAll(): Promise<Array<{ storeId: string; storeName: string; runId: string; reused: boolean }>>;
}

export function createProductCatalogSyncController(
  database: SchemaDatabase,
  source: SettlementStoreCommercePort,
  selectionPricingPort: SettlementSelectionPricingPort,
  now: () => Date,
): ProductCatalogSyncController {
  const active = new Set<string>();
  const schedule = (runId: string) => {
    if (active.has(runId)) return;
    active.add(runId);
    queueMicrotask(
      () =>
        void runProductCatalogSync(database, runId, source, selectionPricingPort, now).finally(() =>
          active.delete(runId),
        ),
    );
  };

  return {
    async tick() {
      if (!source.readOnlineProductCatalog) return false;
      const stores = await source.listStores();
      const timestamp = now();
      const slot = latestProductCatalogSyncSlot(timestamp);
      const withinSlot = timestamp.getTime() - slot < 60_000;
      const slotStart = new Date(slot).toISOString();
      let scheduled = false;
      for (const store of stores) {
        await ensureProductCatalogSyncStatus(database, store, timestamp);
        const ready = store.openApiReady ?? store.connectionStatus === "connected";
        if (!withinSlot || !ready || store.connectionRecoveryActive) {
          continue;
        }
        if (await hasScheduledProductCatalogSyncSince(database, store.storeId, slotStart)) continue;
        const created = await createProductCatalogSyncRun(database, store, "scheduled", timestamp);
        if (created.reused) continue;
        schedule(created.runId);
        scheduled = true;
      }
      return scheduled;
    },
    async trigger(storeId) {
      if (!source.readOnlineProductCatalog) {
        throw new Error("店铺在架商品 OpenAPI 同步未配置。");
      }
      const store = (await source.listStores()).find((candidate) => candidate.storeId === storeId);
      if (!store) throw new Error("找不到要同步的店铺。");
      const created = await createProductCatalogSyncRun(database, store, "manual", now());
      schedule(created.runId);
      return created;
    },
    async triggerAll() {
      if (!source.readOnlineProductCatalog) {
        throw new Error("店铺在架商品 OpenAPI 同步未配置。");
      }
      const stores = await source.listStores();
      const timestamp = now();
      const runs: Array<{ storeId: string; storeName: string; runId: string; reused: boolean }> = [];
      for (const store of stores) {
        await ensureProductCatalogSyncStatus(database, store, timestamp);
        const ready = store.openApiReady ?? store.connectionStatus === "connected";
        if (!ready || store.connectionRecoveryActive) continue;
        const created = await createProductCatalogSyncRun(database, store, "manual", timestamp);
        schedule(created.runId);
        runs.push({
          storeId: store.storeId,
          storeName: store.storeName,
          runId: created.runId,
          reused: created.reused,
        });
      }
      return runs;
    },
  };
}

async function runProductCatalogSync(
  database: SchemaDatabase,
  runId: string,
  source: SettlementStoreCommercePort,
  selectionPricingPort: SettlementSelectionPricingPort,
  now: () => Date,
): Promise<void> {
  if (!(await startProductCatalogSyncRun(database, runId, now()))) return;
  const run = await getProductCatalogSyncRun(database, runId);
  if (!run) return;
  if (!source.readOnlineProductCatalog) {
    await finishProductCatalogSyncRun(
      database,
      runId,
      "failed",
      { skcCount: 0, spuCount: 0, failedSpuCount: 0 },
      now(),
      "未配置 readOnlineProductCatalog。",
    );
    return;
  }

  try {
    const snapshot = await source.readOnlineProductCatalog(run.storeId);
    const store = { storeId: run.storeId, storeName: run.storeName };
    const syncTime = now();
    await replaceStoreOnlineProducts(database, store, snapshot.items, {
      failedSpuCount: snapshot.failedSpuCount,
      now: syncTime,
    });

    const dateUs = getUsPacificTMinusOneCutoff(syncTime).dateKey;
    const [onlineProducts, officialLines, returnCases, receipts, selections] = await Promise.all([
      listStoreOnlineProducts(database, { storeId: run.storeId }),
      listOfficialOrderLines(database),
      listReturnCases(database) as Promise<ReturnCaseWithItems[]>,
      listForwarderReceipts(database),
      selectionPricingPort.listSelectionPricing().catch(() => [] as SelectionPricing[]),
    ]);
    const dailyRows = computeDailyProductOpenApiMetrics({
      dateUs,
      onlineProducts,
      officialLines,
      returnCases,
      receipts,
      selections,
    });
    await upsertDailyProductOpenApiMetrics(database, dailyRows, syncTime);

    await finishProductCatalogSyncRun(
      database,
      runId,
      "completed",
      {
        skcCount: snapshot.items.length,
        spuCount: snapshot.scannedSpuCount,
        failedSpuCount: snapshot.failedSpuCount,
      },
      now(),
    );
  } catch (error) {
    const needsLogin =
      error instanceof StoreCommerceError
      && [
        "store_connection_required",
        "store_connection_needs_login",
        "store_identity_mismatch",
        "shein_openapi_authorization_required",
      ].includes(error.code);
    await finishProductCatalogSyncRun(
      database,
      runId,
      needsLogin ? "needs_login" : "failed",
      { skcCount: 0, spuCount: 0, failedSpuCount: 0 },
      now(),
      error instanceof Error ? error.message : "在架商品同步失败。",
    );
  }
}
