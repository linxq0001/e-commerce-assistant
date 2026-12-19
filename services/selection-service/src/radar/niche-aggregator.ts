import { createHash, randomUUID } from "node:crypto";
import type { AsyncDatabaseQueryable } from "@commerce/service-runtime";
import type { NormalizedSignalItem, SignalFetchResult, SignalSourceType } from "./connector-types.js";
import { evaluateDataCompleteness, missing, observed } from "./data-discipline.js";
import { matchRiskRules, type RiskRuleRecord } from "./risk-rules.js";
import type { CategoryStrategyPack } from "./strategy-packs.js";

const SPANISH_TO_ENGLISH_PHRASES: ReadonlyArray<[RegExp, string]> = [
  [/\bbotas\s+para\s+mujer\b/gi, "women boots"],
  [/\bzapatos\s+de\s+mujer\b/gi, "women shoes"],
  [/\bsandalias\s+de\s+mujer\b/gi, "women sandals"],
  [/\btacones\s+(?:para|de)\s+mujer\b/gi, "women heels"],
  [/\bzapatillas\s+(?:para|de)\s+mujer\b/gi, "women sneakers"],
  [/\bpantuflas\s+(?:para|de)\s+mujer\b/gi, "women slippers"],
  [/\bvestidos\s+(?:para|de)\s+mujer\b/gi, "women dresses"],
  [/\bbolsos\s+(?:para|de)\s+mujer\b/gi, "women bags"],
  [/\bbotas\b/gi, "boots"],
  [/\bzapatos\b/gi, "shoes"],
  [/\bsandalias\b/gi, "sandals"],
  [/\btacones\b/gi, "heels"],
  [/\bvestidos\b/gi, "dresses"],
];

const STOPWORDS = new Set([
  "for",
  "women",
  "womens",
  "woman",
  "ladies",
  "female",
  "the",
  "with",
  "and",
  "of",
  "in",
  "to",
  "para",
  "de",
  "mujer",
]);

const INTENT_MODIFIERS: ReadonlyArray<{ intent: string; pattern: RegExp }> = [
  { intent: "wide_fit_comfort", pattern: /\b(wide calf|wide width|extra wide|arch support|orthopedic|comfort|cushion|non slip|memory foam)\b/i },
  { intent: "wedding_party_occasion", pattern: /\b(wedding|bridal|prom|party|evening|dressy|cocktail|graduation)\b/i },
  { intent: "office_commute", pattern: /\b(work|office|business|commute|formal|chunky heel|low heel|kitten heel)\b/i },
  { intent: "western_y2k_style", pattern: /\b(cowgirl|cowboy|western|y2k|boho|goth|punk|coquette|ballet|bow|rhinestone|mesh)\b/i },
  { intent: "winter_warmth", pattern: /\b(fur|fuzzy|plush|snow|shearling|fleece|winter|warm|lined)\b/i },
  { intent: "summer_vacation", pattern: /\b(beach|vacation|resort|summer|pool|waterproof|strappy|open toe)\b/i },
];

export function normalizeCrossLanguageTerm(raw: string): {
  englishTerm: string;
  clusterKey: string;
  isSpanishOrigin: boolean;
  detectedIntents: string[];
} {
  let working = raw.trim().toLowerCase();
  let isSpanishOrigin = false;
  for (const [regex, replacement] of SPANISH_TO_ENGLISH_PHRASES) {
    if (regex.test(working)) {
      isSpanishOrigin = true;
      working = working.replace(regex, replacement);
    }
  }

  const englishTerm = working.replace(/[^a-z0-9\s-]/g, " ").replace(/\s+/g, " ").trim();
  const tokens = englishTerm
    .split(/\s+/)
    .map((token) => token.replace(/^'+|'+$/g, ""))
    .filter((token) => token.length > 0 && !STOPWORDS.has(token));

  const canonicalTokens = tokens.length > 0 ? Array.from(new Set(tokens)).sort() : [englishTerm || "general"];
  const clusterKey = canonicalTokens.join("_");

  const detectedIntents = INTENT_MODIFIERS
    .filter((item) => item.pattern.test(englishTerm))
    .map((item) => item.intent);

  return {
    englishTerm: englishTerm || raw.trim().toLowerCase(),
    clusterKey,
    isSpanishOrigin,
    detectedIntents,
  };
}

/**
 * Evaluates 12-month Google Trends curve stability (0..100).
 * Penalizes single-month holiday spikes (e.g. "christmas gifts") so evergreen/multi-month trends rank higher.
 */
export function computeSeasonalityStability(series12m: readonly number[] | null | undefined): number | null {
  if (!series12m || series12m.length !== 12) return null;
  const max = Math.max(...series12m);
  if (max <= 0) return 0;
  const mean = series12m.reduce((acc, v) => acc + v, 0) / 12;
  const activeMonths = series12m.filter((v) => v >= max * 0.35).length;
  const peakConcentration = max / Math.max(mean, 1);
  // Single-month spike has activeMonths <= 2 and high peakConcentration -> low stability
  const activeRatio = activeMonths / 12;
  const concentrationFactor = Math.max(0, 1 - (peakConcentration - 1) / 8);
  return Number(((activeRatio * 0.6 + concentrationFactor * 0.4) * 100).toFixed(2));
}

export function classifyLifecycleStage(input: {
  term: string;
  growthRatePct: number | null;
  searchVolumeMid: number | null;
  seasonalityStability: number | null;
  strategyPack: CategoryStrategyPack;
  now: Date;
}): "emerging" | "rising" | "seasonal_upcoming" | "peak" | "declining" {
  const leadDate = new Date(input.now.getTime() + input.strategyPack.seasonLeadDays * 86_400_000);
  const targetMonth = leadDate.getUTCMonth() + 1;
  const currentMonth = input.now.getUTCMonth() + 1;

  for (const window of input.strategyPack.seasonalCalendar) {
    if (window.keywords.some((kw) => input.term.includes(kw))) {
      const enteringPeakSoon = window.peakMonths.includes(targetMonth) && !window.peakMonths.includes(currentMonth);
      if (enteringPeakSoon) return "seasonal_upcoming";
    }
  }

  if (input.seasonalityStability !== null && input.seasonalityStability < 25) {
    return "declining";
  }

  const growth = input.growthRatePct ?? 0;
  const volume = input.searchVolumeMid ?? 0;
  if (growth >= 15 && volume > 0 && volume <= 25_000) return "emerging";
  if (growth >= 8) return "rising";
  if (growth < -5) return "declining";
  return "peak";
}

export interface PersistedSnapshotSummary {
  snapshotId: string;
  sourceType: SignalSourceType;
  sourceLabel: string;
  itemCount: number;
  status: string;
}

export async function persistSignalSnapshot(
  database: AsyncDatabaseQueryable,
  strategyPackId: string,
  result: SignalFetchResult,
  now: Date = new Date(),
): Promise<PersistedSnapshotSummary> {
  const snapshotId = randomUUID();
  const timestamp = now.toISOString();

  await database.execute(
    `
      INSERT INTO radar_signal_snapshots (
        id, strategy_pack_id, source_type, source_label, observed_period,
        item_count, status, error_message, created_at, completed_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
    `,
    [
      snapshotId,
      strategyPackId,
      result.sourceType,
      result.sourceLabel,
      result.observedPeriod ?? null,
      result.items.length,
      result.status,
      result.errorMessage ?? null,
      timestamp,
    ],
  );

  for (const item of result.items) {
    const normalized = item.normalizedTerm ?? item.rawTerm ?? "";
    const crossLang = normalized ? normalizeCrossLanguageTerm(normalized) : null;
    await database.execute(
      `
        INSERT INTO radar_signal_items (
          id, snapshot_id, source_type, signal_kind, source_key, raw_term, normalized_term,
          category_path, rank, search_volume_mid, growth_rate_pct, price_usd, cost_cny,
          image_url, detail_url, seasonality_12m_json, metrics_json, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17::jsonb, $18)
      `,
      [
        randomUUID(),
        snapshotId,
        item.sourceType,
        item.signalKind,
        item.sourceKey,
        item.rawTerm ?? null,
        crossLang ? crossLang.englishTerm : (item.normalizedTerm ?? null),
        item.categoryPath ?? null,
        item.rank ?? null,
        item.searchVolumeMid ?? null,
        item.growthRatePct ?? null,
        item.priceUsd ?? null,
        item.costCny ?? null,
        item.imageUrl ?? null,
        item.detailUrl ?? null,
        item.seasonality12m ? JSON.stringify(item.seasonality12m) : null,
        JSON.stringify({
          ...item.metricsJson,
          ...(crossLang ? { clusterKey: crossLang.clusterKey, isSpanishOrigin: crossLang.isSpanishOrigin } : {}),
        }),
        timestamp,
      ],
    );
  }

  return {
    snapshotId,
    sourceType: result.sourceType,
    sourceLabel: result.sourceLabel,
    itemCount: result.items.length,
    status: result.status,
  };
}

export interface AggregatedNicheRecord {
  id: string;
  strategyPackId: string;
  clusterKey: string;
  displayName: string;
  canonicalKeywords: string[];
  intentClusters: string[];
  lifecycleStage: "emerging" | "rising" | "seasonal_upcoming" | "peak" | "declining";
  weightedSearchVolume: number | null;
  topCompetitorCoveragePct: number | null;
  blueOceanGapScore: number;
  demandIndex: number;
  momentumIndex: number;
  externalConvergenceScore: number;
  seasonalityStabilityScore: number | null;
  nicheOpportunityScore: number;
  dataCompletenessRatio: number;
  missingFields: string[];
  riskStatus: "clear" | "warning" | "blocked_ip" | "blocked_brand";
  riskReasons: string[];
  sourceSignalCount: number;
  hasSpanishDemand: boolean;
  deltaStatus?: "new_entry" | "surging" | "steady";
  prevOpportunityScore?: number | null;
}

interface SignalBucket {
  clusterKey: string;
  displayName: string;
  keywords: Set<string>;
  intents: Set<string>;
  sources: Set<SignalSourceType>;
  volumes: number[];
  growthRates: number[];
  coverages: number[];
  seasonalityCurves: number[][];
  hasSpanishDemand: boolean;
  signalCount: number;
}

export function aggregateSignalsIntoNiches(
  items: readonly NormalizedSignalItem[],
  strategyPack: CategoryStrategyPack,
  riskRules: readonly RiskRuleRecord[],
  now: Date = new Date(),
): AggregatedNicheRecord[] {
  const buckets = new Map<string, SignalBucket>();

  for (const item of items) {
    if (item.signalKind === "supplier_item") continue;
    const raw = item.normalizedTerm || item.rawTerm || "";
    if (!raw.trim()) continue;

    const norm = normalizeCrossLanguageTerm(raw);
    const existing = buckets.get(norm.clusterKey) ?? {
      clusterKey: norm.clusterKey,
      displayName: norm.englishTerm,
      keywords: new Set<string>(),
      intents: new Set<string>(),
      sources: new Set<SignalSourceType>(),
      volumes: [],
      growthRates: [],
      coverages: [],
      seasonalityCurves: [],
      hasSpanishDemand: false,
      signalCount: 0,
    };

    existing.keywords.add(item.rawTerm ?? norm.englishTerm);
    for (const intent of norm.detectedIntents) existing.intents.add(intent);
    existing.sources.add(item.sourceType);
    if (norm.isSpanishOrigin) existing.hasSpanishDemand = true;
    if (typeof item.searchVolumeMid === "number" && Number.isFinite(item.searchVolumeMid)) {
      existing.volumes.push(item.searchVolumeMid);
    }
    if (typeof item.growthRatePct === "number" && Number.isFinite(item.growthRatePct)) {
      existing.growthRates.push(item.growthRatePct);
    }
    const coverage = Number(item.metricsJson.topCompetitorCoveragePct);
    if (Number.isFinite(coverage) && coverage >= 0 && coverage <= 100) {
      existing.coverages.push(coverage);
    }
    if (item.seasonality12m && item.seasonality12m.length === 12) {
      existing.seasonalityCurves.push(item.seasonality12m);
    }
    existing.signalCount += 1;
    buckets.set(norm.clusterKey, existing);
  }

  const nowIso = now.toISOString();
  const niches: AggregatedNicheRecord[] = [];

  for (const bucket of buckets.values()) {
    const joinedText = [bucket.displayName, ...bucket.keywords].join(" ");
    const riskMatches = matchRiskRules(joinedText, riskRules);
    const blockedSelfBrand = riskMatches.some((m) => m.severity === "block" && m.ruleType === "self_brand_term");
    const blockedIp = riskMatches.some((m) => m.severity === "block" && m.ruleType !== "self_brand_term");
    const hasWarn = riskMatches.some((m) => m.severity === "warn");

    const riskStatus: AggregatedNicheRecord["riskStatus"] = blockedIp
      ? "blocked_ip"
      : (blockedSelfBrand ? "blocked_brand" : (hasWarn ? "warning" : "clear"));
    const riskReasons = riskMatches.map((m) => `${m.ruleType}:${m.pattern}${m.note ? ` (${m.note})` : ""}`);

    const weightedSearchVolume = bucket.volumes.length > 0
      ? Number(bucket.volumes.reduce((a, b) => a + b, 0).toFixed(2))
      : null;
    const avgGrowth = bucket.growthRates.length > 0
      ? Number((bucket.growthRates.reduce((a, b) => a + b, 0) / bucket.growthRates.length).toFixed(2))
      : null;
    const topCompetitorCoveragePct = bucket.coverages.length > 0
      ? Number((bucket.coverages.reduce((a, b) => a + b, 0) / bucket.coverages.length).toFixed(2))
      : null;
    const seasonalityStabilityScore = bucket.seasonalityCurves.length > 0
      ? computeSeasonalityStability(bucket.seasonalityCurves[0])
      : null;

    // External convergence: distinct non-SHEIN trend/third-party sources confirming the cluster
    const externalSourcesCount = Array.from(bucket.sources).filter(
      (s) => s !== "shein_market_analysis",
    ).length;
    const externalConvergenceScore = Math.min(100, externalSourcesCount * 35 + (bucket.hasSpanishDemand ? 15 : 0));

    // Demand index (log-scaled volume, 0..100)
    const demandIndex = weightedSearchVolume !== null
      ? Number(Math.min(100, (Math.log10(Math.max(weightedSearchVolume, 100)) / Math.log10(300_000)) * 100).toFixed(2))
      : 0;

    // Momentum index (growth rate + external convergence)
    const growthNorm = avgGrowth !== null ? Math.max(0, Math.min(100, ((avgGrowth + 5) / 40) * 100)) : 0;
    const momentumIndex = Number(Math.min(100, growthNorm * 0.75 + externalConvergenceScore * 0.25).toFixed(2));

    // Blue ocean gap: weighted volume * uncovered competitor ratio (or intent specificity bonus when coverage missing)
    const uncoveredRatio = topCompetitorCoveragePct !== null
      ? Math.max(0, 1 - topCompetitorCoveragePct / 100)
      : (bucket.intents.size > 0 ? 0.55 : 0.35);
    const blueOceanGapScore = Number(Math.min(100, demandIndex * uncoveredRatio * 1.15).toFixed(2));

    const lifecycleStage = classifyLifecycleStage({
      term: bucket.displayName,
      growthRatePct: avgGrowth,
      searchVolumeMid: weightedSearchVolume,
      seasonalityStability: seasonalityStabilityScore,
      strategyPack,
      now,
    });

    const seasonBonus = lifecycleStage === "seasonal_upcoming" ? 12 : (lifecycleStage === "declining" ? -15 : 0);
    const stabilityModifier = seasonalityStabilityScore !== null && seasonalityStabilityScore < 30 ? 0.6 : 1;
    const rawOpportunity = (demandIndex * 0.32 + momentumIndex * 0.33 + blueOceanGapScore * 0.35 + seasonBonus) * stabilityModifier;
    const nicheOpportunityScore = riskStatus.startsWith("blocked")
      ? 0
      : Number(Math.max(0, Math.min(100, rawOpportunity)).toFixed(2));

    const completeness = evaluateDataCompleteness({
      critical: {
        weightedSearchVolume: weightedSearchVolume !== null
          ? observed(weightedSearchVolume, "signal_items", nowIso)
          : missing("未观测到搜索热度/月搜索量"),
        growthRatePct: avgGrowth !== null
          ? observed(avgGrowth, "signal_items", nowIso)
          : missing("未观测到搜索增速"),
      },
      optional: {
        topCompetitorCoveragePct: topCompetitorCoveragePct !== null
          ? observed(topCompetitorCoveragePct, "signal_items", nowIso)
          : missing("未观测到头部竞品标题覆盖率"),
        seasonality12m: seasonalityStabilityScore !== null
          ? observed(seasonalityStabilityScore, "external_google_trends", nowIso)
          : missing("未观测到 12 个月周期稳定性曲线"),
      },
    });

    const id = `niche-${createHash("sha256").update(`${strategyPack.id}:${bucket.clusterKey}`).digest("hex").slice(0, 16)}`;
    niches.push({
      id,
      strategyPackId: strategyPack.id,
      clusterKey: bucket.clusterKey,
      displayName: bucket.displayName,
      canonicalKeywords: Array.from(bucket.keywords).slice(0, 20),
      intentClusters: Array.from(bucket.intents),
      lifecycleStage,
      weightedSearchVolume,
      topCompetitorCoveragePct,
      blueOceanGapScore,
      demandIndex,
      momentumIndex,
      externalConvergenceScore,
      seasonalityStabilityScore,
      nicheOpportunityScore,
      dataCompletenessRatio: completeness.completenessRatio,
      missingFields: [...completeness.missingCriticalFields, ...completeness.missingOptionalFields],
      riskStatus,
      riskReasons,
      sourceSignalCount: bucket.signalCount,
      hasSpanishDemand: bucket.hasSpanishDemand,
    });
  }

  return niches.sort((a, b) => b.nicheOpportunityScore - a.nicheOpportunityScore);
}

export async function rebuildNichesForStrategyPack(
  database: AsyncDatabaseQueryable,
  strategyPack: CategoryStrategyPack,
  riskRules: readonly RiskRuleRecord[],
  now: Date = new Date(),
): Promise<AggregatedNicheRecord[]> {
  // Load recent signal items (latest 30 days snapshots for this strategy pack)
  const rows = await database.query<Record<string, unknown>>(
    `
      SELECT i.source_type AS "sourceType", i.signal_kind AS "signalKind", i.source_key AS "sourceKey",
        i.raw_term AS "rawTerm", i.normalized_term AS "normalizedTerm", i.category_path AS "categoryPath",
        i.rank, i.search_volume_mid AS "searchVolumeMid", i.growth_rate_pct AS "growthRatePct",
        i.price_usd AS "priceUsd", i.cost_cny AS "costCny", i.image_url AS "imageUrl",
        i.detail_url AS "detailUrl", i.seasonality_12m_json AS "seasonality12m",
        i.metrics_json AS "metricsJson"
      FROM radar_signal_items i
      INNER JOIN radar_signal_snapshots s ON s.id = i.snapshot_id
      WHERE s.strategy_pack_id = $1
        AND s.created_at >= NOW() - INTERVAL '30 days'
      ORDER BY i.created_at DESC
    `,
    [strategyPack.id],
  );

  const items: NormalizedSignalItem[] = rows.map((row) => ({
    sourceType: String(row.sourceType) as SignalSourceType,
    signalKind: String(row.signalKind) as NormalizedSignalItem["signalKind"],
    sourceKey: String(row.sourceKey),
    rawTerm: row.rawTerm ? String(row.rawTerm) : null,
    normalizedTerm: row.normalizedTerm ? String(row.normalizedTerm) : null,
    categoryPath: row.categoryPath ? String(row.categoryPath) : null,
    rank: row.rank !== null && row.rank !== undefined ? Number(row.rank) : null,
    searchVolumeMid: row.searchVolumeMid !== null && row.searchVolumeMid !== undefined ? Number(row.searchVolumeMid) : null,
    growthRatePct: row.growthRatePct !== null && row.growthRatePct !== undefined ? Number(row.growthRatePct) : null,
    priceUsd: row.priceUsd !== null && row.priceUsd !== undefined ? Number(row.priceUsd) : null,
    costCny: row.costCny !== null && row.costCny !== undefined ? Number(row.costCny) : null,
    imageUrl: row.imageUrl ? String(row.imageUrl) : null,
    detailUrl: row.detailUrl ? String(row.detailUrl) : null,
    seasonality12m: Array.isArray(row.seasonality12m) ? row.seasonality12m.map(Number) : null,
    metricsJson: (row.metricsJson && typeof row.metricsJson === "object" ? row.metricsJson : {}) as Record<string, unknown>,
  }));

  const existingRows = await database.query<{ clusterKey: string; prevScore: number | string | null }>(
    `
      SELECT cluster_key AS "clusterKey", niche_opportunity_score AS "prevScore"
      FROM radar_opportunity_niches
      WHERE strategy_pack_id = $1
    `,
    [strategyPack.id],
  );
  const existingScoreMap = new Map<string, number>(
    existingRows.map((row) => [row.clusterKey, Number(row.prevScore ?? 0)]),
  );
  const hadExistingNiches = existingScoreMap.size > 0;

  const niches = aggregateSignalsIntoNiches(items, strategyPack, riskRules, now);
  const timestamp = now.toISOString();

  for (const niche of niches) {
    const prevScore = existingScoreMap.has(niche.clusterKey) ? existingScoreMap.get(niche.clusterKey)! : null;
    let deltaStatus: "new_entry" | "surging" | "steady" = "steady";
    if (!hadExistingNiches) {
      deltaStatus = niche.lifecycleStage === "emerging" || niche.lifecycleStage === "rising" ? "new_entry" : "steady";
    } else if (prevScore === null) {
      deltaStatus = "new_entry";
    } else if (niche.nicheOpportunityScore - prevScore >= 5) {
      deltaStatus = "surging";
    }
    niche.deltaStatus = deltaStatus;
    niche.prevOpportunityScore = prevScore;

    await database.execute(
      `
        INSERT INTO radar_opportunity_niches (
          id, strategy_pack_id, cluster_key, display_name, canonical_keywords, intent_clusters_json,
          lifecycle_stage, weighted_search_volume, top_competitor_coverage_pct, blue_ocean_gap_score,
          demand_index, momentum_index, external_convergence_score, seasonality_stability_score,
          niche_opportunity_score, data_completeness_ratio, missing_fields_json,
          risk_status, risk_reasons, source_signal_count, delta_status, prev_opportunity_score, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5::jsonb, $6::jsonb,
          $7, $8, $9, $10,
          $11, $12, $13, $14,
          $15, $16, $17::jsonb,
          $18, $19::jsonb, $20, $21, $22, $23
        )
        ON CONFLICT (strategy_pack_id, cluster_key) DO UPDATE SET
          display_name = EXCLUDED.display_name,
          canonical_keywords = EXCLUDED.canonical_keywords,
          intent_clusters_json = EXCLUDED.intent_clusters_json,
          lifecycle_stage = EXCLUDED.lifecycle_stage,
          weighted_search_volume = EXCLUDED.weighted_search_volume,
          top_competitor_coverage_pct = EXCLUDED.top_competitor_coverage_pct,
          blue_ocean_gap_score = EXCLUDED.blue_ocean_gap_score,
          demand_index = EXCLUDED.demand_index,
          momentum_index = EXCLUDED.momentum_index,
          external_convergence_score = EXCLUDED.external_convergence_score,
          seasonality_stability_score = EXCLUDED.seasonality_stability_score,
          niche_opportunity_score = EXCLUDED.niche_opportunity_score,
          data_completeness_ratio = EXCLUDED.data_completeness_ratio,
          missing_fields_json = EXCLUDED.missing_fields_json,
          risk_status = EXCLUDED.risk_status,
          risk_reasons = EXCLUDED.risk_reasons,
          source_signal_count = EXCLUDED.source_signal_count,
          delta_status = EXCLUDED.delta_status,
          prev_opportunity_score = EXCLUDED.prev_opportunity_score,
          updated_at = EXCLUDED.updated_at
      `,
      [
        niche.id,
        niche.strategyPackId,
        niche.clusterKey,
        niche.displayName,
        JSON.stringify(niche.canonicalKeywords),
        JSON.stringify(niche.intentClusters),
        niche.lifecycleStage,
        niche.weightedSearchVolume,
        niche.topCompetitorCoveragePct,
        niche.blueOceanGapScore,
        niche.demandIndex,
        niche.momentumIndex,
        niche.externalConvergenceScore,
        niche.seasonalityStabilityScore,
        niche.nicheOpportunityScore,
        niche.dataCompletenessRatio,
        JSON.stringify(niche.missingFields),
        niche.riskStatus,
        JSON.stringify(niche.riskReasons),
        niche.sourceSignalCount,
        deltaStatus,
        prevScore,
        timestamp,
      ],
    );
  }

  return niches;
}
