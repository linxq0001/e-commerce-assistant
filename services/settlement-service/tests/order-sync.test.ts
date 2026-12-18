import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncServiceDatabase, type AsyncServiceDatabase } from "@commerce/service-runtime";
import { afterEach, describe, expect, test, vi } from "vitest";
import { settlementServiceDefinition } from "../src/definition.js";
import { createOrderSyncController } from "../src/order-sync.js";
import {
  getOrderSyncRun,
  listOfficialOrderLines,
  listOrderSyncRuns,
  listOrderSyncStatuses,
  listReturnCases,
  migrateSettlement,
  type SyncedOrderLine,
} from "../src/settlement-store.js";
import { StoreCommerceError, type StoreCommerceSource } from "../src/store-commerce-client.js";

const resources: Array<{ database: AsyncServiceDatabase; directory: string }> = [];

afterEach(async () => {
  for (const resource of resources.splice(0)) {
    await resource.database.close();
    await rm(resource.directory, { recursive: true, force: true });
  }
});

describe("order synchronization", () => {
  test("backfills 90 days, follows pagination and retains normalized orders and returns", async () => {
    const database = await openDatabase();
    const current = new Date("2026-11-21T19:00:00.000Z");
    const readOrders = vi.fn(async (_storeId: string, query: { cursor?: string }) => query.cursor
      ? { items: [order("line-2", "SO-2")] }
      : { items: [order("line-1", "SO-1")], nextCursor: "page-2" });
    const source: StoreCommerceSource = {
      listStores: async () => [{ storeId: "store-1", storeName: "女鞋-001", connectionStatus: "connected" }],
      readOrders,
      readReturns: async () => ({ items: [{
        returnId: "R-1", returnNumber: "R-1", orderNumber: "SO-1", status: "运输中", reason: "尺码不合适",
        returnPackageStatus: "运输中",
        createdAt: "2026-11-20T01:00:00.000Z", updatedAt: "2026-11-21T01:00:00.000Z", completedAt: "",
        currency: "USD", refundAmount: 20, carrier: "USPS", trackingNumber: "RET-1",
        items: [{ itemId: "RI-1", orderLineId: "line-1", productId: "P-1", productCode: "1001",
          productName: "Boots", sku: "SKU-1", spec: "Black-CN38", quantity: 1 }],
      }] }),
    };
    const controller = createOrderSyncController(() => database, source, () => current);

    expect(await controller.tick()).toBe(true);
    await vi.waitFor(async () => expect((await listOrderSyncRuns(database))[0]).toMatchObject({
      status: "completed", orderCount: 2, returnCount: 1,
    }));

    expect(readOrders).toHaveBeenNthCalledWith(1, "store-1", {
      from: "2026-08-23T19:00:00.000Z", to: current.toISOString(),
    });
    expect(readOrders).toHaveBeenNthCalledWith(2, "store-1", {
      from: "2026-08-23T19:00:00.000Z", to: current.toISOString(), cursor: "page-2",
    });
    expect((await listOfficialOrderLines(database)).map((item) => item.orderNumber)).toEqual(["SO-1", "SO-2"]);
    expect(await listReturnCases(database)).toMatchObject([{
      returnNumber: "R-1", orderNumber: "SO-1", refundAmount: 20,
      returnPackageStatus: "运输中",
      items: [{ itemId: "RI-1", quantity: 1 }],
    }]);
    expect(await listOrderSyncStatuses(database)).toMatchObject([{
      status: "completed", lastSuccessAt: current.toISOString(), nextSyncAt: "2026-11-22T19:00:00.000Z",
    }]);
  });

  test("reuses an active run for the same store", async () => {
    const database = await openDatabase();
    const now = new Date("2026-11-22T04:00:00.000Z");
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const readOrders = vi.fn<StoreCommerceSource["readOrders"]>(async (_storeId, query) => {
      if (!query.cursor) return { items: [order("line-1", "SO-1")], nextCursor: "2" };
      await blocked;
      return { items: [] };
    });
    const source: StoreCommerceSource = {
      listStores: async () => [{ storeId: "store-1", storeName: "女鞋-001", connectionStatus: "connected" }],
      readOrders,
      readReturns: async () => ({ items: [] }),
    };
    const controller = createOrderSyncController(() => database, source, () => now);

    const first = await controller.trigger("store-1");
    const second = await controller.trigger("store-1");
    expect(second).toEqual({ runId: first.runId, reused: true });
    await vi.waitFor(() => expect(readOrders).toHaveBeenCalledTimes(2));
    const progress = await getOrderSyncRun(database, first.runId);
    release();
    await vi.waitFor(async () => expect(await getOrderSyncRun(database, first.runId)).toMatchObject({ status: "completed" }));
    expect(progress).toMatchObject({ status: "running", orderCount: 1 });
  });

  test("resumes after reconnection only during the next daily slot", async () => {
    const database = await openDatabase();
    const recovery = vi.fn(async () => undefined);
    let connectionStatus = "connected";
    let connectionRecoveryActive = true;
    let current = new Date("2026-11-22T04:00:00.000Z");
    const readOrders = vi.fn()
      .mockRejectedValueOnce(new StoreCommerceError("store_connection_required", "请重新登录。", 409))
      .mockResolvedValue({ items: [] });
    const source = {
      listStores: async () => [{ storeId: "store-1", storeName: "女鞋-001", connectionStatus, connectionRecoveryActive }],
      readOrders,
      readReturns: async () => ({ items: [] }),
      startConnectionRecovery: recovery,
    } satisfies StoreCommerceSource & { startConnectionRecovery: typeof recovery };
    const controller = createOrderSyncController(
      () => database,
      source,
      () => current,
    );

    const run = await controller.trigger("store-1");
    await vi.waitFor(async () => expect(await getOrderSyncRun(database, run.runId)).toMatchObject({ status: "needs_login" }));
    expect(recovery).not.toHaveBeenCalled();
    expect(await listOrderSyncStatuses(database)).toMatchObject([{ status: "needs_login", lastError: "请重新登录。" }]);
    expect(await controller.tick()).toBe(false);
    connectionStatus = "needs_login";
    expect(await controller.tick()).toBe(false);
    connectionStatus = "connected";
    connectionRecoveryActive = false;
    expect(await controller.tick()).toBe(false);
    current = new Date("2026-11-22T19:00:10.000Z");
    expect(await controller.tick()).toBe(true);
    await vi.waitFor(async () => expect(await listOrderSyncStatuses(database)).toMatchObject([{ status: "completed" }]));
    expect(readOrders).toHaveBeenCalledTimes(2);
  });

  test("runs once per Beijing 03:00 minute, including after controller restart", async () => {
    const database = await openDatabase();
    let now = new Date("2026-11-22T18:59:59.000Z");
    const readOrders = vi.fn().mockRejectedValueOnce(new Error("页面读取失败")).mockResolvedValue({ items: [] });
    const source = {
      listStores: async () => [{ storeId: "store-1", storeName: "女鞋-001", connectionStatus: "connected" }],
      readOrders,
      readReturns: async () => ({ items: [] }),
    };
    const controller = createOrderSyncController(() => database, source, () => now);
    expect(await controller.tick()).toBe(false);
    expect(await listOrderSyncStatuses(database)).toMatchObject([{ nextSyncAt: "2026-11-22T19:00:00.000Z" }]);
    now = new Date("2026-11-22T19:00:00.000Z");
    expect(await controller.tick()).toBe(true);
    await vi.waitFor(async () => expect(await listOrderSyncStatuses(database)).toMatchObject([{ status: "failed" }]));
    now = new Date("2026-11-22T19:00:45.000Z");
    const restarted = createOrderSyncController(() => database, source, () => now);
    expect(await restarted.tick()).toBe(false);
    now = new Date("2026-11-23T19:01:00.000Z");
    expect(await controller.tick()).toBe(false);
    expect(readOrders).toHaveBeenCalledTimes(1);
    const retry = await controller.trigger("store-1");
    await vi.waitFor(async () => expect(await getOrderSyncRun(database, retry.runId)).toMatchObject({ status: "completed" }));
    now = new Date("2026-11-24T19:00:20.000Z");
    expect(await controller.tick()).toBe(true);
    await vi.waitFor(async () => expect(await listOrderSyncRuns(database)).toHaveLength(3));
    await vi.waitFor(async () => expect(await listOrderSyncStatuses(database)).toMatchObject([{ status: "completed" }]));
  });
});

function order(lineId: string, orderNumber: string): SyncedOrderLine {
  return {
    lineId, sourceRow: 0, orderNumber, orderStatus: "待处理",
    orderCreatedAt: "2026-11-20T00:00:00.000Z", updatedAt: "2026-11-21T00:00:00.000Z",
    requiredAt: "", productName: "Boots", productCode: "1001", spec: "Black-CN38", size: "CN38",
    sheinSku: "SKU-1", skc: "SKC-1", productId: "P-1", trackingNumber: "", packageCode: "",
    currency: "USD", expectedIncomeUsd: 20, consumptionTaxCny: 0, fulfillmentServiceFeeCny: 0,
    stockMark: "", state: "", city: "",
  };
}

async function openDatabase(): Promise<AsyncServiceDatabase> {
  const directory = await mkdtemp(join(tmpdir(), "order-sync-"));
  const database = await openAsyncServiceDatabase(settlementServiceDefinition, { dataDir: directory });
  await migrateSettlement(database);
  resources.push({ database, directory });
  return database;
}
