import { createHash, randomUUID } from "node:crypto";
import type { AsyncServiceDatabase } from "@commerce/service-runtime";
import { createAutoSelectionRun } from "../auto-selection-store.js";
import type { CollectionServiceClient } from "../collection-service-client.js";
import type { StoreServiceClient } from "../store-service-client.js";
import { createExternalTrendConnector } from "./connectors/external-trend-connectors.js";
import { createSheinMarketConnector } from "./connectors/shein-market-connector.js";
import { recordCompetitorSnapshot, type CompetitorSnapshotRecord } from "./monitors/watchlist-monitor.js";
import { persistSignalSnapshot, rebuildNichesForStrategyPack } from "./niche-aggregator.js";
import { listStrategyPacks, readStrategyPack, readStrategyPackByCategoryCode } from "./radar-schema.js";
import { listRiskRules } from "./risk-rules.js";
import type { CategoryStrategyPack } from "./strategy-packs.js";

export interface AutoDispatchResult {
  dispatched: boolean;
  runId: string | null;
  nicheCount: number;
  keywordCount: number;
  dispatchedNicheIds: string[];
}

const SPANISH_SHOE_TERM_RE = /\b(zapatos|botas|mujer|sandalias|tacones|tenis|calzado|de)\b/i;
const BOOT_KEYWORD_RE = /\b(boot|boots|bootie|booties|chelsea|cowgirl|cowboy)\b|靴/i;

export function normalizeRadarKeywordSignature(keyword: string): string {
  const tokens = keyword
    .toLowerCase()
    .replace(/['’`\-_,./]+/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t && t !== "for" && t !== "women" && t !== "womens" && t !== "s");
  if (tokens.length === 0) return keyword.trim().toLowerCase();
  return Array.from(new Set(tokens)).sort().join(" ");
}

export function pickRadarKeywordsForNiche(
  candidates: string[],
  displayName: string,
  limit: number,
  seenSignatures?: Set<string>,
): string[] {
  const pool = (candidates.length > 0 ? candidates : [displayName])
    .map((k) => String(k).trim())
    .filter(Boolean);
  const englishOnly = pool.filter(
    (k) => /^[a-z0-9\s'’\-]+$/i.test(k) && !SPANISH_SHOE_TERM_RE.test(k),
  );
  const prioritized = englishOnly.length > 0 ? englishOnly : pool;

  const picked: string[] = [];
  const localSigs = seenSignatures ?? new Set<string>();
  for (const kw of prioritized) {
    const sig = normalizeRadarKeywordSignature(kw);
    if (localSigs.has(sig)) continue;
    localSigs.add(sig);
    picked.push(kw);
    if (picked.length >= limit) break;
  }
  return picked;
}

export function hasBootKeyword(keywords: ReadonlyArray<{ keyword: string; translation?: string }>): boolean {
  return keywords.some(
    (entry) => BOOT_KEYWORD_RE.test(entry.keyword) || (entry.translation ? BOOT_KEYWORD_RE.test(entry.translation) : false),
  );
}

export async function autoDispatchQualifyingNiches(
  database: AsyncServiceDatabase,
  pack: CategoryStrategyPack,
  now: Date = new Date(),
  storeService?: StoreServiceClient,
): Promise<AutoDispatchResult> {
  const auto = pack.automation;
  const minScore = typeof auto?.autoDispatchMinScore === "number" ? auto.autoDispatchMinScore : 75;
  const cooldownDays = typeof auto?.autoDispatchCooldownDays === "number" ? auto.autoDispatchCooldownDays : 14;
  const maxNiches = typeof auto?.autoDispatchMaxNichesPerCycle === "number"
    ? Math.max(1, Math.min(8, Math.trunc(auto.autoDispatchMaxNichesPerCycle)))
    : 3;

  const cutoffIso = new Date(now.getTime() - cooldownDays * 24 * 60 * 60 * 1000).toISOString();
  const rows = await database.query<{
    id: string;
    displayName: string;
    canonicalKeywords: string[] | string;
    lifecycleStage: string;
    nicheOpportunityScore: number;
    blueOceanGapScore: number;
  }>(
    `
      SELECT id, display_name AS "displayName", canonical_keywords AS "canonicalKeywords",
        lifecycle_stage AS "lifecycleStage",
        niche_opportunity_score AS "nicheOpportunityScore",
        blue_ocean_gap_score AS "blueOceanGapScore"
      FROM radar_opportunity_niches
      WHERE strategy_pack_id = $1
        AND risk_status NOT LIKE 'blocked%'
        AND niche_opportunity_score >= $2
        AND (delta_status IN ('new_entry', 'surging') OR lifecycle_stage IN ('emerging', 'rising'))
        AND (last_dispatched_at IS NULL OR last_dispatched_at < $3)
      ORDER BY
        CASE delta_status WHEN 'new_entry' THEN 0 WHEN 'surging' THEN 1 ELSE 2 END,
        niche_opportunity_score DESC
      LIMIT $4
    `,
    [pack.id, minScore, cutoffIso, maxNiches],
  );

  if (rows.length === 0) {
    return { dispatched: false, runId: null, nicheCount: 0, keywordCount: 0, dispatchedNicheIds: [] };
  }

  const seenSignatures = new Set<string>();
  const keywords: Array<{
    keyword: string;
    rankingType: "popular" | "fast_growing";
    translation: string;
    nicheId: string;
    nicheMeta: {
      nicheId: string;
      displayName: string;
      lifecycleStage: string;
      nicheOpportunityScore: number;
      blueOceanGapScore: number;
    };
  }> = [];

  for (const niche of rows) {
    const rawList = Array.isArray(niche.canonicalKeywords)
      ? niche.canonicalKeywords
      : typeof niche.canonicalKeywords === "string"
        ? niche.canonicalKeywords.split(",")
        : [];
    const candidates = rawList.map((k) => String(k).trim()).filter(Boolean);
    const selected = pickRadarKeywordsForNiche(candidates, niche.displayName, 1, seenSignatures);
    const rankingType = niche.lifecycleStage === "emerging" || niche.lifecycleStage === "rising"
      ? "fast_growing"
      : "popular";
    const nicheMeta = {
      nicheId: niche.id,
      displayName: niche.displayName,
      lifecycleStage: niche.lifecycleStage,
      nicheOpportunityScore: Number(niche.nicheOpportunityScore ?? 0),
      blueOceanGapScore: Number(niche.blueOceanGapScore ?? 0),
    };
    for (const kw of selected) {
      keywords.push({
        keyword: kw,
        rankingType,
        translation: niche.displayName,
        nicheId: niche.id,
        nicheMeta,
      });
    }
  }

  if (keywords.length === 0) {
    return { dispatched: false, runId: null, nicheCount: 0, keywordCount: 0, dispatchedNicheIds: [] };
  }

  const run = await createAutoSelectionRun(
    database,
    {
      category: pack.categoryCode,
      keywords,
      sort: "recommend",
      maxCompetitors: Math.min(40, Math.max(15, rows.length * 10)),
      perKeywordLimit: 30,
      minReviewCount: 5,
      maxReviewCount: 200,
      maxPriceUsd: hasBootKeyword(keywords) ? 65 : 55,
      enableVlmReview: true,
      enableSeasonGate: true,
    },
    now,
    storeService,
  );

  const dispatchedIds = rows.map((r) => r.id);
  const nowIso = now.toISOString();
  await database.execute(
    `
      UPDATE radar_opportunity_niches
      SET last_dispatched_at = $2, updated_at = $2
      WHERE id = ANY($1::text[])
    `,
    [dispatchedIds, nowIso],
  );

  return {
    dispatched: true,
    runId: run.runId,
    nicheCount: rows.length,
    keywordCount: keywords.length,
    dispatchedNicheIds: dispatchedIds,
  };
}

export interface EnrollWatchlistInput {
  strategyPackId?: string;
  category?: string;
  title: string;
  productUrl: string;
  imageUrl?: string | null;
  priceUsd?: number | null;
  reviewCount?: number | null;
  rating?: number | null;
  opportunityScore?: number | null;
}

export async function enrollCompetitorInWatchlist(
  database: AsyncServiceDatabase,
  input: EnrollWatchlistInput,
  now: Date = new Date(),
): Promise<{ candidateId: string; strategyPackId: string; snapshot: CompetitorSnapshotRecord }> {
  let pack: CategoryStrategyPack | undefined;
  if (input.strategyPackId?.trim()) {
    pack = await readStrategyPack(database, input.strategyPackId.trim());
  }
  if (!pack && input.category?.trim()) {
    pack = await readStrategyPackByCategoryCode(database, input.category.trim());
  }
  if (!pack) {
    pack = await readStrategyPack(database, "shein-us-women-shoes");
  }
  const strategyPackId = pack?.id ?? "shein-us-women-shoes";
  const dedupeKey = createHash("sha256")
    .update(`watch:${strategyPackId}:${input.productUrl.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 20);
  const nowIso = now.toISOString();

  const existing = await database.queryOne<{ id: string }>(
    `
      SELECT id FROM radar_candidates
      WHERE strategy_pack_id = $1 AND (benchmark_product_url = $2 OR cluster_dedupe_key = $3)
      LIMIT 1
    `,
    [strategyPackId, input.productUrl.trim(), dedupeKey],
  );

  const candidateId = existing?.id ?? randomUUID();
  if (existing) {
    await database.execute(
      `
        UPDATE radar_candidates
        SET review_status = 'watchlist',
            benchmark_price_usd = COALESCE($2, benchmark_price_usd),
            benchmark_review_count = COALESCE($3, benchmark_review_count),
            updated_at = $4
        WHERE id = $1
      `,
      [
        candidateId,
        input.priceUsd ?? null,
        input.reviewCount ?? null,
        nowIso,
      ],
    );
  } else {
    await database.execute(
      `
        INSERT INTO radar_candidates (
          id, strategy_pack_id, engine_origin, cluster_dedupe_key, title,
          primary_image_url, benchmark_platform, benchmark_product_url,
          benchmark_price_usd, benchmark_rating, benchmark_review_count,
          gate_status, data_completeness_ratio, verdict, opportunity_score,
          review_status, created_at, updated_at
        ) VALUES (
          $1, $2, 'market_pull', $3, $4,
          $5, $6, $7,
          $8, $9, $10,
          'passed', 0.6, 'watch', $11,
          'watchlist', $12, $12
        )
      `,
      [
        candidateId,
        strategyPackId,
        dedupeKey,
        input.title.trim(),
        input.imageUrl ?? null,
        pack?.platform ?? "shein",
        input.productUrl.trim(),
        input.priceUsd ?? null,
        input.rating ?? null,
        input.reviewCount ?? null,
        typeof input.opportunityScore === "number" && Number.isFinite(input.opportunityScore)
          ? input.opportunityScore
          : 60,
        nowIso,
      ],
    );
  }

  const snapshot = await recordCompetitorSnapshot(
    database,
    {
      candidateId,
      observedDate: nowIso.slice(0, 10),
      priceUsd: typeof input.priceUsd === "number" && Number.isFinite(input.priceUsd) ? input.priceUsd : null,
      rating: typeof input.rating === "number" && Number.isFinite(input.rating) ? input.rating : null,
      reviewCount: typeof input.reviewCount === "number" && Number.isFinite(input.reviewCount)
        ? Math.trunc(input.reviewCount)
        : null,
      negativeReviewRatePct: null,
    },
    now,
  );

  return { candidateId, strategyPackId, snapshot };
}

export interface WatchlistInspectionSummary {
  checkedCount: number;
  openingAlerts: number;
  closingWarnings: number;
  errors: number;
}

export async function runWatchlistInspection(
  database: AsyncServiceDatabase,
  strategyPackId: string,
  collectionService: CollectionServiceClient | undefined,
  now: Date = new Date(),
): Promise<WatchlistInspectionSummary> {
  if (!collectionService?.searchSheinCompetitors) {
    return { checkedCount: 0, openingAlerts: 0, closingWarnings: 0, errors: 0 };
  }
  const watched = await database.query<{
    id: string;
    title: string;
    benchmarkProductUrl: string | null;
  }>(
    `
      SELECT id, title, benchmark_product_url AS "benchmarkProductUrl"
      FROM radar_candidates
      WHERE strategy_pack_id = $1
        AND review_status = 'watchlist'
        AND benchmark_product_url IS NOT NULL
      ORDER BY updated_at ASC
      LIMIT 15
    `,
    [strategyPackId],
  );

  let checkedCount = 0;
  let openingAlerts = 0;
  let closingWarnings = 0;
  let errors = 0;
  const observedDate = now.toISOString().slice(0, 10);

  for (const item of watched) {
    const url = item.benchmarkProductUrl ?? "";
    const idMatch = /-p-(\d+)/.exec(url);
    const lookupQuery = idMatch?.[1] ?? item.title.slice(0, 60);
    if (!lookupQuery.trim()) continue;
    try {
      const found = await collectionService.searchSheinCompetitors({
        keyword: lookupQuery,
        sort: "recommend",
        limit: 3,
      });
      const matched = found.find((c) => idMatch && c.productId === idMatch[1]) ?? found[0];
      if (!matched) continue;
      const snap = await recordCompetitorSnapshot(
        database,
        {
          candidateId: item.id,
          observedDate,
          priceUsd: matched.priceUsd > 0 ? matched.priceUsd : null,
          rating: null,
          reviewCount: matched.reviewCount,
          negativeReviewRatePct: null,
        },
        now,
      );
      await database.execute(
        `
          UPDATE radar_candidates
          SET benchmark_price_usd = COALESCE($2, benchmark_price_usd),
              benchmark_review_count = COALESCE($3, benchmark_review_count),
              updated_at = $4
          WHERE id = $1
        `,
        [item.id, matched.priceUsd > 0 ? matched.priceUsd : null, matched.reviewCount, now.toISOString()],
      );
      checkedCount += 1;
      if (snap.windowSignal === "opening_alert") openingAlerts += 1;
      else if (snap.windowSignal === "closing_warning") closingWarnings += 1;
    } catch {
      errors += 1;
    }
  }

  return { checkedCount, openingAlerts, closingWarnings, errors };
}

export async function processRadarAutomationTick(
  database: AsyncServiceDatabase,
  now: Date,
  deps: {
    collectionService?: CollectionServiceClient;
    storeService?: StoreServiceClient;
  } = {},
): Promise<boolean> {
  let packs;
  try {
    packs = await listStrategyPacks(database);
  } catch {
    return false;
  }

  let didWork = false;
  const nowIso = now.toISOString();

  for (const entry of packs) {
    const pack = entry.config;
    const auto = pack.automation;
    if (!auto) continue;

    // 1. Periodic Signal Refresh + optional Auto-Dispatch
    if (auto.autoRefreshEnabled) {
      const intervalHours = Math.max(1, Number(auto.refreshIntervalHours ?? 24));
      const lastTs = auto.lastAutoRefreshAt ? new Date(auto.lastAutoRefreshAt).getTime() : 0;
      const due = !lastTs || now.getTime() - lastTs >= intervalHours * 3_600_000;
      if (due) {
        try {
          const refreshMode = auto.refreshMode ?? (auto.refreshStoreId ? "live_store" : "local_csv");
          let fetchResult;
          if (refreshMode === "external_google_trends") {
            const connector = createExternalTrendConnector("external_google_trends");
            fetchResult = await connector.fetchSignals({ strategyPack: pack, now, options: {} });
          } else {
            const connector = createSheinMarketConnector({
              ...(deps.storeService ? { storeService: deps.storeService } : {}),
            });
            fetchResult = await connector.fetchSignals({
              strategyPack: pack,
              now,
              options: {
                mode: refreshMode,
                ...(auto.refreshStoreId ? { storeId: auto.refreshStoreId } : {}),
              },
            });
          }
          await persistSignalSnapshot(database, pack.id, fetchResult, now);
          const riskRules = await listRiskRules(database, pack.id);
          await rebuildNichesForStrategyPack(database, pack, riskRules, now);

          if (auto.autoDispatchEnabled) {
            await autoDispatchQualifyingNiches(database, pack, now, deps.storeService);
          }
          didWork = true;
        } catch {
          // Non-fatal: record timestamp so a broken external source doesn't hot-loop every 500ms
        }
        const updatedPack: CategoryStrategyPack = {
          ...pack,
          automation: { ...auto, lastAutoRefreshAt: nowIso },
        };
        await database.execute(
          `UPDATE radar_strategy_packs SET config_json = $2::jsonb, updated_at = $3 WHERE id = $1`,
          [pack.id, JSON.stringify(updatedPack), nowIso],
        );
      }
    }

    // 2. Periodic Watchlist Inspection
    if (auto.watchlistAutoCheckEnabled && deps.collectionService?.searchSheinCompetitors) {
      const intervalHours = Math.max(6, Number(auto.watchlistCheckIntervalHours ?? 168));
      const lastTs = auto.lastWatchlistCheckAt ? new Date(auto.lastWatchlistCheckAt).getTime() : 0;
      const due = !lastTs || now.getTime() - lastTs >= intervalHours * 3_600_000;
      if (due) {
        try {
          const summary = await runWatchlistInspection(database, pack.id, deps.collectionService, now);
          if (summary.checkedCount > 0) didWork = true;
        } catch {
          // Non-fatal
        }
        const refreshedPack = (await readStrategyPack(database, pack.id)) ?? pack;
        const updatedPack: CategoryStrategyPack = {
          ...refreshedPack,
          automation: { ...(refreshedPack.automation ?? auto), lastWatchlistCheckAt: nowIso },
        };
        await database.execute(
          `UPDATE radar_strategy_packs SET config_json = $2::jsonb, updated_at = $3 WHERE id = $1`,
          [pack.id, JSON.stringify(updatedPack), nowIso],
        );
      }
    }
  }

  return didWork;
}
