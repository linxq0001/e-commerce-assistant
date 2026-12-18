import { createHash } from "node:crypto";
import type { AsyncDatabaseQueryable } from "@commerce/service-runtime";

export interface VisualDnaSample {
  axes: Record<string, string | string[]>;
  priceUsd?: number | null;
  imageUrl?: string | null;
}

export interface VisualComboTrendRecord {
  id: string;
  strategyPackId: string;
  weekStart: string;
  comboKey: string;
  comboLabels: string[];
  comboArity: 2 | 3;
  itemCount: number;
  prevWeekItemCount: number;
  wowSlopePct: number | null;
  avgPriceUsd: number | null;
  sampleImageUrls: string[];
}

export function startOfIsoWeekUtc(date: Date): string {
  const copy = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = copy.getUTCDay() || 7;
  copy.setUTCDate(copy.getUTCDate() - (day - 1));
  return copy.toISOString().slice(0, 10);
}

export function flattenDnaTokens(axes: Record<string, string | string[]>): string[] {
  const tokens: string[] = [];
  for (const [axis, value] of Object.entries(axes)) {
    if (axis === "seasonality") continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        const clean = String(item).trim().toLowerCase();
        if (clean) tokens.push(`${axis}:${clean}`);
      }
    } else if (typeof value === "string") {
      const clean = value.trim().toLowerCase();
      if (clean) tokens.push(`${axis}:${clean}`);
    }
  }
  return Array.from(new Set(tokens)).sort();
}

/**
 * Generates deterministic 2-tuple and 3-tuple element combinations from a single item's visual DNA.
 * Example: ["colorFamily:burgundy", "decorElements:bow", "toeShape:pointed_toe"]
 */
export function buildElementCombos(axes: Record<string, string | string[]>): Array<{
  comboKey: string;
  labels: string[];
  arity: 2 | 3;
}> {
  const tokens = flattenDnaTokens(axes).slice(0, 8);
  const combos: Array<{ comboKey: string; labels: string[]; arity: 2 | 3 }> = [];

  for (let i = 0; i < tokens.length; i += 1) {
    for (let j = i + 1; j < tokens.length; j += 1) {
      const pair = [tokens[i]!, tokens[j]!];
      combos.push({ comboKey: pair.join("+"), labels: pair, arity: 2 });
      for (let k = j + 1; k < tokens.length; k += 1) {
        const triple = [tokens[i]!, tokens[j]!, tokens[k]!];
        combos.push({ comboKey: triple.join("+"), labels: triple, arity: 3 });
      }
    }
  }
  return combos;
}

export function computeVisualComboTrends(input: {
  strategyPackId: string;
  weekStart: string;
  currentSamples: readonly VisualDnaSample[];
  previousWeekCounts: ReadonlyMap<string, number>;
}): VisualComboTrendRecord[] {
  const buckets = new Map<string, {
    labels: string[];
    arity: 2 | 3;
    count: number;
    prices: number[];
    images: Set<string>;
  }>();

  for (const sample of input.currentSamples) {
    const combos = buildElementCombos(sample.axes);
    for (const combo of combos) {
      const existing = buckets.get(combo.comboKey) ?? {
        labels: combo.labels,
        arity: combo.arity,
        count: 0,
        prices: [],
        images: new Set<string>(),
      };
      existing.count += 1;
      if (typeof sample.priceUsd === "number" && Number.isFinite(sample.priceUsd)) {
        existing.prices.push(sample.priceUsd);
      }
      if (sample.imageUrl && existing.images.size < 4) {
        existing.images.add(sample.imageUrl);
      }
      buckets.set(combo.comboKey, existing);
    }
  }

  const results: VisualComboTrendRecord[] = [];
  for (const [comboKey, bucket] of buckets.entries()) {
    const prev = input.previousWeekCounts.get(comboKey) ?? 0;
    const wowSlopePct = prev > 0
      ? Number((((bucket.count - prev) / prev) * 100).toFixed(2))
      : (bucket.count >= 2 ? 100 : null);
    const avgPriceUsd = bucket.prices.length > 0
      ? Number((bucket.prices.reduce((a, b) => a + b, 0) / bucket.prices.length).toFixed(2))
      : null;
    const id = `vcombo-${createHash("sha256").update(`${input.strategyPackId}:${input.weekStart}:${comboKey}`).digest("hex").slice(0, 16)}`;
    results.push({
      id,
      strategyPackId: input.strategyPackId,
      weekStart: input.weekStart,
      comboKey,
      comboLabels: bucket.labels,
      comboArity: bucket.arity,
      itemCount: bucket.count,
      prevWeekItemCount: prev,
      wowSlopePct,
      avgPriceUsd,
      sampleImageUrls: Array.from(bucket.images),
    });
  }

  return results.sort((a, b) => (b.wowSlopePct ?? -999) - (a.wowSlopePct ?? -999) || b.itemCount - a.itemCount);
}

export async function refreshVisualComboTrends(
  database: AsyncDatabaseQueryable,
  strategyPackId: string,
  samples: readonly VisualDnaSample[],
  now: Date = new Date(),
): Promise<VisualComboTrendRecord[]> {
  const weekStart = startOfIsoWeekUtc(now);
  const prevDate = new Date(new Date(`${weekStart}T00:00:00Z`).getTime() - 7 * 86_400_000);
  const prevWeekStart = prevDate.toISOString().slice(0, 10);

  const prevRows = await database.query<{ comboKey: string; itemCount: number }>(
    `
      SELECT combo_key AS "comboKey", item_count AS "itemCount"
      FROM radar_visual_combo_trends
      WHERE strategy_pack_id = $1 AND week_start = $2
    `,
    [strategyPackId, prevWeekStart],
  );
  const prevMap = new Map(prevRows.map((row) => [row.comboKey, Number(row.itemCount)]));

  const trends = computeVisualComboTrends({
    strategyPackId,
    weekStart,
    currentSamples: samples,
    previousWeekCounts: prevMap,
  });

  for (const trend of trends.slice(0, 120)) {
    await database.execute(
      `
        INSERT INTO radar_visual_combo_trends (
          id, strategy_pack_id, week_start, combo_key, combo_labels_json, combo_arity,
          item_count, prev_week_item_count, wow_slope_pct, avg_price_usd, sample_image_urls
        ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11::jsonb)
        ON CONFLICT (strategy_pack_id, week_start, combo_key) DO UPDATE SET
          item_count = EXCLUDED.item_count,
          prev_week_item_count = EXCLUDED.prev_week_item_count,
          wow_slope_pct = EXCLUDED.wow_slope_pct,
          avg_price_usd = EXCLUDED.avg_price_usd,
          sample_image_urls = EXCLUDED.sample_image_urls
      `,
      [
        trend.id,
        trend.strategyPackId,
        trend.weekStart,
        trend.comboKey,
        JSON.stringify(trend.comboLabels),
        trend.comboArity,
        trend.itemCount,
        trend.prevWeekItemCount,
        trend.wowSlopePct,
        trend.avgPriceUsd,
        JSON.stringify(trend.sampleImageUrls),
      ],
    );
  }

  return trends;
}
