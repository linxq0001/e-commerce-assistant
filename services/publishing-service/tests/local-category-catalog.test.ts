import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type { PlatformCategoryCatalog, PublishingPlatformAdapter } from "../src/publishing-browser.js";
import { createPublishingService } from "../src/service.js";
import { startCollectionFixture } from "./collection-fixture.js";

const womenShoesCatalog: PlatformCategoryCatalog = {
  parserVersion: "shein-category-catalog-test",
  categories: [
    {
      id: "1881", label: "女士乐福鞋", leaf: true,
      path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "1881", label: "女士乐福鞋" }],
    },
    {
      id: "1882", label: "女士平底单鞋", leaf: true,
      path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "1882", label: "女士平底单鞋" }],
    },
    {
      id: "1883", label: "女士凉鞋", leaf: true,
      path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "1883", label: "女士凉鞋" }],
    },
    {
      id: "2001", label: "连衣裙", leaf: true,
      path: [{ label: "服饰" }, { label: "女士服饰" }, { id: "2001", label: "连衣裙" }],
    },
    {
      id: "3001", label: "Home Storage", leaf: true,
      path: [{ label: "Home & Living" }, { label: "Storage" }],
    },
  ],
};

describe("local platform category catalog", () => {
  test("caches the women shoes catalog once and matches later drafts locally", async () => {
    const harness = await startService();

    const sync = await request(harness.baseUrl, "/v1/category-catalogs/shein-us-marketplace/sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(sync.status).toBe(200);
    expect(await sync.json()).toMatchObject({
      platform: "shein-us-marketplace",
      categoryCount: 5,
      supportedLeafCount: 4,
    });
    expect(harness.catalogReads()).toBe(1);

    const draftId = await claimShoeDraft(harness.baseUrl);
    await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/category-resolution`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
    });

    const draft = await (await request(harness.baseUrl, `/v1/platform-drafts/${draftId}`)).json() as {
      content: { categoryId: string };
    };
    expect(draft.content.categoryId).toBe("1881");
    // 本地已有类目目录，匹配不再打开平台页面。
    expect(harness.catalogReads()).toBe(1);
  });

  test("merges partial reads and keeps a node non-leaf once children were seen", async () => {
    const harness = await startService({
      catalogs: [
        { parserVersion: "p1", categories: [{ id: "1881", label: "女士乐福鞋", leaf: true }] },
        {
          parserVersion: "p2",
          categories: [
            {
              id: "1881", label: "女士乐福鞋", leaf: false,
              path: [{ label: "鞋子" }, { label: "女士鞋子" }, { label: "女士乐福鞋" }],
            },
            { id: "1884", label: "女士尖头单鞋", leaf: true, path: [{ label: "女士尖头单鞋" }] },
            { id: "2001", label: "连衣裙", leaf: true, path: [{ label: "女士服饰" }, { label: "连衣裙" }] },
          ],
        },
      ],
    });
    await request(harness.baseUrl, "/v1/category-catalogs/shein-us-marketplace/sync", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
    });
    await request(harness.baseUrl, "/v1/category-catalogs/shein-us-marketplace/sync", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
    });

    const status = await (await request(
      harness.baseUrl, "/v1/category-catalogs/shein-us-marketplace",
    )).json() as { categoryCount: number; supportedLeafCount: number };
    expect(status.categoryCount).toBe(3);
    expect(status.supportedLeafCount).toBe(2);
  });

  test("retries an incomplete read inside one sync so a single call gets the full catalog", async () => {
    const harness = await startService({
      catalogs: [
        {
          parserVersion: "p1", truncated: true,
          categories: [{ id: "1881", label: "女士乐福鞋", leaf: true }],
        },
        {
          parserVersion: "p2",
          categories: [
            { id: "1881", label: "女士乐福鞋", leaf: false, path: [{ label: "女士乐福鞋" }] },
            { id: "1884", label: "女士尖头单鞋", leaf: true, path: [{ label: "女士尖头单鞋" }] },
          ],
        },
      ],
    });

    const sync = await request(harness.baseUrl, "/v1/category-catalogs/shein-us-marketplace/sync", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
    });
    expect(await sync.json()).toMatchObject({ categoryCount: 2, supportedLeafCount: 1 });
    expect(harness.catalogReads()).toBe(2);
  });

  test("does not open a platform page when a local-only schema is absent", async () => {
    const harness = await startService();
    await request(harness.baseUrl, "/v1/category-catalogs/shein-us-marketplace/sync", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
    });
    const draftId = await claimShoeDraft(harness.baseUrl);
    const schema = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/field-schema`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "1882", localOnly: true }),
    });
    expect(schema.status).toBe(409);
    expect(await schema.json()).toMatchObject({ code: "platform_rules_not_cached" });
    expect(harness.ruleReads()).toBe(0);
  });

});

async function claimShoeDraft(baseUrl: string): Promise<string> {
  const claimed = await request(baseUrl, "/v1/platform-drafts/claims", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": `shoe-${Math.random()}` },
    body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
  });
  return (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;
}

async function startService(options: {
  catalogs?: PlatformCategoryCatalog[];
  readRules?: PublishingPlatformAdapter["readRules"];
} = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-local-catalog-"));
  const collection = await startCollectionFixture((resource) => resources.push(resource));
  let catalogReads = 0;
  let ruleReads = 0;
  const adapter = (platform: PublishingPlatformAdapter["platform"]): PublishingPlatformAdapter => ({
    platform,
    connect: vi.fn(async () => "connected" as const),
    readRules: vi.fn(async ({ categoryId }) => {
      ruleReads += 1;
      if (options.readRules) return await options.readRules({
        storeId: "store-test",
        platformStoreId: "GS-LOCAL",
        categoryId,
        profileDirectory: "/unused",
        maxPages: 2,
      });
      return {
        parserVersion: `${platform}-fixture`,
        categories: [{ id: categoryId, label: categoryId }],
        fields: [{ id: "brand", required: true, options: ["no-brand"] }],
      };
    }),
    readCategoryCatalog: vi.fn(async () => {
      const catalogs = options.catalogs ?? [womenShoesCatalog];
      const catalog = catalogs[Math.min(catalogReads, catalogs.length - 1)]!;
      catalogReads += 1;
      return catalog;
    }),
    fillAndVerify: vi.fn(async () => ({ verified: true })),
    submit: vi.fn(async () => ({ state: "platform_processing" as const })),
    syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
  });
  const adapters = {
    "aliexpress-global": adapter("aliexpress-global"),
    "shein-us-marketplace": adapter("shein-us-marketplace"),
  };
  const collectionService = { baseUrl: collection.baseUrl, token: "collection-secret" };
  const service = await createPublishingService({
    dataDir,
    token: "publishing-secret",
    adapters,
    collectionService,
  });
  const baseUrl = await listen(service.server);
  resources.push({ close: async () => {
    await close(service.server); await service.close();
    await rm(dataDir, { recursive: true, force: true });
  } });
  await request(baseUrl, "/v1/target-stores", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "local-catalog-store" },
    body: JSON.stringify({ name: "女鞋店", platform: "shein-us-marketplace", platformStoreId: "GS-LOCAL" }),
  });
  const stores = await (await request(baseUrl, "/v1/target-stores")).json() as { items: Array<{ storeId: string }> };
  await request(baseUrl, `/v1/target-stores/${stores.items[0]!.storeId}/connect`, { method: "POST" });
  return {
    baseUrl,
    dataDir,
    adapters,
    collectionService,
    catalogReads: () => catalogReads,
    ruleReads: () => ruleReads,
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
