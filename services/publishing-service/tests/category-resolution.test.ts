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

  test("ranks home slippers ahead of work shoes, boots, and shoe accessories for fluffy slipper listings", async () => {
    const slipperCatalog = {
      parserVersion: "shein-category-catalog-test",
      categories: [
        {
          id: "5454", label: "女士运动凉鞋/拖鞋", leaf: true,
          path: [{ label: "运动&户外" }, { label: "运动户外鞋" }, { label: "女士运动户外鞋" }, { id: "5454", label: "女士运动凉鞋/拖鞋" }],
        },
        {
          id: "7107", label: "女士户外运动凉鞋和拖鞋", leaf: true,
          path: [{ label: "鞋子" }, { label: "女士鞋子" }, { label: "女士户外运动鞋靴" }, { id: "7107", label: "女士户外运动凉鞋和拖鞋" }],
        },
        {
          id: "6207", label: "女士工作与功能鞋", leaf: true,
          path: [{ label: "鞋子" }, { label: "女士鞋子" }, { label: "女士工作安全鞋" }, { id: "6207", label: "女士工作与功能鞋" }],
        },
        {
          id: "12305", label: "女士鞋饰配饰", leaf: true,
          path: [{ label: "服饰装饰品" }, { label: "女士配饰" }, { id: "12305", label: "女士鞋饰配饰" }],
        },
        {
          id: "12671", label: "女士硬壳登山靴", leaf: true,
          path: [{ label: "鞋子" }, { label: "女士鞋子" }, { label: "女士户外运动鞋靴" }, { id: "12671", label: "女士硬壳登山靴" }],
        },
        {
          id: "2855", label: "女士平底凉鞋", leaf: true,
          path: [{ label: "鞋子" }, { label: "女士鞋子" }, { label: "女士凉鞋" }, { id: "2855", label: "女士平底凉鞋" }],
        },
        {
          id: "6172", label: "女士加肥宽楦拖鞋", leaf: true,
          path: [{ label: "鞋子" }, { label: "加肥宽楦" }, { label: "女士加肥宽楦鞋" }, { id: "6172", label: "女士加肥宽楦拖鞋" }],
        },
        {
          id: "1927", label: "女士家居拖鞋", leaf: true,
          path: [{ label: "鞋子" }, { label: "女士鞋子" }, { label: "女士拖鞋" }, { id: "1927", label: "女士家居拖鞋" }],
        },
      ],
    };
    const evidence = {
      title: "居家鞋毛毛拖鞋大码柔软舒适外穿凉拖夏季沙滩凉鞋防滑2026新款",
      standardCategoryId: "women-shoes",
      sourceAttributeNames: ["功能", "鞋底材质", "拖鞋种类"],
      sourceAttributeValues: ["拖鞋种类=套趾拖鞋", "功能=防滑"],
    };

    const scopedIds = scopeCatalogForStandardCategory(slipperCatalog.categories, "women-shoes")
      .map((category) => category.id);
    expect(scopedIds).not.toContain("6172");
    expect(scopedIds).not.toContain("12305");

    const resolution = resolvePlatformCategory(slipperCatalog, evidence);
    expect(resolution.candidates.map((candidate) => candidate.categoryId)).not.toContain("12305");
    expect(resolution.candidates.map((candidate) => candidate.categoryId)).not.toContain("6172");
    expect(resolution.selectedCategoryId).toBe("1927");
    expect(resolution.confidence).toBe("high");
    expect(resolution.candidates[0]?.categoryId).toBe("1927");

    const sportsResolution = resolvePlatformCategory(slipperCatalog, {
      title: "夏季女式户外运动涉水凉鞋防滑登山凉拖",
      standardCategoryId: "women-shoes",
    });
    expect(["5454", "7107"]).toContain(sportsResolution.candidates[0]?.categoryId);

    const aiRanked = await resolvePlatformCategoryWithAi(slipperCatalog, evidence, {
      rankCategories: async ({ candidates }) => {
        expect(candidates.some((candidate) => candidate.categoryId === "1927")).toBe(true);
        return [{ categoryId: "1927", confidence: 0.92, reason: "商品为居家毛毛拖鞋，匹配女士家居拖鞋" }];
      },
    });
    expect(aiRanked.selectedCategoryId).toBe("1927");
    expect(aiRanked.confidence).toBe("high");
  });

  test("does not boost home slippers for non-footwear loungewear titles", () => {
    const mixedCatalog = {
      categories: [
        {
          id: "1927", label: "女士家居拖鞋", leaf: true,
          path: [{ label: "鞋子" }, { label: "女士鞋子" }, { label: "女士拖鞋" }, { id: "1927", label: "女士家居拖鞋" }],
        },
        {
          id: "4421", label: "女士家居服套装", leaf: true,
          path: [{ label: "女士服装" }, { label: "女士家居服" }, { id: "4421", label: "女士家居服套装" }],
        },
      ],
    };
    const resolution = resolvePlatformCategory(mixedCatalog, {
      title: "保暖居家服套装女",
    });
    expect(resolution.candidates.map((candidate) => candidate.categoryId)).not.toContain("1927");
    expect(resolution.selectedCategoryId).not.toBe("1927");
  });

  test("invokes AI with the full scoped family pool even when rules reach high confidence", async () => {
    const expandedCatalog = {
      categories: [
        {
          id: "1883", label: "女士凉鞋", leaf: true,
          path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "1883", label: "女士凉鞋" }],
        },
        {
          id: "1928", label: "女士穆勒鞋", leaf: true,
          path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "1928", label: "女士穆勒鞋" }],
        },
      ],
    };
    const evidence = {
      title: "2026新款夏季外穿沙滩凉鞋女鞋",
      standardCategoryId: "women-shoes.sandals",
      imagePaths: ["/tmp/mule-main.jpg"],
    };
    // 纯规则会被标题与上游标准类目误导成 high 置信度的凉鞋，且穆勒鞋未进规则候选。
    const ruleOnly = resolvePlatformCategory(expandedCatalog, evidence);
    expect(ruleOnly.confidence).toBe("high");
    expect(ruleOnly.selectedCategoryId).toBe("1883");
    expect(ruleOnly.candidates.map((candidate) => candidate.categoryId)).not.toContain("1928");

    const aiResult = await resolvePlatformCategoryWithAi(expandedCatalog, evidence, {
      rankCategories: async ({ candidates }) => {
        expect(candidates.map((candidate) => candidate.categoryId)).toContain("1928");
        return [
          { categoryId: "1928", confidence: 0.91, reason: "实拍图为包头露跟穆勒鞋" },
          { categoryId: "1883", confidence: 0.25, reason: "标题虽写凉鞋但与实拍不符" },
        ];
      },
    });
    expect(aiResult.selectedCategoryId).toBe("1928");
    expect(aiResult.confidence).toBe("high");
    expect(aiResult.evidence).toContain("ai-ranked");
    expect(aiResult.evidence).toContain("vision-images:1");
  });

  test("downgrades close AI scores to medium and records ai-failed on provider errors", async () => {
    const close = await resolvePlatformCategoryWithAi(catalog, {
      title: "Women shoes",
      standardCategoryId: "women-shoes",
    }, {
      rankCategories: async () => [
        { categoryId: "1881", confidence: 0.86, reason: "像乐福鞋" },
        { categoryId: "1882", confidence: 0.78, reason: "也像平底单鞋" },
      ],
    });
    expect(close.selectedCategoryId).toBe("1881");
    expect(close.confidence).toBe("medium");

    const failed = await resolvePlatformCategoryWithAi(catalog, {
      title: "Women loafers",
      standardCategoryId: "women-shoes.loafers",
      sourceCategoryPath: ["女鞋", "乐福鞋"],
    }, {
      rankCategories: async () => { throw new Error("provider timeout"); },
    });
    expect(failed.selectedCategoryId).toBe("1881");
    expect(failed.evidence).toContain("ai-failed");
  });
});

describe("category resolution HTTP workflow", () => {
  test("local-only identification never reads the platform when the catalog is missing", async () => {
    const harness = await startService({
      rankCategories: async () => [],
      chooseFieldValues: async () => [],
    });
    const claimed = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "local-only-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const draftId = (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;

    const local = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/category-resolution`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ localOnly: true, rerun: true }),
    });
    expect(local.status).toBe(409);
    expect(await local.json()).toMatchObject({ code: "category_catalog_not_cached" });
    expect(harness.categoryReads()).toBe(0);

    const refreshed = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/category-resolution`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshCatalog: true, rerun: true }),
    });
    expect(refreshed.status).toBe(200);
    expect(harness.categoryReads()).toBe(1);

    const rerun = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/category-resolution`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ localOnly: true, rerun: true }),
    });
    expect(rerun.status).toBe(200);
    expect(harness.categoryReads()).toBe(1);
    expect(harness.ruleReads()).toBe(1);
  });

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
    const synced = await request(harness.baseUrl, "/v1/category-catalogs/shein-us-marketplace/sync", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
    });
    expect(synced.status).toBe(200);
    const claimed = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "worker-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const draftId = (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;

    const worker = await createPublishingWorker({
      dataDir: harness.dataDir,
      adapters: harness.adapters,
      collectionService: harness.collectionService,
      now: () => new Date(Date.now() + 8 * 24 * 60 * 60 * 1000),
    });
    await worker.runUntilIdle();
    await worker.close();

    const draft = await (await request(harness.baseUrl, `/v1/platform-drafts/${draftId}`)).json() as {
      content: { categoryId: string; categoryResolution: { confidence: string } };
    };
    expect(draft.content.categoryId).toBe("1881");
    expect(draft.content.categoryResolution.confidence).toBe("high");
    expect(harness.categoryReads()).toBe(1);
  });

  test("does not open the platform for background identification without a local catalog", async () => {
    const harness = await startService();
    const claimed = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "worker-no-catalog" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const draftId = (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;

    const worker = await createPublishingWorker({
      dataDir: harness.dataDir,
      adapters: harness.adapters,
      collectionService: harness.collectionService,
    });
    await worker.runUntilIdle();
    await worker.close();

    const draft = await (await request(harness.baseUrl, `/v1/platform-drafts/${draftId}`)).json() as {
      content: { categoryId: string };
    };
    expect(draft.content.categoryId).toBe("");
    expect(harness.categoryReads()).toBe(0);
    expect(harness.ruleReads()).toBe(0);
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

    const forced = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/category-resolution`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rerun: true, force: true }),
    });
    expect(await forced.json()).toMatchObject({
      changed: true,
      localCategoryCount: 3,
      resolution: { selectedCategoryId: "1881" },
    });
  });

  test("fills missing required and ordinary shoe option fields with evidence-bound AI candidates", async () => {
    const chooseFieldValues = vi.fn<PlatformDraftAiBoundary["chooseFieldValues"]>(async ({ fields }) =>
      fields.map((field) => ({
        fieldId: field.id,
        optionId: field.options[0]!.optionId,
        confidence: 0.9,
        reason: "标题与来源参数指向休闲场景",
      })),
    );
    const harness = await startService({ rankCategories: async () => [], chooseFieldValues });
    const claimed = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "ai-fields-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const draftId = (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;

    const saved = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/revisions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ dynamicFields: { "101": { value: "formal", source: "manual" } } }),
    });
    expect(saved.ok).toBe(true);
    const identify = () => request(harness.baseUrl, `/v1/platform-drafts/${draftId}/category-resolution`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    const results = await Promise.all([identify(), identify()]);
    for (const response of results) {
      expect(await response.json()).toMatchObject({ resolution: { selectedCategoryId: "1881" } });
    }
    expect(chooseFieldValues).toHaveBeenCalledTimes(1);

    const draft = await (await request(harness.baseUrl, `/v1/platform-drafts/${draftId}`)).json() as {
      content: { dynamicFields: Record<string, { value: unknown; source: string; confidence?: string; reason?: string }> };
    };
    expect(draft.content.dynamicFields["101"]).toMatchObject({ value: "formal", source: "manual" });
    expect(draft.content.dynamicFields["25"]).toMatchObject({ value: "zip", source: "auto_confirmed" });
    expect(draft.content.dynamicFields["1002357"]).toBeUndefined();
    expect(draft.content.dynamicFields["128"]).toEqual({
      value: "casual",
      source: "auto_confirmed",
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

  test("sends multimodal image_url parts, strips think blocks, and uses apparel persona for women apparel", async () => {
    let capturedBody: { messages?: Array<{ content?: unknown }> } | undefined;
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body)) as { messages?: Array<{ content?: unknown }> };
      return new Response(JSON.stringify({
        choices: [{ message: { content: "<think>分析实拍图：{not json}</think>\n{\"items\":[{\"categoryId\":\"2001\",\"confidence\":0.93,\"reason\":\"实拍为法式连衣裙\"}]}" } }],
      }), { status: 200 });
    });
    const boundary = createPlatformDraftAi({
      provider: "modelscope",
      baseUrl: "https://example.test/v1",
      apiKey: "key",
      model: "Qwen/Qwen3-VL-8B-Instruct",
      timeoutMs: 1_000,
      maxAttempts: 1,
    }, fetchImpl as unknown as typeof fetch, {
      encodeImage: async (path) => `data:image/jpeg;base64,encoded:${path}`,
    })!;

    const ranked = await boundary.rankCategories({
      evidence: {
        title: "法式碎花长裙",
        standardCategoryId: "women-apparel.dresses",
        imagePaths: ["/tmp/dress-1.jpg", "/tmp/dress-2.jpg"],
        visualBrief: { productPositioning: "floral midi sundress" },
      },
      candidates: [{ categoryId: "2001", label: "连衣裙", path: ["女士服装", "连衣裙"], score: 6, reason: "" }],
    });

    expect(ranked).toEqual([{ categoryId: "2001", confidence: 0.93, reason: "实拍为法式连衣裙" }]);
    const content = capturedBody?.messages?.[0]?.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    expect(Array.isArray(content)).toBe(true);
    expect(content[0]?.type).toBe("text");
    expect(content[0]?.text).toContain("SHEIN US 女装类目审核专家");
    expect(content[0]?.text).toContain("floral midi sundress");
    expect(content[1]?.image_url?.url).toBe("data:image/jpeg;base64,encoded:/tmp/dress-1.jpg");
    expect(content[2]?.image_url?.url).toBe("data:image/jpeg;base64,encoded:/tmp/dress-2.jpg");
  });
});

async function startService(categoryAi?: PlatformDraftAiBoundary) {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-category-resolution-"));
  const collection = await startCollectionFixture((resource) => resources.push(resource));
  let categoryReads = 0;
  let ruleReads = 0;
  const adapter = (platform: PublishingPlatformAdapter["platform"]): PublishingPlatformAdapter => ({
    platform,
    connect: vi.fn(async () => "connected" as const),
    readRules: vi.fn(async ({ categoryId }) => {
      ruleReads += 1;
      return {
        parserVersion: `${platform}-fixture`,
        categories: [{ id: categoryId, label: categoryId }],
        fields: [
          { id: "101", label: "风格", required: false, requirement: "optional" as const, options: ["casual", "formal"] },
          { id: "25", label: "闭合方式", required: false, requirement: "optional" as const, options: ["zip"] },
          { id: "1002357", label: "帮面缝制国", required: false, requirement: "optional" as const, options: ["cn"] },
          { id: "brand", required: true, options: ["no-brand"] },
          {
            id: "128", label: "场合", labelEn: "Occasion", control: "select" as const,
            required: true, options: ["casual", "party"],
            optionLabels: { casual: "休闲 / Casual", party: "派对 / Party" },
          },
        ],
      };
    }),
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
  const service = await createPublishingService({
    dataDir,
    token: "publishing-secret",
    adapters,
    collectionService: { baseUrl: collection.baseUrl, token: "collection-secret" },
    ...(categoryAi ? { categoryAi } : {}),
  });
  const baseUrl = await listen(service.server);
  resources.push({ close: async () => {
    await close(service.server); await service.close();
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
