import { randomUUID } from "node:crypto";
import type { AsyncDatabaseQueryable } from "@commerce/service-runtime";

export interface CompetitorSnapshotObservation {
  candidateId: string;
  observedDate: string; // YYYY-MM-DD
  priceUsd: number | null;
  rating: number | null;
  reviewCount: number | null;
  negativeReviewRatePct: number | null;
  newNegativeTopics?: string[];
}

export interface TimelineWindowEvaluation {
  windowSignal: "opening_alert" | "stable" | "closing_warning";
  reason: string;
}

export interface CompetitorSnapshotRecord extends CompetitorSnapshotObservation {
  id: string;
  windowSignal: TimelineWindowEvaluation["windowSignal"];
  windowSignalReason: string;
  createdAt: string;
}

/**
 * Evaluates entry-window momentum from consecutive competitor snapshots:
 * - If competitor negative review rate drops significantly or price collapses -> `closing_warning` (competitor iterating / price war)
 * - If negative review rate stays high while review velocity grows & price holds firm -> `opening_alert` (ripe entry window)
 */
export function evaluateWindowSignal(
  previous: Pick<CompetitorSnapshotObservation, "priceUsd" | "reviewCount" | "negativeReviewRatePct"> | null,
  current: Pick<CompetitorSnapshotObservation, "priceUsd" | "reviewCount" | "negativeReviewRatePct">,
): TimelineWindowEvaluation {
  if (!previous) {
    return {
      windowSignal: "stable",
      reason: "首次建立观察基线快照，等待下周对比趋势",
    };
  }

  const negDelta =
    previous.negativeReviewRatePct !== null && current.negativeReviewRatePct !== null
      ? Number((current.negativeReviewRatePct - previous.negativeReviewRatePct).toFixed(2))
      : null;
  const priceDeltaPct =
    previous.priceUsd !== null && previous.priceUsd > 0 && current.priceUsd !== null
      ? Number((((current.priceUsd - previous.priceUsd) / previous.priceUsd) * 100).toFixed(2))
      : null;
  const reviewGrowth =
    previous.reviewCount !== null && current.reviewCount !== null
      ? current.reviewCount - previous.reviewCount
      : null;

  if (negDelta !== null && negDelta <= -3) {
    return {
      windowSignal: "closing_warning",
      reason: `竞品差评率下降 ${Math.abs(negDelta)}pp（对手已在改进品质），差异化切入窗口正在收窄`,
    };
  }
  if (priceDeltaPct !== null && priceDeltaPct <= -12) {
    return {
      windowSignal: "closing_warning",
      reason: `竞品售价下探 ${Math.abs(priceDeltaPct)}%（触发价格战风险），建议谨慎跟进`,
    };
  }
  if (
    current.negativeReviewRatePct !== null &&
    current.negativeReviewRatePct >= 15 &&
    (priceDeltaPct === null || priceDeltaPct >= -5) &&
    (reviewGrowth === null || reviewGrowth >= 5)
  ) {
    return {
      windowSignal: "opening_alert",
      reason: `竞品差评率维持高位 (${current.negativeReviewRatePct}%)、价格企稳且评论继续增长 (+${reviewGrowth ?? "?"})，触发二次切入提醒`,
    };
  }

  return {
    windowSignal: "stable",
    reason: "竞品价格与评价指标平稳，继续按周观察",
  };
}

export async function recordCompetitorSnapshot(
  database: AsyncDatabaseQueryable,
  obs: CompetitorSnapshotObservation,
  now: Date = new Date(),
): Promise<CompetitorSnapshotRecord> {
  const prev = await database.queryOne<{
    priceUsd: number | null;
    reviewCount: number | null;
    negativeReviewRatePct: number | null;
  }>(
    `
      SELECT price_usd AS "priceUsd", review_count AS "reviewCount",
        negative_review_rate_pct AS "negativeReviewRatePct"
      FROM radar_competitor_snapshots
      WHERE candidate_id = $1 AND observed_date < $2
      ORDER BY observed_date DESC
      LIMIT 1
    `,
    [obs.candidateId, obs.observedDate],
  );

  const evaluation = evaluateWindowSignal(
    prev
      ? {
        priceUsd: prev.priceUsd !== null ? Number(prev.priceUsd) : null,
        reviewCount: prev.reviewCount !== null ? Number(prev.reviewCount) : null,
        negativeReviewRatePct: prev.negativeReviewRatePct !== null ? Number(prev.negativeReviewRatePct) : null,
      }
      : null,
    obs,
  );

  const id = randomUUID();
  const createdAt = now.toISOString();

  await database.execute(
    `
      INSERT INTO radar_competitor_snapshots (
        id, candidate_id, observed_date, price_usd, rating, review_count,
        negative_review_rate_pct, new_negative_topics_json, window_signal, window_signal_reason, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)
      ON CONFLICT (candidate_id, observed_date) DO UPDATE SET
        price_usd = EXCLUDED.price_usd,
        rating = EXCLUDED.rating,
        review_count = EXCLUDED.review_count,
        negative_review_rate_pct = EXCLUDED.negative_review_rate_pct,
        new_negative_topics_json = EXCLUDED.new_negative_topics_json,
        window_signal = EXCLUDED.window_signal,
        window_signal_reason = EXCLUDED.window_signal_reason
    `,
    [
      id,
      obs.candidateId,
      obs.observedDate,
      obs.priceUsd,
      obs.rating,
      obs.reviewCount,
      obs.negativeReviewRatePct,
      JSON.stringify(obs.newNegativeTopics ?? []),
      evaluation.windowSignal,
      evaluation.reason,
      createdAt,
    ],
  );

  return {
    id,
    ...obs,
    newNegativeTopics: obs.newNegativeTopics ?? [],
    windowSignal: evaluation.windowSignal,
    windowSignalReason: evaluation.reason,
    createdAt,
  };
}

export async function listWatchlistTimeline(
  database: AsyncDatabaseQueryable,
  strategyPackId: string,
): Promise<Array<{
  candidateId: string;
  title: string;
  benchmarkProductUrl: string | null;
  verdict: string;
  opportunityScore: number;
  latestSignal: string;
  latestReason: string | null;
  snapshots: CompetitorSnapshotRecord[];
}>> {
  const candidates = await database.query<Record<string, unknown>>(
    `
      SELECT id, title, benchmark_product_url AS "benchmarkProductUrl",
        verdict, opportunity_score AS "opportunityScore"
      FROM radar_candidates
      WHERE strategy_pack_id = $1 AND (review_status = 'watchlist' OR verdict = 'watch')
      ORDER BY opportunity_score DESC
      LIMIT 50
    `,
    [strategyPackId],
  );

  const output = [];
  for (const cand of candidates) {
    const snaps = await database.query<Record<string, unknown>>(
      `
        SELECT id, candidate_id AS "candidateId", observed_date AS "observedDate",
          price_usd AS "priceUsd", rating, review_count AS "reviewCount",
          negative_review_rate_pct AS "negativeReviewRatePct",
          new_negative_topics_json AS "newNegativeTopics",
          window_signal AS "windowSignal", window_signal_reason AS "windowSignalReason",
          created_at AS "createdAt"
        FROM radar_competitor_snapshots
        WHERE candidate_id = $1
        ORDER BY observed_date ASC
      `,
      [cand.id],
    );
    const mapped: CompetitorSnapshotRecord[] = snaps.map((s) => ({
      id: String(s.id),
      candidateId: String(s.candidateId),
      observedDate: s.observedDate instanceof Date ? s.observedDate.toISOString().slice(0, 10) : String(s.observedDate),
      priceUsd: s.priceUsd !== null && s.priceUsd !== undefined ? Number(s.priceUsd) : null,
      rating: s.rating !== null && s.rating !== undefined ? Number(s.rating) : null,
      reviewCount: s.reviewCount !== null && s.reviewCount !== undefined ? Number(s.reviewCount) : null,
      negativeReviewRatePct: s.negativeReviewRatePct !== null && s.negativeReviewRatePct !== undefined
        ? Number(s.negativeReviewRatePct)
        : null,
      newNegativeTopics: Array.isArray(s.newNegativeTopics) ? s.newNegativeTopics.map(String) : [],
      windowSignal: String(s.windowSignal) as TimelineWindowEvaluation["windowSignal"],
      windowSignalReason: String(s.windowSignalReason ?? ""),
      createdAt: s.createdAt instanceof Date ? s.createdAt.toISOString() : String(s.createdAt),
    }));
    const latest = mapped[mapped.length - 1];
    output.push({
      candidateId: String(cand.id),
      title: String(cand.title),
      benchmarkProductUrl: cand.benchmarkProductUrl ? String(cand.benchmarkProductUrl) : null,
      verdict: String(cand.verdict),
      opportunityScore: Number(cand.opportunityScore ?? 0),
      latestSignal: latest?.windowSignal ?? "stable",
      latestReason: latest?.windowSignalReason ?? null,
      snapshots: mapped,
    });
  }
  return output;
}
