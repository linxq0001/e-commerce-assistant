import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  processAutoSelectionRuns,
  refreshAutoSelectionCandidatePrice,
  reSourceAutoSelectionCandidate,
} from "../src/auto-selection-runner.js";
import {
  createAutoSelectionRun,
  createTrendingProductsAutoSelectionRun,
  formatSourceFilterBreakdown,
  getAutoSelectionRun,
  listAutoSelectionCandidates,
  loadHistoricalSupplierRisk,
  loadStrategyPackForCategory,
  matchesCronExpression,
  resumeAutoSelectionRun,
  retryAutoSelectionRunSources,
  syncAutoSelectionProgressTelemetry,
  triggerScheduledAutoSelectionRuns,
  updateAutoSelectionCandidate,
} from "../src/auto-selection-store.js";
import {
  CollectionCompetitorImageUnavailableError,
  CollectionDiscoveryAuthError,
  CollectionProfileBusyError,
  type CollectionServiceClient,
} from "../src/collection-service-client.js";
import { createForwarder } from "../src/forwarders.js";
import { selectionServiceDefinition } from "../src/definition.js";
import { migrateProductSelections } from "../src/product-selection.js";
import { hasBootKeyword, pickRadarKeywordsForNiche } from "../src/radar/radar-automation.js";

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
        mainImageUrl: "https://img.ltwebstatic.com/10001_thumbnail_405x552.jpg",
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

    const yuntu = await createForwarder(database, {
      name: "云途",
      internationalFreightCnyPerKg: 80,
      packingFeeCny: 2,
      operationFeeCny: 4,
      lastMileFeeCny: 42,
    }, now);
    const run = await createAutoSelectionRun(database, {
      keywords: [{ keyword: "mesh ballet flats", rankingType: "fast_growing" }],
    }, now);

    expect(run.config.maxCompetitors).toBe(20);
    expect(run.config.forwarderId).toBe(yuntu.forwarderId);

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
    expect(current.progress.recommendedCount).toBe(0);
    expect(current.progress.stages?.map((s) => [s.stage, s.status])).toEqual([
      ["discover", "completed"],
      ["filter", "completed"],
      ["source_1688", "completed"],
      ["evaluate", "completed"],
    ]);
    expect(current.progress.sourceLogs).toEqual([
      expect.objectContaining({
        sourceKey: "keyword:mesh ballet flats",
        status: "ok",
        mode: "live",
        rawFetchedCount: 2,
        passedCount: 1,
        filteredOutCount: 1,
      }),
    ]);
    expect(current.progress.warnings ?? []).toEqual([]);

    const { items } = await listAutoSelectionCandidates(database, { runId: run.runId });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      competitorProductId: "shein-1",
      supplierProductId: "900123456",
      weightEstimated: true,
      weightKg: 0.55,
      shippingEstimated: true,
      shippingCostCny: 5,
      recommended: false,
      competitorIsNewArrival: true,
      forwarderId: yuntu.forwarderId,
      evaluation: {
        calculations: { competitorShippingSubsidyCny: 0, totalCostCny: 123 },
      },
      aiScoreDetail: {
        gateFailures: ["GATE_VISUAL_REVIEW_REQUIRED"],
        dimensions: { vlm: 0 },
        profitSandbox: { bestForwarderName: "云途", forwarderCount: 1 },
      },
    });

    // Second run with the same keyword within 48 hours reuses cached SHEIN search results without hitting us.shein.com again
    const callsBefore = searchSheinCompetitors.mock.calls.length;
    const repeated = await createAutoSelectionRun(database, {
      keywords: [{ keyword: "mesh ballet flats", rankingType: "fast_growing" }],
    }, new Date(now.getTime() + 2 * 60 * 60 * 1000));
    expect(await processAutoSelectionRuns(database, new Date(now.getTime() + 2 * 60 * 60 * 1000), collectionService, { throttleMs: 0 })).toBe(true);
    expect(searchSheinCompetitors).toHaveBeenCalledTimes(callsBefore);
    expect((await getAutoSelectionRun(database, repeated.runId))?.progress.passedCompetitors).toBe(0);

    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });
    searchSheinCompetitors.mockResolvedValueOnce([{
      productId: "shein-3",
      canonicalUrl: "https://us.shein.com/Other-Ballet-Flats-p-10003.html",
      title: "Women Mesh Ballet Flats",
      priceUsd: 26,
      reviewCount: 8,
      mainImageUrl: "https://img.ltwebstatic.com/10001.jpg",
      imageDhash: "",
      isNewArrival: true,
    }]);
    const samePhoto = await createAutoSelectionRun(database, {
      keywords: [{ keyword: "mesh flats", rankingType: "manual" }],
    }, now);
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });
    expect((await getAutoSelectionRun(database, samePhoto.runId))?.progress.sourceLogs?.[0]?.filterBreakdown)
      .toMatchObject({ duplicate_image_url: 1 });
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
      recommended: false,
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
              reviewCount: 6,
              mainImageUrl: "https://img.ltwebstatic.com/na-1.jpg",
              imageDhash: "1".repeat(16),
              isNewArrival: true,
              channel: "new_arrivals" as const,
            },
            {
              productId: "na-1-beige",
              productRelationId: "spu-na-1",
              canonicalUrl: "https://us.shein.com/New-Flat-Beige-p-491.html",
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
            reviewCount: 6,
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

  test("Phase B auto-falls back to next 1688 supplier on VLM mismatch, persists nicheMeta and profitSandbox, and triggers scheduled runs", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-vlm-fallback-"));
    const now = new Date("2026-04-10T09:00:00.000Z");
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

    const compare = vi.fn(async ({ supplierTitle }: { supplierTitle: string }) => {
      if (supplierTitle.includes("错款工厂")) {
        return {
          status: "completed" as const,
          model: "test-vl",
          ipRisk: "none" as const,
          ipRiskNote: "无侵权风险",
          visualQuality: "acceptable" as const,
          diffDirection: "downgrade" as const,
          diffPoints: ["鞋头不匹配"],
          summary: "1688图搜首位错款",
          matchLevel: "mismatch" as const,
          matchNote: "竞品为尖头，工厂为方头",
        };
      }
      return {
        status: "completed" as const,
        model: "test-vl",
        ipRisk: "none" as const,
        ipRiskNote: "无侵权风险",
        visualQuality: "good" as const,
        diffDirection: "upgrade" as const,
        diffPoints: ["同款尖头高质感"],
        summary: "精准同款",
        matchLevel: "exact" as const,
        matchNote: "版型和细节高度一致",
      };
    });

    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(async () => ({ batchId: "b-fb" })),
      getBatch: vi.fn(),
      searchSheinCompetitors: vi.fn(async () => [
        {
          productId: "fb-1",
          canonicalUrl: "https://us.shein.com/Mesh-Flats-p-7001.html",
          title: "Women Burgundy Pointed Kitten Heels",
          priceUsd: 32,
          reviewCount: 7,
          mainImageUrl: "https://img.ltwebstatic.com/7001.jpg",
          imageDhash: "5566778899aabbcc",
          isNewArrival: true,
        },
      ]),
      search1688ByImage: vi.fn(async () => [
        {
          productId: "9007002",
          canonicalUrl: "https://detail.1688.com/offer/9007002.html",
          title: "错款工厂方头低价鞋",
          mainImageUrl: "https://cbu01.alicdn.com/7002.jpg",
          supplierPriceCny: 22,
          shippingCostCny: 0,
          weightKg: 0.45,
          moq: 1,
          salesHint: "已售500",
          availableSizes: ["36", "37", "38", "39", "40"],
          coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
        },
        {
          productId: "9007003",
          canonicalUrl: "https://detail.1688.com/offer/9007003.html",
          title: "同款工厂低销量尖头酒红高跟鞋",
          mainImageUrl: "https://cbu01.alicdn.com/7003.jpg",
          supplierPriceCny: 27.8,
          shippingCostCny: 0,
          weightKg: 0.45,
          moq: 1,
          salesHint: "已售1双",
          availableSizes: ["36", "37", "38", "39", "40"],
          coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
        },
        {
          productId: "9007001",
          canonicalUrl: "https://detail.1688.com/offer/9007001.html",
          title: "同款工厂尖头酒红高跟鞋",
          mainImageUrl: "https://cbu01.alicdn.com/7001.jpg",
          supplierPriceCny: 28,
          shippingCostCny: 0,
          weightKg: 0.45,
          moq: 1,
          salesHint: "已售300",
          availableSizes: ["36"],
          coreSizeCoverage: { covered: 1, total: 5, missingSizes: ["37", "38", "39", "40"] },
        },
      ]),
    };

    const run = await createAutoSelectionRun(
      database,
      {
        keywords: [
          {
            keyword: "burgundy heels",
            rankingType: "fast_growing",
            nicheId: "niche-burgundy-1",
            nicheMeta: {
              nicheId: "niche-burgundy-1",
              displayName: "burgundy heels",
              lifecycleStage: "rising",
              nicheOpportunityScore: 84.5,
              blueOceanGapScore: 76,
            },
          },
        ],
        scheduleConfig: {
          enabled: true,
          cronExpression: "0 9 * * *",
        },
      },
      now,
    );

    // Discovery + Phase B + completion
    for (let i = 0; i < 3; i += 1) {
      await processAutoSelectionRuns(database, now, collectionService, {
        throttleMs: 0,
        vlmReviewer: { model: "test-vl", compare },
      });
    }

    const { items } = await listAutoSelectionCandidates(database, { runId: run.runId });
    expect(items).toHaveLength(1);
    expect(collectionService.search1688ByImage).toHaveBeenCalledWith(expect.objectContaining({ limit: 20 }));
    expect(compare).toHaveBeenCalledTimes(3);
    expect(items[0]).toMatchObject({
      supplierProductId: "9007001",
      nicheId: "niche-burgundy-1",
      nicheMeta: { displayName: "burgundy heels", lifecycleStage: "rising" },
      recommended: true,
    });
    expect(items[0]?.aiScoreDetail?.vlm).toMatchObject({
      status: "completed",
      matchLevel: "exact",
    });
    expect(items[0]?.aiScoreDetail?.profitSandbox).toBeTruthy();
    expect(items[0]?.aiScoreDetail?.profitSandbox?.bestForwarderName).toBeTruthy();

    // Cron expression matcher & scheduled trigger
    const nextMorning = new Date(2026, 3, 11, 9, 0, 0);
    expect(matchesCronExpression("0 9 * * *", nextMorning)).toBe(true);
    expect(matchesCronExpression("0 10 * * *", nextMorning)).toBe(false);
    expect(matchesCronExpression("0 8,20 * * *", new Date(2026, 3, 11, 20, 0, 0))).toBe(true);

    // Trigger scheduled run next morning at local 09:00 -> creates 1 cloned run, second call same minute is idempotent
    const triggered1 = await triggerScheduledAutoSelectionRuns(database, nextMorning);
    expect(triggered1).toBe(1);
    const triggered2 = await triggerScheduledAutoSelectionRuns(database, nextMorning);
    expect(triggered2).toBe(0);
  });

  test("records empty source log and warning telemetry when a discovery source returns zero items", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-empty-source-"));
    const now = new Date("2026-12-18T10:00:00.000Z");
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

    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(async () => ({ batchId: "b-empty" })),
      getBatch: vi.fn(),
      searchSheinCompetitors: vi.fn(async () => []),
      search1688ByImage: vi.fn(async () => []),
    };

    const run = await createAutoSelectionRun(
      database,
      {
        keywords: [{ keyword: "nonexistent niche query", rankingType: "manual" }],
      },
      now,
    );

    // Discovery tick + completion tick
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });

    const finished = (await getAutoSelectionRun(database, run.runId))!;
    expect(finished.status).toBe("completed");
    expect(finished.progress.sourceLogs).toEqual([
      expect.objectContaining({
        sourceKey: "keyword:nonexistent niche query",
        status: "empty",
        rawFetchedCount: 0,
        passedCount: 0,
      }),
    ]);
    expect(finished.progress.stages?.find((s) => s.stage === "discover")?.status).toBe("warning");
    expect((finished.progress.warnings ?? []).length).toBeGreaterThan(0);
  });

  test("marks sourcing as paused instead of completed discovery when paused on SHEIN auth during stage 3", () => {
    const nowIso = "2026-12-18T15:35:00.000Z";
    const duringSourcingPause = syncAutoSelectionProgressTelemetry(
      {
        keywordIndex: 3,
        totalKeywords: 3,
        discoveredCompetitors: 182,
        filteredOutCompetitors: 132,
        passedCompetitors: 50,
        matchedCandidates: 16,
        recommendedCount: 3,
        failedSourcingCount: 0,
        sourceLogs: [
          {
            sourceKey: "channel:platform_new",
            label: "平台新品",
            sourceType: "platform_channel",
            rawFetchedCount: 60,
            discoveredCount: 60,
            passedCount: 20,
            filteredOutCount: 40,
            status: "ok",
            updatedAt: nowIso,
          },
          {
            sourceKey: "channel:platform_promo",
            label: "平台促销品",
            sourceType: "platform_channel",
            rawFetchedCount: 60,
            discoveredCount: 60,
            passedCount: 15,
            filteredOutCount: 45,
            status: "ok",
            updatedAt: nowIso,
          },
          {
            sourceKey: "channel:market_ranking",
            label: "热销排行（市场分析）",
            sourceType: "market_ranking",
            rawFetchedCount: 62,
            discoveredCount: 62,
            passedCount: 15,
            filteredOutCount: 47,
            status: "ok",
            updatedAt: nowIso,
          },
        ],
      },
      "paused_auth",
      nowIso,
      { currentStage: "source_1688", pausePlatform: "shein" },
    );

    const byStage = new Map(duringSourcingPause.stages?.map((s) => [s.stage, s.status]));
    expect(byStage.get("discover")).toBe("completed");
    expect(byStage.get("filter")).toBe("completed");
    expect(byStage.get("source_1688")).toBe("paused");
    expect(byStage.get("evaluate")).toBe("paused");

    const duringDiscoverPause = syncAutoSelectionProgressTelemetry(
      {
        keywordIndex: 1,
        totalKeywords: 3,
        discoveredCompetitors: 40,
        filteredOutCompetitors: 20,
        passedCompetitors: 20,
        matchedCandidates: 0,
        recommendedCount: 0,
        failedSourcingCount: 0,
      },
      "paused_auth",
      nowIso,
      { currentStage: "discover", pausePlatform: "shein" },
    );

    const discoverByStage = new Map(duringDiscoverPause.stages?.map((s) => [s.stage, s.status]));
    expect(discoverByStage.get("discover")).toBe("paused");
    expect(discoverByStage.get("source_1688")).toBe("pending");
  });

  test("formats per-source duplicate and filter-reason breakdown in Chinese warnings and dedupes radar keywords", () => {
    const nowIso = "2026-12-19T01:00:00.000Z";
    expect(
      formatSourceFilterBreakdown({
        alreadyKnownCount: 17,
        filteredOutCount: 3,
        filterBreakdown: {
          review_count_exceeded: 2,
          price_out_of_range: 1,
        },
      }),
    ).toBe("同批前词重复 17 条；规则/去重淘汰 3 条（评论超上限 2、价格超范围 1）");

    // Do not double-count duplicate_relation_spu when alreadyKnownCount already includes it
    expect(
      formatSourceFilterBreakdown({
        alreadyKnownCount: 5,
        filteredOutCount: 8,
        filterBreakdown: {
          duplicate_relation_spu: 5,
          price_out_of_range: 3,
        },
      }),
    ).toBe("规则/去重淘汰 8 条（同款SPU去重 5、价格超范围 3）");

    // Do not double-count items that were both seen in recent 14-day history and filtered out by rules
    expect(
      formatSourceFilterBreakdown({
        rawFetchedCount: 20,
        discoveredCount: 20,
        alreadyKnownCount: 20,
        inRunDuplicateCount: 0,
        filteredOutCount: 20,
        filterBreakdown: {
          already_selected_competitor: 13,
          review_count_exceeded: 7,
        },
      }),
    ).toBe("规则/去重淘汰 20 条（已选竞品去重 13、评论超上限 7）");

    // Legacy logs without inRunDuplicateCount cap prior-batch duplicates by rawFetchedCount - discoveredCount
    expect(
      formatSourceFilterBreakdown({
        rawFetchedCount: 20,
        discoveredCount: 20,
        alreadyKnownCount: 20,
        filteredOutCount: 20,
        filterBreakdown: {
          already_selected_competitor: 13,
          review_count_exceeded: 7,
        },
      }),
    ).toBe("规则/去重淘汰 20 条（已选竞品去重 13、评论超上限 7）");

    // True in-run duplicates are still reported cleanly alongside rule rejections
    expect(
      formatSourceFilterBreakdown({
        rawFetchedCount: 20,
        discoveredCount: 17,
        alreadyKnownCount: 20,
        inRunDuplicateCount: 3,
        filteredOutCount: 17,
        filterBreakdown: {
          already_selected_competitor: 10,
          review_count_exceeded: 7,
        },
      }),
    ).toBe("同批前词重复 3 条；规则/去重淘汰 17 条（已选竞品去重 10、评论超上限 7）");

    const telemetry = syncAutoSelectionProgressTelemetry(
      {
        keywordIndex: 1,
        totalKeywords: 1,
        discoveredCompetitors: 10,
        filteredOutCompetitors: 10,
        passedCompetitors: 0,
        matchedCandidates: 0,
        recommendedCount: 0,
        failedSourcingCount: 0,
        sourceLogs: [
          {
            sourceKey: "keyword:knee high boots women",
            label: "雷达方向：boots knee high (knee high boots women)",
            sourceType: "radar_niche",
            rawFetchedCount: 20,
            discoveredCount: 10,
            passedCount: 0,
            filteredOutCount: 10,
            alreadyKnownCount: 10,
            filterBreakdown: {
              price_out_of_range: 6,
              review_count_exceeded: 4,
            },
            status: "ok",
            updatedAt: nowIso,
          },
        ],
      },
      "completed",
      nowIso,
    );

    expect(telemetry.warnings?.[0]).toContain("同批前词重复 10 条");
    expect(telemetry.warnings?.[0]).toContain("价格超范围 6");
    expect(telemetry.warnings?.[0]).toContain("评论超上限 4");

    const seen = new Set<string>();
    expect(
      pickRadarKeywordsForNiche(["botas", "boots knee high", "knee high boots women"], "boots knee high", 2, seen),
    ).toEqual(["boots knee high"]);
    expect(
      pickRadarKeywordsForNiche(["knee high boots women", "women's boots"], "women boots", 2, seen),
    ).toEqual(["women's boots"]);
    expect(hasBootKeyword([{ keyword: "cowgirl boots" }])).toBe(true);
    expect(hasBootKeyword([{ keyword: "women loafers" }])).toBe(false);
  });

  test("runs VLM before detail enrichment, pauses for captcha, and does not reuse another candidate’s recommended supplier", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-vlm-enrich-"));
    const now = new Date("2026-12-19T09:00:00.000Z");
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

    const compare = vi.fn(async ({ supplierTitle }: { supplierTitle: string }) => ({
      status: "completed" as const,
      model: "test-vl",
      matchLevel: (supplierTitle.includes("错款") ? "mismatch" : "exact") as "mismatch" | "exact",
      ipRisk: "none" as const,
      visualQuality: "good" as const,
      diffDirection: "neutral" as const,
      summary: supplierTitle.includes("错款") ? "鞋头不符" : "精准同款",
    }));

    let triggerCaptcha = true;
    const enrich1688Suppliers = vi.fn(async ({ candidates }: { candidates: Array<{ productId: string }> }) => {
      if (triggerCaptcha) {
        return {
          items: candidates.map((c) => ({
            ...c,
            canonicalUrl: `https://detail.1688.com/offer/${c.productId}.html`,
            title: "正款网纱鞋",
            mainImageUrl: "https://cbu01.alicdn.com/ok.jpg",
            supplierPriceCny: 26,
            shippingCostCny: null,
            weightKg: null,
            moq: 1,
            salesHint: null,
            availableSizes: [],
            coreSizeCoverage: { covered: 0, total: 5, missingSizes: ["CN36", "CN37", "CN38", "CN39", "CN40"] },
            detailAuthBlocked: true,
            authRecoveryUrl: "https://sec.1688.com/baxia/verify",
            warnings: ["1688 详情页触发登录或滑块验证码风控，未能采集真实重量/运费/尺码"],
          })),
          warnings: ["1688 详情页触发登录或滑块验证码风控，未能采集真实重量/运费/尺码"],
        };
      }
      return {
        items: candidates.map((c) => ({
          ...c,
          canonicalUrl: `https://detail.1688.com/offer/${c.productId}.html`,
          title: "正款网纱鞋",
          mainImageUrl: "https://cbu01.alicdn.com/ok.jpg",
          supplierPriceCny: 26,
          shippingCostCny: 0,
          weightKg: 0.42,
          moq: 1,
          salesHint: "已售200",
          availableSizes: ["36", "37", "38", "39", "40"],
          coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
        })),
        warnings: [],
      };
    });

    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(async () => ({ batchId: "b-ve" })),
      getBatch: vi.fn(),
      searchSheinCompetitors: vi.fn(async () => [
        {
          productId: "ve-1",
          canonicalUrl: "https://us.shein.com/Mesh-Flats-p-9101.html",
          title: "Women Mesh Ballet Flats",
          priceUsd: 28,
          reviewCount: 6,
          mainImageUrl: "https://img.ltwebstatic.com/9101.jpg",
          imageDhash: "1111222233334444",
          isNewArrival: true,
        },
        {
          productId: "ve-2",
          canonicalUrl: "https://us.shein.com/Mesh-Flats-2-p-9102.html",
          title: "Women Mesh Ballet Flats White",
          priceUsd: 28,
          reviewCount: 5,
          mainImageUrl: "https://img.ltwebstatic.com/9102.jpg",
          imageDhash: "5555666677778888",
          isNewArrival: true,
        },
      ]),
      search1688ByImage: vi.fn(async () => [
        {
          productId: "100001",
          canonicalUrl: "https://detail.1688.com/offer/100001.html",
          title: "错款帆布鞋",
          mainImageUrl: "https://cbu01.alicdn.com/bad.jpg",
          supplierPriceCny: 22,
          shippingCostCny: 0,
          weightKg: null,
          moq: 1,
          salesHint: null,
          availableSizes: [],
          coreSizeCoverage: { covered: 0, total: 5, missingSizes: ["CN36", "CN37", "CN38", "CN39", "CN40"] },
        },
        {
          productId: "100002",
          canonicalUrl: "https://detail.1688.com/offer/100002.html",
          title: "正款网纱鞋",
          mainImageUrl: "https://cbu01.alicdn.com/ok.jpg",
          supplierPriceCny: 26,
          shippingCostCny: null,
          weightKg: null,
          moq: 1,
          salesHint: null,
          availableSizes: [],
          coreSizeCoverage: { covered: 0, total: 5, missingSizes: ["CN36", "CN37", "CN38", "CN39", "CN40"] },
        },
      ]),
      enrich1688Suppliers,
    };

    const run = await createAutoSelectionRun(database, {
      keywords: [{ keyword: "mesh ballet flats", rankingType: "fast_growing" }],
    }, now);

    // Phase A discovery
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0, vlmReviewer: { model: "test-vl", compare } });

    // Phase B candidate 1 hits 1688 detail captcha -> must pause and expose warning instead of silent weight estimation
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0, vlmReviewer: { model: "test-vl", compare } });
    const pausedRun = (await getAutoSelectionRun(database, run.runId))!;
    expect(pausedRun.status).toBe("paused_auth");
    expect(pausedRun.pausePlatform).toBe("1688");
    expect(pausedRun.pauseRecoveryUrl).toBe("https://sec.1688.com/baxia/verify");
    expect(pausedRun.progress.warnings?.some((w) => w.includes("风控"))).toBe(true);
    // Detail enrichment was ONLY called for 100002, NOT 100001
    expect(enrich1688Suppliers).toHaveBeenCalledTimes(1);
    expect(enrich1688Suppliers.mock.calls[0]?.[0]?.candidates.map((c: { productId: string }) => c.productId)).toEqual(["100002"]);

    // After resume, only the first candidate may use the recommended supplier.
    triggerCaptcha = false;
    await resumeAutoSelectionRun(database, run.runId, now);
    await processAutoSelectionRuns(database, now, collectionService, {
      throttleMs: 0,
      candidateBatchSize: 2,
      vlmReviewer: { model: "test-vl", compare },
    });
    expect(enrich1688Suppliers).toHaveBeenCalledTimes(2);
    const { items } = await listAutoSelectionCandidates(database, { runId: run.runId });
    expect(items).toHaveLength(2);
    expect(items.find((item) => item.supplierProductId === "100002")).toMatchObject({
      sourcingError: null,
      recommended: true,
      weightEstimated: false,
      weightKg: 0.42,
    });
    expect(items.find((item) => item.supplierProductId === "100001")).toMatchObject({ recommended: false });
  });

  test("preserves page checkpoint on ProfileBusy, marks skipped on early quota closure, and supports single-source & single-candidate recovery", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-recovery-"));
    const now = new Date("2026-12-19T09:30:00.000Z");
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

    let busyOnPage2 = true;
    let emptySecondKeyword = true;
    let empty1688Once = true;

    const searchSheinCompetitors = vi.fn(async (input: { channel?: string; keyword?: string; page?: number }) => {
      if (input.channel === "new_arrivals") {
        if ((input.page ?? 1) === 1) {
          return [
            {
              productId: "chk-1",
              canonicalUrl: "https://us.shein.com/Flats-p-9201.html",
              title: "Women Ballet Flats 1",
              priceUsd: 24,
              reviewCount: 0,
              mainImageUrl: "https://img.ltwebstatic.com/9201.jpg",
              imageDhash: "1010101010101010",
              isNewArrival: true,
              channel: "new_arrivals" as const,
            },
          ];
        }
        if (busyOnPage2) {
          throw new CollectionProfileBusyError("shein", "busy on page 2");
        }
        return [
          {
            productId: "chk-2",
            canonicalUrl: "https://us.shein.com/Flats-p-9202.html",
            title: "Women Ballet Flats 2",
            priceUsd: 25,
            reviewCount: 0,
            mainImageUrl: "https://img.ltwebstatic.com/9202.jpg",
            imageDhash: "2020202020202020",
            isNewArrival: true,
            channel: "new_arrivals" as const,
          },
          {
            productId: "chk-2b",
            canonicalUrl: "https://us.shein.com/Flats-p-9292.html",
            title: "Women Ballet Flats 2B",
            priceUsd: 25,
            reviewCount: 0,
            mainImageUrl: "https://img.ltwebstatic.com/9202b.jpg",
            imageDhash: "4040404040404040",
            isNewArrival: true,
            channel: "new_arrivals" as const,
          },
        ];
      }
      if (emptySecondKeyword) return [];
      return [
        {
          productId: "chk-3",
          canonicalUrl: "https://us.shein.com/Flats-p-9203.html",
          title: "Women Ballet Flats 3",
          priceUsd: 24,
          reviewCount: 5,
          mainImageUrl: "https://img.ltwebstatic.com/9203.jpg",
          imageDhash: "aaaaaaaaaaaaaaaa",
          isNewArrival: true,
        },
      ];
    });

    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(async () => ({ batchId: "b-rec" })),
      getBatch: vi.fn(),
      searchSheinCompetitors,
      search1688ByImage: vi.fn(async ({ imageUrl }) => {
        if (empty1688Once) {
          empty1688Once = false;
          return [];
        }
        const productId = imageUrl.includes("9202b") ? "1688003" : imageUrl.includes("9202") ? "1688002" : "1688001";
        return [
          {
            productId,
            canonicalUrl: `https://detail.1688.com/offer/${productId}.html`,
            title: "可恢复芭蕾鞋",
            mainImageUrl: "https://cbu01.alicdn.com/rec.jpg",
            supplierPriceCny: 25,
            shippingCostCny: 0,
            weightKg: 0.45,
            moq: 1,
            salesHint: null,
            availableSizes: ["36", "37", "38", "39", "40"],
            coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
          },
        ];
      }),
    };

    // 1) Page 1 gets 1 item (target for channel is 2), Page 2 hits ProfileBusy -> saves checkpoint page=2
    const run = await createAutoSelectionRun(database, {
      keywords: [
        { keyword: "channel:new_arrivals", channel: "new_arrivals", page: 1, translation: "平台新品" },
        { keyword: "mary jane flats", rankingType: "manual" },
      ],
      maxCompetitors: 3,
    }, now);

    expect(await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 })).toBe(false);
    let current = (await getAutoSelectionRun(database, run.runId))!;
    expect(current.progress.currentKeywordPage).toBe(2);
    expect(current.progress.passedCompetitors).toBe(1);

    // 2) Resume when profile free -> fetches page 2 directly (no duplicate page 1 call), hits maxCompetitors=3, marks keyword 2 skipped!
    busyOnPage2 = false;
    const callsBeforeResume = searchSheinCompetitors.mock.calls.length;
    expect(await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 })).toBe(true);
    const resumedCalls = searchSheinCompetitors.mock.calls.slice(callsBeforeResume);
    expect(resumedCalls.map((c) => c[0]?.page)).toEqual([2]);

    current = (await getAutoSelectionRun(database, run.runId))!;
    expect(current.progress.passedCompetitors).toBe(3);
    const skippedLog = current.progress.sourceLogs?.find((l) => l.sourceKey === "keyword:mary jane flats");
    expect(skippedLog?.status).toBe("skipped");
    expect(skippedLog?.skipReason).toBe("已达本批目标数量，跳过剩余来源");

    // Complete Phase B (chk-1 fails sourcing, chk-2 & chk-2b succeed)
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0, candidateBatchSize: 3 });
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });
    expect((await getAutoSelectionRun(database, run.runId))?.status).toBe("completed");

    const { items } = await listAutoSelectionCandidates(database, { runId: run.runId });
    const failedCand = items.find((c) => c.competitorProductId === "chk-1")!;
    expect(failedCand.sourcingError).toBe("no_1688_matches");

    // 3) Single-candidate recovery via reSourceAutoSelectionCandidate AND manual 1688 URL binding
    const reSourced = await reSourceAutoSelectionCandidate(database, failedCand.candidateId, now, collectionService, null);
    expect(reSourced.sourcingError).toBeNull();
    expect(reSourced.supplierProductId).toBe("1688001");

    const manualBound = await updateAutoSelectionCandidate(database, failedCand.candidateId, {
      supplierProductUrl: "https://detail.1688.com/offer/99887766.html?spm=abc",
      supplierPriceCny: 24,
      weightKg: 0.4,
      shippingCostCny: 0,
    }, now);
    expect(manualBound.sourcingError).toBeNull();
    expect(manualBound.supplierProductId).toBe("99887766");
    expect(manualBound.evaluation?.calculations.totalCostCny).toBeGreaterThan(0);

    // 4) Single-source retry for empty source
    const emptyRun = await createAutoSelectionRun(database, {
      keywords: [{ keyword: "mary jane flats", rankingType: "manual" }],
      maxCompetitors: 5,
    }, now);
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });
    expect((await getAutoSelectionRun(database, emptyRun.runId))?.progress.sourceLogs?.[0]?.status).toBe("empty");

    emptySecondKeyword = false;
    const retriedRun = await retryAutoSelectionRunSources(database, emptyRun.runId, { sourceKey: "keyword:mary jane flats" }, now);
    expect(retriedRun.status).toBe("running");
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });
    const afterRetry = (await getAutoSelectionRun(database, emptyRun.runId))!;
    expect(afterRetry.progress.sourceLogs?.[0]?.status).toBe("ok");
    expect(afterRetry.progress.passedCompetitors).toBe(1);
  });

  test("fills missing fields in saved apparel strategies and respects explicitly disabled season rules", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-strategy-"));
    const database = await openAsyncServiceDatabase(selectionServiceDefinition, { dataDir }, migrateProductSelections);
    resources.push({ close: async () => {
      await database.close();
      await rm(dataDir, { recursive: true, force: true });
    } });
    await database.execute(`
      UPDATE radar_strategy_packs
      SET config_json = (config_json - 'defaultWeightKg' - 'weightRules' - 'coreSizeTemplate')
        || '{"offSeasonRules": []}'::jsonb
      WHERE id = 'shein-us-women-apparel'
    `);
    const pack = await loadStrategyPackForCategory(database, "women_apparel");
    expect(pack).toMatchObject({
      defaultWeightKg: 0.35,
      coreSizeTemplate: { sizes: ["S", "M", "L", "XL"] },
      weightRules: expect.arrayContaining([expect.objectContaining({ type: "coat", weightKg: 0.65 })]),
      offSeasonRules: [],
    });
  });

  test("blocks repeated independent infringement rejections and deprioritizes craft rejections", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-supplier-risk-"));
    const now = new Date("2026-12-20T09:00:00Z");
    const database = await openAsyncServiceDatabase(selectionServiceDefinition, { dataDir }, migrateProductSelections);
    resources.push({ close: async () => {
      await database.close();
      await rm(dataDir, { recursive: true, force: true });
    } });
    const run = await createAutoSelectionRun(database, { keywords: [{ keyword: "shoes", rankingType: "manual" }] }, now);
    const rejected = [
      ["1", "shared-spu", "linked", "infringement"],
      ["2", "shared-spu", "linked", "infringement"],
      ["3", "first-spu", "counterfeit", "infringement"],
      ["4", "second-spu", "counterfeit", "infringement"],
      ["5", "third-spu", "craft", "craft_unsupported"],
      ["6", "fourth-spu", "craft", "craft_unsupported"],
    ];
    for (const [id, spu, supplierId, reason] of rejected) {
      await database.execute(`
        INSERT INTO auto_selection_candidates (
          candidate_id, run_id, category, source_keyword, keyword_ranking_type, competitor_product_id,
          product_relation_id, competitor_product_url, competitor_title, competitor_price_usd, competitor_review_count,
          competitor_image_url, filter_status, supplier_product_id, review_status, rejection_reason, created_at, updated_at
        ) VALUES ($1, $2, 'women_shoes', 'shoes', 'manual', $1, $3, '', 'Shoes', 25, 5,
          '', 'passed', $4, 'rejected', $5, $6, $6)
      `, [id, run.runId, spu, supplierId, reason, now.toISOString()]);
    }
    const risk = await loadHistoricalSupplierRisk(database);
    expect([...risk.blocked]).toEqual(["counterfeit"]);
    expect([...risk.deprioritized]).toEqual(["craft"]);
  });

  test("keeps same-image bag variants for review and applies YunTu volumetric weight to the verified bag", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-bags-"));
    const now = new Date("2026-12-20T09:00:00Z");
    const database = await openAsyncServiceDatabase(selectionServiceDefinition, { dataDir }, migrateProductSelections);
    resources.push({ close: async () => {
      await database.close();
      await rm(dataDir, { recursive: true, force: true });
    } });
    const yuntu = await createForwarder(database, {
      name: "云途", internationalFreightCnyPerKg: 80, packingFeeCny: 2, operationFeeCny: 4, lastMileFeeCny: 42,
    }, now);
    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(),
      getBatch: vi.fn(),
      searchSheinCompetitors: vi.fn(async () => [8001, 8002].map((id) => ({
        productId: String(id),
        canonicalUrl: `https://us.shein.com/Backpack-p-${id}.html`,
        title: "Women Laptop Backpack",
        mainImageUrl: `https://img.ltwebstatic.com/${id}.jpg`,
        imageDhash: "1234123412341234",
        priceUsd: 80,
        salesCount: 100,
        reviewCount: 320,
        isNewArrival: true,
      }))),
      search1688ByImage: vi.fn(async ({ imageUrl }) => {
        const id = imageUrl.endsWith("8001.jpg") ? "9001" : "9002";
        return [{
          productId: id, canonicalUrl: `https://detail.1688.com/offer/${id}.html`,
          title: "女士双肩包", mainImageUrl: `https://img.example.com/${id}.jpg`,
          supplierPriceCny: 62, shippingCostCny: 5, weightKg: 0.9, moq: 1, salesHint: "已售100",
          packageDimensionsCm: { length: 40, width: 30, height: 10 },
          availableSizes: [], coreSizeCoverage: { covered: 0, total: 0, missingSizes: [] },
        }];
      }),
    };
    const run = await createAutoSelectionRun(database, {
      category: "women_bags", strategyId: "shein-us-women-bags",
      keywords: [{ keyword: "women backpack", rankingType: "manual" }],
    }, now);
    const compare = vi.fn(async () => ({
      status: "completed", matchLevel: "exact", ipRisk: "none", visualQuality: "good", diffDirection: "neutral",
      bagChecks: { shape: "match", closure: "match", straps: "match", interior: "match", dimensions: "match" },
    } as const));
    for (let tick = 0; tick < 3; tick++) {
      await processAutoSelectionRuns(database, now, collectionService, {
        throttleMs: 0, candidateBatchSize: 2, vlmReviewer: { model: "test-bag-vl", compare },
      });
    }
    expect(compare).toHaveBeenCalledWith(expect.objectContaining({ category: "women_bags" }));
    const { items } = await listAutoSelectionCandidates(database, { runId: run.runId });
    expect(items).toHaveLength(2);
    expect(items.find((item) => item.competitorProductId === "8001")).toMatchObject({
      recommended: true, shoeType: "backpack", weightKg: 2, forwarderId: yuntu.forwarderId,
      evaluation: { calculations: { totalCostCny: 275, competitorShippingSubsidyCny: 0 } },
    });
    expect(items.find((item) => item.competitorProductId === "8002")).toMatchObject({
      recommended: false, imageDuplicateReviewRequired: true,
      aiScoreDetail: { gateFailures: ["GATE_IMAGE_DUPLICATE_REVIEW_REQUIRED"] },
    });
    const first = await database.queryOne<{ snapshot: string }>(`
      SELECT first_evaluation_json AS snapshot FROM auto_selection_candidates
      WHERE run_id = $1 AND competitor_product_id = '8001'
    `, [run.runId]);
    expect(first?.snapshot && JSON.parse(first.snapshot)).toMatchObject({ recommended: true });
    await updateAutoSelectionCandidate(database, items[0]!.candidateId, { competitorPriceUsd: 30 }, now);
    const after = await database.queryOne<{ snapshot: string }>(`
      SELECT first_evaluation_json AS snapshot FROM auto_selection_candidates
      WHERE run_id = $1 AND competitor_product_id = '8001'
    `, [run.runId]);
    expect(after?.snapshot).toBe(first?.snapshot);
  });

  test.each([
    { failure: "upstream", ticks: 5, matched: 4, remainingErrors: 2 },
    { failure: "images", ticks: 3, matched: 6, remainingErrors: 0 },
  ])("pauses on consecutive $failure failures and retries them on resume", async ({
    failure, ticks, matched, remainingErrors,
  }) => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-breaker-"));
    const now = new Date("2026-12-20T09:00:00.000Z");
    const database = await openAsyncServiceDatabase(
      selectionServiceDefinition,
      { dataDir },
      migrateProductSelections,
    );
    resources.push({
      close: async () => {
        await database.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    let failUpstream = true;
    let attempts = 0;
    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(async () => ({ batchId: "b-breaker" })),
      getBatch: vi.fn(),
      searchSheinCompetitors: vi.fn(async () => [1, 2, 3, 4, 5, 6].map((idx) => ({
        productId: `brk-${idx}`,
        canonicalUrl: `https://us.shein.com/Shoe-p-brk-${idx}.html`,
        title: `Mary Jane Shoe ${idx}`,
        priceUsd: 24,
        reviewCount: 20,
        mainImageUrl: `https://img.ltwebstatic.com/brk-${idx}.jpg`,
        imageDhash: `${idx}`.repeat(16),
        isNewArrival: true,
      }))),
      search1688ByImage: vi.fn(async ({ imageUrl }) => {
        if (failUpstream) {
          if (++attempts === 2 || failure === "images") {
            throw new CollectionCompetitorImageUnavailableError("竞品图片无法下载。");
          }
          throw new Error("1688 page timeout");
        }
        const productId = `168800${/brk-(\d+)/.exec(imageUrl)?.[1]}`;
        return [{
          productId,
          canonicalUrl: `https://detail.1688.com/offer/${productId}.html`,
          title: "玛丽珍单鞋",
          mainImageUrl: "https://cbu01.alicdn.com/ok.jpg",
          supplierPriceCny: 25,
          shippingCostCny: 0,
          weightKg: 0.4,
          moq: 1,
          salesHint: null,
          availableSizes: ["36", "37", "38", "39", "40"],
          coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
        }];
      }),
    };

    const run = await createAutoSelectionRun(database, {
      keywords: [{ keyword: "mary jane", rankingType: "manual" }],
      maxCompetitors: 6,
    }, now);

    // Phase A
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });

    // A missing competitor image breaks the upstream failure streak. The three later failures span worker ticks.
    for (let tick = 0; tick < ticks; tick += 1) {
      await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });
    }
    const paused = (await getAutoSelectionRun(database, run.runId))!;
    expect(paused.status).toBe("paused_auth");
    expect(paused.pausePlatform).toBe("1688");
    expect(paused.pauseReason).toContain("熔断暂停");
    expect(collectionService.search1688ByImage).toHaveBeenCalledTimes(ticks);
    if (failure === "images") expect(paused.pauseReason).toContain("图片无法下载");
    expect(await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 })).toBe(false);
    expect(collectionService.search1688ByImage).toHaveBeenCalledTimes(ticks);

    const beforeResume = await listAutoSelectionCandidates(database, { runId: run.runId });
    expect(beforeResume.items.filter((c) => c.sourcingError !== null)).toHaveLength(ticks - 1);
    expect(beforeResume.items.filter((c) => c.sourcingError === null)).toHaveLength(7 - ticks);

    // Resume retries the interrupted streak and processes the remaining candidate.
    failUpstream = false;
    await resumeAutoSelectionRun(database, run.runId, now);
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0, candidateBatchSize: 5 });
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0, candidateBatchSize: 5 });
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });
    const completed = (await getAutoSelectionRun(database, run.runId))!;
    expect(completed.status).toBe("completed");
    expect(completed.progress.matchedCandidates).toBe(matched);
    expect(completed.progress.failedSourcingCount).toBe(remainingErrors);
  });

  test("refreshes competitor price with forceCleanSession, skips caching suspect price, and clears anomaly gate on manual override", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-refresh-price-"));
    const now = new Date("2026-12-22T10:00:00.000Z");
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
    await createForwarder(database, {
      name: "云途",
      internationalFreightCnyPerKg: 80,
      packingFeeCny: 2,
      operationFeeCny: 4,
      lastMileFeeCny: 42,
      isPrimary: true,
    }, now);

    let nextPrice = 24;
    let nextSuspect = false;
    const searchSheinCompetitors = vi.fn(async () => [
      {
        productId: "424446711",
        goodsSn: "sx260316043533526694264",
        canonicalUrl: "https://us.shein.com/flip-flops-p-424446711.html",
        title: "Women's Summer Square Toe Flip Flops Sandals",
        priceUsd: nextPrice,
        ...(nextSuspect ? { priceSuspect: true } : {}),
        reviewCount: 20,
        mainImageUrl: "https://img.ltwebstatic.com/424446711.jpg",
        isNewArrival: true,
      },
    ]);
    const search1688ByImage = vi.fn(async () => [
      {
        productId: "1048377266186",
        canonicalUrl: "https://detail.1688.com/offer/1048377266186.html",
        title: "方头夹脚人字拖",
        mainImageUrl: "https://cbu01.alicdn.com/1048377266186.jpg",
        supplierPriceCny: 8,
        shippingCostCny: 5,
        weightKg: 0.35,
        moq: 1,
        salesHint: "月销500+",
        availableSizes: ["36", "37", "38", "39", "40"],
        coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
      },
    ]);
    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(),
      getBatch: vi.fn(),
      searchSheinCompetitors,
      search1688ByImage,
    };

    const run = await createAutoSelectionRun(database, {
      keywords: [{ keyword: "flip flops", rankingType: "manual" }],
      maxReviewCount: 2000,
      maxCompetitors: 5,
    }, now);
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });
    await processAutoSelectionRuns(database, now, collectionService, { throttleMs: 0 });

    const [cand] = (await listAutoSelectionCandidates(database, { runId: run.runId })).items;
    expect(cand).toBeDefined();

    // First refresh returns suspect price -> flags gate and skips writing cache
    nextPrice = 28.58;
    nextSuspect = true;
    const suspectRefreshed = await refreshAutoSelectionCandidatePrice(
      database,
      cand!.candidateId,
      now,
      collectionService,
    );
    expect(searchSheinCompetitors).toHaveBeenLastCalledWith({
      keyword: "424446711",
      sort: "recommend",
      limit: 3,
      forceCleanSession: true,
    });
    expect(suspectRefreshed.competitorPriceUsd).toBe(28.58);
    expect(suspectRefreshed.aiScoreDetail?.gateFailures).toContain("GATE_PRICE_ANOMALY_REVIEW_REQUIRED");
    const cachedAfterSuspect = await database.queryOne<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM auto_selection_search_cache WHERE cache_key = $1`,
      ["shein:skc:424446711"],
    );
    expect(cachedAfterSuspect?.cnt).toBe(0);

    // Second refresh returns clean price -> clears gate and writes cache
    nextPrice = 7.31;
    nextSuspect = false;
    const cleanRefreshed = await refreshAutoSelectionCandidatePrice(
      database,
      cand!.candidateId,
      now,
      collectionService,
    );
    expect(cleanRefreshed.competitorPriceUsd).toBe(7.31);
    expect(cleanRefreshed.aiScoreDetail?.gateFailures).not.toContain("GATE_PRICE_ANOMALY_REVIEW_REQUIRED");
    const cachedAfterClean = await database.queryOne<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM auto_selection_search_cache WHERE cache_key = $1`,
      ["shein:skc:424446711"],
    );
    expect(cachedAfterClean?.cnt).toBe(1);

    // Manual override clears anomaly gate and removes SKC cache entry
    const manualUpdated = await updateAutoSelectionCandidate(
      database,
      cand!.candidateId,
      { competitorPriceUsd: 7.5 },
      now,
    );
    expect(manualUpdated.competitorPriceUsd).toBe(7.5);
    expect(manualUpdated.aiScoreDetail?.gateFailures).not.toContain("GATE_PRICE_ANOMALY_REVIEW_REQUIRED");
    const cachedAfterManual = await database.queryOne<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM auto_selection_search_cache WHERE cache_key = $1`,
      ["shein:skc:424446711"],
    );
    expect(cachedAfterManual?.cnt).toBe(0);
  });
});
