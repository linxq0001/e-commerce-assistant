import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { close, listen } from "../../../../tests/support/http-service.js";
import type { CollectionServiceClient } from "../../src/collection-service-client.js";
import type { SettlementFeedbackClient } from "../../src/radar/feedback/settlement-feedback-client.js";
import { createSelectionService } from "../../src/service.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

async function api(baseUrl: string, path: string, init: RequestInit = {}) {
  return await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: "Bearer radar-secret",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
  });
}

describe("Selection Engine v2 /v2/radar HTTP integration", () => {
  test("runs full dual-engine pipeline: CSV import -> niche gating -> Pull & Push hybrid -> Promote -> Watchlist timeline -> Settlement calibration", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "selection-radar-http-"));
    const collectionClient: CollectionServiceClient = {
      async createBatch() {
        return { batchId: "batch-radar-1" };
      },
      async getBatch() {
        return { batchId: "batch-radar-1", status: "queued", items: [{ status: "queued" }] };
      },
    };
    const settlementClient: SettlementFeedbackClient = {
      async fetchOrderProfits() {
        return [
          { productCode: "RADAR-WIN-1", orderCount: 18, revenueCny: 6200, netProfitCny: 2100, netMarginPct: 33.87 },
        ];
      },
      async fetchReturns() {
        return [{ productCode: "RADAR-WIN-1", returnCount: 2 }];
      },
    };

    const service = await createSelectionService({
      dataDir,
      token: "radar-secret",
      collectionService: collectionClient,
      settlementService: settlementClient,
      now: () => new Date("2026-12-18T08:00:00Z"),
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    // 1. Built-in strategy packs & seeded risk rules
    const packsRes = await api(baseUrl, "/v2/radar/strategy-packs");
    expect(packsRes.status).toBe(200);
    const packsBody = (await packsRes.json()) as { items: Array<{ id: string; version: number }> };
    expect(packsBody.items.map((p) => p.id)).toContain("shein-us-women-shoes");
    expect(packsBody.items.map((p) => p.id)).toContain("shein-us-women-apparel");

    // 2. Import SHEIN fast-growing CSV -> verify IP/brand blocking + niche aggregation
    const importRes = await api(baseUrl, "/v2/radar/signals/import", {
      method: "POST",
      body: JSON.stringify({
        strategyPackId: "shein-us-women-shoes",
        format: "shein_fast_growing_csv",
        csvText: [
          "rank,original_search_term,translation,category,search_popularity,search_growth_rate",
          '1,red bottom heels,red bottom heels,Shoes/Women Shoes/Women Pumps,"7500-10,000",25.78%',
          '2,burgundy heels,burgundy heels,Shoes/Women Shoes/Women Pumps,"25,000-50,000",19.38%',
          '3,cuccoo shoes women,cuccoo shoes women,Shoes/Women Shoes/Women Pumps,5000-7500,15.19%',
        ].join("\n"),
      }),
    });
    expect(importRes.status).toBe(201);
    const importBody = (await importRes.json()) as { nicheCount: number; blockedNicheCount: number };
    expect(importBody.nicheCount).toBe(3);
    expect(importBody.blockedNicheCount).toBe(2);

    const nichesRes = await api(baseUrl, "/v2/radar/niches?strategyPackId=shein-us-women-shoes");
    const nichesBody = (await nichesRes.json()) as { items: Array<{ id: string; displayName: string; riskStatus: string }> };
    const burgundyNiche = nichesBody.items.find((n) => n.displayName.includes("burgundy"));
    expect(burgundyNiche?.riskStatus).toBe("clear");

    // 3. Run Pull engine on burgundy niche with competitor + 3 factories + VOC reviews
    const pullRes = await api(baseUrl, "/v2/radar/runs/pull", {
      method: "POST",
      body: JSON.stringify({
        strategyPackId: "shein-us-women-shoes",
        nicheId: burgundyNiche!.id,
        competitors: [
          {
            title: "Burgundy Pointed Toe Bow Kitten Heel Slingback",
            productUrl: "https://us.shein.com/Burgundy-Bow-Kitten-Heel-p-99887766.html",
            imageUrl: "https://img.example.com/burgundy-bow.jpg",
            imageDhash: "a1b2c3d4e5f60718",
            priceUsd: 49.99,
            rating: 4.6,
            reviewCount: 72,
            similarCompetitorCount: 6,
            brandConcentrationCr5: 22,
            suppliers: [
              {
                offerId: "1688-1001",
                offerUrl: "https://detail.1688.com/offer/81001001.html",
                supplierName: "广州实力鞋厂",
                unitCostCny: 36,
                domesticFreightCny: 5,
                moq: 2,
                repeatBuyerRate: 38,
                shipWithinHours: 48,
                availableSizes: ["36", "37", "38", "39", "40", "41", "42", "43"],
                weightGrams: 580,
              },
              {
                offerId: "1688-1002",
                offerUrl: "https://detail.1688.com/offer/81001002.html",
                supplierName: "温州女鞋源头厂",
                unitCostCny: 39,
                domesticFreightCny: 6,
                moq: 3,
                availableSizes: ["36", "37", "38", "39", "40", "41"],
                weightGrams: 600,
              },
            ],
            reviews: [
              { competitorId: "c1", rating: 2, text: "Runs small and narrow at the toe box." },
              { competitorId: "c2", rating: 2, text: "Runs small, recommend sizing up half size." },
              { competitorId: "c1", rating: 5, text: "Gorgeous burgundy bow heel, super comfortable all day!" },
            ],
          },
        ],
      }),
    });
    expect(pullRes.status).toBe(201);
    const pullBody = (await pullRes.json()) as { candidateIds: string[]; createdCount: number };
    expect(pullBody.createdCount).toBe(1);
    const candidateId = pullBody.candidateIds[0]!;

    // 4. Run Push engine on matching image hash -> upgrades candidate to hybrid_verified!
    const pushRes = await api(baseUrl, "/v2/radar/runs/push", {
      method: "POST",
      body: JSON.stringify({
        strategyPackId: "shein-us-women-shoes",
        offers: [
          {
            offerId: "1688-1001",
            offerUrl: "https://detail.1688.com/offer/81001001.html",
            title: "Burgundy Pointed Toe Bow Kitten Heel Slingback",
            imageDhash: "a1b2c3d4e5f60718",
            unitCostCny: 36,
            domesticFreightCny: 5,
            moq: 2,
            availableSizes: ["36", "37", "38", "39", "40", "41", "42", "43"],
            weightGrams: 580,
            benchmarkPriceUsd: 49.99,
            benchmarkProductUrl: "https://us.shein.com/Burgundy-Bow-Kitten-Heel-p-99887766.html",
            benchmarkRating: 4.6,
            benchmarkReviewCount: 72,
            similarCompetitorCount: 6,
          },
        ],
      }),
    });
    expect(pushRes.status).toBe(201);
    const pushBody = (await pushRes.json()) as { upgradedHybridCount: number };
    expect(pushBody.upgradedHybridCount).toBe(1);

    // Verify candidate list contains hybrid_verified + Go verdict + 3x3 matrix + VOC dual table
    const candsRes = await api(baseUrl, "/v2/radar/candidates?strategyPackId=shein-us-women-shoes");
    const candsBody = (await candsRes.json()) as {
      items: Array<{
        id: string;
        engineOrigin: string;
        verdict: string;
        voc: { categoryCommonComplaints: unknown[]; mustHaveSellingPoints: unknown[] } | null;
        profitSimulation: { sensitivityMatrix3x3: unknown[][] };
      }>;
    };
    const cand = candsBody.items.find((c) => c.id === candidateId)!;
    expect(cand.engineOrigin).toBe("hybrid_verified");
    expect(cand.verdict).toBe("go");
    expect(cand.profitSimulation.sensitivityMatrix3x3).toHaveLength(3);
    expect(cand.voc?.categoryCommonComplaints.length).toBeGreaterThan(0);
    expect(cand.voc?.mustHaveSellingPoints.length).toBeGreaterThan(0);

    // 5. Watchlist weekly timeline monitoring
    await api(baseUrl, `/v2/radar/candidates/${candidateId}/watchlist`, { method: "POST", body: "{}" });
    await api(baseUrl, "/v2/radar/watchlist/snapshots", {
      method: "POST",
      body: JSON.stringify({
        candidateId,
        observedDate: "2026-12-10",
        priceUsd: 49.99,
        rating: 4.5,
        reviewCount: 70,
        negativeReviewRatePct: 18,
      }),
    });
    const snap2Res = await api(baseUrl, "/v2/radar/watchlist/snapshots", {
      method: "POST",
      body: JSON.stringify({
        candidateId,
        observedDate: "2026-12-17",
        priceUsd: 49.99,
        rating: 4.4,
        reviewCount: 95,
        negativeReviewRatePct: 19.5,
      }),
    });
    expect(snap2Res.status).toBe(201);
    expect((await snap2Res.json() as { windowSignal: string }).windowSignal).toBe("opening_alert");

    // 6. Promote to formal product_selections record
    const promoteRes = await api(baseUrl, `/v2/radar/candidates/${candidateId}/promote`, {
      method: "POST",
      body: JSON.stringify({ productCode: "RADAR-WIN-1", triggerCollection: false }),
    });
    expect(promoteRes.status).toBe(200);
    const promoteBody = (await promoteRes.json()) as { selectionId: string; reviewStatus: string };
    expect(promoteBody.reviewStatus).toBe("promoted");
    expect(promoteBody.selectionId).toBeTruthy();

    // 7. Settlement closed-loop calibration proposal & apply
    const calRes = await api(baseUrl, "/v2/radar/calibration/proposals", {
      method: "POST",
      body: JSON.stringify({ strategyPackId: "shein-us-women-shoes" }),
    });
    expect(calRes.status).toBe(201);
    const calBody = (await calRes.json()) as { id: string; sampleSelectionCount: number; performanceSummary: { avgRealizedMarginPct: number } };
    expect(calBody.sampleSelectionCount).toBe(1);
    expect(calBody.performanceSummary.avgRealizedMarginPct).toBeCloseTo(33.87, 1);

    const applyRes = await api(baseUrl, `/v2/radar/calibration/proposals/${calBody.id}/apply`, {
      method: "POST",
      body: "{}",
    });
    expect(applyRes.status).toBe(200);
    expect(await applyRes.json()).toMatchObject({ applied: true, newVersion: 2 });
  });
});
