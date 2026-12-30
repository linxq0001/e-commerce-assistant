import { createHash, randomUUID } from "node:crypto";
import type { SchemaQueryable } from "../../../../db/schema-db.js";
import type { SelectionCollectionPort } from "../../ports.js";
import { readForwarderDirectory } from "../../forwarders.js";
import { createVocAnalyzer, type CompetitorReviewSample, type VocAnalyzer } from "../ai/voc-analyzer.js";
import { createVisualDnaExtractor, type VisualDnaExtractor } from "../ai/visual-dna-extractor.js";
import { missing, observed } from "../data-discipline.js";
import { listRiskRules } from "../risk-rules.js";
import { evaluateHardGates } from "../scoring/hard-gate.js";
import { simulateFullChainProfit } from "../scoring/profit-simulator.js";
import { scoreRadarCandidate } from "../scoring/scoring-engine.js";
import type { CategoryStrategyPack } from "../strategy-packs.js";
import { buildElementCombos, refreshVisualComboTrends, type VisualDnaSample } from "../visual-combo-tracker.js";
import { checkInStoreDuplicate } from "./store-dedupe-checker.js";
import { rankSupplierOffers, type SupplierOfferInput } from "./supplier-scorer.js";

export interface PullCompetitorSeed {
  title: string;
  productUrl?: string | null;
  imageUrl?: string | null;
  imageDhash?: string | null;
  priceUsd?: number | null;
  rating?: number | null;
  reviewCount?: number | null;
  similarCompetitorCount?: number | null;
  brandConcentrationCr5?: number | null;
  suppliers?: SupplierOfferInput[];
  reviews?: CompetitorReviewSample[];
}

export interface PushSupplierSeed {
  offerId: string;
  offerUrl: string;
  title: string;
  supplierName?: string | null;
  imageUrl?: string | null;
  imageDhash?: string | null;
  unitCostCny: number;
  domesticFreightCny?: number | null;
  moq?: number | null;
  repeatBuyerRate?: number | null;
  shipWithinHours?: number | null;
  availableSizes?: readonly string[];
  weightGrams?: number | null;
  dimensionsCm?: { length: number; width: number; height: number } | null;
  // Optional observed market benchmark override when already fetched
  benchmarkPriceUsd?: number | null;
  benchmarkProductUrl?: string | null;
  benchmarkRating?: number | null;
  benchmarkReviewCount?: number | null;
  similarCompetitorCount?: number | null;
}

export interface DualEngineDependencies {
  collectionService?: SelectionCollectionPort;
  visualExtractor?: VisualDnaExtractor;
  vocAnalyzer?: VocAnalyzer;
  now?: () => Date;
}

interface NicheRow {
  id: string;
  clusterKey: string;
  displayName: string;
  canonicalKeywords: string[];
  lifecycleStage: "emerging" | "rising" | "seasonal_upcoming" | "peak" | "declining";
  demandIndex: number;
  momentumIndex: number;
  blueOceanGapScore: number;
  weightedSearchVolume: number | null;
  riskStatus: string;
}

async function loadActiveNiches(database: SchemaQueryable, strategyPackId: string, nicheId?: string): Promise<NicheRow[]> {
  const rows = nicheId
    ? await database.query<Record<string, unknown>>(
      `
        SELECT id, cluster_key AS "clusterKey", display_name AS "displayName",
          canonical_keywords AS "canonicalKeywords", lifecycle_stage AS "lifecycleStage",
          demand_index AS "demandIndex", momentum_index AS "momentumIndex",
          blue_ocean_gap_score AS "blueOceanGapScore", weighted_search_volume AS "weightedSearchVolume",
          risk_status AS "riskStatus"
        FROM radar_opportunity_niches
        WHERE strategy_pack_id = $1 AND id = $2
      `,
      [strategyPackId, nicheId],
    )
    : await database.query<Record<string, unknown>>(
      `
        SELECT id, cluster_key AS "clusterKey", display_name AS "displayName",
          canonical_keywords AS "canonicalKeywords", lifecycle_stage AS "lifecycleStage",
          demand_index AS "demandIndex", momentum_index AS "momentumIndex",
          blue_ocean_gap_score AS "blueOceanGapScore", weighted_search_volume AS "weightedSearchVolume",
          risk_status AS "riskStatus"
        FROM radar_opportunity_niches
        WHERE strategy_pack_id = $1 AND risk_status NOT LIKE 'blocked%'
        ORDER BY niche_opportunity_score DESC
        LIMIT 20
      `,
      [strategyPackId],
    );

  return rows.map((row) => ({
    id: String(row.id),
    clusterKey: String(row.clusterKey),
    displayName: String(row.displayName),
    canonicalKeywords: Array.isArray(row.canonicalKeywords) ? row.canonicalKeywords.map(String) : [],
    lifecycleStage: String(row.lifecycleStage) as NicheRow["lifecycleStage"],
    demandIndex: Number(row.demandIndex ?? 0),
    momentumIndex: Number(row.momentumIndex ?? 0),
    blueOceanGapScore: Number(row.blueOceanGapScore ?? 0),
    weightedSearchVolume: row.weightedSearchVolume !== null && row.weightedSearchVolume !== undefined
      ? Number(row.weightedSearchVolume)
      : null,
    riskStatus: String(row.riskStatus),
  }));
}

async function loadRisingCombosMap(database: SchemaQueryable, strategyPackId: string): Promise<Map<string, number>> {
  const rows = await database.query<{ comboKey: string; wowSlopePct: number | null }>(
    `
      SELECT combo_key AS "comboKey", wow_slope_pct AS "wowSlopePct"
      FROM radar_visual_combo_trends
      WHERE strategy_pack_id = $1
      ORDER BY week_start DESC, wow_slope_pct DESC NULLS LAST
      LIMIT 150
    `,
    [strategyPackId],
  );
  const map = new Map<string, number>();
  for (const row of rows) {
    if (!map.has(row.comboKey) && row.wowSlopePct !== null && row.wowSlopePct !== undefined) {
      map.set(row.comboKey, Number(row.wowSlopePct));
    }
  }
  return map;
}

function buildClusterDedupeKey(strategyPackId: string, title: string, dnaAxes: Record<string, string | string[]>, imageHash?: string | null): string {
  if (imageHash) {
    return createHash("sha256").update(`${strategyPackId}:img:${imageHash.slice(0, 12)}`).digest("hex").slice(0, 20);
  }
  const dnaSignature = Object.entries(dnaAxes)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(",") : v}`)
    .join("|");
  return createHash("sha256")
    .update(`${strategyPackId}:${dnaSignature || title.toLowerCase().slice(0, 80)}`)
    .digest("hex")
    .slice(0, 20);
}

export async function runMarketPullEngine(
  database: SchemaQueryable,
  strategyPack: CategoryStrategyPack,
  input: {
    nicheId?: string;
    limit?: number;
    competitors?: PullCompetitorSeed[];
  },
  deps: DualEngineDependencies = {},
): Promise<{ candidateIds: string[]; createdCount: number; upgradedHybridCount: number }> {
  const now = (deps.now ?? (() => new Date()))();
  const nowIso = now.toISOString();
  const visualExtractor = deps.visualExtractor ?? createVisualDnaExtractor();
  const vocAnalyzer = deps.vocAnalyzer ?? createVocAnalyzer();
  const riskRules = await listRiskRules(database, strategyPack.id);
  const forwarderDir = await readForwarderDirectory(database);
  const niches = await loadActiveNiches(database, strategyPack.id, input.nicheId);
  const targetNiche = niches[0] ?? null;

  let competitors: PullCompetitorSeed[] = input.competitors ? [...input.competitors] : [];

  // Fallback 1: Pull trending product signals already ingested from SHEIN Market Analysis / 3rd party CSV
  if (competitors.length === 0) {
    const productSignals = await database.query<Record<string, unknown>>(
      `
        SELECT i.raw_term AS "title", i.detail_url AS "productUrl", i.image_url AS "imageUrl",
          i.price_usd AS "priceUsd", i.metrics_json AS "metricsJson"
        FROM radar_signal_items i
        INNER JOIN radar_signal_snapshots s ON s.id = i.snapshot_id
        WHERE s.strategy_pack_id = $1 AND i.signal_kind = 'product'
        ORDER BY i.rank ASC NULLS LAST, i.created_at DESC
        LIMIT $2
      `,
      [strategyPack.id, input.limit ?? 10],
    );
    competitors = productSignals.map((row) => {
      const m = (row.metricsJson && typeof row.metricsJson === "object" ? row.metricsJson : {}) as Record<string, unknown>;
      return {
        title: String(row.title ?? "Untitled product"),
        productUrl: row.productUrl ? String(row.productUrl) : null,
        imageUrl: row.imageUrl ? String(row.imageUrl) : null,
        priceUsd: row.priceUsd !== null && row.priceUsd !== undefined ? Number(row.priceUsd) : null,
        rating: typeof m.rating === "number" ? m.rating : null,
        reviewCount: typeof m.reviewCount === "number" ? m.reviewCount : null,
      };
    });
  }

  // Fallback 2: Live SHEIN search via collectionService when keyword niche exists
  if (competitors.length === 0 && targetNiche && deps.collectionService?.searchSheinCompetitors) {
    try {
      const found = await deps.collectionService.searchSheinCompetitors({
        keyword: targetNiche.displayName,
        category: strategyPack.categoryCode,
        sort: "recommend",
        limit: input.limit ?? 8,
      });
      competitors = found.map((item) => ({
        title: item.title,
        productUrl: item.canonicalUrl,
        imageUrl: item.mainImageUrl,
        imageDhash: item.imageDhash ?? null,
        priceUsd: item.priceUsd,
        reviewCount: item.reviewCount,
        similarCompetitorCount: found.length,
      }));
    } catch {
      // Live browser search unavailable — do not fabricate competitors
    }
  }

  const dnaSamples: VisualDnaSample[] = [];
  const extractedList: Array<{ seed: PullCompetitorSeed; dna: Awaited<ReturnType<VisualDnaExtractor["extract"]>> }> = [];

  for (const seed of competitors.slice(0, input.limit ?? 12)) {
    const dna = await visualExtractor.extract({
      strategyPack,
      imageUrl: seed.imageUrl ?? null,
      title: seed.title,
      database,
    });
    dnaSamples.push({ axes: dna.axes, priceUsd: seed.priceUsd ?? null, imageUrl: seed.imageUrl ?? null });
    extractedList.push({ seed, dna });
  }

  if (dnaSamples.length > 0) {
    await refreshVisualComboTrends(database, strategyPack.id, dnaSamples, now);
  }
  const risingCombos = await loadRisingCombosMap(database, strategyPack.id);

  const candidateIds: string[] = [];
  let createdCount = 0;
  let upgradedHybridCount = 0;

  for (const { seed, dna } of extractedList) {
    let rawOffers: SupplierOfferInput[] = seed.suppliers ? [...seed.suppliers] : [];
    if (rawOffers.length === 0 && seed.imageUrl && deps.collectionService?.search1688ByImage) {
      try {
        const shouldUseCloudEnrich = Boolean(deps.collectionService.enrich1688Suppliers);
        let matches = await deps.collectionService.search1688ByImage({
          imageUrl: seed.imageUrl,
          limit: 6,
          ...(shouldUseCloudEnrich ? { enrichDetails: false } : {}),
        });
        if (shouldUseCloudEnrich && matches.length > 0 && deps.collectionService.enrich1688Suppliers) {
          try {
            const enriched = await deps.collectionService.enrich1688Suppliers({
              candidates: matches,
            });
            if (enriched.items.length > 0) {
              matches = enriched.items;
            }
          } catch {
            // Keep initial image-search matches if cloud enrichment fails
          }
        }
        rawOffers = matches.map((m) => ({
          offerId: m.productId,
          offerUrl: m.canonicalUrl,
          supplierName: m.title.slice(0, 40),
          unitCostCny: m.supplierPriceCny,
          domesticFreightCny: m.shippingCostCny,
          moq: m.moq,
          availableSizes: m.availableSizes,
          weightGrams: m.weightKg ? Math.round(m.weightKg * 1000) : null,
          ...(m.packageDimensionsCm ? { dimensionsCm: m.packageDimensionsCm } : {}),
        }));
      } catch {
        // Keep empty offers (strictly recorded as missing)
      }
    }

    const rankedSuppliers = rankSupplierOffers(rawOffers, strategyPack);
    const primarySupplier = rankedSuppliers[0] ?? null;

    const storeDedupe = await checkInStoreDuplicate(database, {
      supplierUrls: rankedSuppliers.map((s) => s.offerUrl),
      competitorUrl: seed.productUrl ?? null,
      primaryImageHash: seed.imageDhash ?? null,
    });

    const profitSim = simulateFullChainProfit({
      strategyPack,
      targetPriceUsd: seed.priceUsd ?? null,
      unitCostCny: primarySupplier?.unitCostCny ?? null,
      domesticFreightCny: primarySupplier?.domesticFreightCny ?? null,
      weightGrams: primarySupplier?.weightGrams ?? null,
      dimensionsCm: primarySupplier?.dimensionsCm ?? null,
      forwarders: forwarderDir.items,
      primaryForwarderId: forwarderDir.primaryForwarderId,
    });

    const hardGate = evaluateHardGates({
      strategyPack,
      title: seed.title,
      nicheKeywords: targetNiche?.canonicalKeywords ?? [],
      riskRules,
      visualDna: dna,
      storeDedupe,
      profitSimulation: profitSim,
      similarCompetitorCount: seed.similarCompetitorCount ?? null,
      brandConcentrationCr5: seed.brandConcentrationCr5 ?? null,
      benchmarkRating: seed.rating ?? null,
      benchmarkReviewCount: seed.reviewCount ?? null,
      suppliers: rankedSuppliers,
    });

    const vocInsight = seed.reviews && seed.reviews.length > 0 && hardGate.status === "passed"
      ? await vocAnalyzer.analyze({ categoryCode: strategyPack.categoryCode, reviews: seed.reviews })
      : null;

    const matchedCombos = buildElementCombos(dna.axes)
      .filter((c) => risingCombos.has(c.comboKey))
      .map((c) => ({ comboKey: c.comboKey, slope: risingCombos.get(c.comboKey)! }))
      .sort((a, b) => b.slope - a.slope);
    const bestComboSlope = matchedCombos[0]?.slope ?? null;

    const score = scoreRadarCandidate({
      strategyPack,
      hardGate,
      nicheDemandIndex: targetNiche && targetNiche.weightedSearchVolume !== null
        ? observed(targetNiche.demandIndex, "radar_opportunity_niches", nowIso)
        : missing("未关联到有真实搜索热度的商机簇"),
      nicheMomentumIndex: targetNiche
        ? observed(targetNiche.momentumIndex, "radar_opportunity_niches", nowIso)
        : missing("未观测到趋势增速"),
      blueOceanGapScore: targetNiche
        ? observed(targetNiche.blueOceanGapScore, "radar_opportunity_niches", nowIso)
        : missing("未观测到蓝海缺口"),
      visualComboSlopePct: bestComboSlope !== null
        ? observed(bestComboSlope, "radar_visual_combo_trends", nowIso)
        : missing("未命中周环比上升视觉组合"),
      lifecycleStage: targetNiche?.lifecycleStage ?? null,
      similarCompetitorCount: seed.similarCompetitorCount !== null && seed.similarCompetitorCount !== undefined
        ? observed(seed.similarCompetitorCount, "marketplace_search", nowIso)
        : missing("未观测到同款饱和度"),
      benchmarkReviewCount: seed.reviewCount !== null && seed.reviewCount !== undefined
        ? observed(seed.reviewCount, "competitor_listing", nowIso)
        : missing("未观测到竞品评论数"),
      benchmarkRating: seed.rating !== null && seed.rating !== undefined
        ? observed(seed.rating, "competitor_listing", nowIso)
        : missing("未观测到竞品星级评分"),
      brandConcentrationCr5: seed.brandConcentrationCr5 !== null && seed.brandConcentrationCr5 !== undefined
        ? observed(seed.brandConcentrationCr5, "market_report", nowIso)
        : missing("未观测到头部品牌集中度"),
      profitSimulation: profitSim,
      suppliers: rankedSuppliers,
      ipRiskLevel: dna.ipRiskLevel,
      vocSevereReturnDriverCount: vocInsight?.returnDrivers.length ?? 0,
      now,
    });

    const dedupeKey = buildClusterDedupeKey(strategyPack.id, seed.title, dna.axes, seed.imageDhash);
    const existingPush = await database.queryOne<{ id: string; engineOrigin: string }>(
      `
        SELECT id, engine_origin AS "engineOrigin"
        FROM radar_candidates
        WHERE strategy_pack_id = $1 AND cluster_dedupe_key = $2 AND review_status = 'pending'
        LIMIT 1
      `,
      [strategyPack.id, dedupeKey],
    );

    const candidateId = existingPush?.id ?? randomUUID();
    const engineOrigin = existingPush && existingPush.engineOrigin === "supplier_push"
      ? "hybrid_verified"
      : "market_pull";
    if (engineOrigin === "hybrid_verified") upgradedHybridCount += 1;

    await upsertCandidateBundle(database, {
      candidateId,
      isUpdate: Boolean(existingPush),
      strategyPackId: strategyPack.id,
      nicheId: targetNiche?.id ?? null,
      engineOrigin,
      dedupeKey,
      title: seed.title,
      primaryImageUrl: seed.imageUrl ?? null,
      primaryImageHash: seed.imageDhash ?? null,
      visualDnaJson: dna.axes,
      matchedComboKeys: matchedCombos.slice(0, 5).map((c) => c.comboKey),
      storeDedupe,
      benchmarkPlatform: strategyPack.platform,
      benchmarkProductUrl: seed.productUrl ?? null,
      benchmarkPriceUsd: seed.priceUsd ?? null,
      benchmarkRating: seed.rating ?? null,
      benchmarkReviewCount: seed.reviewCount ?? null,
      similarCompetitorCount: seed.similarCompetitorCount ?? null,
      hardGate,
      score,
      profitSim,
      suppliers: rankedSuppliers,
      vocInsight,
      nowIso,
    });

    candidateIds.push(candidateId);
    if (!existingPush) createdCount += 1;
  }

  return { candidateIds, createdCount, upgradedHybridCount };
}

export async function runSupplierPushEngine(
  database: SchemaQueryable,
  strategyPack: CategoryStrategyPack,
  input: {
    offers: PushSupplierSeed[];
  },
  deps: DualEngineDependencies = {},
): Promise<{ candidateIds: string[]; createdCount: number; upgradedHybridCount: number }> {
  const now = (deps.now ?? (() => new Date()))();
  const nowIso = now.toISOString();
  const visualExtractor = deps.visualExtractor ?? createVisualDnaExtractor();
  const riskRules = await listRiskRules(database, strategyPack.id);
  const forwarderDir = await readForwarderDirectory(database);
  const niches = await loadActiveNiches(database, strategyPack.id);
  const risingCombos = await loadRisingCombosMap(database, strategyPack.id);

  const candidateIds: string[] = [];
  let createdCount = 0;
  let upgradedHybridCount = 0;

  for (const offer of input.offers) {
    const dna = await visualExtractor.extract({
      strategyPack,
      imageUrl: offer.imageUrl ?? null,
      title: offer.title,
      database,
    });

    const dnaKeywords = Object.values(dna.axes)
      .flatMap((v) => (Array.isArray(v) ? v : [v]))
      .map((s) => s.replace(/_/g, " ").toLowerCase());
    const matchedNiche = niches.find((niche) =>
      dnaKeywords.some((kw) => niche.displayName.includes(kw) || niche.canonicalKeywords.some((ck) => ck.toLowerCase().includes(kw))),
    ) ?? null;

    let benchmarkPriceUsd = offer.benchmarkPriceUsd ?? null;
    let benchmarkProductUrl = offer.benchmarkProductUrl ?? null;
    const benchmarkRating = offer.benchmarkRating ?? null;
    let benchmarkReviewCount = offer.benchmarkReviewCount ?? null;
    let similarCompetitorCount = offer.similarCompetitorCount ?? null;

    if (benchmarkPriceUsd === null && matchedNiche && deps.collectionService?.searchSheinCompetitors) {
      try {
        const marketMatches = await deps.collectionService.searchSheinCompetitors({
          keyword: matchedNiche.displayName,
          category: strategyPack.categoryCode,
          limit: 10,
        });
        similarCompetitorCount = marketMatches.length;
        if (marketMatches.length > 0) {
          const sortedPrices = marketMatches.map((m) => m.priceUsd).sort((a, b) => a - b);
          benchmarkPriceUsd = sortedPrices[Math.floor(sortedPrices.length / 2)] ?? marketMatches[0]!.priceUsd;
          benchmarkProductUrl = marketMatches[0]!.canonicalUrl;
          benchmarkReviewCount = marketMatches[0]!.reviewCount;
        }
      } catch {
        // Missing benchmark remains strictly null (MISSING)
      }
    }

    const rankedSuppliers = rankSupplierOffers(
      [{
        offerId: offer.offerId,
        offerUrl: offer.offerUrl,
        supplierName: offer.supplierName ?? null,
        unitCostCny: offer.unitCostCny,
        domesticFreightCny: offer.domesticFreightCny ?? null,
        moq: offer.moq ?? null,
        repeatBuyerRate: offer.repeatBuyerRate ?? null,
        shipWithinHours: offer.shipWithinHours ?? null,
        ...(offer.availableSizes ? { availableSizes: offer.availableSizes } : {}),
        weightGrams: offer.weightGrams ?? null,
        dimensionsCm: offer.dimensionsCm ?? null,
      }],
      strategyPack,
    );

    const storeDedupe = await checkInStoreDuplicate(database, {
      supplierUrls: [offer.offerUrl],
      competitorUrl: benchmarkProductUrl,
      primaryImageHash: offer.imageDhash ?? null,
    });

    const profitSim = simulateFullChainProfit({
      strategyPack,
      targetPriceUsd: benchmarkPriceUsd,
      unitCostCny: offer.unitCostCny,
      domesticFreightCny: offer.domesticFreightCny ?? null,
      weightGrams: offer.weightGrams ?? null,
      dimensionsCm: offer.dimensionsCm ?? null,
      forwarders: forwarderDir.items,
      primaryForwarderId: forwarderDir.primaryForwarderId,
    });

    const hardGate = evaluateHardGates({
      strategyPack,
      title: offer.title,
      nicheKeywords: matchedNiche?.canonicalKeywords ?? [],
      riskRules,
      visualDna: dna,
      storeDedupe,
      profitSimulation: profitSim,
      similarCompetitorCount,
      brandConcentrationCr5: null,
      benchmarkRating,
      benchmarkReviewCount,
      suppliers: rankedSuppliers,
    });

    const matchedCombos = buildElementCombos(dna.axes)
      .filter((c) => risingCombos.has(c.comboKey))
      .map((c) => ({ comboKey: c.comboKey, slope: risingCombos.get(c.comboKey)! }))
      .sort((a, b) => b.slope - a.slope);

    const score = scoreRadarCandidate({
      strategyPack,
      hardGate,
      nicheDemandIndex: matchedNiche && matchedNiche.weightedSearchVolume !== null
        ? observed(matchedNiche.demandIndex, "radar_opportunity_niches", nowIso)
        : missing("未匹配到有搜索热度的海外商机簇"),
      nicheMomentumIndex: matchedNiche
        ? observed(matchedNiche.momentumIndex, "radar_opportunity_niches", nowIso)
        : missing("未观测到趋势增速"),
      blueOceanGapScore: matchedNiche
        ? observed(matchedNiche.blueOceanGapScore, "radar_opportunity_niches", nowIso)
        : missing("未观测到蓝海缺口"),
      visualComboSlopePct: matchedCombos[0]
        ? observed(matchedCombos[0].slope, "radar_visual_combo_trends", nowIso)
        : missing("未命中周环比上升视觉组合"),
      lifecycleStage: matchedNiche?.lifecycleStage ?? null,
      similarCompetitorCount: similarCompetitorCount !== null
        ? observed(similarCompetitorCount, "marketplace_reverse_lookup", nowIso)
        : missing("未反查到目标市场同款饱和度"),
      benchmarkReviewCount: benchmarkReviewCount !== null
        ? observed(benchmarkReviewCount, "marketplace_reverse_lookup", nowIso)
        : missing("未观测到对标竞品评论数"),
      benchmarkRating: benchmarkRating !== null
        ? observed(benchmarkRating, "marketplace_reverse_lookup", nowIso)
        : missing("未观测到对标竞品评分"),
      brandConcentrationCr5: missing("货源推送模式未观测头部品牌集中度"),
      profitSimulation: profitSim,
      suppliers: rankedSuppliers,
      ipRiskLevel: dna.ipRiskLevel,
      vocSevereReturnDriverCount: 0,
      now,
    });

    const dedupeKey = buildClusterDedupeKey(strategyPack.id, offer.title, dna.axes, offer.imageDhash);
    const existingPull = await database.queryOne<{ id: string; engineOrigin: string }>(
      `
        SELECT id, engine_origin AS "engineOrigin"
        FROM radar_candidates
        WHERE strategy_pack_id = $1 AND cluster_dedupe_key = $2 AND review_status = 'pending'
        LIMIT 1
      `,
      [strategyPack.id, dedupeKey],
    );

    const candidateId = existingPull?.id ?? randomUUID();
    const engineOrigin = existingPull && existingPull.engineOrigin === "market_pull"
      ? "hybrid_verified"
      : "supplier_push";
    if (engineOrigin === "hybrid_verified") upgradedHybridCount += 1;

    await upsertCandidateBundle(database, {
      candidateId,
      isUpdate: Boolean(existingPull),
      strategyPackId: strategyPack.id,
      nicheId: matchedNiche?.id ?? null,
      engineOrigin,
      dedupeKey,
      title: offer.title,
      primaryImageUrl: offer.imageUrl ?? null,
      primaryImageHash: offer.imageDhash ?? null,
      visualDnaJson: dna.axes,
      matchedComboKeys: matchedCombos.slice(0, 5).map((c) => c.comboKey),
      storeDedupe,
      benchmarkPlatform: strategyPack.platform,
      benchmarkProductUrl,
      benchmarkPriceUsd,
      benchmarkRating,
      benchmarkReviewCount,
      similarCompetitorCount,
      hardGate,
      score,
      profitSim,
      suppliers: rankedSuppliers,
      vocInsight: null,
      nowIso,
    });

    candidateIds.push(candidateId);
    if (!existingPull) createdCount += 1;
  }

  return { candidateIds, createdCount, upgradedHybridCount };
}

async function upsertCandidateBundle(
  database: SchemaQueryable,
  bundle: {
    candidateId: string;
    isUpdate: boolean;
    strategyPackId: string;
    nicheId: string | null;
    engineOrigin: "market_pull" | "supplier_push" | "hybrid_verified";
    dedupeKey: string;
    title: string;
    primaryImageUrl: string | null;
    primaryImageHash: string | null;
    visualDnaJson: Record<string, string | string[]>;
    matchedComboKeys: string[];
    storeDedupe: { status: string; matchedSelectionId: string | null };
    benchmarkPlatform: string;
    benchmarkProductUrl: string | null;
    benchmarkPriceUsd: number | null;
    benchmarkRating: number | null;
    benchmarkReviewCount: number | null;
    similarCompetitorCount: number | null;
    hardGate: ReturnType<typeof evaluateHardGates>;
    score: ReturnType<typeof scoreRadarCandidate>;
    profitSim: ReturnType<typeof simulateFullChainProfit>;
    suppliers: ReturnType<typeof rankSupplierOffers>;
    vocInsight: Awaited<ReturnType<VocAnalyzer["analyze"]>> | null;
    nowIso: string;
  },
): Promise<void> {
  const missingFields = [
    ...bundle.score.completeness.missingCriticalFields,
    ...bundle.score.completeness.missingOptionalFields,
  ];
  const scoreBreakdown = {
    verdictReason: bundle.score.verdictReason,
    weightedLinearScore: bundle.score.weightedLinearScore,
    dimensions: bundle.score.dimensions,
    warnings: bundle.hardGate.warnings,
  };

  if (bundle.isUpdate) {
    await database.execute(
      `
        UPDATE radar_candidates SET
          niche_id = COALESCE($2, niche_id),
          engine_origin = $3,
          visual_dna_json = $4::jsonb,
          matched_combo_keys = $5::jsonb,
          in_store_duplicate_status = $6,
          in_store_duplicate_ref_id = $7,
          benchmark_product_url = COALESCE($8, benchmark_product_url),
          benchmark_price_usd = COALESCE($9, benchmark_price_usd),
          benchmark_rating = COALESCE($10, benchmark_rating),
          benchmark_review_count = COALESCE($11, benchmark_review_count),
          similar_competitor_count = COALESCE($12, similar_competitor_count),
          gate_status = $13,
          gate_reasons = $14::jsonb,
          data_completeness_ratio = $15,
          missing_fields_json = $16::jsonb,
          verdict = $17,
          opportunity_score = $18,
          opportunity_raw_ratio = $19,
          score_breakdown_json = $20::jsonb,
          profit_simulation_json = $21::jsonb,
          updated_at = $22
        WHERE id = $1
      `,
      [
        bundle.candidateId,
        bundle.nicheId,
        bundle.engineOrigin,
        JSON.stringify(bundle.visualDnaJson),
        JSON.stringify(bundle.matchedComboKeys),
        bundle.storeDedupe.status,
        bundle.storeDedupe.matchedSelectionId,
        bundle.benchmarkProductUrl,
        bundle.benchmarkPriceUsd,
        bundle.benchmarkRating,
        bundle.benchmarkReviewCount,
        bundle.similarCompetitorCount,
        bundle.hardGate.status,
        JSON.stringify(bundle.hardGate.reasons),
        bundle.score.completeness.completenessRatio,
        JSON.stringify(missingFields),
        bundle.score.verdict,
        bundle.score.opportunityScore,
        bundle.score.opportunityRawRatio,
        JSON.stringify(scoreBreakdown),
        JSON.stringify(bundle.profitSim),
        bundle.nowIso,
      ],
    );
  } else {
    await database.execute(
      `
        INSERT INTO radar_candidates (
          id, strategy_pack_id, niche_id, engine_origin, cluster_dedupe_key,
          title, primary_image_url, primary_image_hash, visual_dna_json, matched_combo_keys,
          in_store_duplicate_status, in_store_duplicate_ref_id,
          benchmark_platform, benchmark_product_url, benchmark_price_usd, benchmark_rating,
          benchmark_review_count, similar_competitor_count,
          gate_status, gate_reasons, data_completeness_ratio, missing_fields_json,
          verdict, opportunity_score, opportunity_raw_ratio,
          score_breakdown_json, profit_simulation_json, review_status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8, $9::jsonb, $10::jsonb,
          $11, $12,
          $13, $14, $15, $16,
          $17, $18,
          $19, $20::jsonb, $21, $22::jsonb,
          $23, $24, $25,
          $26::jsonb, $27::jsonb, 'pending', $28, $28
        )
      `,
      [
        bundle.candidateId,
        bundle.strategyPackId,
        bundle.nicheId,
        bundle.engineOrigin,
        bundle.dedupeKey,
        bundle.title,
        bundle.primaryImageUrl,
        bundle.primaryImageHash,
        JSON.stringify(bundle.visualDnaJson),
        JSON.stringify(bundle.matchedComboKeys),
        bundle.storeDedupe.status,
        bundle.storeDedupe.matchedSelectionId,
        bundle.benchmarkPlatform,
        bundle.benchmarkProductUrl,
        bundle.benchmarkPriceUsd,
        bundle.benchmarkRating,
        bundle.benchmarkReviewCount,
        bundle.similarCompetitorCount,
        bundle.hardGate.status,
        JSON.stringify(bundle.hardGate.reasons),
        bundle.score.completeness.completenessRatio,
        JSON.stringify(missingFields),
        bundle.score.verdict,
        bundle.score.opportunityScore,
        bundle.score.opportunityRawRatio,
        JSON.stringify(scoreBreakdown),
        JSON.stringify(bundle.profitSim),
        bundle.nowIso,
      ],
    );
  }

  if (bundle.suppliers.length > 0) {
    await database.execute(`DELETE FROM radar_candidate_suppliers WHERE candidate_id = $1`, [bundle.candidateId]);
    for (const supplier of bundle.suppliers) {
      await database.execute(
        `
          INSERT INTO radar_candidate_suppliers (
            id, candidate_id, supplier_platform, offer_id, offer_url, supplier_name,
            unit_cost_cny, domestic_freight_cny, moq, repeat_buyer_rate, ship_within_hours,
            visual_similarity, available_sizes_json, us_size_coverage_ratio,
            weight_grams, dimensions_cm_json, supply_resilience_score, is_primary, created_at
          ) VALUES (
            $1, $2, '1688', $3, $4, $5,
            $6, $7, $8, $9, $10,
            $11, $12::jsonb, $13,
            $14, $15::jsonb, $16, $17, $18
          )
        `,
        [
          randomUUID(),
          bundle.candidateId,
          supplier.offerId,
          supplier.offerUrl,
          supplier.supplierName ?? null,
          supplier.unitCostCny,
          supplier.domesticFreightCny ?? null,
          supplier.moq ?? null,
          supplier.repeatBuyerRate ?? null,
          supplier.shipWithinHours ?? null,
          supplier.visualSimilarity ?? null,
          JSON.stringify(supplier.availableSizes ?? []),
          supplier.usSizeCoverageRatio,
          supplier.weightGrams ?? null,
          supplier.dimensionsCm ? JSON.stringify(supplier.dimensionsCm) : null,
          supplier.supplyResilienceScore,
          supplier.isPrimary,
          bundle.nowIso,
        ],
      );
    }
  }

  if (bundle.vocInsight) {
    await database.execute(
      `
        INSERT INTO radar_candidate_voc (
          candidate_id, sampled_competitor_count, sampled_review_count, negative_review_count,
          category_common_complaints, competitor_unique_weaknesses, must_have_selling_points,
          return_drivers, micro_innovation_tips, listing_copy_hints, generated_at
        ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11)
        ON CONFLICT (candidate_id) DO UPDATE SET
          sampled_competitor_count = EXCLUDED.sampled_competitor_count,
          sampled_review_count = EXCLUDED.sampled_review_count,
          negative_review_count = EXCLUDED.negative_review_count,
          category_common_complaints = EXCLUDED.category_common_complaints,
          competitor_unique_weaknesses = EXCLUDED.competitor_unique_weaknesses,
          must_have_selling_points = EXCLUDED.must_have_selling_points,
          return_drivers = EXCLUDED.return_drivers,
          micro_innovation_tips = EXCLUDED.micro_innovation_tips,
          listing_copy_hints = EXCLUDED.listing_copy_hints,
          generated_at = EXCLUDED.generated_at
      `,
      [
        bundle.candidateId,
        bundle.vocInsight.sampledCompetitorCount,
        bundle.vocInsight.sampledReviewCount,
        bundle.vocInsight.negativeReviewCount,
        JSON.stringify(bundle.vocInsight.categoryCommonComplaints),
        JSON.stringify(bundle.vocInsight.competitorUniqueWeaknesses),
        JSON.stringify(bundle.vocInsight.mustHaveSellingPoints),
        JSON.stringify(bundle.vocInsight.returnDrivers),
        JSON.stringify(bundle.vocInsight.microInnovationTips),
        JSON.stringify(bundle.vocInsight.listingCopyHints),
        bundle.nowIso,
      ],
    );
  }
}
