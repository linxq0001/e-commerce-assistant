import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { seedForwarderQuote, type ForwarderRecord } from "../../src/forwarders.js";
import { analyzeReviewsHeuristically } from "../../src/radar/ai/voc-analyzer.js";
import {
  createSheinMarketConnector,
  parseSheinSearchRankingCsv,
  resolveDefaultOperationsDataDir,
} from "../../src/radar/connectors/shein-market-connector.js";
import { parseThirdPartyCsvImport } from "../../src/radar/connectors/third-party-import-connector.js";
import { evaluateDataCompleteness, missing, observed } from "../../src/radar/data-discipline.js";
import { rankSupplierOffers } from "../../src/radar/engines/supplier-scorer.js";
import { computeCalibrationProposal } from "../../src/radar/feedback/weight-calibrator.js";
import { evaluateWindowSignal } from "../../src/radar/monitors/watchlist-monitor.js";
import {
  aggregateSignalsIntoNiches,
  computeSeasonalityStability,
  normalizeCrossLanguageTerm,
} from "../../src/radar/niche-aggregator.js";
import type { RiskRuleRecord } from "../../src/radar/risk-rules.js";
import { evaluateHardGates } from "../../src/radar/scoring/hard-gate.js";
import { simulateFullChainProfit } from "../../src/radar/scoring/profit-simulator.js";
import { scoreRadarCandidate } from "../../src/radar/scoring/scoring-engine.js";
import { SHEIN_US_WOMEN_SHOES_PACK } from "../../src/radar/strategy-packs.js";
import { computeVisualComboTrends } from "../../src/radar/visual-combo-tracker.js";

const DEFAULT_FORWARDER: ForwarderRecord = {
  forwarderId: "fwd-1",
  name: "主货代",
  ...seedForwarderQuote,
  enabled: true,
  isPrimary: true,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

const SEED_RULES: RiskRuleRecord[] = [
  {
    id: "r1",
    strategyPackId: SHEIN_US_WOMEN_SHOES_PACK.id,
    ruleType: "trademark_term",
    pattern: "red bottom",
    matchMode: "token",
    severity: "block",
    note: "Louboutin IP",
    enabled: true,
    createdAt: "2026-01-01T00:00:00Z",
  },
  {
    id: "r2",
    strategyPackId: SHEIN_US_WOMEN_SHOES_PACK.id,
    ruleType: "self_brand_term",
    pattern: "cuccoo",
    matchMode: "token",
    severity: "block",
    note: "SHEIN self-owned brand",
    enabled: true,
    createdAt: "2026-01-01T00:00:00Z",
  },
];

describe("radar core engines", () => {
  test("strict data discipline blocks Go verdict when critical fields are missing", () => {
    const report = evaluateDataCompleteness({
      critical: {
        demandIndex: observed(82, "shein", "2026-12-01T00:00:00Z"),
        benchmarkPriceUsd: missing("竞品售价缺失"),
      },
      optional: {
        weightGrams: observed(600, "1688", "2026-12-01T00:00:00Z"),
      },
    });
    expect(report.allowsGoVerdict).toBe(false);
    expect(report.missingCriticalFields).toEqual(["benchmarkPriceUsd"]);
    expect(report.completenessRatio).toBeCloseTo(2 / 3, 2);
  });

  test("normalizes Spanish US terms, parses SHEIN CSV, blocks IP/self-brand niches, and penalizes single-month spikes", () => {
    const es = normalizeCrossLanguageTerm("botas para mujer");
    expect(es.isSpanishOrigin).toBe(true);
    expect(es.englishTerm).toBe("women boots");

    const sheinCsv = [
      "rank,original_search_term,translation,category,search_popularity,search_growth_rate",
      '1,red bottom heels,red bottom heels,Shoes/Women Shoes/Women Pumps,"7500-10,000",25.78%',
      '2,cuccoo shoes women,cuccoo shoes women,Shoes/Women Shoes/Women Pumps,5000-7500,15.19%',
      '3,cowgirl boots women,cowgirl boots women,Shoes/Women Shoes/Women Western Boots,"10,000-25,000",18.52%',
      '4,botas para mujer,women boots,Shoes/Women Shoes/Women Boots,"100,000-250,000",15.30%',
    ].join("\n");

    const parsed = parseSheinSearchRankingCsv(sheinCsv, "fast_growing");
    expect(parsed).toHaveLength(4);
    expect(parsed[2]!.searchVolumeMid).toBe(17500);

    const sellerSpriteCsv = [
      "keyword,monthly_search_volume,growth_rate,title_coverage",
      "cowgirl boots women,24000,22%,18%",
    ].join("\n");
    const ssParsed = parseThirdPartyCsvImport(sellerSpriteCsv, "sellersprite_csv");

    const niches = aggregateSignalsIntoNiches(
      [...parsed, ...ssParsed.items],
      SHEIN_US_WOMEN_SHOES_PACK,
      SEED_RULES,
      new Date("2026-08-01T00:00:00Z"),
    );

    const redBottom = niches.find((n) => n.displayName.includes("red bottom"));
    const cuccoo = niches.find((n) => n.displayName.includes("cuccoo"));
    const cowgirl = niches.find((n) => n.displayName.includes("cowgirl"));

    expect(redBottom?.riskStatus).toBe("blocked_ip");
    expect(redBottom?.nicheOpportunityScore).toBe(0);
    expect(cuccoo?.riskStatus).toBe("blocked_brand");
    expect(cuccoo?.nicheOpportunityScore).toBe(0);

    expect(cowgirl?.riskStatus).toBe("clear");
    expect(cowgirl?.externalConvergenceScore).toBeGreaterThan(0);
    expect(cowgirl?.topCompetitorCoveragePct).toBe(18);
    expect(cowgirl?.lifecycleStage).toBe("seasonal_upcoming"); // Aug + 45d -> Sep peak for western boots

    // Single-month holiday spike vs steady 12m demand
    const spikeStability = computeSeasonalityStability([5, 5, 5, 5, 5, 5, 5, 5, 5, 10, 20, 100])!;
    const steadyStability = computeSeasonalityStability([70, 75, 80, 72, 68, 74, 78, 82, 79, 75, 73, 76])!;
    expect(spikeStability).toBeLessThan(35);
    expect(steadyStability).toBeGreaterThan(80);
  });

  test("tracks 2-3 tuple visual element combinations and week-over-week slope", () => {
    const prevCounts = new Map<string, number>([
      ["colorFamily:burgundy+decorElements:bow", 2],
      ["colorFamily:burgundy+decorElements:bow+toeShape:pointed_toe", 1],
    ]);
    const trends = computeVisualComboTrends({
      strategyPackId: SHEIN_US_WOMEN_SHOES_PACK.id,
      weekStart: "2026-12-14",
      previousWeekCounts: prevCounts,
      currentSamples: [
        { axes: { colorFamily: "burgundy", decorElements: ["bow"], toeShape: "pointed_toe" }, priceUsd: 34 },
        { axes: { colorFamily: "burgundy", decorElements: ["bow"], toeShape: "pointed_toe" }, priceUsd: 36 },
        { axes: { colorFamily: "burgundy", decorElements: ["bow"], toeShape: "pointed_toe" }, priceUsd: 38 },
        { axes: { colorFamily: "burgundy", decorElements: ["bow"], toeShape: "almond_toe" }, priceUsd: 32 },
      ],
    });
    const triple = trends.find((t) => t.comboKey === "colorFamily:burgundy+decorElements:bow+toeShape:pointed_toe");
    expect(triple?.comboArity).toBe(3);
    expect(triple?.itemCount).toBe(3);
    expect(triple?.wowSlopePct).toBe(200);
    expect(triple?.avgPriceUsd).toBe(36);
  });

  test("computes volumetric weight, PP-code floor, and 3x3 sensitivity profit matrix", () => {
    const sim = simulateFullChainProfit({
      strategyPack: SHEIN_US_WOMEN_SHOES_PACK,
      targetPriceUsd: 42,
      unitCostCny: 38,
      domesticFreightCny: 6,
      weightGrams: 550,
      dimensionsCm: { length: 32, width: 22, height: 12 }, // volumetric = 8448/6000 = 1.408kg > 0.55kg
      forwarders: [DEFAULT_FORWARDER],
    });

    expect(sim.canSimulate).toBe(true);
    expect(sim.bestForwarder?.volumetricWeightKg).toBeCloseTo(1.408, 2);
    expect(sim.bestForwarder?.billableWeightKg).toBeCloseTo(1.408, 2);
    expect(sim.bestForwarder?.volumetricRatio).toBeGreaterThan(2.2);
    expect(sim.bestForwarder?.ppCodeBreakevenUsd).not.toBeNull();
    expect(sim.sensitivityMatrix3x3).toHaveLength(3);
    expect(sim.sensitivityMatrix3x3[0]).toHaveLength(3);
  });

  test("enforces multiplicative-ratio bottleneck effect, hard gates, and US size coverage", () => {
    const suppliers = rankSupplierOffers(
      [
        {
          offerId: "1688-a",
          offerUrl: "https://detail.1688.com/offer/1001.html",
          unitCostCny: 36,
          domesticFreightCny: 5,
          moq: 2,
          repeatBuyerRate: 35,
          shipWithinHours: 48,
          availableSizes: ["36", "37", "38", "39", "40", "41", "42", "43"],
          weightGrams: 580,
        },
        {
          offerId: "1688-b",
          offerUrl: "https://detail.1688.com/offer/1002.html",
          unitCostCny: 34,
          domesticFreightCny: 5,
          moq: 2,
          availableSizes: ["36", "37"], // missing big US sizes
          weightGrams: 580,
        },
      ],
      SHEIN_US_WOMEN_SHOES_PACK,
    );
    expect(suppliers[0]!.offerId).toBe("1688-a");
    expect(suppliers[0]!.usSizeCoverageRatio).toBe(1);
    expect(suppliers[1]!.usSizeCoverageRatio).toBeLessThan(0.5);

    const healthySim = simulateFullChainProfit({
      strategyPack: SHEIN_US_WOMEN_SHOES_PACK,
      targetPriceUsd: 52,
      unitCostCny: 36,
      domesticFreightCny: 5,
      weightGrams: 580,
      forwarders: [DEFAULT_FORWARDER],
    });
    const healthyGate = evaluateHardGates({
      strategyPack: SHEIN_US_WOMEN_SHOES_PACK,
      title: "Burgundy Pointed Toe Bow Kitten Heel Slingback",
      riskRules: SEED_RULES,
      storeDedupe: { status: "none", matchedSelectionId: null, reason: null },
      profitSimulation: healthySim,
      similarCompetitorCount: 8,
      brandConcentrationCr5: 25,
      benchmarkRating: 4.6,
      benchmarkReviewCount: 85,
      suppliers,
    });
    expect(healthyGate.status).toBe("passed");

    const now = new Date("2026-12-18T00:00:00Z");
    const goodScore = scoreRadarCandidate({
      strategyPack: SHEIN_US_WOMEN_SHOES_PACK,
      hardGate: healthyGate,
      nicheDemandIndex: observed(85, "shein", now.toISOString()),
      nicheMomentumIndex: observed(88, "shein", now.toISOString()),
      blueOceanGapScore: observed(80, "shein", now.toISOString()),
      visualComboSlopePct: observed(120, "combos", now.toISOString()),
      lifecycleStage: "rising",
      similarCompetitorCount: observed(8, "shein", now.toISOString()),
      benchmarkReviewCount: observed(85, "shein", now.toISOString()),
      benchmarkRating: observed(4.6, "shein", now.toISOString()),
      brandConcentrationCr5: observed(25, "ss", now.toISOString()),
      profitSimulation: healthySim,
      suppliers,
      ipRiskLevel: "none",
      vocSevereReturnDriverCount: 0,
      now,
    });
    expect(goodScore.verdict).toBe("go");
    expect(goodScore.opportunityScore).toBeGreaterThanOrEqual(72);

    // Same candidate missing demandIndex -> strictly capped at watch (never Go)
    const missingDemandScore = scoreRadarCandidate({
      strategyPack: SHEIN_US_WOMEN_SHOES_PACK,
      hardGate: healthyGate,
      nicheDemandIndex: missing("未观测搜索热度"),
      nicheMomentumIndex: observed(88, "shein", now.toISOString()),
      blueOceanGapScore: observed(80, "shein", now.toISOString()),
      visualComboSlopePct: observed(120, "combos", now.toISOString()),
      lifecycleStage: "rising",
      similarCompetitorCount: observed(8, "shein", now.toISOString()),
      benchmarkReviewCount: observed(85, "shein", now.toISOString()),
      benchmarkRating: observed(4.6, "shein", now.toISOString()),
      brandConcentrationCr5: observed(25, "ss", now.toISOString()),
      profitSimulation: healthySim,
      suppliers,
      ipRiskLevel: "none",
      vocSevereReturnDriverCount: 0,
      now,
    });
    expect(missingDemandScore.verdict).not.toBe("go");
  });

  test("extracts VOC dual table separating category common complaints, unique weaknesses, and 5-star must-haves", () => {
    const voc = analyzeReviewsHeuristically([
      { competitorId: "comp-1", rating: 2, text: "Cute boots but runs small and very narrow around toes, had to size up." },
      { competitorId: "comp-2", rating: 1, text: "Too small for standard US 8, runs small and pinches." },
      { competitorId: "comp-1", rating: 2, text: "The zipper broke on day two and smelled like cheap glue." },
      { competitorId: "comp-1", rating: 5, text: "Gorgeous look, super comfortable all day and true to size!" },
      { competitorId: "comp-2", rating: 5, text: "Stunning design, lightweight and great quality for the price." },
    ]);

    expect(voc.categoryCommonComplaints.some((c) => c.topic.includes("尺码偏小"))).toBe(true);
    expect(voc.competitorUniqueWeaknesses.some((w) => w.competitorId === "comp-1" && w.topic.includes("拉链"))).toBe(true);
    expect(voc.mustHaveSellingPoints.length).toBeGreaterThanOrEqual(2);
    expect(voc.listingCopyHints.length).toBeGreaterThan(0);
  });

  test("evaluates watchlist timeline entry-window signals and bounded closed-loop weight calibration", () => {
    const opening = evaluateWindowSignal(
      { priceUsd: 39.9, reviewCount: 100, negativeReviewRatePct: 18 },
      { priceUsd: 39.5, reviewCount: 125, negativeReviewRatePct: 19 },
    );
    expect(opening.windowSignal).toBe("opening_alert");

    const closing = evaluateWindowSignal(
      { priceUsd: 39.9, reviewCount: 100, negativeReviewRatePct: 20 },
      { priceUsd: 39.9, reviewCount: 130, negativeReviewRatePct: 14 },
    );
    expect(closing.windowSignal).toBe("closing_warning");

    const proposal = computeCalibrationProposal({
      strategyPack: SHEIN_US_WOMEN_SHOES_PACK,
      periodStart: "2026-11-01",
      periodEnd: "2026-12-01",
      rejectionCounts: { low_margin: 6, high_return_risk: 4 },
      samples: [
        {
          candidateId: "c1",
          productCode: "P1",
          engineOrigin: "hybrid_verified",
          predictedMarginPct: 30,
          realizedMarginPct: 34,
          realizedReturnRate: 0.12,
          orderCount: 20,
          dimensionScores: { demand: 85, momentum: 80, competition: 75, economics: 90, supply: 80, fitRisk: 85 },
          visualDnaTags: ["colorFamily:burgundy", "decorElements:bow"],
        },
        {
          candidateId: "c2",
          productCode: "P2",
          engineOrigin: "market_pull",
          predictedMarginPct: 28,
          realizedMarginPct: 12,
          realizedReturnRate: 0.28,
          orderCount: 10,
          dimensionScores: { demand: 90, momentum: 85, competition: 50, economics: 45, supply: 55, fitRisk: 40 },
          visualDnaTags: ["upperMaterial:patent_leather"],
        },
      ],
    });

    const sum = Object.values(proposal.proposedWeights).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 3);
    expect(proposal.proposedWeights.economics).toBeGreaterThan(proposal.currentWeights.economics);
    expect(proposal.proposedWeights.fitRisk).toBeGreaterThan(proposal.currentWeights.fitRisk);
    expect(proposal.performanceSummary.topWinningDnaTags[0]?.tag).toContain("burgundy");
  });

  test("resolves docs/operations/data from workspace subdirs and loads local SHEIN CSV signals", async () => {
    const resolvedDir = resolveDefaultOperationsDataDir(
      undefined,
      resolve(process.cwd(), "services/selection-service"),
    );
    expect(resolvedDir).toMatch(/docs[/\\]operations[/\\]data$/);

    const connector = createSheinMarketConnector({ operationsDataDir: resolvedDir });
    const result = await connector.fetchSignals({
      strategyPack: SHEIN_US_WOMEN_SHOES_PACK,
      now: new Date("2026-12-18T00:00:00Z"),
      options: { mode: "local_csv" },
    });
    expect(result.status).not.toBe("failed");
    expect(result.items.length).toBeGreaterThan(0);
  });

  test("auto-resolves connected store in live_store mode when storeId is omitted and fails clearly without stores", async () => {
    const resolvedStoreIds: string[] = [];
    const connectorWithStores = createSheinMarketConnector({
      storeService: {
        async listStores() {
          return [
            { storeId: "s-offline", name: "Offline", platform: "shein-us-marketplace", platformStoreId: "1", connectionStatus: "needs_login" },
            { storeId: "s-live", name: "Live", platform: "shein-us-marketplace", platformStoreId: "2", connectionStatus: "connected" },
          ];
        },
        async fetchSheinMarketKeywords(storeId) {
          resolvedStoreIds.push(storeId);
          return {
            site: "US",
            categoryLabel: "Women Shoes",
            statisticsPeriod: "2026-12-11 ~ 2026-12-17",
            collectedAt: "2026-12-18T00:00:00Z",
            popular: [
              {
                rank: 1,
                keyword: "kitten heels",
                translation: "kitten heels",
                category: "Women Shoes",
                searchPopularity: "10000",
                searchGrowthRate: "15%",
                rankingType: "popular",
              },
            ],
            fastGrowing: [],
          };
        },
      },
    });

    const liveResult = await connectorWithStores.fetchSignals({
      strategyPack: SHEIN_US_WOMEN_SHOES_PACK,
      now: new Date("2026-12-18T00:00:00Z"),
      options: { mode: "live_store" },
    });
    expect(liveResult.status).toBe("completed");
    expect(resolvedStoreIds).toEqual(["s-live"]);
    expect(liveResult.items).toHaveLength(1);

    const connectorEmpty = createSheinMarketConnector({
      storeService: {
        async listStores() {
          return [];
        },
        async fetchSheinMarketKeywords() {
          throw new Error("should not be called");
        },
      },
    });
    const emptyResult = await connectorEmpty.fetchSignals({
      strategyPack: SHEIN_US_WOMEN_SHOES_PACK,
      now: new Date("2026-12-18T00:00:00Z"),
      options: { mode: "live_store" },
    });
    expect(emptyResult.status).toBe("failed");
    expect(emptyResult.errorMessage).toContain("未找到可用的已绑定紫鸟店铺");
  });
});
