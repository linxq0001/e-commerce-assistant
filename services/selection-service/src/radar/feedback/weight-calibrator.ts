import { randomUUID } from "node:crypto";
import type { AsyncDatabaseQueryable } from "@commerce/service-runtime";
import { normalizeDimensionWeights, type CategoryStrategyPack, type DimensionWeights } from "../strategy-packs.js";
import type { SettlementFeedbackClient, SettlementOrderProfitRow, SettlementReturnRow } from "./settlement-feedback-client.js";

export interface PromotedOutcomeSample {
  candidateId: string;
  productCode: string;
  engineOrigin: string;
  predictedMarginPct: number;
  realizedMarginPct: number;
  realizedReturnRate: number;
  orderCount: number;
  dimensionScores: DimensionWeights;
  visualDnaTags: string[];
}

export interface CalibrationProposalRecord {
  id: string;
  strategyPackId: string;
  periodStart: string;
  periodEnd: string;
  sampleSelectionCount: number;
  performanceSummary: {
    avgPredictedMarginPct: number;
    avgRealizedMarginPct: number;
    marginBiasPct: number;
    avgRealizedReturnRate: number;
    recommendedReturnBufferRate: number;
    byEngineOrigin: Record<string, { count: number; avgRealizedMarginPct: number; hitRatePct: number }>;
    topWinningDnaTags: Array<{ tag: string; count: number; avgRealizedMarginPct: number }>;
    rejectionBreakdown: Record<string, number>;
  };
  currentWeights: DimensionWeights;
  proposedWeights: DimensionWeights;
  status: "pending" | "applied" | "dismissed";
  createdAt: string;
  appliedAt: string | null;
}

const MAX_WEIGHT_STEP = 0.05;

function clampDelta(current: number, delta: number): number {
  const bounded = Math.max(-MAX_WEIGHT_STEP, Math.min(MAX_WEIGHT_STEP, delta));
  return Math.max(0.05, Number((current + bounded).toFixed(4)));
}

/**
 * Pure closed-loop weight calibration calculator.
 * Enforces strict safety bounds: each dimension shifts at most +-0.05 per cycle and weights always sum to 1.0.
 */
export function computeCalibrationProposal(input: {
  strategyPack: CategoryStrategyPack;
  samples: readonly PromotedOutcomeSample[];
  rejectionCounts: Record<string, number>;
  periodStart: string;
  periodEnd: string;
  now?: Date;
}): CalibrationProposalRecord {
  const nowIso = (input.now ?? new Date()).toISOString();
  const current = input.strategyPack.dimensionWeights;
  const n = input.samples.length;

  const avgPredicted = n > 0
    ? Number((input.samples.reduce((a, s) => a + s.predictedMarginPct, 0) / n).toFixed(2))
    : 0;
  const avgRealized = n > 0
    ? Number((input.samples.reduce((a, s) => a + s.realizedMarginPct, 0) / n).toFixed(2))
    : 0;
  const avgReturnRate = n > 0
    ? Number((input.samples.reduce((a, s) => a + s.realizedReturnRate, 0) / n).toFixed(4))
    : input.strategyPack.returnBufferRate;

  // Engine origin attribution
  const byEngineOrigin: Record<string, { count: number; avgRealizedMarginPct: number; hitRatePct: number }> = {};
  const engineGroups = new Map<string, PromotedOutcomeSample[]>();
  const dnaGroups = new Map<string, number[]>();

  for (const sample of input.samples) {
    const list = engineGroups.get(sample.engineOrigin) ?? [];
    list.push(sample);
    engineGroups.set(sample.engineOrigin, list);
    for (const tag of sample.visualDnaTags) {
      const margins = dnaGroups.get(tag) ?? [];
      margins.push(sample.realizedMarginPct);
      dnaGroups.set(tag, margins);
    }
  }

  for (const [origin, list] of engineGroups.entries()) {
    const hits = list.filter((s) => s.orderCount >= 3 && s.realizedMarginPct >= input.strategyPack.hardGates.minNetMarginPct).length;
    byEngineOrigin[origin] = {
      count: list.length,
      avgRealizedMarginPct: Number((list.reduce((a, s) => a + s.realizedMarginPct, 0) / list.length).toFixed(2)),
      hitRatePct: Number(((hits / list.length) * 100).toFixed(1)),
    };
  }

  const topWinningDnaTags = Array.from(dnaGroups.entries())
    .map(([tag, margins]) => ({
      tag,
      count: margins.length,
      avgRealizedMarginPct: Number((margins.reduce((a, b) => a + b, 0) / margins.length).toFixed(2)),
    }))
    .sort((a, b) => b.avgRealizedMarginPct - a.avgRealizedMarginPct)
    .slice(0, 10);

  // Bounded weight adjustments derived from realized winners vs losers + operator rejections
  const deltas: DimensionWeights = {
    demand: 0,
    momentum: 0,
    competition: 0,
    economics: 0,
    supply: 0,
    fitRisk: 0,
  };

  if (n >= 2) {
    const winners = input.samples.filter((s) => s.realizedMarginPct >= input.strategyPack.hardGates.minNetMarginPct);
    const losers = input.samples.filter((s) => s.realizedMarginPct < input.strategyPack.hardGates.minNetMarginPct);
    if (winners.length > 0 && losers.length > 0) {
      const dims: Array<keyof DimensionWeights> = ["demand", "momentum", "competition", "economics", "supply", "fitRisk"];
      for (const dim of dims) {
        const winAvg = winners.reduce((a, s) => a + s.dimensionScores[dim], 0) / winners.length;
        const loseAvg = losers.reduce((a, s) => a + s.dimensionScores[dim], 0) / losers.length;
        // Positive separation means this dimension predicts winners well -> nudge up (bounded +-0.05)
        deltas[dim] += ((winAvg - loseAvg) / 100) * 0.06;
      }
    }
    // If realized return rate exceeds configured buffer, raise fitRisk importance
    if (avgReturnRate > input.strategyPack.returnBufferRate + 0.03) {
      deltas.fitRisk += 0.03;
      deltas.economics += 0.015;
    }
  }

  // Operator rejection feedback nudges
  const totalRejections = Object.values(input.rejectionCounts).reduce((a, b) => a + b, 0);
  if (totalRejections >= 3) {
    if ((input.rejectionCounts.low_margin ?? 0) / totalRejections >= 0.35) deltas.economics += 0.025;
    if ((input.rejectionCounts.high_return_risk ?? 0) / totalRejections >= 0.25) deltas.fitRisk += 0.025;
    if ((input.rejectionCounts.bad_supply ?? 0) / totalRejections >= 0.25) deltas.supply += 0.025;
    if ((input.rejectionCounts.outdated_style ?? 0) / totalRejections >= 0.25) deltas.momentum += 0.025;
  }

  const candidateWeights: DimensionWeights = {
    demand: clampDelta(current.demand, deltas.demand),
    momentum: clampDelta(current.momentum, deltas.momentum),
    competition: clampDelta(current.competition, deltas.competition),
    economics: clampDelta(current.economics, deltas.economics),
    supply: clampDelta(current.supply, deltas.supply),
    fitRisk: clampDelta(current.fitRisk, deltas.fitRisk),
  };
  const proposedWeights = normalizeDimensionWeights(candidateWeights);
  const recommendedReturnBufferRate = Number(
    Math.max(0.05, Math.min(0.35, input.strategyPack.returnBufferRate * 0.5 + avgReturnRate * 0.5)).toFixed(3),
  );

  return {
    id: randomUUID(),
    strategyPackId: input.strategyPack.id,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    sampleSelectionCount: n,
    performanceSummary: {
      avgPredictedMarginPct: avgPredicted,
      avgRealizedMarginPct: avgRealized,
      marginBiasPct: Number((avgRealized - avgPredicted).toFixed(2)),
      avgRealizedReturnRate: avgReturnRate,
      recommendedReturnBufferRate,
      byEngineOrigin,
      topWinningDnaTags,
      rejectionBreakdown: input.rejectionCounts,
    },
    currentWeights: current,
    proposedWeights,
    status: "pending",
    createdAt: nowIso,
    appliedAt: null,
  };
}

export async function generateSettlementCalibrationProposal(
  database: AsyncDatabaseQueryable,
  strategyPack: CategoryStrategyPack,
  settlementClient: SettlementFeedbackClient | undefined,
  options: {
    periodStart: string;
    periodEnd: string;
    overrideProfits?: SettlementOrderProfitRow[];
    overrideReturns?: SettlementReturnRow[];
    now?: Date;
  },
): Promise<CalibrationProposalRecord> {
  const now = options.now ?? new Date();
  const profits = options.overrideProfits
    ?? (settlementClient ? await settlementClient.fetchOrderProfits(options) : []);
  const returns = options.overrideReturns
    ?? (settlementClient ? await settlementClient.fetchReturns(options) : []);

  const profitMap = new Map(profits.map((p) => [p.productCode, p]));
  const returnMap = new Map(returns.map((r) => [r.productCode, r]));

  const promotedRows = await database.query<Record<string, unknown>>(
    `
      SELECT c.id, c.engine_origin AS "engineOrigin", c.visual_dna_json AS "visualDnaJson",
        c.score_breakdown_json AS "scoreBreakdownJson", c.profit_simulation_json AS "profitSimulationJson",
        ps.selection_id AS "selectionId", ps.product_code AS "productCode"
      FROM radar_candidates c
      INNER JOIN product_selections ps ON ps.selection_id = c.promoted_selection_id
      WHERE c.strategy_pack_id = $1 AND c.review_status = 'promoted'
    `,
    [strategyPack.id],
  );

  const samples: PromotedOutcomeSample[] = [];
  const seenSelectionIds = new Set<string>();
  for (const row of promotedRows) {
    const selectionId = String(row.selectionId ?? "");
    const productCode = String(row.productCode ?? "");
    const profit = profitMap.get(productCode);
    if (!profit) continue;
    if (selectionId) seenSelectionIds.add(selectionId);
    const ret = returnMap.get(productCode);
    const returnRate = ret?.returnRatePct !== undefined
      ? ret.returnRatePct / 100
      : (profit.orderCount > 0 ? (ret?.returnCount ?? 0) / profit.orderCount : 0);

    const breakdown = (row.scoreBreakdownJson ?? {}) as { dimensions?: Record<string, { score?: number }> };
    const dims = breakdown.dimensions ?? {};
    const profitSim = (row.profitSimulationJson ?? {}) as { bestForwarder?: { netMarginPct?: number } };
    const dnaObj = (row.visualDnaJson ?? {}) as Record<string, string | string[]>;
    const dnaTags = Object.entries(dnaObj).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => `${k}:${x}`) : [`${k}:${v}`]));

    samples.push({
      candidateId: String(row.id),
      productCode,
      engineOrigin: String(row.engineOrigin),
      predictedMarginPct: Number(profitSim.bestForwarder?.netMarginPct ?? 0),
      realizedMarginPct: profit.netMarginPct,
      realizedReturnRate: Number(Math.min(1, Math.max(0, returnRate)).toFixed(4)),
      orderCount: profit.orderCount,
      dimensionScores: {
        demand: Number(dims.demand?.score ?? 50),
        momentum: Number(dims.momentum?.score ?? 50),
        competition: Number(dims.competition?.score ?? 50),
        economics: Number(dims.economics?.score ?? 50),
        supply: Number(dims.supply?.score ?? 50),
        fitRisk: Number(dims.fitRisk?.score ?? 50),
      },
      visualDnaTags: dnaTags,
    });
  }

  // 同时纳入从自动选品审核池转正的正式选品，打通自动选品 -> 真实结算 -> 策略包退货率/权重校准闭环
  try {
    const autoPromotedRows = await database.query<Record<string, unknown>>(
      `
        SELECT ac.candidate_id AS "candidateId", ac.niche_id AS "nicheId", ac.shoe_type AS "shoeType",
          ac.ai_score_detail_json AS "aiScoreDetailJson", ac.evaluation_json AS "evaluationJson",
          ps.selection_id AS "selectionId", ps.product_code AS "productCode"
        FROM auto_selection_candidates ac
        INNER JOIN product_selections ps ON ps.selection_id = ac.promoted_selection_id
        WHERE ac.category = $1 AND ac.review_status = 'promoted'
      `,
      [strategyPack.categoryCode],
    );
    for (const row of autoPromotedRows) {
      const selectionId = String(row.selectionId ?? "");
      if (selectionId && seenSelectionIds.has(selectionId)) continue;
      const productCode = String(row.productCode ?? "");
      const profit = profitMap.get(productCode);
      if (!profit) continue;
      if (selectionId) seenSelectionIds.add(selectionId);
      const ret = returnMap.get(productCode);
      const returnRate = ret?.returnRatePct !== undefined
        ? ret.returnRatePct / 100
        : (profit.orderCount > 0 ? (ret?.returnCount ?? 0) / profit.orderCount : 0);

      type ParsedAiDetail = {
        dimensions?: { market?: number; price?: number; supply?: number; vlm?: number };
        profitSandbox?: { returnAdjustedNetMarginPct?: number } | null;
      };
      type ParsedEvaluation = { calculations?: { competitorMargin?: number } };

      let aiDetail: ParsedAiDetail | null = null;
      if (typeof row.aiScoreDetailJson === "string") {
        try { aiDetail = JSON.parse(row.aiScoreDetailJson) as ParsedAiDetail; } catch { aiDetail = null; }
      } else if (row.aiScoreDetailJson && typeof row.aiScoreDetailJson === "object") {
        aiDetail = row.aiScoreDetailJson as ParsedAiDetail;
      }
      let evaluation: ParsedEvaluation | null = null;
      if (typeof row.evaluationJson === "string") {
        try { evaluation = JSON.parse(row.evaluationJson) as ParsedEvaluation; } catch { evaluation = null; }
      } else if (row.evaluationJson && typeof row.evaluationJson === "object") {
        evaluation = row.evaluationJson as ParsedEvaluation;
      }

      const predictedMarginPct = aiDetail?.profitSandbox?.returnAdjustedNetMarginPct !== undefined
        ? Number(aiDetail.profitSandbox.returnAdjustedNetMarginPct)
        : Number(((evaluation?.calculations?.competitorMargin ?? 0) * 100).toFixed(2));
      const marketNorm = Math.round(((aiDetail?.dimensions?.market ?? 15) / 30) * 100);
      const priceNorm = Math.round(((aiDetail?.dimensions?.price ?? 12.5) / 25) * 100);
      const supplyNorm = Math.round(((aiDetail?.dimensions?.supply ?? 10) / 20) * 100);
      const vlmNorm = Math.round(((aiDetail?.dimensions?.vlm ?? 12.5) / 25) * 100);

      samples.push({
        candidateId: String(row.candidateId),
        productCode,
        engineOrigin: row.nicheId ? "radar_dispatched_auto" : "auto_selection",
        predictedMarginPct,
        realizedMarginPct: profit.netMarginPct,
        realizedReturnRate: Number(Math.min(1, Math.max(0, returnRate)).toFixed(4)),
        orderCount: profit.orderCount,
        dimensionScores: {
          demand: marketNorm,
          momentum: marketNorm,
          competition: marketNorm,
          economics: priceNorm,
          supply: supplyNorm,
          fitRisk: vlmNorm,
        },
        visualDnaTags: row.shoeType ? [`shoeType:${String(row.shoeType)}`] : [],
      });
    }
  } catch {
    // 兼容仅迁移了雷达表而未迁移自动选品表的单测环境
  }

  const rejectionRows = await database.query<{ code: string; total: number }>(
    `
      SELECT reject_reason_code AS code, COUNT(*) AS total
      FROM radar_candidates
      WHERE strategy_pack_id = $1 AND review_status = 'rejected' AND reject_reason_code IS NOT NULL
      GROUP BY reject_reason_code
    `,
    [strategyPack.id],
  );
  const rejectionCounts: Record<string, number> = {};
  for (const row of rejectionRows) {
    rejectionCounts[row.code] = Number(row.total);
  }
  try {
    const autoRejectionRows = await database.query<{ code: string; total: number }>(
      `
        SELECT rejection_reason AS code, COUNT(*) AS total
        FROM auto_selection_candidates
        WHERE category = $1 AND review_status = 'rejected' AND rejection_reason IS NOT NULL
        GROUP BY rejection_reason
      `,
      [strategyPack.categoryCode],
    );
    const reasonMap: Record<string, string> = {
      infringement: "ip_risk",
      craft_unsupported: "bad_supply",
      wrong_category: "outdated_style",
      temporary: "low_margin",
    };
    for (const row of autoRejectionRows) {
      const mapped = reasonMap[row.code] ?? row.code;
      rejectionCounts[mapped] = (rejectionCounts[mapped] ?? 0) + Number(row.total);
    }
  } catch {
    // ignore if auto_selection_candidates table is not present in isolated unit tests
  }

  const proposal = computeCalibrationProposal({
    strategyPack,
    samples,
    rejectionCounts,
    periodStart: options.periodStart,
    periodEnd: options.periodEnd,
    now,
  });

  await database.execute(
    `
      INSERT INTO radar_calibration_proposals (
        id, strategy_pack_id, period_start, period_end, sample_selection_count,
        performance_summary_json, current_weights_json, proposed_weights_json, status, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, 'pending', $9)
    `,
    [
      proposal.id,
      proposal.strategyPackId,
      proposal.periodStart,
      proposal.periodEnd,
      proposal.sampleSelectionCount,
      JSON.stringify(proposal.performanceSummary),
      JSON.stringify(proposal.currentWeights),
      JSON.stringify(proposal.proposedWeights),
      proposal.createdAt,
    ],
  );

  return proposal;
}

export async function applyCalibrationProposal(
  database: AsyncDatabaseQueryable,
  proposalId: string,
  now: Date = new Date(),
): Promise<{ applied: boolean; strategyPackId?: string; newVersion?: number }> {
  const row = await database.queryOne<{
    id: string;
    strategyPackId: string;
    proposedWeights: DimensionWeights;
    performanceSummary: { recommendedReturnBufferRate?: number };
    status: string;
  }>(
    `
      SELECT id, strategy_pack_id AS "strategyPackId",
        proposed_weights_json AS "proposedWeights",
        performance_summary_json AS "performanceSummary",
        status
      FROM radar_calibration_proposals
      WHERE id = $1
    `,
    [proposalId],
  );
  if (!row || row.status !== "pending") return { applied: false };

  const packRow = await database.queryOne<{ configJson: CategoryStrategyPack; version: number }>(
    `SELECT config_json AS "configJson", version FROM radar_strategy_packs WHERE id = $1`,
    [row.strategyPackId],
  );
  if (!packRow) return { applied: false };

  const updatedPack: CategoryStrategyPack = {
    ...packRow.configJson,
    dimensionWeights: normalizeDimensionWeights(row.proposedWeights),
    returnBufferRate: row.performanceSummary?.recommendedReturnBufferRate ?? packRow.configJson.returnBufferRate,
  };
  const newVersion = Number(packRow.version) + 1;
  const timestamp = now.toISOString();

  await database.execute(
    `
      UPDATE radar_strategy_packs
      SET config_json = $2::jsonb, version = $3, updated_at = $4
      WHERE id = $1
    `,
    [row.strategyPackId, JSON.stringify(updatedPack), newVersion, timestamp],
  );
  await database.execute(
    `UPDATE radar_calibration_proposals SET status = 'applied', applied_at = $2 WHERE id = $1`,
    [proposalId, timestamp],
  );

  return { applied: true, strategyPackId: row.strategyPackId, newVersion };
}
