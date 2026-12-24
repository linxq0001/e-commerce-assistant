import {
  evaluateDataCompleteness,
  missing,
  observed,
  type DataCompletenessReport,
  type ObservedValue,
} from "../data-discipline.js";
import type { ScoredSupplierOffer } from "../engines/supplier-scorer.js";
import type { CategoryStrategyPack } from "../strategy-packs.js";
import type { HardGateResult } from "./hard-gate.js";
import type { ProfitSimulationResult } from "./profit-simulator.js";

export type CandidateVerdict = "go" | "watch" | "reject";

export interface CandidateScoringInput {
  strategyPack: CategoryStrategyPack;
  hardGate: HardGateResult;
  // Observed facts (null = missing, never fabricated)
  nicheDemandIndex: ObservedValue<number>;
  nicheMomentumIndex: ObservedValue<number>;
  blueOceanGapScore: ObservedValue<number>;
  visualComboSlopePct: ObservedValue<number>;
  lifecycleStage: "emerging" | "rising" | "seasonal_upcoming" | "peak" | "declining" | null;
  similarCompetitorCount: ObservedValue<number>;
  benchmarkReviewCount: ObservedValue<number>;
  benchmarkRating: ObservedValue<number>;
  brandConcentrationCr5: ObservedValue<number>;
  profitSimulation: ProfitSimulationResult;
  suppliers: readonly ScoredSupplierOffer[];
  ipRiskLevel: "none" | "medium" | "high";
  vocSevereReturnDriverCount: number;
  now?: Date;
}

export interface DimensionBreakdown {
  score: number; // 0..100
  weight: number;
  summary: string;
}

export interface CandidateScoreResult {
  verdict: CandidateVerdict;
  verdictReason: string;
  opportunityScore: number;     // 0..100 normalized from multiplicative-ratio formula
  opportunityRawRatio: number;  // (DemandStrength * ProfitPotential) / (CompetitionIntensity * RiskFactor)
  weightedLinearScore: number;  // Secondary reference from 6-dimension weights
  completeness: DataCompletenessReport;
  dimensions: {
    demand: DimensionBreakdown;
    momentum: DimensionBreakdown;
    competition: DimensionBreakdown;
    economics: DimensionBreakdown;
    supply: DimensionBreakdown;
    fitRisk: DimensionBreakdown;
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function readNum(obs: ObservedValue<number>): number | null {
  return obs.status === "observed" && Number.isFinite(obs.value) ? obs.value : null;
}

/**
 * Dual-track deterministic scoring:
 * 1) Computes 6 transparent normalized sub-scores (0..100) for radar breakdown & closed-loop calibration.
 * 2) Computes multiplicative-ratio Opportunity Score = (DemandStrength * ProfitPotential) / (CompetitionIntensity * RiskFactor)
 *    to prevent high demand from masking thin profit or high risk.
 * 3) Enforces strict no-hallucination completeness gate: missing critical observations cap verdict at `watch`.
 */
export function scoreRadarCandidate(input: CandidateScoringInput): CandidateScoreResult {
  const nowIso = (input.now ?? new Date()).toISOString();
  const weights = input.strategyPack.dimensionWeights;
  const bestProfit = input.profitSimulation.bestForwarder;

  const completeness = evaluateDataCompleteness({
    critical: {
      demandIndex: input.nicheDemandIndex,
      benchmarkPriceUsd: input.profitSimulation.canSimulate
        ? observed(bestProfit?.effectiveRevenueUsd ?? 0, "profit_simulator", nowIso)
        : missing("缺失对标竞品售价或 1688 采购价"),
      supplierQuotes: input.suppliers.length > 0
        ? observed(input.suppliers.length, "1688_sourcing", nowIso)
        : missing("未找到可比价的 1688 供应商"),
    },
    optional: {
      momentumIndex: input.nicheMomentumIndex,
      blueOceanGapScore: input.blueOceanGapScore,
      similarCompetitorCount: input.similarCompetitorCount,
      benchmarkRating: input.benchmarkRating,
      weightGrams: bestProfit && !bestProfit.weightEstimated
        ? observed(bestProfit.actualWeightKg * 1000, "supplier_package", nowIso)
        : missing("缺失实测含包装重量（当前使用品类估算值）"),
    },
    minRatioForGo: input.strategyPack.verdictThresholds.minCompletenessForGo,
  });

  // 1. Demand sub-score (0..1)
  const demandVal = readNum(input.nicheDemandIndex);
  const gapVal = readNum(input.blueOceanGapScore);
  const demandNorm = demandVal !== null
    ? clamp01((demandVal * 0.6 + (gapVal ?? demandVal * 0.7) * 0.4) / 100)
    : 0.3;

  // 2. Momentum sub-score (0..1)
  const momentumVal = readNum(input.nicheMomentumIndex);
  const comboSlope = readNum(input.visualComboSlopePct);
  const comboBonus = comboSlope !== null ? clamp01((comboSlope + 10) / 110) * 0.25 : 0;
  const seasonBonus = input.lifecycleStage === "seasonal_upcoming"
    ? 0.15
    : (input.lifecycleStage === "emerging" || input.lifecycleStage === "rising"
      ? 0.08
      : (input.lifecycleStage === "declining" ? -0.2 : 0));
  const momentumNorm = clamp01((momentumVal !== null ? momentumVal / 100 : 0.35) * 0.75 + comboBonus + seasonBonus);

  // 3. Competition blue-ocean sub-score (0..1; higher = less saturated / easier to win)
  const satCount = readNum(input.similarCompetitorCount);
  const reviewCount = readNum(input.benchmarkReviewCount);
  const cr5 = readNum(input.brandConcentrationCr5);
  const satScore = satCount !== null
    ? clamp01(1 - satCount / Math.max(input.strategyPack.hardGates.maxCompetitorSaturation, 1))
    : 0.45;
  const reviewScore = reviewCount !== null
    ? clamp01(1 - Math.min(reviewCount, 1200) / 1200)
    : 0.5;
  const cr5Score = cr5 !== null ? clamp01(1 - cr5 / 100) : 0.55;
  const competitionNorm = clamp01(satScore * 0.45 + reviewScore * 0.3 + cr5Score * 0.25);

  // 4. Economics sub-score (0..1)
  let economicsNorm = 0.2;
  if (bestProfit) {
    const marginNorm = clamp01(bestProfit.netMarginPct / 50);
    const profitableCells = input.profitSimulation.sensitivityMatrix3x3
      .flat()
      .filter((c) => c.profitable).length;
    const stressNorm = profitableCells / 9;
    const volPenalty = bestProfit.volumetricRatio !== null && bestProfit.volumetricRatio > 1.6 ? 0.1 : 0;
    economicsNorm = clamp01(marginNorm * 0.68 + stressNorm * 0.32 - volPenalty);
  }

  // 5. Supply resilience sub-score (0..1)
  let supplyNorm = 0.2;
  if (input.suppliers.length > 0) {
    const primary = input.suppliers[0]!;
    const multiSourceBonus = Math.min(0.15, (input.suppliers.length - 1) * 0.05);
    supplyNorm = clamp01(primary.supplyResilienceScore / 100 * 0.85 + multiSourceBonus);
  }

  // 6. Fit & quality/IP risk safety sub-score (0..1; higher = safer)
  const ratingVal = readNum(input.benchmarkRating);
  const ratingNorm = ratingVal !== null ? clamp01((ratingVal - 3.0) / 2.0) : 0.55;
  const ipPenalty = input.ipRiskLevel === "high" ? 0.75 : (input.ipRiskLevel === "medium" ? 0.28 : 0);
  const vocPenalty = Math.min(0.35, input.vocSevereReturnDriverCount * 0.1);
  const fitRiskNorm = clamp01(ratingNorm - ipPenalty - vocPenalty);

  // Weighted linear reference (0..100)
  const weightedLinearScore = Number(
    (
      (
        demandNorm * weights.demand +
        momentumNorm * weights.momentum +
        competitionNorm * weights.competition +
        economicsNorm * weights.economics +
        supplyNorm * weights.supply +
        fitRiskNorm * weights.fitRisk
      ) * 100
    ).toFixed(2),
  );

  // Multiplicative-ratio Opportunity Formula: (DemandStrength * ProfitPotential) / (CompetitionIntensity * RiskFactor)
  const demandStrength = Math.max(0.05, demandNorm * 0.5 + momentumNorm * 0.5);
  const profitPotential = Math.max(0.05, economicsNorm * 0.7 + supplyNorm * 0.3);
  const competitionIntensity = Math.max(0.18, 1 - competitionNorm);
  const riskFactor = Math.max(0.18, 1 - fitRiskNorm);

  const opportunityRawRatio = Number(
    ((demandStrength * profitPotential) / (competitionIntensity * riskFactor)).toFixed(4),
  );
  // Smooth monotonic map into 0..100 (ratio ~ 1.0 -> ~50, ratio ~ 3.0 -> ~75, ratio ~ 8.0 -> ~89)
  const opportunityScore = input.hardGate.status === "blocked"
    ? 0
    : Number(((opportunityRawRatio / (opportunityRawRatio + 1.0)) * 100).toFixed(2));

  let verdict: CandidateVerdict;
  let verdictReason: string;
  if (input.hardGate.status === "blocked") {
    verdict = "reject";
    verdictReason = `触发前置硬门禁拦截：${input.hardGate.reasons[0] ?? "不满足风控门槛"}`;
  } else if (opportunityScore >= input.strategyPack.verdictThresholds.goMinOpportunityScore) {
    if (!completeness.allowsGoVerdict) {
      verdict = "watch";
      verdictReason = `机会分 ${opportunityScore} 达标，但缺失关键真实观测字段（${completeness.missingCriticalFields.join(", ") || "数据完整度不足"}），按防幻觉纪律降级为观察待补数`;
    } else {
      verdict = "go";
      verdictReason = `通过全部风控门禁，乘除机会分 ${opportunityScore}（比值 ${opportunityRawRatio}）且数据完整度 ${Math.round(completeness.completenessRatio * 100)}%，建议进入测款入选`;
    }
  } else if (opportunityScore >= input.strategyPack.verdictThresholds.watchMinOpportunityScore) {
    verdict = "watch";
    verdictReason = `机会分 ${opportunityScore} 处于观察区间，建议纳入周级竞品时间线监控等待窗口信号`;
  } else {
    verdict = "reject";
    verdictReason = `机会分 ${opportunityScore} 低于观察阈值 ${input.strategyPack.verdictThresholds.watchMinOpportunityScore}（存在利润/竞争或风险短板）`;
  }

  return {
    verdict,
    verdictReason,
    opportunityScore,
    opportunityRawRatio,
    weightedLinearScore,
    completeness,
    dimensions: {
      demand: {
        score: Number((demandNorm * 100).toFixed(1)),
        weight: weights.demand,
        summary: demandVal !== null ? `商机需求指数 ${demandVal}，蓝海缺口 ${gapVal ?? "MISSING"}` : "需求数据 MISSING",
      },
      momentum: {
        score: Number((momentumNorm * 100).toFixed(1)),
        weight: weights.momentum,
        summary: `趋势势能 ${momentumVal ?? "MISSING"}，要素组合斜率 ${comboSlope !== null ? `${comboSlope}%` : "MISSING"}，阶段 ${input.lifecycleStage ?? "unknown"}`,
      },
      competition: {
        score: Number((competitionNorm * 100).toFixed(1)),
        weight: weights.competition,
        summary: `同款竞品 ${satCount ?? "MISSING"}，标杆评数 ${reviewCount ?? "MISSING"}，头部CR5 ${cr5 !== null ? `${cr5}%` : "MISSING"}`,
      },
      economics: {
        score: Number((economicsNorm * 100).toFixed(1)),
        weight: weights.economics,
        summary: bestProfit
          ? `最优货代净毛利 ${bestProfit.netMarginPct}%${bestProfit.weightEstimated ? "（估算重量）" : ""}，3x3 矩阵 ${input.profitSimulation.sensitivityMatrix3x3.flat().filter((c) => c.profitable).length}/9 格盈利`
          : "利润沙盘 MISSING",
      },
      supply: {
        score: Number((supplyNorm * 100).toFixed(1)),
        weight: weights.supply,
        summary: input.suppliers.length > 0
          ? `匹配 ${input.suppliers.length} 家 1688 供应商，主供韧性 ${input.suppliers[0]!.supplyResilienceScore}，美区尺码覆盖 ${input.suppliers[0]!.usSizeCoverageRatio !== null ? `${Math.round(input.suppliers[0]!.usSizeCoverageRatio * 100)}%` : "MISSING"}`
          : "未匹配到 1688 供应商",
      },
      fitRisk: {
        score: Number((fitRiskNorm * 100).toFixed(1)),
        weight: weights.fitRisk,
        summary: `竞品评分 ${ratingVal ?? "MISSING"}，视觉IP风险 ${input.ipRiskLevel}，严重退货痛点数 ${input.vocSevereReturnDriverCount}`,
      },
    },
  };
}
