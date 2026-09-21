import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { createPlatformDraftAi } from "../src/platform-draft-ai.js";
import {
  resolvePlatformCategory,
  resolvePlatformCategoryWithAi,
  scopeCatalogForEvidence,
  scopeCatalogForStandardCategory,
} from "../src/platform-category-resolver.js";
import type { PublishingPlatformAdapter } from "../src/publishing-browser.js";
import { createPublishingService } from "../src/service.js";
import { createPublishingWorker } from "../src/worker-runtime.js";
import type { PlatformDraftAiBoundary } from "../src/platform-draft-ai.js";
import { startCollectionFixture } from "./collection-fixture.js";

const catalog = {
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
      // 非女鞋家族的末级类目：收敛候选范围后不应再出现在候选里。
      id: "12685", label: "鞋尺码测量器", leaf: true,
      path: [
        { label: "鞋子" }, { label: "鞋配" }, { label: "鞋护理&工具" },
        { id: "12685", label: "鞋尺码测量器" },
      ],
    },
  ],
};

describe("platform category resolution", () => {
  test("prefers the source category over the title and reports evidence", () => {
    const resolution = resolvePlatformCategory(catalog, {
      title: "Women's summer sandals",
      standardCategoryId: "women-shoes.loafers",
      sourceCategoryName: "乐福鞋",
      sourceCategoryPath: ["女鞋", "乐福鞋"],
    });

    expect(resolution.confidence).toBe("high");
    expect(resolution.selectedCategoryId).toBe("1881");
    expect(resolution.candidates[0]).toMatchObject({ categoryId: "1881" });
    expect(resolution.evidence).toContain("source-category:乐福鞋");
  });

  test("resolves women apparel leaves and keeps apparel apart from shoes", () => {
    const mixed = {
      parserVersion: "catalog",
      categories: [
        ...catalog.categories,
        {
          id: "2001", label: "连衣裙", leaf: true,
          path: [{ label: "服饰" }, { label: "女士服饰" }, { id: "2001", label: "连衣裙" }],
        },
        {
          id: "2002", label: "女士阔腿裤", leaf: true,
          path: [{ label: "服饰" }, { label: "女士服饰" }, { id: "2002", label: "女士阔腿裤" }],
        },
      ],
    };

    const resolution = resolvePlatformCategory(mixed, {
      title: "2024 新款法式连衣裙",
      standardCategoryId: "women-apparel.dresses",
      sourceCategoryName: "连衣裙",
      sourceCategoryPath: ["女装", "连衣裙"],
    });
    expect(resolution.selectedCategoryId).toBe("2001");
    expect(resolution.confidence).toBe("high");

    const apparelScope = scopeCatalogForStandardCategory(mixed.categories, "women-apparel.dresses");
    expect(apparelScope.map((category) => category.id)).toEqual(["2001", "2002"]);
    const shoeScope = scopeCatalogForStandardCategory(mixed.categories, "women-shoes.loafers");
    expect(shoeScope.map((category) => category.id)).toEqual(["1881", "1882", "1883"]);
  });

  test("keeps the category unselected when the catalog holds no matching leaf", () => {
    const resolution = resolvePlatformCategory(catalog, {
      title: "Alloy necklace",
      standardCategoryId: "adult-fashion-jewelry.necklace",
    });

    expect(resolution.confidence).toBe("none");
    expect(resolution.selectedCategoryId).toBeUndefined();
    expect(resolution.candidates).toEqual([]);
  });

  test("ignores unrelated leaves when only the source category identifies a women shoe", () => {
    const contaminated = {
      parserVersion: "catalog",
      categories: [
        {
          id: "1881", label: "女士乐福鞋", leaf: true,
          path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "1881", label: "女士乐福鞋" }],
        },
        {
          id: "1884", label: "男士乐福鞋", leaf: true,
          path: [{ label: "鞋子" }, { label: "男鞋" }, { id: "1884", label: "男士乐福鞋" }],
        },
        {
          id: "12685", label: "鞋尺码测量器", leaf: true,
          path: [
            { label: "鞋子" }, { label: "鞋配" }, { label: "鞋护理&工具" },
            { id: "12685", label: "鞋尺码测量器" },
          ],
        },
        {
          id: "14750", label: "儿童磁性分类及勾钩益智玩具", leaf: true,
          path: [
            { label: "玩具&游戏" }, { label: "儿童益智科教玩具" }, { label: "儿童形状和颜色识别" },
            { id: "14750", label: "儿童磁性分类及勾钩益智玩具" },
          ],
        },
        {
          id: "12031", label: "意大利风格吊饰", leaf: true,
          path: [
            { label: "珠宝和手表" }, { label: "首饰DIY" }, { label: "吊坠&坠饰" },
            { id: "12031", label: "意大利风格吊饰" },
          ],
        },
      ],
    };
    const evidence = {
      title: "亚马逊独立站春夏圆头低跟休闲女士半拖外贸大码凉鞋女鞋跨境现货",
      sourceCategoryName: "乐福鞋",
      sourceCategoryPath: ["乐福鞋"],
      sourceAttributeNames: ["尺码", "颜色", "图案", "风格"],
    };

    expect(scopeCatalogForEvidence(contaminated.categories, evidence).map((category) => category.id))
      .toEqual(["1881"]);

    const resolution = resolvePlatformCategory(contaminated, evidence);
    expect(resolution.candidates.map((candidate) => candidate.categoryId)).toEqual(["1881"]);
    expect(resolution.selectedCategoryId).toBe("1881");
    expect(resolution.confidence).toBe("medium");
  });

  test("treats a bare source attribute name as no category evidence", () => {
    const resolution = resolvePlatformCategory({
      categories: [{
        id: "12685", label: "鞋尺码测量器", leaf: true,
        path: [
          { label: "鞋子" }, { label: "鞋配" }, { label: "鞋护理&工具" },
          { id: "12685", label: "鞋尺码测量器" },
        ],
      }],
    }, {
      title: "亚马逊独立站春夏圆头低跟休闲女士半拖外贸大码凉鞋女鞋跨境现货",
      sourceAttributeNames: ["尺码"],
    });

    expect(resolution.confidence).toBe("none");
    expect(resolution.candidates).toEqual([]);
  });

  test("downgrades a truncated catalog read and records the truncation", () => {
    const resolution = resolvePlatformCategory({ ...catalog, truncated: true }, {
      title: "Women loafers",
      standardCategoryId: "women-shoes.loafers",
      sourceCategoryPath: ["女鞋", "乐福鞋"],
    });

    expect(resolution.confidence).toBe("medium");
    expect(resolution.selectedCategoryId).toBe("1881");
    expect(resolution.evidence).toContain("catalog-truncated");
  });

  test("uses the AI ranking only to break ties between rule candidates", async () => {
    const ambiguities = resolvePlatformCategory(catalog, {
      title: "Women shoes",
      standardCategoryId: "women-shoes",
    });
    expect(ambiguities.confidence).toBe("low");
    expect(ambiguities.selectedCategoryId).toBeUndefined();

    const ranked = await resolvePlatformCategoryWithAi(catalog, {
      title: "Women shoes",
      standardCategoryId: "women-shoes",
    }, {
      rankCategories: async ({ candidates }) => [
        { categoryId: candidates[1]!.categoryId, confidence: 0.9, reason: "AI 判断为平底单鞋" },
      ],
    });

    expect(ranked.selectedCategoryId).toBe(ambiguities.candidates[1]!.categoryId);
    expect(ranked.evidence).toContain("ai-ranked");
  });
});

describe("category resolution HTTP workflow", () => {
  test("identifies the SHEIN leaf category for a claimed 1688 shoe draft", async () => {
    const harness = await startService();
    const claimed = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "category-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const draft = (await claimed.json() as { items: Array<{ draftId: string; content: { categoryId: string } }> })
      .items[0]!;
    expect(draft.content.categoryId).toBe("");

    const resolved = await request(harness.baseUrl, `/v1/platform-drafts/${draft.draftId}/category-resolution`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(resolved.status).toBe(200);
    expect(await resolved.json()).toMatchObject({
      changed: true,
      resolution: {
        confidence: "high",
        selectedCategoryId: "1881",
        candidates: [expect.objectContaining({ categoryId: "1881" })],
      },
    });

    const draftAfter = await (await request(
      harness.baseUrl, `/v1/platform-drafts/${draft.draftId}`,
    )).json() as { content: {
      categoryId: string;
      categoryResolution: { selectedCategoryId: string; source: string };
    } };
    expect(draftAfter.content.categoryId).toBe("1881");
    expect(draftAfter.content.categoryResolution.selectedCategoryId).toBe("1881");
    expect(draftAfter.content.categoryResolution.source).toBe("rules");
    expect(harness.categoryReads()).toBe(1);

    const schema = await request(harness.baseUrl, `/v1/platform-drafts/${draft.draftId}/field-schema`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(schema.status).toBe(200);
    expect(await schema.json()).toMatchObject({ categoryId: "1881" });
  });

  test("reuses the cached platform category catalog across drafts", async () => {
    const harness = await startService();
    const claim = async (key: string) => {
      const claimed = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify({
          sourceProductIds: [key === "cached-claim-1" ? "1688-shoe-product" : "collected-product-2"],
          platform: "shein-us-marketplace",
        }),
      });
      return (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;
    };
    const first = await claim("cached-claim-1");
    const second = await claim("cached-claim-2");

    await request(harness.baseUrl, `/v1/platform-drafts/${first}/category-resolution`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
    });
    await request(harness.baseUrl, `/v1/platform-drafts/${second}/category-resolution`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
    });

    expect(harness.categoryReads()).toBe(1);
  });

  test("resolves the category automatically in the worker without a manual step", async () => {
    const harness = await startService();
    const claimed = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "worker-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const draftId = (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;

    const worker = createPublishingWorker({
      dataDir: harness.dataDir,
      adapters: harness.adapters,
      collectionService: harness.collectionService,
    });
    await worker.runUntilIdle();
    worker.close();

    const draft = await (await request(harness.baseUrl, `/v1/platform-drafts/${draftId}`)).json() as {
      content: { categoryId: string; categoryResolution: { confidence: string } };
    };
    expect(draft.content.categoryId).toBe("1881");
    expect(draft.content.categoryResolution.confidence).toBe("high");
  });

  test("drops a stale resolution when the merchant picks another category", async () => {
    const harness = await startService();
    const claimed = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "manual-override-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const draftId = (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;
    await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/category-resolution`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
    });

    await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "1883" }),
    });

    const draft = await (await request(harness.baseUrl, `/v1/platform-drafts/${draftId}`)).json() as {
      content: { categoryId: string; categoryResolution?: unknown };
    };
    expect(draft.content.categoryId).toBe("1883");
    expect(draft.content.categoryResolution).toBeUndefined();
  });

  test("re-runs identification for a category the system adopted itself", async () => {
    const harness = await startService();
    const claimed = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "rerun-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const draftId = (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;
    await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/category-resolution`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
    });

    const rerun = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/category-resolution`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rerun: true }),
    });
    const body = await rerun.json() as {
      changed: boolean;
      localCategoryCount: number;
      resolution: { selectedCategoryId: string };
    };

    expect(body.resolution.selectedCategoryId).toBe("1881");
    // 重跑真的重新识别了一遍：本地计数按收敛后的候选范围统计，而不是直接返回已存结果。
    expect(body.localCategoryCount).toBe(3);
  });

  test("keeps a merchant-picked category when identification is re-run", async () => {
    const harness = await startService();
    const claimed = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "rerun-manual-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const draftId = (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;
    await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "1883" }),
    });

    const rerun = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/category-resolution`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rerun: true }),
    });
    expect(await rerun.json()).toMatchObject({
      changed: false,
      resolution: { selectedCategoryId: "1883" },
    });

    const draft = await (await request(harness.baseUrl, `/v1/platform-drafts/${draftId}`)).json() as {
      content: { categoryId: string };
    };
    expect(draft.content.categoryId).toBe("1883");
  });

  test("fills missing required option fields with evidence-bound AI candidates", async () => {
    const harness = await startService({
      rankCategories: async () => [],
      chooseFieldValues: async ({ fields }) => {
        const occasion = fields.find((field) => field.id === "128")!;
        return [{
          fieldId: "128",
          optionId: occasion.options[0]!.optionId,
          confidence: 0.9,
          reason: "标题与来源参数指向休闲场景",
        }];
      },
    });
    const claimed = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "ai-fields-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const draftId = (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;

    await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/category-resolution`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
    });

    const draft = await (await request(harness.baseUrl, `/v1/platform-drafts/${draftId}`)).json() as {
      content: { dynamicFields: Record<string, { value: unknown; source: string; confidence?: string; reason?: string }> };
    };
    expect(draft.content.dynamicFields["128"]).toEqual({
      value: "casual",
      source: "ai_suggestion",
      confidence: "high",
      reason: "标题与来源参数指向休闲场景",
    });
  });
});

describe("category resolution AI boundary", () => {
  test("is unavailable without provider configuration", () => {
    expect(createPlatformDraftAi(undefined)).toBeUndefined();
  });

  test("parses the model ranking and ignores unknown categories", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        items: [
          { categoryId: "1883", confidence: 0.4, reason: "凉鞋更像" },
          { categoryId: "not-in-catalog", confidence: 0.9, reason: "非法" },
        ],
      }) } }],
    }), { status: 200 }));
    const boundary = createPlatformDraftAi({
      provider: "modelscope",
      baseUrl: "https://example.test/v1",
      apiKey: "key",
      model: "test-model",
      timeoutMs: 1_000,
      maxAttempts: 1,
    }, fetchImpl as unknown as typeof fetch)!;

    await expect(boundary.rankCategories({
      evidence: { title: "Women shoes" },
      candidates: [{ categoryId: "1883", label: "女士凉鞋", path: ["女士凉鞋"], score: 2, reason: "" }],
    })).resolves.toEqual([{ categoryId: "1883", confidence: 0.4, reason: "凉鞋更像" }]);
  });

  test("keeps only field choices that exist in the platform option list", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        items: [
          { fieldId: "128", optionId: "casual", confidence: 0.8, reason: "标题提到日常通勤" },
          { fieldId: "128", optionId: "not-an-option", confidence: 0.9 },
          { fieldId: "unknown-field", optionId: "casual", confidence: 0.9 },
        ],
      }) } }],
    }), { status: 200 }));
    const boundary = createPlatformDraftAi({
      provider: "modelscope",
      baseUrl: "https://example.test/v1",
      apiKey: "key",
      model: "test-model",
      timeoutMs: 1_000,
      maxAttempts: 1,
    }, fetchImpl as unknown as typeof fetch)!;

    await expect(boundary.chooseFieldValues({
      evidence: { title: "Women loafers" },
      fields: [{
        id: "128", label: "场合", control: "select",
        options: [{ optionId: "casual", label: "休闲" }],
      }],
    })).resolves.toEqual([
      { fieldId: "128", optionId: "casual", confidence: 0.8, reason: "标题提到日常通勤" },
    ]);
  });
});

async function startService(categoryAi?: PlatformDraftAiBoundary) {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-category-resolution-"));
  const collection = await startCollectionFixture((resource) => resources.push(resource));
  let categoryReads = 0;
  const adapter = (platform: PublishingPlatformAdapter["platform"]): PublishingPlatformAdapter => ({
    platform,
    connect: vi.fn(async () => "connected" as const),
    readRules: vi.fn(async ({ categoryId }) => ({
      parserVersion: `${platform}-fixture`,
      categories: [{ id: categoryId, label: categoryId }],
      fields: [
        { id: "brand", required: true, options: ["no-brand"] },
        {
          id: "128", label: "场合", labelEn: "Occasion", control: "select" as const,
          required: true, options: ["casual", "party"],
          optionLabels: { casual: "休闲 / Casual", party: "派对 / Party" },
        },
      ],
    })),
    readCategoryCatalog: vi.fn(async () => {
      categoryReads += 1;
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
  const service = createPublishingService({
    dataDir,
    token: "publishing-secret",
    adapters,
    collectionService: { baseUrl: collection.baseUrl, token: "collection-secret" },
    ...(categoryAi ? { categoryAi } : {}),
  });
  const baseUrl = await listen(service.server);
  resources.push({ close: async () => {
    await close(service.server); service.close();
    await rm(dataDir, { recursive: true, force: true });
  } });
  await request(baseUrl, "/v1/target-stores", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "category-store" },
    body: JSON.stringify({ name: "女鞋店", platform: "shein-us-marketplace", platformStoreId: "GS-CATEGORY" }),
  });
  const stores = await (await request(baseUrl, "/v1/target-stores")).json() as { items: Array<{ storeId: string }> };
  const storeId = stores.items[0]!.storeId;
  await request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
  const collectionService = { baseUrl: collection.baseUrl, token: "collection-secret" };
  return {
    baseUrl,
    dataDir,
    collectionService,
    adapters,
    categoryReads: () => categoryReads,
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
