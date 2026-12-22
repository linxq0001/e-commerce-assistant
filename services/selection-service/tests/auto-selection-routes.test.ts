import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { createCollectionServiceClient, type CollectionServiceClient } from "../src/collection-service-client.js";
import type { StoreServiceClient } from "../src/store-service-client.js";
import { createSelectionService } from "../src/service.js";
import { SelectionRequestError } from "../src/selection-errors.js";
import { createSelectionWorker } from "../src/worker-runtime.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("auto selection HTTP routes", () => {
  test("refreshes keywords, runs discovery/sourcing, updates supplier/weight, rejects with cooldown, and promotes with backup links", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-routes-"));
    const createBatch = vi.fn(async () => ({ batchId: "batch-auto-1" }));
    const collectionService: CollectionServiceClient = {
      createBatch,
      getBatch: vi.fn(async () => ({ batchId: "batch-auto-1", status: "queued", items: [] })),
      searchSheinCompetitors: vi.fn(async () => [
        {
          productId: "20001",
          canonicalUrl: "https://us.shein.com/Flats-p-20001.html",
          title: "Ballet Flats",
          priceUsd: 24,
          reviewCount: 6,
          mainImageUrl: "https://img.ltwebstatic.com/20001.jpg",
          imageDhash: "0011223344556677",
          isNewArrival: true,
        },
        {
          productId: "20002",
          canonicalUrl: "https://us.shein.com/Sandals-p-20002.html",
          title: "Summer Sandals",
          priceUsd: 22,
          reviewCount: 9,
          mainImageUrl: "https://img.ltwebstatic.com/20002.jpg",
          imageDhash: "8899aabbccddeeff",
          isNewArrival: true,
        },
      ]),
      search1688ByImage: vi.fn(async ({ imageUrl }) => {
        if (imageUrl.includes("20001")) {
          return [
            {
              productId: "70001",
              canonicalUrl: "https://detail.1688.com/offer/70001.html",
              title: "芭蕾单鞋A",
              mainImageUrl: "https://cbu01.alicdn.com/70001.jpg",
              supplierPriceCny: 25,
              shippingCostCny: 4,
              weightKg: null,
              moq: 1,
              salesHint: "已售50",
              availableSizes: ["36", "37", "38", "39", "40"],
              coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
            },
            {
              productId: "70002",
              canonicalUrl: "https://detail.1688.com/offer/70002.html",
              title: "芭蕾单鞋B",
              mainImageUrl: "https://cbu01.alicdn.com/70002.jpg",
              supplierPriceCny: 29,
              shippingCostCny: 0,
              weightKg: 0.42,
              moq: 1,
              salesHint: "已售120",
              availableSizes: ["36", "37", "38", "39", "40"],
              coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
            },
          ];
        }
        return [
          {
            productId: "70003",
            canonicalUrl: "https://detail.1688.com/offer/70003.html",
            title: "夏日凉鞋",
            mainImageUrl: "https://cbu01.alicdn.com/70003.jpg",
            supplierPriceCny: 22,
            shippingCostCny: 5,
            weightKg: 0.45,
            moq: 1,
            salesHint: null,
            availableSizes: ["36", "37", "38", "39"],
            coreSizeCoverage: { covered: 4, total: 5, missingSizes: ["CN40"] },
          },
        ];
      }),
    };

    const storeService: StoreServiceClient = {
      fetchSheinMarketKeywords: vi.fn(async () => ({
        site: "US" as const,
        categoryLabel: "Women Shoes",
        statisticsPeriod: "2026-12-09 ~ 2026-12-15",
        collectedAt: "2026-12-16T00:00:00.000Z",
        popular: [{
          rank: 1, keyword: "ballet flats", translation: "芭蕾鞋", category: "Women Shoes",
          searchPopularity: "9000", searchGrowthRate: "15%", rankingType: "popular" as const,
        }],
        fastGrowing: [{
          rank: 1, keyword: "mesh ballet flats", translation: "网纱芭蕾鞋", category: "Women Shoes",
          searchPopularity: "6500", searchGrowthRate: "210%", rankingType: "fast_growing" as const,
        }],
      })),
    };

    const service = await createSelectionService({
      dataDir,
      token: "selection-secret",
      collectionService,
      storeService,
    });
    const worker = await createSelectionWorker({
      dataDir,
      collectionService,
      publishingService: { claimPublishingDraft: vi.fn() },
      autoSelectionThrottleMs: 0,
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await worker.close();
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const refreshed = await req(baseUrl, "/v1/auto-selection/keywords/refresh", {
      method: "POST",
      body: JSON.stringify({ storeId: "store-1" }),
    });
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toMatchObject({
      source: "store_market_analysis",
      fastGrowing: [{ keyword: "mesh ballet flats" }],
    });

    const kwRes = await req(baseUrl, "/v1/auto-selection/keywords");
    expect(kwRes.status).toBe(200);
    expect(await kwRes.json()).toMatchObject({
      latestSnapshot: { storeId: "store-1" },
      localCsvSnapshot: { source: "csv_import" },
    });

    const createdRun = await req(baseUrl, "/v1/auto-selection/runs", {
      method: "POST",
      body: JSON.stringify({ keywords: [{ keyword: "mesh ballet flats", rankingType: "fast_growing" }] }),
    });
    expect(createdRun.status).toBe(201);
    const { item: run } = await createdRun.json() as { item: { runId: string } };

    await worker.runUntilIdle();

    const runAfter = await (await req(baseUrl, `/v1/auto-selection/runs/${run.runId}`)).json() as {
      item: { status: string; progress: { matchedCandidates: number } };
    };
    expect(runAfter.item.status).toBe("completed");
    expect(runAfter.item.progress.matchedCandidates).toBe(2);

    const candList = await (await req(baseUrl, `/v1/auto-selection/candidates?runId=${run.runId}`)).json() as {
      items: Array<{ candidateId: string; competitorProductId: string; weightEstimated: boolean }>;
    };
    expect(candList.items).toHaveLength(2);
    const flats = candList.items.find((c) => c.competitorProductId === "20001")!;
    const sandals = candList.items.find((c) => c.competitorProductId === "20002")!;
    // Smart supplier selector prefers exact weight (70002) over missing weight (70001)
    expect(flats.weightEstimated).toBe(false);

    // Switch to supplier 0 (70001, missing weight) -> uses estimated weight, then confirm exact weight
    const switchedToEstimated = await req(baseUrl, `/v1/auto-selection/candidates/${flats.candidateId}`, {
      method: "PATCH",
      body: JSON.stringify({ selectedSupplierIndex: 0 }),
    });
    expect(switchedToEstimated.status).toBe(200);
    expect(await switchedToEstimated.json()).toMatchObject({
      item: { supplierProductId: "70001", weightEstimated: true, weightKg: 0.55 },
    });

    const patched = await req(baseUrl, `/v1/auto-selection/candidates/${flats.candidateId}`, {
      method: "PATCH",
      body: JSON.stringify({ selectedSupplierIndex: 1, weightKg: 0.44, productCode: "MJ-70002" }),
    });
    expect(patched.status).toBe(200);
    const patchedJson = await patched.json() as {
      item: {
        supplierProductId: string;
        weightKg: number;
        weightEstimated: boolean;
        productCode: string;
        currentPricingPlan: {
          source: string;
          planName: string;
          quoteUsd: number;
          discountRate: number;
          effectivePriceUsd: number;
          competitorProfitCny: number;
        };
      };
    };
    expect(patchedJson.item).toMatchObject({
      supplierProductId: "70002",
      weightKg: 0.44,
      weightEstimated: false,
      productCode: "MJ-70002",
      currentPricingPlan: {
        source: "default_plan",
        planName: "65% 折扣 · 10% 毛利",
        discountRate: 0.65,
      },
    });
    expect(patchedJson.item.currentPricingPlan.quoteUsd).toBeGreaterThan(0);

    // Promote candidate -> creates product_selections, attaches backup links, queues collection
    const promoted = await req(baseUrl, `/v1/auto-selection/candidates/${flats.candidateId}/promote`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(promoted.status).toBe(201);
    const promotedJson = await promoted.json() as {
      candidate: { reviewStatus: string; promotedSelectionId: string };
      selection: {
        selectionId: string;
        forwarder: { forwarderId: string };
        pricingPlans?: Array<{ planId: string; name: string; discountRate: number; quoteUsd: number; isCurrent: boolean }>;
        backupSupplierProductUrls: string[];
        collection: { batchId: string };
      };
    };
    expect(promotedJson.candidate.reviewStatus).toBe("promoted");
    expect(promotedJson.selection.backupSupplierProductUrls).toEqual(["https://detail.1688.com/offer/70001.html"]);
    expect(promotedJson.selection.collection.batchId).toBe("batch-auto-1");
    expect(createBatch).toHaveBeenCalledWith(["https://detail.1688.com/offer/70002.html"], expect.any(String));

    const plan65 = promotedJson.selection.pricingPlans?.find((p) => p.discountRate === 0.65);
    expect(plan65).toBeTruthy();
    const activatedRes = await req(
      baseUrl,
      `/v1/product-selections/${promotedJson.selection.selectionId}/pricing-plans/${promotedJson.selection.forwarder.forwarderId}`,
      {
        method: "POST",
        body: JSON.stringify({ action: "activate", planId: plan65!.planId }),
      },
    );
    expect(activatedRes.status).toBe(200);
    const refreshedCandidates = await (await req(baseUrl, `/v1/auto-selection/candidates?runId=${run.runId}`)).json() as {
      items: Array<{
        candidateId: string;
        currentPricingPlan: { source: string; planName: string; discountRate: number; quoteUsd: number } | null;
      }>;
    };
    const refreshedFlats = refreshedCandidates.items.find((c) => c.candidateId === flats.candidateId);
    expect(refreshedFlats?.currentPricingPlan).toMatchObject({
      source: "selection_current_plan",
      planName: plan65!.name,
      discountRate: 0.65,
      quoteUsd: Number(plan65!.quoteUsd.toFixed(2)),
    });

    // Reject second candidate -> sets 30-day cooldown
    const rejected = await req(baseUrl, `/v1/auto-selection/candidates/${sandals.candidateId}/reject`, {
      method: "POST",
    });
    expect(rejected.status).toBe(200);
    expect(await rejected.json()).toMatchObject({
      item: {
        reviewStatus: "rejected",
        cooldownUntil: expect.any(String),
      },
    });
  });

  test("creates seeded runs from seller trending products and competitor CSV without calling SHEIN storefront search", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-seeded-"));
    const searchSheinCompetitors = vi.fn<NonNullable<CollectionServiceClient["searchSheinCompetitors"]>>(async () => []);
    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(async () => ({ batchId: "batch-seeded" })),
      getBatch: vi.fn(async () => ({ batchId: "batch-seeded", status: "queued", items: [] })),
      searchSheinCompetitors,
      search1688ByImage: vi.fn(async () => [
        {
          productId: "777001",
          canonicalUrl: "https://detail.1688.com/offer/777001.html",
          title: "水钻芭蕾平底鞋",
          mainImageUrl: "https://cbu01.alicdn.com/777001.jpg",
          supplierPriceCny: 27,
          shippingCostCny: 4,
          weightKg: 0.45,
          moq: 1,
          salesHint: "已售80",
          availableSizes: ["36", "37", "38", "39", "40"],
          coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
        },
      ]),
    };
    const storeService: StoreServiceClient = {
      fetchSheinMarketKeywords: vi.fn(),
      fetchSheinTrendingProducts: vi.fn(async () => ({
        site: "US" as const,
        categoryLabel: "Women Shoes",
        statisticsPeriod: "2026-12-09 ~ 2026-12-15",
        collectedAt: "2026-12-16T00:00:00.000Z",
        items: [
          {
            rank: 1,
            productId: "30001",
            productUrl: "https://us.shein.com/Trending-Flats-p-30001.html",
            title: "Rhinestone Ballet Flats",
            mainImageUrl: "https://img.ltwebstatic.com/30001.jpg",
            priceUsd: 28,
            reviewCount: 0,
            keywords: ["ballet flats"],
            category: "鞋子/女士鞋子/女士单鞋",
            salesTrend: "12",
          },
          {
            rank: 2,
            productId: "30009",
            productUrl: "https://us.shein.com/Insole-p-30009.html",
            title: "鞋跟垫内衬垫片",
            mainImageUrl: "https://img.ltwebstatic.com/30009.jpg",
            priceUsd: null,
            reviewCount: 0,
            keywords: ["insoles"],
            category: "鞋子/鞋配/鞋零配件/鞋垫",
            salesTrend: "5",
          },
        ],
      })),
    };

    const service = await createSelectionService({
      dataDir,
      token: "selection-secret",
      collectionService,
      storeService,
    });
    const worker = await createSelectionWorker({
      dataDir,
      collectionService,
      publishingService: { claimPublishingDraft: vi.fn() },
      autoSelectionThrottleMs: 0,
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await worker.close();
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const trendingRunRes = await req(baseUrl, "/v1/auto-selection/runs/trending-products", {
      method: "POST",
      body: JSON.stringify({ storeId: "store-1", fetchLimit: 50, benchmarkPriceUsd: 28 }),
    });
    expect(trendingRunRes.status).toBe(201);
    const trendingRun = (await trendingRunRes.json() as {
      item: { runId: string; progress: { discoveredCompetitors: number; passedCompetitors: number } };
    }).item;
    expect(trendingRun.progress.discoveredCompetitors).toBe(1);
    expect(trendingRun.progress.passedCompetitors).toBe(1);

    const csvRes = await req(baseUrl, "/v1/auto-selection/runs/import-competitors", {
      method: "POST",
      body: JSON.stringify({
        csvText: [
          "url,title,priceUsd,imageUrl,reviews,keyword",
          "https://us.shein.com/CSV-Sandals-p-30002.html,Platform Summer Sandals,23.5,https://img.ltwebstatic.com/30002.jpg,12,platform sandals",
        ].join("\n"),
      }),
    });
    expect(csvRes.status).toBe(201);
    const csvRun = (await csvRes.json() as { item: { runId: string } }).item;

    await worker.runUntilIdle();
    expect(searchSheinCompetitors).not.toHaveBeenCalled();

    const csvCandidates = await (await req(baseUrl, `/v1/auto-selection/candidates?runId=${csvRun.runId}`)).json() as {
      items: Array<{ competitorProductId: string; supplierProductId: string }>;
    };
    expect(csvCandidates.items).toHaveLength(1);
    expect(csvCandidates.items[0]).toMatchObject({
      competitorProductId: "30002",
      supplierProductId: "777001",
      sourcingError: null,
      recommended: false,
    });

    // Unified run endpoint supports combining includeMarketRanking + dynamic channels without filtering high-review ranking items
    (storeService.fetchSheinTrendingProducts as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      site: "US",
      categoryLabel: "Women Shoes",
      statisticsPeriod: "2026-12-10 ~ 2026-12-16",
      collectedAt: "2026-12-17T00:00:00.000Z",
      items: [
        {
          rank: 5,
          productId: "30010",
          productUrl: "https://us.shein.com/Knee-High-Boots-p-30010.html",
          title: "Luxury Knee High Boots",
          mainImageUrl: "https://img.ltwebstatic.com/30010.jpg",
          priceUsd: 32,
          reviewCount: 420,
          keywords: ["knee high boots"],
          category: "鞋子/女士鞋子/女士时尚靴",
          salesTrend: "上升4名",
        },
      ],
    });
    searchSheinCompetitors.mockResolvedValueOnce([
      {
        productId: "30011",
        canonicalUrl: "https://us.shein.com/New-Ballet-Flats-p-30011.html",
        title: "New Arrival Ballet Flats",
        priceUsd: 22,
        reviewCount: 6,
        mainImageUrl: "https://img.ltwebstatic.com/30011.jpg",
        imageDhash: "1111222233334444",
        isNewArrival: true,
        channel: "new_arrivals",
      },
    ]);

    const combinedRes = await req(baseUrl, "/v1/auto-selection/runs", {
      method: "POST",
      body: JSON.stringify({
        includeMarketRanking: true,
        storeId: "store-1",
        channels: ["new_arrivals"],
        maxReviewCount: 50,
        maxCompetitors: 10,
      }),
    });
    expect(combinedRes.status).toBe(201);
    const combinedRun = (await combinedRes.json() as {
      item: { runId: string; progress: { passedCompetitors: number; totalKeywords: number } };
    }).item;
    expect(combinedRun.progress.passedCompetitors).toBe(1);
    expect(combinedRun.progress.totalKeywords).toBe(1);

    await worker.runUntilIdle();
    const combinedCandidates = await (
      await req(baseUrl, `/v1/auto-selection/candidates?runId=${combinedRun.runId}`)
    ).json() as {
      items: Array<{ competitorProductId: string; sourceKeyword: string; filterStatus: string }>;
    };
    expect(combinedCandidates.items.map((c) => [c.competitorProductId, c.sourceKeyword, c.filterStatus])).toEqual(
      expect.arrayContaining([
        ["30010", "channel:market_ranking", "passed"],
        ["30011", "channel:new_arrivals", "passed"],
      ]),
    );

    // Tiered rejection sets 180-day cooldown for infringement/craft_unsupported and persists rejectionReason
    const c30010 = (await (
      await req(baseUrl, `/v1/auto-selection/candidates?runId=${combinedRun.runId}`)
    ).json() as {
      items: Array<{ candidateId: string; competitorProductId: string; createdAt: string }>;
    }).items.find((c) => c.competitorProductId === "30010")!;
    const rejectLongRes = await req(baseUrl, `/v1/auto-selection/candidates/${c30010.candidateId}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason: "infringement" }),
    });
    expect(rejectLongRes.status).toBe(200);
    const rejectedLong = (await rejectLongRes.json() as {
      item: { reviewStatus: string; rejectionReason: string; cooldownUntil: string };
    }).item;
    expect(rejectedLong.reviewStatus).toBe("rejected");
    expect(rejectedLong.rejectionReason).toBe("infringement");
    const diffDays = (Date.parse(rejectedLong.cooldownUntil) - Date.parse(c30010.createdAt)) / (24 * 60 * 60 * 1000);
    expect(diffDays).toBeGreaterThan(170);
  });

  test("degrades gracefully when market ranking fails alongside other selected channels, but fails when market ranking is the sole source", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-market-fallback-"));
    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(async () => ({ batchId: "batch-fallback-1" })),
      getBatch: vi.fn(async () => ({ batchId: "batch-fallback-1", status: "queued", items: [] })),
      searchSheinCompetitors: vi.fn(async () => [
        {
          productId: "30021",
          canonicalUrl: "https://us.shein.com/Flats-p-30021.html",
          title: "Fallback Ballet Flats",
          priceUsd: 24,
          reviewCount: 6,
          mainImageUrl: "https://img.ltwebstatic.com/30021.jpg",
          imageDhash: "2222333344445555",
          isNewArrival: true,
          channel: "new_arrivals" as const,
        },
      ]),
      search1688ByImage: vi.fn(async () => []),
    };

    const storeService: StoreServiceClient = {
      fetchSheinMarketKeywords: vi.fn(async () => {
        throw new Error("not used");
      }),
      fetchSheinTrendingProducts: vi.fn(async () => {
        throw new SelectionRequestError(
          "store_market_keywords_failed",
          "紫鸟店铺登录已失效，请先在店铺管理重新连接",
          409,
        );
      }),
    };

    const service = await createSelectionService({
      dataDir,
      token: "selection-secret",
      collectionService,
      storeService,
    });
    const worker = await createSelectionWorker({
      dataDir,
      collectionService,
      publishingService: { claimPublishingDraft: vi.fn() },
      autoSelectionThrottleMs: 0,
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await worker.close();
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    // 1) Mixed sources: channels + includeMarketRanking -> creates run with market_ranking marked error + warning
    const degradedRes = await req(baseUrl, "/v1/auto-selection/runs", {
      method: "POST",
      body: JSON.stringify({
        channels: ["new_arrivals"],
        includeMarketRanking: true,
        storeId: "store-1",
        maxReviewCount: 50,
        maxCompetitors: 10,
      }),
    });
    expect(degradedRes.status).toBe(201);
    const degradedBody = await degradedRes.json() as {
      item: {
        runId: string;
        progress: {
          sourceLogs?: Array<{ sourceKey: string; status: string; errorMessage?: string }>;
          warnings?: string[];
        };
      };
    };
    const marketLog = degradedBody.item.progress.sourceLogs?.find((l) => l.sourceKey === "channel:market_ranking");
    expect(marketLog).toMatchObject({
      sourceKey: "channel:market_ranking",
      status: "error",
      errorMessage: "紫鸟店铺登录已失效，请先在店铺管理重新连接",
    });
    expect(degradedBody.item.progress.warnings?.some((w) => w.includes("紫鸟店铺登录已失效"))).toBe(true);

    // 2) Sole source: includeMarketRanking only -> bubbles the real error instead of silent fallback
    const soleRes = await req(baseUrl, "/v1/auto-selection/runs", {
      method: "POST",
      body: JSON.stringify({
        includeMarketRanking: true,
        storeId: "store-1",
        maxReviewCount: 50,
        maxCompetitors: 10,
      }),
    });
    expect(soleRes.status).toBe(409);
    const soleBody = await soleRes.json() as { detail?: string };
    expect(soleBody.detail).toBe("紫鸟店铺登录已失效，请先在店铺管理重新连接");
  });

  test("supports source retry and candidate re-source / manual 1688 URL HTTP endpoints", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "auto-selection-retry-routes-"));
    let returnEmptySearch = true;
    let returnEmpty1688 = true;
    const collectionService: CollectionServiceClient = {
      createBatch: vi.fn(async () => ({ batchId: "b-rt" })),
      getBatch: vi.fn(),
      searchSheinCompetitors: vi.fn(async () =>
        returnEmptySearch
          ? []
          : [
              {
                productId: "rt-1",
                canonicalUrl: "https://us.shein.com/Flats-p-9501.html",
                title: "Women Flats",
                priceUsd: 26,
                reviewCount: 6,
                mainImageUrl: "https://img.ltwebstatic.com/9501.jpg",
                imageDhash: "aaaa111122223333",
                isNewArrival: true,
              },
            ],
      ),
      search1688ByImage: vi.fn(async () =>
        returnEmpty1688
          ? []
          : [
              {
                productId: "88009911",
                canonicalUrl: "https://detail.1688.com/offer/88009911.html",
                title: "重搜女鞋",
                mainImageUrl: "https://cbu01.alicdn.com/9501.jpg",
                supplierPriceCny: 26,
                shippingCostCny: 0,
                weightKg: 0.45,
                moq: 1,
                salesHint: null,
                availableSizes: ["36", "37", "38", "39", "40"],
                coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
              },
            ],
      ),
    };

    const service = await createSelectionService({
      dataDir,
      token: "selection-secret",
      collectionService,
    });
    const worker = await createSelectionWorker({
      dataDir,
      collectionService,
      publishingService: { claimPublishingDraft: vi.fn() },
      autoSelectionThrottleMs: 0,
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await worker.close();
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const created = await req(baseUrl, "/v1/auto-selection/runs", {
      method: "POST",
      body: JSON.stringify({ keywords: [{ keyword: "ballet flats", rankingType: "manual" }] }),
    });
    const { item: run } = await created.json() as { item: { runId: string } };
    await worker.runUntilIdle();

    returnEmptySearch = false;
    const retryRes = await req(baseUrl, `/v1/auto-selection/runs/${run.runId}/sources/retry`, {
      method: "POST",
      body: JSON.stringify({ sourceKey: "keyword:ballet flats" }),
    });
    expect(retryRes.status).toBe(200);
    await worker.runUntilIdle();

    const cands = await (await req(baseUrl, `/v1/auto-selection/candidates?runId=${run.runId}`)).json() as {
      items: Array<{ candidateId: string; sourcingError: string | null }>;
    };
    expect(cands.items).toHaveLength(1);
    expect(cands.items[0]?.sourcingError).toBe("no_1688_matches");

    returnEmpty1688 = false;
    const reSourceRes = await req(baseUrl, `/v1/auto-selection/candidates/${cands.items[0]!.candidateId}/re-source`, {
      method: "POST",
      body: "{}",
    });
    expect(reSourceRes.status).toBe(200);
    expect(await reSourceRes.json()).toMatchObject({
      item: { supplierProductId: "88009911", sourcingError: null },
    });

    const manualRes = await req(baseUrl, `/v1/auto-selection/candidates/${cands.items[0]!.candidateId}`, {
      method: "PATCH",
      body: JSON.stringify({
        supplierProductUrl: "https://detail.1688.com/offer/77665544.html",
        supplierPriceCny: 23,
        weightKg: 0.42,
      }),
    });
    expect(manualRes.status).toBe(200);
    expect(await manualRes.json()).toMatchObject({
      item: { supplierProductId: "77665544", sourcingError: null },
    });
  });

  test("createCollectionServiceClient preserves upstream error detail for 1688 image search failures", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      code: "collection_discovery_failed",
      detail: "fileInput.waitFor: Timeout 15000ms exceeded.",
    }), {
      status: 502,
      headers: { "content-type": "application/problem+json" },
    }));
    const origFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const client = createCollectionServiceClient({ baseUrl: "http://127.0.0.1:4101", token: "tok" });
      await expect(client.search1688ByImage!({ imageUrl: "https://img.example.com/a.jpg" }))
        .rejects.toThrow("fileInput.waitFor: Timeout 15000ms exceeded.");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

function req(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: "Bearer selection-secret",
      "content-type": "application/json",
      ...init?.headers,
    },
  });
}
