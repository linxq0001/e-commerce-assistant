import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import type { BulkOperationJob, MaintenanceStorePort } from "../../../src/modules/maintenance/types.js";
import { replaceStoreOnlineProducts } from "../../../src/modules/settlement/product-daily-store.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

async function waitForJobTerminal(
  app: ReturnType<typeof createApiApp>,
  jobId: string,
): Promise<BulkOperationJob> {
  for (let i = 0; i < 40; i += 1) {
    const res = await app.request(`/api/maintenance/operations/jobs/${jobId}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { job: BulkOperationJob };
    if (body.job.status !== "queued" && body.job.status !== "running") {
      return body.job;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Job ${jobId} did not finish in time`);
}

describe("maintenance bulk operations tools", () => {
  let cleanupDb: () => Promise<void>;
  let mediaDir: string;
  let dbCtx: Awaited<ReturnType<typeof createIsolatedTestDatabase>>["ctx"];

  const modifySkcShelf = vi.fn(async (_storeId: string, items: Array<{ skcName: string; shelfState: 1 | 2 }>) => {
    const failTarget = items.find((item) => item.skcName === "SKC-FAIL");
    return {
      successCount: items.length - (failTarget ? 1 : 0),
      failureCount: failTarget ? 1 : 0,
      totalCount: items.length,
      failureResults: failTarget ? [{ code: "4001", identity: "SKC-FAIL", msg: "平台拒绝下架" }] : [],
    };
  });
  const listWarehouses = vi.fn(async () => [
    { warehouseCode: "WH-JFK", warehouseName: "零界限-美东JFK", saleCountryList: ["US"] },
  ]);
  const changeInventoryV2 = vi.fn(async () => undefined);
  const updateCost = vi.fn(async () => undefined);
  const updateSpuTitle = vi.fn(async (_storeId: string, input: { spuName: string; title: string }) => {
    if (input.spuName === "SPU-REJECT") {
      return { status: "rejected" as const, reason: "商品正在审核中，暂不可编辑标题" };
    }
    return { status: "submitted" as const };
  });

  const storePort: MaintenanceStorePort = {
    listStores: async () => [
      { storeId: "s1", name: "鞋01", platform: "shein-us-marketplace", openApiReady: true },
      { storeId: "s2", name: "鞋02", platform: "shein-us-marketplace", openApiReady: true },
    ],
    listOnlineProducts: async () => ({ expectedCount: 0, scannedAt: new Date().toISOString(), items: [] }),
    readOnlineProduct: async () => {
      throw new Error("unused");
    },
    submitCn46Backfill: async () => ({ state: "succeeded" }),
    listWarehouses,
    modifySkcShelf,
    changeInventoryV2,
    updateCost,
    updateSpuTitle,
  };

  let app: ReturnType<typeof createApiApp>;

  beforeAll(async () => {
    const isolated = await createIsolatedTestDatabase();
    dbCtx = isolated.ctx;
    cleanupDb = isolated.cleanup;
    mediaDir = await mkdtemp(join(tmpdir(), "eca-ops-tools-"));
    const now = new Date("2027-01-02T12:00:00.000Z");

    const settlementDb = createSchemaDatabase(dbCtx.pool, "settlement");
    await replaceStoreOnlineProducts(
      settlementDb,
      { storeId: "s1", storeName: "鞋01" },
      [
        {
          spu: "SPU-1",
          skc: "SKC-1A",
          productCode: "CODE-1",
          title: "Old Title One",
          imageUrl: "",
          categoryId: "1",
          color: "Black",
          shelfStatus: "online",
          firstShelfTime: "2026-12-01T00:00:00.000Z",
          minCostUsd: 10,
          totalInventory: 5,
          regularSizeCount: 2,
          inStockRegularSizeCount: 1,
          outOfStockSizes: ["CN37"],
          skus: [
            { skuCode: "SKU-1A-36", supplierSku: "SUP-36", size: "CN36", costPrice: 10, currency: "USD", inventory: 5, isRegularSize: true },
            { skuCode: "SKU-1A-37", supplierSku: "SUP-37", size: "CN37", costPrice: 10, currency: "USD", inventory: 0, isRegularSize: true },
          ],
        },
        {
          spu: "SPU-1",
          skc: "SKC-1B",
          productCode: "CODE-1",
          title: "Old Title One",
          imageUrl: "",
          categoryId: "1",
          color: "White",
          shelfStatus: "online",
          firstShelfTime: "2026-12-01T00:00:00.000Z",
          minCostUsd: 10,
          totalInventory: 8,
          regularSizeCount: 2,
          inStockRegularSizeCount: 2,
          outOfStockSizes: [],
          skus: [
            { skuCode: "SKU-1B-36", supplierSku: "SUP-B36", size: "CN36", costPrice: 10, currency: "USD", inventory: 8, isRegularSize: true },
          ],
        },
        {
          spu: "SPU-FAIL",
          skc: "SKC-FAIL",
          productCode: "CODE-FAIL",
          title: "Fail Delist",
          imageUrl: "",
          categoryId: "1",
          color: "Red",
          shelfStatus: "online",
          firstShelfTime: "2026-12-01T00:00:00.000Z",
          minCostUsd: 12,
          totalInventory: 3,
          regularSizeCount: 1,
          inStockRegularSizeCount: 1,
          outOfStockSizes: [],
          skus: [
            { skuCode: "SKU-FAIL-36", supplierSku: "SUP-F36", size: "CN36", costPrice: 12, currency: "USD", inventory: 3, isRegularSize: true },
          ],
        },
      ],
      { now },
    );

    await replaceStoreOnlineProducts(
      settlementDb,
      { storeId: "s2", storeName: "鞋02" },
      [
        {
          spu: "SPU-REJECT",
          skc: "SKC-2A",
          productCode: "CODE-2",
          title: "Locked Title",
          imageUrl: "",
          categoryId: "1",
          color: "Beige",
          shelfStatus: "online",
          firstShelfTime: "2026-12-02T00:00:00.000Z",
          minCostUsd: 15,
          totalInventory: 4,
          regularSizeCount: 1,
          inStockRegularSizeCount: 1,
          outOfStockSizes: [],
          skus: [
            { skuCode: "SKU-2A-36", supplierSku: "SUP-236", size: "CN36", costPrice: 15, currency: "USD", inventory: 4, isRegularSize: true },
          ],
        },
      ],
      { now },
    );

    app = createApiApp({
      dbCtx,
      mediaDir,
      maintenanceStorePort: storePort,
      now: () => now,
    });
  });

  afterAll(async () => {
    await rm(mediaDir, { recursive: true, force: true });
    await cleanupDb();
  });

  test("queries products across multiple stores and matches pasted codes", async () => {
    const res = await app.request("/api/maintenance/operations/products?storeIds=s1,s2&shelfStatus=online");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { total: number; items: Array<{ skc: string }>; stores: Array<{ storeId: string; onlineCount: number }> };
    expect(body.total).toBe(4);
    expect(body.stores.find((s) => s.storeId === "s1")?.onlineCount).toBe(3);

    const matchRes = await app.request("/api/maintenance/operations/products/match", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds: ["s1", "s2"], tokens: ["CODE-2", "missing-code"] }),
    });
    expect(matchRes.status).toBe(200);
    const matched = (await matchRes.json()) as { items: Array<{ skc: string }>; matchedTokens: string[]; unmatchedTokens: string[] };
    expect(matched.items.map((item) => item.skc)).toEqual(["SKC-2A"]);
    expect(matched.matchedTokens).toEqual(["CODE-2"]);
    expect(matched.unmatchedTokens).toEqual(["missing-code"]);
  });

  test("shelf_change executes per store, patches local cache on success, and supports retry-failed", async () => {
    const createRes = await app.request("/api/maintenance/operations/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        operationType: "shelf_change",
        summary: "批量下架测试",
        params: { shelfState: 2 },
        items: [
          { storeId: "s1", storeName: "鞋01", spu: "SPU-1", skc: "SKC-1A", productCode: "CODE-1", title: "Old Title One", before: { shelfStatus: "online" }, after: { shelfStatus: "offline" }, payload: { shelfState: 2 } },
          { storeId: "s1", storeName: "鞋01", spu: "SPU-FAIL", skc: "SKC-FAIL", productCode: "CODE-FAIL", title: "Fail Delist", before: { shelfStatus: "online" }, after: { shelfStatus: "offline" }, payload: { shelfState: 2 } },
        ],
      }),
    });
    expect(createRes.status).toBe(202);
    const created = (await createRes.json()) as { job: BulkOperationJob };
    const finished = await waitForJobTerminal(app, created.job.jobId);
    expect(finished.status).toBe("partial_failed");
    expect(finished.succeededCount).toBe(1);
    expect(finished.failedCount).toBe(1);

    const offlineCheck = await app.request("/api/maintenance/operations/products?storeIds=s1&shelfStatus=offline");
    const offlineBody = (await offlineCheck.json()) as { items: Array<{ skc: string }> };
    expect(offlineBody.items.map((item) => item.skc)).toEqual(["SKC-1A"]);

    const retryRes = await app.request(`/api/maintenance/operations/jobs/${finished.jobId}/retry-failed`, {
      method: "POST",
    });
    expect(retryRes.status).toBe(202);
    const retryBody = (await retryRes.json()) as { job: BulkOperationJob };
    expect(retryBody.job.parentJobId).toBe(finished.jobId);
    expect(retryBody.job.totalCount).toBe(1);
    await waitForJobTerminal(app, retryBody.job.jobId);
  });

  test("update_inventory, update_title (with SPU dedup), and update_price update local cache", async () => {
    const invRes = await app.request("/api/maintenance/operations/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        operationType: "update_inventory",
        summary: "修改库存测试",
        params: { mode: "OVERWRITE", quantity: 10 },
        items: [
          {
            storeId: "s1",
            storeName: "鞋01",
            spu: "SPU-1",
            skc: "SKC-1A",
            productCode: "CODE-1",
            title: "Old Title One",
            before: { totalInventory: 5 },
            after: { targetTotal: 20 },
            payload: {
              skus: [
                { skuCode: "SKU-1A-36", changeType: "OVERWRITE", changeQuantity: 10, targetInventory: 10 },
                { skuCode: "SKU-1A-37", changeType: "OVERWRITE", changeQuantity: 10, targetInventory: 10 },
              ],
            },
          },
        ],
      }),
    });
    expect(invRes.status).toBe(202);
    const invFinished = await waitForJobTerminal(app, ((await invRes.json()) as { job: BulkOperationJob }).job.jobId);
    expect(invFinished.status).toBe("completed");
    expect(changeInventoryV2).toHaveBeenCalledTimes(2);

    const titleRes = await app.request("/api/maintenance/operations/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        operationType: "update_title",
        summary: "修改标题测试",
        params: { mode: "replace_all" },
        items: [
          { storeId: "s1", storeName: "鞋01", spu: "SPU-1", skc: "SKC-1A", productCode: "CODE-1", title: "Old Title One", before: { title: "Old Title One" }, after: { title: "New Title One" }, payload: { title: "New Title One", language: "en" } },
          { storeId: "s1", storeName: "鞋01", spu: "SPU-1", skc: "SKC-1B", productCode: "CODE-1", title: "Old Title One", before: { title: "Old Title One" }, after: { title: "New Title One" }, payload: { title: "New Title One", language: "en" } },
          { storeId: "s2", storeName: "鞋02", spu: "SPU-REJECT", skc: "SKC-2A", productCode: "CODE-2", title: "Locked Title", before: { title: "Locked Title" }, after: { title: "Blocked Title" }, payload: { title: "Blocked Title", language: "en" } },
        ],
      }),
    });
    expect(titleRes.status).toBe(202);
    const titleCreated = (await titleRes.json()) as { job: BulkOperationJob };
    expect(titleCreated.job.totalCount).toBe(2); // Deduplicated SPU-1
    const titleFinished = await waitForJobTerminal(app, titleCreated.job.jobId);
    expect(titleFinished.status).toBe("partial_failed");

    const priceRes = await app.request("/api/maintenance/operations/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        operationType: "update_price",
        summary: "修改价格测试",
        params: { mode: "fixed", value: 14.5 },
        items: [
          {
            storeId: "s1",
            storeName: "鞋01",
            spu: "SPU-1",
            skc: "SKC-1A",
            productCode: "CODE-1",
            title: "New Title One",
            before: { minCostUsd: 10 },
            after: { minCostUsd: 14.5 },
            payload: {
              skuInfoList: [
                { skcName: "SKC-1A", skuCode: "SKU-1A-36", cost: 14.5, currency: "USD" },
                { skcName: "SKC-1A", skuCode: "SKU-1A-37", cost: 14.5, currency: "USD" },
              ],
            },
          },
        ],
      }),
    });
    expect(priceRes.status).toBe(202);
    const priceFinished = await waitForJobTerminal(app, ((await priceRes.json()) as { job: BulkOperationJob }).job.jobId);
    expect(priceFinished.status).toBe("completed");
    expect(updateCost).toHaveBeenCalledTimes(1);

    const checkRes = await app.request("/api/maintenance/operations/products?storeIds=s1&shelfStatus=all&q=SKC-1A");
    const checkBody = (await checkRes.json()) as { items: Array<{ title: string; minCostUsd: number; totalInventory: number; outOfStockSizes: string[] }> };
    expect(checkBody.items[0]?.title).toBe("New Title One");
    expect(checkBody.items[0]?.minCostUsd).toBe(14.5);
    expect(checkBody.items[0]?.totalInventory).toBe(20);
    expect(checkBody.items[0]?.outOfStockSizes).toEqual([]);
  });
});
