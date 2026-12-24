import type { VisualDnaExtraction } from "../ai/visual-dna-extractor.js";
import type { ScoredSupplierOffer } from "../engines/supplier-scorer.js";
import type { StoreDedupeResult } from "../engines/store-dedupe-checker.js";
import { matchRiskRules, type RiskRuleRecord } from "../risk-rules.js";
import type { CategoryStrategyPack } from "../strategy-packs.js";
import type { ProfitSimulationResult } from "./profit-simulator.js";

export interface HardGateEvaluationInput {
  strategyPack: CategoryStrategyPack;
  title: string;
  nicheKeywords?: readonly string[];
  riskRules: readonly RiskRuleRecord[];
  visualDna?: VisualDnaExtraction | null;
  storeDedupe: StoreDedupeResult;
  profitSimulation: ProfitSimulationResult;
  similarCompetitorCount: number | null;
  brandConcentrationCr5: number | null;
  benchmarkRating: number | null;
  benchmarkReviewCount: number | null;
  suppliers: readonly ScoredSupplierOffer[];
}

export interface HardGateResult {
  status: "passed" | "blocked";
  reasons: string[];
  warnings: string[];
}

export function evaluateHardGates(input: HardGateEvaluationInput): HardGateResult {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const gates = input.strategyPack.hardGates;

  // 1. Trademark / Self-brand text rules + VLM visual IP risk
  const textToScan = [input.title, ...(input.nicheKeywords ?? [])].join(" ");
  const textMatches = matchRiskRules(textToScan, input.riskRules);
  for (const match of textMatches) {
    if (match.severity === "block") {
      reasons.push(`IP/品牌拦截: 命中规则 "${match.pattern}" (${match.ruleType})`);
    } else {
      warnings.push(`风险提示: 命中观察词 "${match.pattern}"`);
    }
  }
  if (input.visualDna?.ipRiskLevel === "high") {
    reasons.push(`VLM 视觉侵权拦截: ${input.visualDna.ipRiskEvidence ?? "疑似大牌外观/商标特征"}`);
  } else if (input.visualDna?.ipRiskLevel === "medium") {
    warnings.push(`VLM 视觉风控提示: ${input.visualDna.ipRiskEvidence ?? "存在相似大牌元素，请人工复核"}`);
  }

  // 2. In-store exact duplicate gate
  if (input.storeDedupe.status === "exact_duplicate") {
    reasons.push(`店内撞款拦截: ${input.storeDedupe.reason ?? "与已入选商品重复"}`);
  } else if (input.storeDedupe.status === "similar_warning") {
    warnings.push(`相似款提示: ${input.storeDedupe.reason ?? "与已入选商品较相似"}`);
  }

  // 3. Unit economics & volumetric weight gate
  if (input.profitSimulation.canSimulate && input.profitSimulation.bestForwarder) {
    const best = input.profitSimulation.bestForwarder;
    if (best.netMarginPct < gates.minNetMarginPct) {
      reasons.push(
        `利润底线拦截: 最优货代 (${best.forwarderName}) 含退货损耗净毛利率 ${best.netMarginPct}% < 阈值 ${gates.minNetMarginPct}%`,
      );
    }
    if (best.volumetricRatio !== null && best.volumetricRatio > gates.maxVolumetricRatio && best.netMarginPct < gates.minNetMarginPct + 5) {
      reasons.push(
        `抛货体积重拦截: 抛重比 ${best.volumetricRatio}x 超过上限 ${gates.maxVolumetricRatio}x 且毛利缓冲不足`,
      );
    }
  }

  // 4. Market saturation / monopoly gate
  if (input.similarCompetitorCount !== null && input.similarCompetitorCount > gates.maxCompetitorSaturation) {
    reasons.push(`同款红海拦截: 同款/高度相似竞品数 ${input.similarCompetitorCount} > 红线 ${gates.maxCompetitorSaturation}`);
  }
  if (input.brandConcentrationCr5 !== null && input.brandConcentrationCr5 > gates.maxBrandConcentrationCr5) {
    reasons.push(`品牌垄断拦截: 头部 CR5 占比 ${input.brandConcentrationCr5}% > 红线 ${gates.maxBrandConcentrationCr5}%`);
  }

  // 5. Quality & supplier fulfillment red lines
  if (
    input.benchmarkRating !== null &&
    input.benchmarkReviewCount !== null &&
    input.benchmarkReviewCount >= gates.minRatingSampleSize &&
    input.benchmarkRating < gates.minCompetitorRating
  ) {
    reasons.push(
      `高退货/差评坑品拦截: 竞品评分 ${input.benchmarkRating} (${input.benchmarkReviewCount} 评) < 底线 ${gates.minCompetitorRating}`,
    );
  }

  if (input.suppliers.length > 0) {
    const hasAcceptableMoq = input.suppliers.some((s) => s.moq === null || s.moq === undefined || s.moq <= gates.maxSupplierMoq);
    if (!hasAcceptableMoq) {
      reasons.push(`供应链起订量拦截: 所有候选 1688 供应商 MOQ 均高于上限 ${gates.maxSupplierMoq}`);
    }
    const observedSizeSuppliers = input.suppliers.filter((s) => s.usSizeCoverageRatio !== null);
    if (
      observedSizeSuppliers.length > 0 &&
      observedSizeSuppliers.every((s) => s.usSizeCoverageRatio! < gates.minUsSizeCoverageRatio)
    ) {
      reasons.push(
        `美区尺码断码拦截: 所有已观测尺码的供应商美区尺码覆盖率均低于 ${Math.round(gates.minUsSizeCoverageRatio * 100)}%`,
      );
    }
  }

  return {
    status: reasons.length > 0 ? "blocked" : "passed",
    reasons,
    warnings,
  };
}
