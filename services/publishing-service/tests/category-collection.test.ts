import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type { PlatformCategoryCatalog, PublishingPlatformAdapter } from "../src/publishing-browser.js";
import { createPublishingService } from "../src/service.js";
import { createPublishingWorker } from "../src/worker-runtime.js";
import { startCollectionFixture } from "./collection-fixture.js";

const catalog: PlatformCategoryCatalog = {
  parserVersion: "shein-category-catalog-test",
  categories: [
    {
      id: "1881", label: "女士乐福鞋", leaf: true,
      path: [{ label: "鞋子" }, { id: "1745", label: "女士鞋子" }, { id: "1881", label: "女士乐福鞋" }],
    },
    {
      id: "1882", label: "女士平底单鞋", leaf: true,
      path: [{ label: "鞋子" }, { id: "1745", label: "女士鞋子" }, { id: "1882", label: "女士平底单鞋" }],
    },
    {
      id: "8736", label: "女士过膝靴", leaf: true,
      path: [{ label: "鞋子" }, { id: "1745", label: "女士鞋子" }, { id: "2851", label: "女士时尚靴子" },
        { id: "8736", label: "女士过膝靴" }],
    },
    {
      id: "2001", label: "连衣裙", leaf: true,
      path: [{ label: "服饰" }, { id: "3376", label: "女士服装" }, { id: "2001", label: "连衣裙" }],
    },
    {
      id: "1745", label: "女士鞋子", leaf: false,
      path: [{ label: "鞋子" }, { id: "1745", label: "女士鞋子" }],
    },
  ],
};

describe("SHEIN category field collection", () => {
  test("queues only the requested subtree and keeps every collected scheme in the local library", async () => {
    const harness = await startService();

    const queued = await request(harness.baseUrl, "/v1/category-collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId: harness.storeId, category: "女士鞋子" }),
    });
    expect(queued.status).toBe(201);
    expect(await queued.json()).toMatchObject({ leafCount: 3, queuedCount: 3, collectedCount: 0 });

    await runWorker(harness);

    expect(harness.ruleReads()).toBe(3);
    // 采集走模板接口，并把本地类目树里的名称一并带过去。
    expect(harness.ruleInputs().every((input) => input.scope === "catalog")).toBe(true);
    expect(harness.ruleInputs().map((input) => input.categoryLabel)).toContain("女士乐福鞋");
    const summary = await (await request(
      harness.baseUrl, "/v1/category-catalogs/shein-us-marketplace",
    )).json() as { collection: Record<string, number> };
    expect(summary.collection).toMatchObject({
      leafCount: 4, collectedCount: 3, pendingCount: 0, failedCount: 0,
    });
  });

  test("collects every terminal category when no category is given", async () => {
    const harness = await startService();

    const queued = await request(harness.baseUrl, "/v1/category-collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId: harness.storeId }),
    });
    expect(await queued.json()).toMatchObject({ leafCount: 4, queuedCount: 4 });

    await runWorker(harness);

    expect(harness.ruleReads()).toBe(4);
  });

  test("rejects a category name that is not in the local tree", async () => {
    const harness = await startService();

    const response = await request(harness.baseUrl, "/v1/category-collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId: harness.storeId, category: "男装裤子" }),
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "category_not_found" });
    expect(harness.ruleReads()).toBe(0);
  });

  test("scopes collection by publication scope name instead of platform category name", async () => {
    const harness = await startService();
    const start = (category: string) => request(harness.baseUrl, "/v1/category-collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId: harness.storeId, category }),
    });

    // 本地类目树里只有「女士鞋子」，用户按发布范围写的「女鞋」仍要覆盖同一批末级类目。
    const shoes = await start("女鞋");
    expect(shoes.status).toBe(201);
    expect(await shoes.json()).toMatchObject({ leafCount: 3, queuedCount: 3, collectedCount: 0 });

    const apparel = await start("女装");
    expect(apparel.status).toBe(201);
    expect(await apparel.json()).toMatchObject({ leafCount: 1, queuedCount: 1, collectedCount: 0 });

    // 既不是平台类目名、也不是范围名的输入仍然报错，避免一次拼写差异就把采集范围放大到整个家族。
    const loose = await start("女士单鞋");
    expect(loose.status).toBe(404);
    expect(await loose.json()).toMatchObject({ code: "category_not_found" });
  });

  test("cancels queued work without touching what is already stored", async () => {
    const harness = await startService();
    await request(harness.baseUrl, "/v1/category-collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId: harness.storeId }),
    });

    const cancelled = await request(harness.baseUrl, "/v1/category-collections/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(await cancelled.json()).toMatchObject({ cancelled: 4 });

    await runWorker(harness);

    expect(harness.ruleReads()).toBe(0);
  });

  test("skips categories that already have a local scheme", async () => {
    const harness = await startService();
    await request(harness.baseUrl, "/v1/category-collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId: harness.storeId, category: "1881" }),
    });
    await runWorker(harness);

    const again = await request(harness.baseUrl, "/v1/category-collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId: harness.storeId, category: "女士鞋子" }),
    });
    expect(await again.json()).toMatchObject({ leafCount: 3, queuedCount: 2, collectedCount: 1 });
  });

  test("re-collects already cached categories only when refresh is requested", async () => {
    const harness = await startService();
    const start = (refresh: boolean) => request(harness.baseUrl, "/v1/category-collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId: harness.storeId, category: "1881", refresh }),
    });
    await start(false);
    await runWorker(harness);
    expect(harness.ruleReads()).toBe(1);

    await start(false);
    await runWorker(harness);
    expect(harness.ruleReads()).toBe(1);

    await start(true);
    await runWorker(harness);
    expect(harness.ruleReads()).toBe(2);
  });

  test("retries a category after an unexpected failure instead of dropping it", async () => {
    const harness = await startService({
      readRules: async () => { throw new Error("socket hang up"); },
    });
    await request(harness.baseUrl, "/v1/category-collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId: harness.storeId, category: "1881" }),
    });

    await runWorker(harness);

    const summary = await (await request(
      harness.baseUrl, "/v1/category-catalogs/shein-us-marketplace",
    )).json() as { collection: Record<string, number> };
    expect(summary.collection.failedCount).toBe(0);
    expect(summary.collection.pendingCount).toBe(1);
  });

  test("re-submitting a category re-queues one that already failed", async () => {
    const harness = await startService({
      readRules: async () => { throw new Error("socket hang up"); },
    });
    const start = () => request(harness.baseUrl, "/v1/category-collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId: harness.storeId, category: "1881" }),
    });
    await start();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await runWorker(harness, { advanceMs: 10 * 60_000 });
    }

    const failed = await (await request(
      harness.baseUrl, "/v1/category-catalogs/shein-us-marketplace",
    )).json() as { collection: Record<string, number> };
    expect(failed.collection).toMatchObject({ pendingCount: 0, failedCount: 1 });

    await start();

    // 重新排队后必须能再次被调度：只把状态改回 queued 会丢掉 nextAttemptAt。
    await runWorker(harness);
    const requeued = await (await request(
      harness.baseUrl, "/v1/category-catalogs/shein-us-marketplace",
    )).json() as { collection: Record<string, number> };
    expect(requeued.collection.pendingCount).toBe(1);
  });
});

async function runWorker(
  harness: Awaited<ReturnType<typeof startService>>,
  options: { advanceMs?: number } = {},
): Promise<void> {
  harness.advance(options.advanceMs ?? 0);
  const worker = await createPublishingWorker({
    dataDir: harness.dataDir,
    adapters: harness.adapters,
    collectionService: harness.collectionService,
    now: () => harness.now(),
  });
  await worker.runUntilIdle();
  await worker.close();
}

async function startService(options: {
  readRules?: (input: { categoryId: string }) => Promise<never>;
} = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-category-collection-"));
  const collection = await startCollectionFixture((resource) => resources.push(resource));
  let ruleReads = 0;
  const ruleInputs: Array<Record<string, unknown>> = [];
  const adapter = (platform: PublishingPlatformAdapter["platform"]): PublishingPlatformAdapter => ({
    platform,
    connect: vi.fn(async () => "connected" as const),
    readRules: vi.fn(async (input) => {
      ruleReads += 1;
      ruleInputs.push(input as unknown as Record<string, unknown>);
      const { categoryId } = input;
      if (options.readRules) return await options.readRules({ categoryId });
      return {
        parserVersion: `${platform}-fixture`,
        categories: [{ id: categoryId, label: categoryId }],
        fields: [{ id: "brand", required: true, options: ["no-brand"] }],
      };
    }),
    readCategoryCatalog: vi.fn(async () => catalog),
    fillAndVerify: vi.fn(async () => ({ verified: true })),
    submit: vi.fn(async () => ({ state: "platform_processing" as const })),
    syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
  });
  const adapters = {
    "aliexpress-global": adapter("aliexpress-global"),
    "shein-us-marketplace": adapter("shein-us-marketplace"),
  };
  const service = await createPublishingService({
    dataDir,
    token: "publishing-secret",
    adapters,
    collectionService: { baseUrl: collection.baseUrl, token: "collection-secret" },
  });
  const baseUrl = await listen(service.server);
  resources.push({ close: async () => {
    await close(service.server); await service.close();
    await rm(dataDir, { recursive: true, force: true });
  } });
  await request(baseUrl, "/v1/target-stores", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "category-collection-store" },
    body: JSON.stringify({ name: "女鞋店", platform: "shein-us-marketplace", platformStoreId: "GS-LOCAL" }),
  });
  const stores = await (await request(baseUrl, "/v1/target-stores")).json() as { items: Array<{ storeId: string }> };
  const storeId = stores.items[0]!.storeId;
  await request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
  const collectionService = { baseUrl: collection.baseUrl, token: "collection-secret" };
  // 作业按发布服务的真实时间入队，这里让 worker 的时钟略快一点，保证新作业立刻可调度。
  let clock = Date.now() + 60_000;
  return {
    baseUrl,
    dataDir,
    storeId,
    adapters,
    collectionService,
    now: () => new Date(clock),
    advance: (milliseconds: number) => { clock += milliseconds; },
    ruleReads: () => ruleReads,
    ruleInputs: () => ruleInputs,
  };
}

const resources: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => Promise.all(resources.splice(0).map((item) => item.close())));

function request(baseUrl: string, path: string, init: RequestInit = {}) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer publishing-secret", ...init.headers },
  });
}
