import type { SchemaDatabase } from "../../db/schema-db.js";
import { latestOrderSyncSlot } from "./order-sync-schedule.js";
import {
  StoreCommerceError,
  type SettlementStoreCommercePort,
  type SyncedStore,
} from "./ports.js";
import {
  createOrderSyncRun,
  ensureOrderSyncStatus,
  finishOrderSyncRun,
  getOrderSyncRun,
  hasScheduledOrderSyncSince,
  startOrderSyncRun,
  updateOrderSyncProgress,
  upsertSyncedOrders,
  upsertSyncedReturns,
} from "./store.js";

export interface OrderSyncController {
  tick(): Promise<boolean>;
  trigger(storeId: string): Promise<{ runId: string; reused: boolean }>;
  triggerAll(): Promise<Array<{ storeId: string; storeName: string; runId: string; reused: boolean }>>;
}

export function createOrderSyncController(
  database: SchemaDatabase,
  source: SettlementStoreCommercePort,
  now: () => Date,
): OrderSyncController {
  const active = new Set<string>();
  const schedule = (runId: string) => {
    if (active.has(runId)) return;
    active.add(runId);
    queueMicrotask(
      () => void runOrderSync(database, runId, source, now).finally(() => active.delete(runId)),
    );
  };

  return {
    async tick() {
      const stores = await source.listStores();
      const timestamp = now();
      const slot = latestOrderSyncSlot(timestamp);
      const withinSlot = timestamp.getTime() - slot < 60_000;
      const slotStart = new Date(slot).toISOString();
      let scheduled = false;
      for (const store of stores) {
        await ensureOrderSyncStatus(database, store, timestamp);
        if (!withinSlot || store.connectionStatus !== "connected" || store.connectionRecoveryActive) {
          continue;
        }
        if (await hasScheduledOrderSyncSince(database, store.storeId, slotStart)) continue;
        const created = await createOrderSyncRun(database, store, "scheduled", timestamp);
        if (created.reused) continue;
        schedule(created.runId);
        scheduled = true;
      }
      return scheduled;
    },
    async trigger(storeId) {
      const store = (await source.listStores()).find(
        (candidate) => candidate.storeId === storeId,
      );
      if (!store) throw new Error("找不到要同步的店铺。");
      const created = await createOrderSyncRun(database, store, "manual", now());
      schedule(created.runId);
      return created;
    },
    async triggerAll() {
      const stores = await source.listStores();
      const timestamp = now();
      const runs: Array<{ storeId: string; storeName: string; runId: string; reused: boolean }> = [];
      for (const store of stores) {
        await ensureOrderSyncStatus(database, store, timestamp);
        if (store.connectionStatus !== "connected" || store.connectionRecoveryActive) {
          continue;
        }
        const created = await createOrderSyncRun(database, store, "manual", timestamp);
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

async function runOrderSync(
  database: SchemaDatabase,
  runId: string,
  source: SettlementStoreCommercePort,
  now: () => Date,
): Promise<void> {
  if (!(await startOrderSyncRun(database, runId, now()))) return;
  const run = (await getOrderSyncRun(database, runId)) as
    | { storeId: string; storeName: string; windowFrom: string; windowTo: string }
    | undefined;
  if (!run) return;
  const store: SyncedStore = {
    storeId: run.storeId,
    storeName: run.storeName,
    connectionStatus: "connected",
  };
  let orderCount = 0;
  let returnCount = 0;
  try {
    await readAll(
      async (cursor) =>
        source.readOrders(store.storeId, {
          from: run.windowFrom,
          to: run.windowTo,
          ...(cursor ? { cursor } : {}),
        }),
      async (items) => {
        orderCount += await upsertSyncedOrders(database, store, items, runId, now());
        await updateOrderSyncProgress(database, runId, { orderCount, returnCount }, now());
      },
    );
    await readAll(
      async (cursor) =>
        source.readReturns(store.storeId, {
          from: run.windowFrom,
          to: run.windowTo,
          ...(cursor ? { cursor } : {}),
        }),
      async (items) => {
        returnCount += await upsertSyncedReturns(database, store, items, now());
        await updateOrderSyncProgress(database, runId, { orderCount, returnCount }, now());
      },
    );
    await finishOrderSyncRun(database, runId, "completed", { orderCount, returnCount }, now());
  } catch (error) {
    const needsLogin =
      error instanceof StoreCommerceError
      && [
        "store_connection_required",
        "store_connection_needs_login",
        "store_identity_mismatch",
      ].includes(error.code);
    await finishOrderSyncRun(
      database,
      runId,
      needsLogin ? "needs_login" : "failed",
      { orderCount, returnCount },
      now(),
      error instanceof Error ? error.message : "订单同步失败。",
    );
  }
}

async function readAll<T>(
  read: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>,
  persist: (items: T[]) => Promise<void> | void,
): Promise<void> {
  let cursor: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < 500; page += 1) {
    const result = await read(cursor);
    await persist(result.items);
    if (!result.nextCursor) return;
    if (seen.has(result.nextCursor)) throw new Error("店铺返回了重复的分页游标。");
    seen.add(result.nextCursor);
    cursor = result.nextCursor;
  }
  throw new Error("店铺分页超过安全上限。");
}
