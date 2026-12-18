import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { afterEach, describe, expect, test, vi } from "vitest";
import { processAutoSelectionRuns } from "../src/auto-selection-runner.js";
import {
  createAutoSelectionRun,
  createTrendingProductsAutoSelectionRun,
  getAutoSelectionRun,
  listAutoSelectionCandidates,
  resumeAutoSelectionRun,
} from "../src/auto-selection-store.js";
import {
  CollectionDiscoveryAuthError,
  CollectionProfileBusyError,
  type CollectionServiceClient,
} from "../src/collection-service-client.js";
import { selectionServiceDefinition } from "../src/definition.js";
import { migrateProductSelections } from "../src/product-selection.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("auto selection runner", () => {
  test("advances discovery -> sourcing -> completed, pauses on auth wall, and resumes cleanly", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-runner-"));
    const now = new Date("2026-12-16T10:00:00.000Z");
    const database = await openAsyncServiceDatabase(
      selectionServiceDefinition,
      { dataDir },
      (db) => migrateProductSelections(db, now),
    );
    resources.push({
      close: async () => {
        await database.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const searchSheinCompetitors = vi.fn(async () => [
      {
        productId: "shein-1",
        canonicalUrl: "https://us.shein.com/Mesh-Ballet-Flats-p-10001.html",
        title: "Women Mesh Ballet Flats",
        priceUsd: 26,
        reviewCount: 8,
        mainImageUrl: "https://img.ltwebstatic.com/10001.jpg",
        imageDhash: "1122334455667788",
        isNewArrival: true,
      },
      {
        productId: "shein-2",
        canonicalUrl: "https://us.shein.com/Hot-Boots-p-10002.html",
        title: "Popular Boots",
        priceUsd: 35,
        reviewCount: 300, // Stage-1 filtered out
        mainImageUrl: "https://img.ltwebstatic.com/10002.jpg",
        imageDhash: "99aabbccddeeff00",
        isNewArrival: false,
      },
    ]);

    let fail1688Auth = true;
    const search1688ByImage = vi.fn(async () => {
      if (fail1688Auth) {
        throw new CollectionDiscoveryAuthError("1688", "https://login.1688.com/", "1688 slider required");
      }
      return [
        {
          productId: "900123456",
          canonicalUrl: "https://detail.1688.com/offer/900123456.html",
          title: "网纱玛丽珍芭蕾单鞋",
          mainImageUrl: "https://cbu01.alicdn.com/900123456.jpg",
          supplierPriceCny: 26,
          shippingCostCny: null,
          weightKg: null,
          moq: 1,
          salesHint: "已售150双",
          availableSizes: ["36", "37", "38", "39", "40"],
          coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
        },
      ];
    });

    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(async () => ({ batchId: "b-1" })),
      getBatch: vi.fn(),
      searchSheinCompetitors,
      search1688ByImage,
    };

    const run = await createAutoSelectionRun(database, {
      keywords: [{ keyword: "mesh ballet flats", rankingType: "fast_growing" }],
    }, now);

    // Step 1: Discovery for keyword 1 (Stage-1 cuts shein-2, saves shein-1)
    expect(await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 })).toBe(true);
    let current = (await getAutoSelectionRun(database, run.runId))!;
    expect(current.progress.discoveredCompetitors).toBe(2);
    expect(current.progress.filteredOutCompetitors).toBe(1);
    expect(current.progress.passedCompetitors).toBe(1);

    // Step 2: 1688 hits auth wall -> pauses cleanly without losing progress
    expect(await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 })).toBe(true);
    current = (await getAutoSelectionRun(database, run.runId))!;
    expect(current.status).toBe("paused_auth");
    expect(current.pausePlatform).toBe("1688");
    expect(current.pauseRecoveryUrl).toBe("https://login.1688.com/");

    // While paused, runner does not touch it
    expect(await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 })).toBe(false);

    // Manual login completed -> resume
    fail1688Auth = false;
    await resumeAutoSelectionRun(database, run.runId, now);
    expect(await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 })).toBe(true);

    // Step 3: Completion tick
    expect(await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 })).toBe(true);
    current = (await getAutoSelectionRun(database, run.runId))!;
    expect(current.status).toBe("completed");
    expect(current.progress.matchedCandidates).toBe(1);
    expect(current.progress.recommendedCount).toBe(1);

    const { items } = await listAutoSelectionCandidates(database, { runId: run.runId });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      competitorProductId: "shein-1",
      supplierProductId: "900123456",
      weightEstimated: true,
      weightKg: 0.55,
      shippingEstimated: true,
      shippingCostCny: 5,
      recommended: true,
    });

    // Second run with the same keyword within 48 hours reuses cached SHEIN search results without hitting us.shein.com again
    const callsBefore = searchSheinCompetitors.mock.calls.length;
    await createAutoSelectionRun(database, {
      keywords: [{ keyword: "mesh ballet flats", rankingType: "fast_growing" }],
    }, new Date(now.getTime() + 2 * 60 * 60 * 1000));
    expect(await processAutoSelectionRuns(database, new Date(now.getTime() + 2 * 60 * 60 * 1000), collectionService, { throttleMs: 0 })).toBe(true);
    expect(searchSheinCompetitors).toHaveBeenCalledTimes(callsBefore);
  });

  test("handles pdsearch trending URLs without detail URL errors and retries on profile busy", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-pdsearch-"));
    const now = new Date("2026-12-16T10:00:00.000Z");
    const database = await openAsyncServiceDatabase(
      selectionServiceDefinition,
      { dataDir },
      (db) => migrateProductSelections(db, now),
    );
    resources.push({
      close: async () => {
        await database.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    let busy = true;
    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(async () => ({ batchId: "b-pd" })),
      getBatch: vi.fn(),
      searchSheinCompetitors: vi.fn(async () => []),
      search1688ByImage: vi.fn(async () => {
        if (busy) {
          throw new CollectionProfileBusyError("1688", "The 1688 collection profile is currently in use.");
        }
        return [
          {
            productId: "979537901734",
            canonicalUrl: "https://detail.1688.com/offer/979537901734.html",
            title: "跨境褶皱高跟时装靴",
            mainImageUrl: "https://cbu01.alicdn.com/boot.jpg",
            supplierPriceCny: 28,
            shippingCostCny: 0,
            weightKg: null,
            moq: 1,
            salesHint: "1900+件",
            availableSizes: [],
            coreSizeCoverage: { covered: 0, total: 5, missingSizes: ["CN36", "CN37", "CN38", "CN39", "CN40"] },
          },
        ];
      }),
    };

    const storeService = {
      listStores: vi.fn(async () => []),
      fetchSheinMarketKeywords: vi.fn(),
      fetchSheinTrendingProducts: vi.fn(async () => ({
        site: "US" as const,
        categoryLabel: "Women Shoes",
        statisticsPeriod: "2026-12-09 ~ 2026-12-15",
        collectedAt: now.toISOString(),
        items: [
          {
            rank: 1,
            productId: "sx260320021586859377265",
            productUrl: "https://us.shein.com/pdsearch/sx260320021586859377265/",
            title: "女士粗跟中筒靴",
            mainImageUrl: "https://img.ltwebstatic.com/boot.jpg",
            priceUsd: null,
            reviewCount: 0,
            keywords: ["boots"],
            category: "鞋子/女士鞋子/女士靴子",
            salesTrend: "1",
          },
        ],
      })),
    };

    const run = await createTrendingProductsAutoSelectionRun(
      database,
      storeService,
      {
        storeId: "store-1",
        benchmarkPriceUsd: 28,
      },
      now,
    );

    // Profile busy returns false and keeps candidate pending without recording sourcingError
    expect(await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 })).toBe(false);
    let { items } = await listAutoSelectionCandidates(database, { runId: run.runId });
    expect(items[0]?.sourcingError).toBeNull();

    // Once profile is free, candidate evaluates cleanly without failing on /pdsearch/ URL
    busy = false;
    expect(await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 })).toBe(true);
    ({ items } = await listAutoSelectionCandidates(database, { runId: run.runId }));
    expect(items[0]).toMatchObject({
      sourcingError: null,
      supplierProductId: "979537901734",
      priceEstimated: true,
      recommended: true,
    });
  });

  test("resolves real SHEIN US selling price, review count, and detail URL by SKC for market_ranking candidates", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-skc-price-"));
    const now = new Date("2026-12-17T10:00:00.000Z");
    const database = await openAsyncServiceDatabase(
      selectionServiceDefinition,
      { dataDir },
      (db) => migrateProductSelections(db, now),
    );
    resources.push({
      close: async () => {
        await database.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const searchSheinCompetitors = vi.fn(async (input: { keyword?: string }) => {
      if (input.keyword === "sx2407260567763173") {
        return [
          {
            productId: "88776655",
            goodsSn: "sx2407260567763173",
            productRelationId: "x24072605677631",
            canonicalUrl: "https://us.shein.com/Platform-Snow-Boots-p-88776655.html",
            title: "Women's Sandals Platform Snow Boots - Warm Shoes",
            priceUsd: 33.49,
            reviewCount: 42,
            mainImageUrl: "https://img.ltwebstatic.com/snow-boot.jpg",
            isNewArrival: false,
          },
        ];
      }
      return [];
    });

    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(async () => ({ batchId: "b-skc" })),
      getBatch: vi.fn(),
      searchSheinCompetitors,
      search1688ByImage: vi.fn(async () => [
        {
          productId: "979537901735",
          canonicalUrl: "https://detail.1688.com/offer/979537901735.html",
          title: "厚底雪地靴女冬季保暖棉鞋",
          mainImageUrl: "https://cbu01.alicdn.com/snow.jpg",
          supplierPriceCny: 32,
          shippingCostCny: 5,
          weightKg: 0.6,
          moq: 1,
          salesHint: "500+件",
          availableSizes: ["36", "37", "38", "39", "40"],
          coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
        },
      ]),
    };

    const storeService = {
      listStores: vi.fn(async () => []),
      fetchSheinMarketKeywords: vi.fn(),
      fetchSheinTrendingProducts: vi.fn(async () => ({
        site: "US" as const,
        categoryLabel: "Women Shoes",
        statisticsPeriod: "2026-12-09 ~ 2026-12-15",
        collectedAt: now.toISOString(),
        items: [
          {
            rank: 1,
            productId: "sx2407260567763173",
            productUrl: "https://us.shein.com/pdsearch/sx2407260567763173/",
            title: "Women's Sandals Platform Snow Boots - Warm Shoes",
            mainImageUrl: "https://img.ltwebstatic.com/snow-boot.jpg",
            priceUsd: null,
            reviewCount: 0,
            keywords: ["snow boots"],
            category: "鞋子/女士鞋子/女士雪地靴",
            salesTrend: "1",
          },
        ],
      })),
    };

    const run = await createTrendingProductsAutoSelectionRun(
      database,
      storeService,
      { storeId: "store-1", benchmarkPriceUsd: 25 },
      now,
    );

    expect(await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 })).toBe(true);
    expect(searchSheinCompetitors).toHaveBeenCalledWith({
      keyword: "sx2407260567763173",
      sort: "recommend",
      limit: 3,
    });

    const { items } = await listAutoSelectionCandidates(database, { runId: run.runId });
    expect(items[0]).toMatchObject({
      competitorProductId: "sx2407260567763173",
      competitorPriceUsd: 33.49,
      priceEstimated: false,
      competitorReviewCount: 42,
      competitorProductUrl: "https://us.shein.com/Platform-Snow-Boots-p-88776655.html",
      productRelationId: "x24072605677631",
      sourcingError: null,
    });
    expect(items[0]?.evaluation?.input.competitorPriceUsd).toBe(33.49);
  });

  test("uses high-watermark page=1 for new_arrivals, advances cursors for promotions/bestsellers, and backfills across pages", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-channels-"));
    const now = new Date("2026-12-17T10:00:00.000Z");
    const database = await openAsyncServiceDatabase(
      selectionServiceDefinition,
      { dataDir },
      (db) => migrateProductSelections(db, now),
    );
    resources.push({
      close: async () => {
        await database.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const hexDigit = (n: number) => ((n % 15) + 1).toString(16);
    const searchSheinCompetitors = vi.fn(async (input: { channel?: string; page?: number }) => {
      const p = input.page ?? 1;
      if (input.channel === "new_arrivals") {
        // Page 1 returns 1 item + 1 same-SPU variant (should backfill to page 2 to hit target=2)
        if (p === 1) {
          return [
            {
              productId: "na-1",
              productRelationId: "spu-na-1",
              canonicalUrl: "https://us.shein.com/New-Flat-p-401.html",
              title: "Women New Ballet Flats Black",
              priceUsd: 24,
              reviewCount: 4,
              mainImageUrl: "https://img.ltwebstatic.com/na-1.jpg",
              imageDhash: "1".repeat(16),
              isNewArrival: true,
              channel: "new_arrivals" as const,
            },
            {
              productId: "na-1-beige",
              productRelationId: "spu-na-1",
              canonicalUrl: "https://us.shein.com/New-Flat-Beige-p-401b.html",
              title: "Women New Ballet Flats Beige",
              priceUsd: 24,
              reviewCount: 2,
              mainImageUrl: "https://img.ltwebstatic.com/na-1b.jpg",
              imageDhash: "a".repeat(16),
              isNewArrival: true,
              channel: "new_arrivals" as const,
            },
          ];
        }
        return [
          {
            productId: `na-${p}`,
            productRelationId: `spu-na-${p}`,
            canonicalUrl: `https://us.shein.com/New-Flat-p-40${p}.html`,
            title: `Women New Ballet Flats ${p}`,
            priceUsd: 24,
            reviewCount: 4,
            mainImageUrl: `https://img.ltwebstatic.com/na-${p}.jpg`,
            imageDhash: hexDigit(p).repeat(16),
            isNewArrival: true,
            channel: "new_arrivals" as const,
          },
        ];
      }
      if (input.channel === "promotions") {
        return [
          {
            productId: `pr-${p}`,
            canonicalUrl: `https://us.shein.com/Promo-Sandal-p-50${p}.html`,
            title: `Women Promo Wedge Sandals ${p}`,
            priceUsd: 22,
            retailPriceUsd: 35,
            discountPercent: 37,
            isPromotion: true,
            reviewCount: 350,
            mainImageUrl: `https://img.ltwebstatic.com/pr-${p}.jpg`,
            imageDhash: hexDigit(p + 5).repeat(16),
            isNewArrival: false,
            channel: "promotions" as const,
          },
        ];
      }
      return [
        {
          productId: `bs-${p}`,
          canonicalUrl: `https://us.shein.com/Bestseller-Loafer-p-60${p}.html`,
          title: `Women Bestseller Loafers ${p}`,
          priceUsd: 28,
          reviewCount: 820,
          mainImageUrl: `https://img.ltwebstatic.com/bs-${p}.jpg`,
          imageDhash: hexDigit(p + 10).repeat(16),
          isNewArrival: false,
          channel: "bestsellers" as const,
        },
      ];
    });

    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(async () => ({ batchId: "b-ch" })),
      getBatch: vi.fn(),
      searchSheinCompetitors,
      search1688ByImage: vi.fn(async () => []),
    };

    const run1 = await createAutoSelectionRun(database, {
      channels: ["new_arrivals", "promotions", "bestsellers"],
      maxReviewCount: 50,
      maxCompetitors: 6,
    }, now);
    expect(run1.config.keywords.map((k) => [k.channel, k.page])).toEqual([
      ["new_arrivals", 1],
      ["promotions", 1],
      ["bestsellers", 1],
    ]);

    // Execute all 3 channel discoveries in run1 (target = 2 per channel -> new_arrivals backfills page 1 -> page 2)
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });

    const { items: run1Items } = await listAutoSelectionCandidates(database, { runId: run1.runId });
    expect(run1Items).toHaveLength(6);
    expect(run1Items.every((item) => item.filterStatus === "passed")).toBe(true);
    // Same-SPU beige variant was filtered out as duplicate_relation_spu
    const { items: filteredItems } = await listAutoSelectionCandidates(database, {
      runId: run1.runId,
      filterStatus: "filtered_out",
    });
    expect(filteredItems.map((i) => [i.competitorProductId, i.filterReason])).toContainEqual([
      "na-1-beige",
      "duplicate_relation_spu",
    ]);
    expect(searchSheinCompetitors).toHaveBeenCalledWith(expect.objectContaining({ channel: "new_arrivals", page: 1 }));
    expect(searchSheinCompetitors).toHaveBeenCalledWith(expect.objectContaining({ channel: "new_arrivals", page: 2 }));
    expect(searchSheinCompetitors).toHaveBeenCalledWith(expect.objectContaining({ channel: "promotions", page: 1 }));
    expect(searchSheinCompetitors).toHaveBeenCalledWith(expect.objectContaining({ channel: "bestsellers", page: 1 }));

    // Complete run1 (all 6 candidates have empty 1688 matches -> 6 sourcing ticks + 1 completion tick)
    for (let i = 0; i < 8; i += 1) {
      await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });
    }
    expect((await getAutoSelectionRun(database, run1.runId))?.status).toBe("completed");

    // Promote na-1 so it is already in existingCompetitorIds/existingRelationIds when run2 scans page 1
    await database.execute(
      `UPDATE auto_selection_candidates SET review_status = 'promoted' WHERE run_id = $1 AND competitor_product_id = 'na-1'`,
      [run1.runId],
    );

    // Second run keeps new_arrivals at page=1 (incremental high-watermark), advances promotions/bestsellers to page=2
    const run2 = await createAutoSelectionRun(database, {
      channels: ["new_arrivals", "promotions", "bestsellers"],
      maxReviewCount: 50,
      maxCompetitors: 6,
      bypassCache: true,
    }, new Date(now.getTime() + 60_000));
    expect(run2.config.keywords.map((k) => [k.channel, k.page])).toEqual([
      ["new_arrivals", 1],
      ["promotions", 2],
      ["bestsellers", 2],
    ]);

    // When run2 scans new_arrivals page=1 and sees only already-known items, high-watermark stops without backfilling page=2
    const callsBeforeRun2 = searchSheinCompetitors.mock.calls.length;
    await processAutoSelectionRuns(database, new Date(now.getTime() + 61_000), collectionService, { throttleMs: 0 });
    const newArrivalsRun2Calls = searchSheinCompetitors.mock.calls
      .slice(callsBeforeRun2)
      .filter((call) => call[0]?.channel === "new_arrivals");
    expect(newArrivalsRun2Calls).toHaveLength(1);
    expect(newArrivalsRun2Calls[0]?.[0]).toMatchObject({ channel: "new_arrivals", page: 1 });
  });

  test("Phase B triggers single VLM call only for candidates passing local hard gates and persists aiScoreDetail", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-funnel-"));
    const now = new Date("2026-04-10T10:00:00.000Z");
    const database = await openAsyncServiceDatabase(
      selectionServiceDefinition,
      { dataDir },
      (db) => migrateProductSelections(db, now),
    );
    resources.push({
      close: async () => {
        await database.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const compare = vi.fn(async () => ({
      status: "completed" as const,
      model: "test-vl",
      ipRisk: "none" as const,
      ipRiskNote: "无明显侵权特征",
      visualQuality: "good" as const,
      diffDirection: "upgrade" as const,
      diffPoints: ["鞋垫更厚实", "版型百搭"],
      summary: "正向平替推荐上架",
    }));

    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(async () => ({ batchId: "b-fn" })),
      getBatch: vi.fn(),
      searchSheinCompetitors: vi.fn(async () => [
        {
          productId: "good-1",
          canonicalUrl: "https://us.shein.com/Mesh-Flats-p-7001.html",
          title: "Women Mesh Ballet Flats",
          priceUsd: 28,
          reviewCount: 5,
          mainImageUrl: "https://img.ltwebstatic.com/7001.jpg",
          imageDhash: "1234123412341234",
          isNewArrival: true,
        },
        {
          productId: "bad-margin-2",
          canonicalUrl: "https://us.shein.com/Cheap-Slippers-p-7002.html",
          title: "Women Basic Slippers",
          priceUsd: 11,
          reviewCount: 6,
          mainImageUrl: "https://img.ltwebstatic.com/7002.jpg",
          imageDhash: "abcdefabcdefabcd",
          isNewArrival: true,
        },
      ]),
      search1688ByImage: vi.fn(async ({ imageUrl }) => {
        if (imageUrl.includes("7001")) {
          return [
            {
              productId: "9007001",
              canonicalUrl: "https://detail.1688.com/offer/9007001.html",
              title: "网纱芭蕾单鞋",
              mainImageUrl: "https://cbu01.alicdn.com/7001.jpg",
              supplierPriceCny: 26,
              shippingCostCny: 0,
              weightKg: 0.45,
              moq: 1,
              salesHint: "已售300",
              availableSizes: ["36", "37", "38", "39", "40", "41", "42"],
              coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
            },
          ];
        }
        return [
          {
            productId: "9007002",
            canonicalUrl: "https://detail.1688.com/offer/9007002.html",
            title: "高价拖鞋",
            mainImageUrl: "https://cbu01.alicdn.com/7002.jpg",
            supplierPriceCny: 48,
            shippingCostCny: 5,
            weightKg: 0.5,
            moq: 1,
            salesHint: null,
            availableSizes: ["36", "37", "38", "39", "40"],
            coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
          },
        ];
      }),
    };

    const run = await createAutoSelectionRun(database, {
      keywords: [{ keyword: "mesh ballet flats", rankingType: "fast_growing" }],
    }, now);

    // Discovery + 2 sourcing ticks + completion tick
    for (let i = 0; i < 4; i += 1) {
      await processAutoSelectionRuns(database, now, collectionService, {
        throttleMs: 0,
        vlmReviewer: { model: "test-vl", compare },
      });
    }

    const { items } = await listAutoSelectionCandidates(database, { runId: run.runId });
    const good = items.find((i) => i.competitorProductId === "good-1")!;
    const bad = items.find((i) => i.competitorProductId === "bad-margin-2")!;

    expect(good.sourcingError).toBeNull();
    expect(good.aiScoreDetail).toMatchObject({
      decision: "green",
      gateFailures: [],
      vlm: { status: "completed", diffDirection: "upgrade" },
    });
    expect(good.recommended).toBe(true);
    expect(good.aiScore).toBeGreaterThanOrEqual(80);
    expect(compare).toHaveBeenCalledTimes(1);

    expect(bad.recommended).toBe(false);
    expect(bad.aiScoreDetail).toMatchObject({
      decision: "red",
      vlm: { status: "skipped_hard_gate" },
    });
    expect(bad.aiScoreDetail?.gateFailures).toContain("GATE_MARGIN");
  });
});
