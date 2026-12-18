import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AsyncServiceDatabase } from "@commerce/service-runtime";
import {
  analyzeMarketRankingSignals,
  computeCandidateRankScore,
  computeWeightedSelectionScore,
  defaultAutoSelectionConfig,
  defaultBrandBlocklist,
  evaluateCandidateHardGates,
  filterCompetitorCandidate,
  hammingDistanceHex64,
  resolveRejectionCooldownDays,
  resolveSupplierEffectiveCostInputs,
  type AutoSelectionConfig,
  type CandidateScoreBreakdown,
  type MarketRankingSnapshotItem,
  type RejectionReason,
  type ShoeTypePriceBand,
  type VlmComparisonResult,
  type WomenShoeType,
} from "./auto-selection-rules.js";
import type { SelectionVlmReviewer } from "./auto-selection-vlm.js";
import type {
  AlibabaSupplierMatch,
  CollectionServiceClient,
  SheinDiscoveryChannel,
  SheinSearchCompetitorItem,
} from "./collection-service-client.js";
import { normalizeSourceUrl } from "./collection-url.js";
import {
  evaluateWithForwarder,
  requestForwarder,
  saveSelectedProduct,
  startProductSelectionCollection,
  updateProductSelectionBackupLinks,
  type ProductSelectionCategory,
  type ProductSelectionEvaluation,
} from "./product-selection.js";
import {
  calculateQuoteUsdForProfitRate,
  DEFAULT_FLOOR_PROFIT_RATE,
} from "./product-selection-pricing-plans.js";
import type { ForwarderRecord } from "./forwarders.js";
import { SelectionRequestError } from "./selection-errors.js";
import type {
  StoreMarketKeywordEntry,
  StoreServiceClient,
} from "./store-service-client.js";

export type AutoSelectionRunStatus =
  | "queued"
  | "running"
  | "paused_auth"
  | "completed"
  | "failed"
  | "cancelled";

export interface AutoSelectionScheduleConfig {
  enabled: boolean;
  cronExpression?: string;
}

export interface AutoSelectionRunProgress {
  keywordIndex: number;
  totalKeywords: number;
  discoveredCompetitors: number;
  filteredOutCompetitors: number;
  passedCompetitors: number;
  matchedCandidates: number;
  recommendedCount: number;
  failedSourcingCount: number;
}

export interface AutoSelectionRunRecord {
  runId: string;
  category: ProductSelectionCategory;
  status: AutoSelectionRunStatus;
  config: AutoSelectionConfig;
  progress: AutoSelectionRunProgress;
  scheduleConfig: AutoSelectionScheduleConfig;
  pausePlatform: "shein" | "1688" | null;
  pauseReason: string | null;
  pauseRecoveryUrl: string | null;
  errorDetail: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface AutoSelectionCandidateRecord {
  candidateId: string;
  runId: string;
  category: ProductSelectionCategory;
  sourceKeyword: string;
  keywordRankingType: "popular" | "fast_growing" | "manual";
  competitorProductId: string;
  productRelationId: string | null;
  competitorProductUrl: string;
  competitorTitle: string;
  competitorPriceUsd: number;
  priceEstimated: boolean;
  competitorReviewCount: number;
  competitorImageUrl: string;
  imageDhash: string | null;
  rankSignal: string | null;
  shoeType: WomenShoeType | null;
  filterStatus: "passed" | "filtered_out";
  filterReason: string | null;
  supplierMatches: AlibabaSupplierMatch[];
  selectedSupplierIndex: number;
  supplierProductId: string | null;
  supplierProductUrl: string | null;
  supplierPriceCny: number | null;
  shippingCostCny: number | null;
  shippingEstimated: boolean;
  weightKg: number | null;
  weightEstimated: boolean;
  moq: number | null;
  coreSizeCoverage: { covered: number; total: number; missingSizes: string[] } | null;
  productCode: string;
  forwarderId: string | null;
  evaluation: ProductSelectionEvaluation | null;
  currentPricingPlan: CandidateCurrentPricingPlan | null;
  recommended: boolean;
  rankScore: number;
  aiScore: number | null;
  aiScoreDetail: CandidateScoreBreakdown | null;
  reviewStatus: "pending" | "promoted" | "rejected";
  rejectionReason: string | null;
  cooldownUntil: string | null;
  promotedSelectionId: string | null;
  sourcingError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CandidateCurrentPricingPlan {
  source: "selection_current_plan" | "default_plan";
  planName: string;
  quoteUsd: number;
  discountRate: number;
  effectivePriceUsd: number;
  supplyPriceCny: number;
  profitCny: number;
  profitRate: number;
  ppCodePriceUsd: number;
  competitorProfitCny: number;
  competitorProfitRate: number;
  stressedProfitCny10Pct: number;
  stressedProfitRate10Pct: number;
  priceGapUsd: number;
}

export interface AutoSelectionKeywordSnapshot {
  snapshotId: string;
  category: ProductSelectionCategory;
  source: "store_market_analysis" | "csv_import" | "manual";
  storeId: string | null;
  statisticsPeriod: string;
  popular: StoreMarketKeywordEntry[];
  fastGrowing: StoreMarketKeywordEntry[];
  createdAt: string;
}

export async function migrateAutoSelection(database: AsyncServiceDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS auto_selection_keyword_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      source TEXT NOT NULL,
      store_id TEXT,
      statistics_period TEXT NOT NULL,
      keywords_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auto_selection_keywords_created_idx
      ON auto_selection_keyword_snapshots(category, created_at DESC);

    CREATE TABLE IF NOT EXISTS auto_selection_runs (
      run_id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      status TEXT NOT NULL,
      config_json TEXT NOT NULL,
      progress_json TEXT NOT NULL,
      schedule_config_json TEXT NOT NULL,
      pause_platform TEXT,
      pause_reason TEXT,
      pause_recovery_url TEXT,
      error_detail TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS auto_selection_runs_status_idx
      ON auto_selection_runs(status, created_at DESC);

    CREATE TABLE IF NOT EXISTS auto_selection_candidates (
      candidate_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES auto_selection_runs(run_id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      source_keyword TEXT NOT NULL,
      keyword_ranking_type TEXT NOT NULL,
      competitor_product_id TEXT NOT NULL,
      competitor_product_url TEXT NOT NULL,
      competitor_title TEXT NOT NULL,
      competitor_price_usd REAL NOT NULL,
      price_estimated INTEGER NOT NULL DEFAULT 0,
      competitor_review_count INTEGER NOT NULL,
      competitor_image_url TEXT NOT NULL,
      image_dhash TEXT,
      shoe_type TEXT,
      filter_status TEXT NOT NULL,
      filter_reason TEXT,
      supplier_matches_json TEXT,
      selected_supplier_index INTEGER NOT NULL DEFAULT 0,
      supplier_product_id TEXT,
      supplier_product_url TEXT,
      supplier_price_cny REAL,
      shipping_cost_cny REAL,
      shipping_estimated INTEGER NOT NULL DEFAULT 0,
      weight_kg REAL,
      weight_estimated INTEGER NOT NULL DEFAULT 0,
      moq INTEGER,
      core_size_coverage_json TEXT,
      product_code TEXT NOT NULL DEFAULT '',
      forwarder_id TEXT,
      evaluation_json TEXT,
      recommended INTEGER NOT NULL DEFAULT 0,
      rank_score REAL NOT NULL DEFAULT 0,
      ai_score REAL,
      ai_score_detail_json TEXT,
      review_status TEXT NOT NULL DEFAULT 'pending',
      cooldown_until TEXT,
      promoted_selection_id TEXT,
      sourcing_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (run_id, competitor_product_id)
    );
    CREATE INDEX IF NOT EXISTS auto_selection_candidates_run_idx
      ON auto_selection_candidates(run_id, filter_status, review_status, rank_score DESC);
    CREATE INDEX IF NOT EXISTS auto_selection_candidates_dhash_idx
      ON auto_selection_candidates(image_dhash, cooldown_until);

    CREATE TABLE IF NOT EXISTS auto_selection_search_cache (
      cache_key TEXT PRIMARY KEY,
      items_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auto_selection_channel_cursors (
      cursor_key TEXT PRIMARY KEY,
      next_page INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    ALTER TABLE auto_selection_candidates ADD COLUMN IF NOT EXISTS product_relation_id TEXT;
    ALTER TABLE auto_selection_candidates ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
    ALTER TABLE auto_selection_candidates ADD COLUMN IF NOT EXISTS rank_signal TEXT;
    ALTER TABLE auto_selection_candidates ADD COLUMN IF NOT EXISTS price_estimated INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX IF NOT EXISTS auto_selection_candidates_relation_idx
      ON auto_selection_candidates(product_relation_id, cooldown_until);

    CREATE TABLE IF NOT EXISTS auto_selection_market_ranking_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      statistics_period TEXT NOT NULL,
      items_json TEXT NOT NULL,
      max_consumed_rank INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auto_selection_market_ranking_cat_idx
      ON auto_selection_market_ranking_snapshots(category, created_at DESC);
  `);
}

export const SEARCH_CACHE_TTL_MS = 48 * 60 * 60 * 1000;
export const CHANNEL_SEARCH_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export function buildSearchCacheKey(
  keyword: string,
  sort: "newest" | "recommend",
  limit: number,
  options?: {
    channel?: SheinDiscoveryChannel;
    category?: ProductSelectionCategory;
    page?: number;
  },
): string {
  const channel = options?.channel ?? "keyword";
  const page = Math.max(1, Math.trunc(options?.page ?? 1));
  if (channel !== "keyword") {
    const category = options?.category ?? "women_shoes";
    return `shein:${channel}:${category}:p${page}:${limit}`;
  }
  if (page > 1) {
    return `shein:${sort}:p${page}:${limit}:${keyword.trim().toLowerCase()}`;
  }
  return `shein:${sort}:${limit}:${keyword.trim().toLowerCase()}`;
}

export async function consumeNextChannelPage(
  database: AsyncServiceDatabase,
  category: ProductSelectionCategory,
  channel: "new_arrivals" | "promotions" | "bestsellers",
  now: Date,
  maxPages = 10,
): Promise<number> {
  const cursorKey = `${category}:${channel}`;
  const existing = await database.queryOne<{ nextPage: number }>(
    `SELECT next_page AS "nextPage" FROM auto_selection_channel_cursors WHERE cursor_key = $1`,
    [cursorKey],
  );
  const current = existing && Number.isInteger(existing.nextPage) && existing.nextPage >= 1
    ? Math.min(maxPages, existing.nextPage)
    : 1;
  const following = current >= maxPages ? 1 : current + 1;
  await database.execute(
    `
      INSERT INTO auto_selection_channel_cursors (cursor_key, next_page, updated_at)
      VALUES ($1, $2, $3)
      ON CONFLICT(cursor_key) DO UPDATE SET
        next_page = excluded.next_page,
        updated_at = excluded.updated_at
    `,
    [cursorKey, following, now.toISOString()],
  );
  return current;
}

export async function readValidSearchCache(
  database: AsyncServiceDatabase,
  cacheKey: string,
  now: Date,
): Promise<SheinSearchCompetitorItem[] | null> {
  const row = await database.queryOne<{ itemsJson: string; expiresAt: string }>(
    `SELECT items_json AS "itemsJson", expires_at AS "expiresAt" FROM auto_selection_search_cache WHERE cache_key = $1`,
    [cacheKey],
  );
  if (!row || row.expiresAt <= now.toISOString()) return null;
  try {
    const parsed = JSON.parse(row.itemsJson);
    return Array.isArray(parsed) ? (parsed as SheinSearchCompetitorItem[]) : null;
  } catch {
    return null;
  }
}

export async function writeSearchCache(
  database: AsyncServiceDatabase,
  cacheKey: string,
  items: readonly SheinSearchCompetitorItem[],
  now: Date,
  ttlMs = SEARCH_CACHE_TTL_MS,
): Promise<void> {
  const fetchedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
  await database.execute(
    `
      INSERT INTO auto_selection_search_cache (cache_key, items_json, fetched_at, expires_at)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT(cache_key) DO UPDATE SET
        items_json = excluded.items_json,
        fetched_at = excluded.fetched_at,
        expires_at = excluded.expires_at
    `,
    [cacheKey, JSON.stringify(items), fetchedAt, expiresAt],
  );
}

export async function ingestCompetitorSeeds(
  database: AsyncServiceDatabase,
  run: AutoSelectionRunRecord,
  items: readonly (SheinSearchCompetitorItem & {
    sourceKeyword?: string;
    rankingType?: "popular" | "fast_growing" | "manual";
    rankSignal?: string | null;
    priceEstimated?: boolean;
  })[],
  defaultKeyword: string,
  defaultRankingType: "popular" | "fast_growing" | "manual",
  now: Date,
  options?: { channel?: SheinDiscoveryChannel; maxPassedInBatch?: number },
): Promise<{
  discoveredCount: number;
  filteredOutCount: number;
  passedCount: number;
  alreadyKnownCount: number;
}> {
  const timestamp = now.toISOString();
  const dedup = await loadCompetitorDedupState(database, now, run.runId);
  const runRows = await database.query<{
    imageDhash: string | null;
    productRelationId: string | null;
  }>(
    `SELECT image_dhash AS "imageDhash", product_relation_id AS "productRelationId" FROM auto_selection_candidates WHERE run_id = $1`,
    [run.runId],
  );
  const seenHashes = [
    ...dedup.recentImageDhashes,
    ...runRows.map((r) => r.imageDhash).filter((v): v is string => Boolean(v)),
  ];
  const seenRelationIds = new Set<string>(dedup.existingRelationIds);
  for (const row of runRows) {
    if (row.productRelationId) seenRelationIds.add(row.productRelationId);
  }

  let discoveredCount = 0;
  let filteredOutCount = 0;
  let passedCount = 0;
  let alreadyKnownCount = 0;

  for (const item of items) {
    if (run.progress.passedCompetitors + passedCount >= run.config.maxCompetitors) break;
    if (options?.maxPassedInBatch !== undefined && passedCount >= options.maxPassedInBatch) break;
    const alreadyInRun = await database.queryOne<{ candidateId: string }>(
      `SELECT candidate_id AS "candidateId" FROM auto_selection_candidates WHERE run_id = $1 AND competitor_product_id = $2`,
      [run.runId, item.productId],
    );
    if (alreadyInRun) {
      alreadyKnownCount += 1;
      continue;
    }

    const sourceKeyword = item.sourceKeyword?.trim() || defaultKeyword;
    const rankingType = item.rankingType ?? defaultRankingType;
    discoveredCount += 1;
    const filterResult = filterCompetitorCandidate(item, sourceKeyword, {
      config: run.config,
      existingCompetitorUrls: dedup.existingCompetitorUrls,
      existingCompetitorIds: dedup.existingCompetitorIds,
      existingRelationIds: seenRelationIds,
      recentImageDhashes: seenHashes,
    }, options);

    const sameRunHashDuplicate = item.imageDhash
      ? seenHashes.some((h) => hammingDistanceHex64(item.imageDhash!, h) <= run.config.dhashMaxDistance)
      : false;
    const passed = filterResult.passed && !sameRunHashDuplicate;
    const filterReason = filterResult.passed
      ? (sameRunHashDuplicate ? "duplicate_image_in_run" : null)
      : filterResult.reason;

    if (
      dedup.recentCandidateIds.has(item.productId) ||
      filterReason === "already_selected_competitor" ||
      filterReason === "duplicate_relation_spu"
    ) {
      alreadyKnownCount += 1;
    }

    if (passed) {
      passedCount += 1;
      if (item.imageDhash) seenHashes.push(item.imageDhash);
      if (item.productRelationId) seenRelationIds.add(item.productRelationId);
    } else {
      filteredOutCount += 1;
    }

    await database.execute(
      `
        INSERT INTO auto_selection_candidates (
          candidate_id, run_id, category, source_keyword, keyword_ranking_type,
          competitor_product_id, product_relation_id, competitor_product_url, competitor_title,
          competitor_price_usd, price_estimated, competitor_review_count, competitor_image_url,
          image_dhash, rank_signal, filter_status, filter_reason, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
        ON CONFLICT(run_id, competitor_product_id) DO NOTHING
      `,
      [
        randomUUID(),
        run.runId,
        run.category,
        sourceKeyword,
        rankingType,
        item.productId,
        item.productRelationId ?? null,
        item.canonicalUrl,
        item.title,
        item.priceUsd,
        item.priceEstimated ? 1 : 0,
        item.reviewCount,
        item.mainImageUrl,
        item.imageDhash ?? null,
        item.rankSignal ?? null,
        passed ? "passed" : "filtered_out",
        filterReason,
        timestamp,
        timestamp,
      ],
    );
  }

  return { discoveredCount, filteredOutCount, passedCount, alreadyKnownCount };
}

export async function saveKeywordSnapshot(
  database: AsyncServiceDatabase,
  input: {
    category: ProductSelectionCategory;
    source: "store_market_analysis" | "csv_import" | "manual";
    storeId?: string | null;
    statisticsPeriod: string;
    popular: StoreMarketKeywordEntry[];
    fastGrowing: StoreMarketKeywordEntry[];
  },
  now: Date,
): Promise<AutoSelectionKeywordSnapshot> {
  const snapshot: AutoSelectionKeywordSnapshot = {
    snapshotId: randomUUID(),
    category: input.category,
    source: input.source,
    storeId: input.storeId ?? null,
    statisticsPeriod: input.statisticsPeriod,
    popular: input.popular,
    fastGrowing: input.fastGrowing,
    createdAt: now.toISOString(),
  };
  await database.execute(
    `
      INSERT INTO auto_selection_keyword_snapshots (
        snapshot_id, category, source, store_id, statistics_period, keywords_json, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    `,
    [
      snapshot.snapshotId,
      snapshot.category,
      snapshot.source,
      snapshot.storeId,
      snapshot.statisticsPeriod,
      JSON.stringify({ popular: snapshot.popular, fastGrowing: snapshot.fastGrowing }),
      snapshot.createdAt,
    ],
  );
  return snapshot;
}

export async function getKeywordsOverview(
  database: AsyncServiceDatabase,
  category: ProductSelectionCategory = "women_shoes",
): Promise<{
  latestSnapshot: AutoSelectionKeywordSnapshot | null;
  localCsvSnapshot: AutoSelectionKeywordSnapshot | null;
}> {
  const row = await database.queryOne<{
    snapshotId: string;
    category: ProductSelectionCategory;
    source: "store_market_analysis" | "csv_import" | "manual";
    storeId: string | null;
    statisticsPeriod: string;
    keywordsJson: string;
    createdAt: string;
  }>(
    `
      SELECT snapshot_id AS "snapshotId", category, source, store_id AS "storeId",
        statistics_period AS "statisticsPeriod", keywords_json AS "keywordsJson", created_at AS "createdAt"
      FROM auto_selection_keyword_snapshots
      WHERE category = $1
      ORDER BY created_at DESC
      LIMIT 1
    `,
    [category],
  );
  const latestSnapshot = row ? mapSnapshotRow(row) : null;
  const localCsvSnapshot = category === "women_shoes" ? await loadLocalMarketKeywordsCsv() : null;
  return { latestSnapshot, localCsvSnapshot };
}

export async function refreshMarketKeywordsFromStore(
  database: AsyncServiceDatabase,
  storeService: StoreServiceClient,
  body: unknown,
  now: Date,
): Promise<AutoSelectionKeywordSnapshot> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new SelectionRequestError("invalid_request", "Provide a storeId to refresh keywords.", 400);
  }
  const rec = body as Record<string, unknown>;
  const storeId = typeof rec.storeId === "string" ? rec.storeId.trim() : "";
  if (!storeId) {
    throw new SelectionRequestError("invalid_request", "Provide a storeId to refresh keywords.", 400);
  }
  const category: ProductSelectionCategory = rec.category === "women_apparel" ? "women_apparel" : "women_shoes";
  const limit = typeof rec.limit === "number" && Number.isInteger(rec.limit)
    ? Math.max(1, Math.min(200, rec.limit))
    : 200;
  const fetched = await storeService.fetchSheinMarketKeywords(storeId, {
    category,
    site: "US",
    limit,
  });
  return await saveKeywordSnapshot(database, {
    category,
    source: "store_market_analysis",
    storeId,
    statisticsPeriod: fetched.statisticsPeriod,
    popular: fetched.popular,
    fastGrowing: fetched.fastGrowing,
  }, now);
}

export async function loadLocalMarketKeywordsCsv(): Promise<AutoSelectionKeywordSnapshot | null> {
  const dataDir = resolveRepoDataDir();
  if (!dataDir) return null;
  const popularPath = resolve(dataDir, "shein-us-women-shoes-popular-searches.csv");
  const fastGrowingPath = resolve(dataDir, "shein-us-women-shoes-fast-growing-searches.csv");
  const [popular, fastGrowing] = await Promise.all([
    parseKeywordCsvFile(popularPath, "popular"),
    parseKeywordCsvFile(fastGrowingPath, "fast_growing"),
  ]);
  if (popular.length === 0 && fastGrowing.length === 0) return null;
  return {
    snapshotId: "local-csv-women-shoes",
    category: "women_shoes",
    source: "csv_import",
    storeId: null,
    statisticsPeriod: "Local CSV Snapshot",
    popular,
    fastGrowing,
    createdAt: new Date().toISOString(),
  };
}

export async function createAutoSelectionRun(
  database: AsyncServiceDatabase,
  body: unknown,
  now: Date,
  storeService?: StoreServiceClient,
): Promise<AutoSelectionRunRecord> {
  const rec = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  const includeMarketRanking = rec.includeMarketRanking === true;
  const parsedConfig = parseAutoSelectionConfig(body, { allowEmptyKeywords: includeMarketRanking });
  if (parsedConfig.forwarderId) {
    await requestForwarder(database, { forwarderId: parsedConfig.forwarderId });
  }

  let marketRankingSeeds: ImportedCompetitorSeedInput[] = [];
  if (includeMarketRanking) {
    const storeId = typeof rec.storeId === "string" ? rec.storeId.trim() : "";
    if (!storeId) {
      throw new SelectionRequestError("invalid_request", "Provide a storeId to fetch market ranking products.", 400);
    }
    if (!storeService?.fetchSheinTrendingProducts) {
      throw new SelectionRequestError("store_service_unavailable", "Trending products fetch is unavailable.", 409);
    }
    const rawLimit = Number(rec.fetchLimit);
    const fetchLimit = Number.isInteger(rawLimit) && rawLimit >= 1
      ? Math.min(200, rawLimit)
      : Math.max(30, parsedConfig.maxCompetitors);
    const rawBenchmark = Number(rec.benchmarkPriceUsd);
    const benchmarkPriceUsd = Number.isFinite(rawBenchmark) && rawBenchmark > 0 ? rawBenchmark : 25;
    marketRankingSeeds = await prepareMarketRankingSeeds(
      database,
      storeService,
      {
        storeId,
        category: parsedConfig.category,
        fetchLimit,
        benchmarkPriceUsd,
      },
      now,
    );
  }

  let resolvedKeywords = parsedConfig.keywords;
  if (parsedConfig.channels && parsedConfig.channels.length > 0 && resolvedKeywords.length === 0) {
    const channelEntries: AutoSelectionConfig["keywords"] = [];
    for (const channel of parsedConfig.channels) {
      if (channel === "new_arrivals") {
        // 新品采用增量高水位模式，固定从第 1 页抓起
        channelEntries.push({
          keyword: "channel:new_arrivals",
          rankingType: "fast_growing",
          translation: "平台新品",
          channel,
          page: 1,
        });
      } else {
        const page = await consumeNextChannelPage(database, parsedConfig.category, channel, now);
        if (channel === "promotions") {
          channelEntries.push({
            keyword: "channel:promotions",
            rankingType: "fast_growing",
            translation: "平台促销品",
            channel,
            page,
          });
        } else {
          channelEntries.push({
            keyword: "channel:bestsellers",
            rankingType: "popular",
            translation: "平台热销品",
            channel,
            page,
          });
        }
      }
    }
    resolvedKeywords = channelEntries;
  }
  const config: AutoSelectionConfig = {
    ...parsedConfig,
    ...(includeMarketRanking ? { includeMarketRanking: true } : {}),
    keywords: resolvedKeywords,
  };
  const rawSchedule = rec.scheduleConfig && typeof rec.scheduleConfig === "object"
    ? rec.scheduleConfig as Record<string, unknown>
    : {};
  const scheduleConfig: AutoSelectionScheduleConfig = {
    enabled: rawSchedule.enabled === true,
    ...(typeof rawSchedule.cronExpression === "string" && rawSchedule.cronExpression.trim()
      ? { cronExpression: rawSchedule.cronExpression.trim() }
      : {}),
  };
  const progress: AutoSelectionRunProgress = {
    keywordIndex: 0,
    totalKeywords: config.keywords.length,
    discoveredCompetitors: 0,
    filteredOutCompetitors: 0,
    passedCompetitors: 0,
    matchedCandidates: 0,
    recommendedCount: 0,
    failedSourcingCount: 0,
  };
  const runId = randomUUID();
  const timestamp = now.toISOString();
  await database.execute(
    `
      INSERT INTO auto_selection_runs (
        run_id, category, status, config_json, progress_json, schedule_config_json,
        created_at, updated_at
      ) VALUES ($1, $2, 'queued', $3, $4, $5, $6, $7)
    `,
    [
      runId,
      config.category,
      JSON.stringify(config),
      JSON.stringify(progress),
      JSON.stringify(scheduleConfig),
      timestamp,
      timestamp,
    ],
  );
  const createdRun = (await getAutoSelectionRun(database, runId))!;
  if (marketRankingSeeds.length > 0) {
    const normalizedMarketItems = marketRankingSeeds.map((seed) => ({
      productId: seed.productId?.trim()
        || /-p-(\d+)/.exec(seed.canonicalUrl)?.[1]
        || createHash("sha256").update(seed.canonicalUrl).digest("hex").slice(0, 16),
      canonicalUrl: seed.canonicalUrl.trim(),
      title: seed.title.trim(),
      priceUsd: seed.priceUsd,
      reviewCount: Math.max(0, Math.trunc(seed.reviewCount ?? 0)),
      mainImageUrl: seed.mainImageUrl.trim(),
      isNewArrival: false,
      ...(seed.sourceKeyword ? { sourceKeyword: seed.sourceKeyword } : {}),
      ...(seed.rankingType ? { rankingType: seed.rankingType } : {}),
      ...(seed.rankSignal ? { rankSignal: seed.rankSignal } : {}),
    }));
    const maxPassedInBatch = resolvedKeywords.length > 0
      ? Math.max(1, Math.ceil(config.maxCompetitors / (resolvedKeywords.length + 1)))
      : undefined;
    const stats = await ingestCompetitorSeeds(
      database,
      createdRun,
      normalizedMarketItems,
      "channel:market_ranking",
      "fast_growing",
      now,
      {
        channel: "bestsellers",
        ...(maxPassedInBatch !== undefined ? { maxPassedInBatch } : {}),
      },
    );
    const nextProgress: AutoSelectionRunProgress = {
      ...progress,
      discoveredCompetitors: stats.discoveredCount,
      filteredOutCompetitors: stats.filteredOutCount,
      passedCompetitors: stats.passedCount,
    };
    await database.execute(
      `UPDATE auto_selection_runs SET progress_json = $1, updated_at = $2 WHERE run_id = $3`,
      [JSON.stringify(nextProgress), timestamp, runId],
    );
  }
  return (await getAutoSelectionRun(database, runId))!;
}

export interface ImportedCompetitorSeedInput {
  productId?: string;
  productRelationId?: string;
  canonicalUrl: string;
  title: string;
  priceUsd: number;
  reviewCount?: number;
  mainImageUrl: string;
  sourceKeyword?: string;
  rankingType?: "popular" | "fast_growing" | "manual";
  rankSignal?: string | null;
  priceEstimated?: boolean;
}

async function prepareMarketRankingSeeds(
  database: AsyncServiceDatabase,
  storeService: StoreServiceClient,
  input: {
    storeId: string;
    category: ProductSelectionCategory;
    fetchLimit: number;
    benchmarkPriceUsd: number;
  },
  now: Date,
): Promise<ImportedCompetitorSeedInput[]> {
  if (!storeService.fetchSheinTrendingProducts) {
    throw new SelectionRequestError("store_service_unavailable", "Trending products fetch is unavailable.", 409);
  }
  const fetched = await storeService.fetchSheinTrendingProducts(input.storeId, {
    category: input.category,
    site: "US",
    limit: input.fetchLimit,
  });
  const filteredEntries = fetched.items.filter((entry) => {
    if (input.category !== "women_shoes" || !entry.category) return true;
    return /女士鞋子|Women Shoes/i.test(entry.category) && !/鞋配|鞋垫|shoe accessor|insole/i.test(entry.category);
  });

  const prevRow = await database.queryOne<{
    snapshotId: string;
    itemsJson: string;
    maxConsumedRank: number;
  }>(
    `
      SELECT snapshot_id AS "snapshotId", items_json AS "itemsJson", max_consumed_rank AS "maxConsumedRank"
      FROM auto_selection_market_ranking_snapshots
      WHERE category = $1
      ORDER BY created_at DESC
      LIMIT 1
    `,
    [input.category],
  );

  let previousSnapshot: { items: MarketRankingSnapshotItem[]; maxConsumedRank: number } | null = null;
  if (prevRow) {
    try {
      const parsed = JSON.parse(prevRow.itemsJson);
      if (Array.isArray(parsed)) {
        previousSnapshot = {
          items: parsed as MarketRankingSnapshotItem[],
          maxConsumedRank: Number(prevRow.maxConsumedRank) || 0,
        };
      }
    } catch {
      previousSnapshot = null;
    }
  }

  const snapshotItems: MarketRankingSnapshotItem[] = filteredEntries.map((entry) => ({
    productId: entry.productId,
    rank: entry.rank,
  }));
  const analysis = analyzeMarketRankingSignals(snapshotItems, previousSnapshot);
  const timestamp = now.toISOString();

  if (analysis.samePeriod && prevRow) {
    await database.execute(
      `UPDATE auto_selection_market_ranking_snapshots SET max_consumed_rank = $1 WHERE snapshot_id = $2`,
      [analysis.newMaxConsumedRank, prevRow.snapshotId],
    );
  } else if (snapshotItems.length > 0) {
    await database.execute(
      `
        INSERT INTO auto_selection_market_ranking_snapshots (
          snapshot_id, category, statistics_period, items_json, max_consumed_rank, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6)
      `,
      [
        randomUUID(),
        input.category,
        fetched.statisticsPeriod,
        JSON.stringify(snapshotItems),
        analysis.newMaxConsumedRank,
        timestamp,
      ],
    );
  }

  const selectedEntries = analysis.filteredIds
    ? filteredEntries.filter((entry) => analysis.filteredIds!.has(entry.productId))
    : [...filteredEntries];

  const signalPriority = (signal: string | undefined): [number, number] => {
    if (signal === "new_entry") return [0, 0];
    if (signal && signal.startsWith("surging:+")) {
      const delta = Number(signal.slice("surging:+".length)) || 0;
      return [1, -delta];
    }
    return [2, 0];
  };

  selectedEntries.sort((a, b) => {
    const sigA = analysis.orderedProductSignals.get(a.productId);
    const sigB = analysis.orderedProductSignals.get(b.productId);
    const [priA, tieA] = signalPriority(sigA);
    const [priB, tieB] = signalPriority(sigB);
    if (priA !== priB) return priA - priB;
    if (tieA !== tieB) return tieA - tieB;
    return a.rank - b.rank;
  });

  return selectedEntries.map((entry) => ({
    productId: entry.productId,
    canonicalUrl: entry.productUrl,
    title: entry.title,
    priceUsd: entry.priceUsd !== null && entry.priceUsd > 0 ? entry.priceUsd : input.benchmarkPriceUsd,
    priceEstimated: !(entry.priceUsd !== null && entry.priceUsd > 0),
    reviewCount: entry.reviewCount,
    mainImageUrl: entry.mainImageUrl,
    sourceKeyword: "channel:market_ranking",
    rankingType: "fast_growing" as const,
    rankSignal: analysis.orderedProductSignals.get(entry.productId) ?? null,
  }));
}

export function parseCompetitorImportCsv(csvText: string): ImportedCompetitorSeedInput[] {
  const lines = csvText
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new SelectionRequestError(
      "invalid_request",
      "Provide a CSV with a header row and at least one competitor row.",
      400,
    );
  }
  const headers = parseCsvLine(lines[0]!).map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => headers.findIndex((h) => names.includes(h));
  const urlIdx = col("url", "competitorurl", "competitor_url", "competitorproducturl", "competitor_product_url", "producturl", "product_url", "链接", "商品链接");
  const titleIdx = col("title", "competitortitle", "competitor_title", "goods_name", "name", "标题", "商品标题");
  const priceIdx = col("price", "priceusd", "price_usd", "competitorpriceusd", "competitor_price_usd", "售价", "美元售价");
  const imageIdx = col("image", "imageurl", "image_url", "mainimageurl", "main_image_url", "competitorimageurl", "competitor_image_url", "主图", "图片链接");
  const reviewIdx = col("reviews", "reviewcount", "review_count", "competitorreviewcount", "competitor_review_count", "comment_num", "评论数");
  const keywordIdx = col("keyword", "sourcekeyword", "source_keyword", "关键词");
  const idIdx = col("productid", "product_id", "goods_id", "competitorproductid", "competitor_product_id", "商品id");

  if (urlIdx < 0 || titleIdx < 0 || priceIdx < 0 || imageIdx < 0) {
    throw new SelectionRequestError(
      "invalid_request",
      "CSV header must include url, title, priceUsd, and imageUrl columns.",
      400,
    );
  }

  const seeds: ImportedCompetitorSeedInput[] = [];
  for (const line of lines.slice(1)) {
    const cells = parseCsvLine(line);
    const canonicalUrl = (cells[urlIdx] ?? "").trim();
    const title = (cells[titleIdx] ?? "").trim();
    const rawPrice = (cells[priceIdx] ?? "").replace(/[$,\s]/g, "").trim();
    const priceUsd = Number(rawPrice);
    const mainImageUrl = (cells[imageIdx] ?? "").trim();
    if (!canonicalUrl || !title || !mainImageUrl || !Number.isFinite(priceUsd) || priceUsd <= 0) {
      continue;
    }
    const rawId = idIdx >= 0 ? (cells[idIdx] ?? "").trim() : "";
    const inferredId = /-p-(\d+)/.exec(canonicalUrl)?.[1]
      ?? createHash("sha256").update(canonicalUrl).digest("hex").slice(0, 16);
    const reviewRaw = reviewIdx >= 0 ? Number((cells[reviewIdx] ?? "").replace(/[^0-9]/g, "")) : 0;
    const sourceKeyword = keywordIdx >= 0 ? (cells[keywordIdx] ?? "").trim() : "";
    seeds.push({
      productId: rawId || inferredId,
      canonicalUrl,
      title,
      priceUsd,
      reviewCount: Number.isFinite(reviewRaw) ? reviewRaw : 0,
      mainImageUrl,
      ...(sourceKeyword ? { sourceKeyword } : {}),
      rankingType: "manual",
    });
  }
  return seeds;
}

export async function createSeededAutoSelectionRun(
  database: AsyncServiceDatabase,
  input: {
    sourceKeywordDefault: string;
    rankingTypeDefault: "popular" | "fast_growing" | "manual";
    seeds: ImportedCompetitorSeedInput[];
    configBody: unknown;
    channel?: SheinDiscoveryChannel;
  },
  now: Date,
): Promise<AutoSelectionRunRecord> {
  if (input.seeds.length === 0) {
    throw new SelectionRequestError(
      "invalid_request",
      "No valid competitor rows with URL, title, priceUsd, and imageUrl were found.",
      400,
    );
  }
  const config = parseAutoSelectionConfig(input.configBody, { allowEmptyKeywords: true });
  if (config.forwarderId) {
    await requestForwarder(database, { forwarderId: config.forwarderId });
  }
  const rec = input.configBody && typeof input.configBody === "object" && !Array.isArray(input.configBody)
    ? input.configBody as Record<string, unknown>
    : {};
  const rawSchedule = rec.scheduleConfig && typeof rec.scheduleConfig === "object"
    ? rec.scheduleConfig as Record<string, unknown>
    : {};
  const scheduleConfig: AutoSelectionScheduleConfig = {
    enabled: rawSchedule.enabled === true,
    ...(typeof rawSchedule.cronExpression === "string" && rawSchedule.cronExpression.trim()
      ? { cronExpression: rawSchedule.cronExpression.trim() }
      : {}),
  };

  const initialProgress: AutoSelectionRunProgress = {
    keywordIndex: 0,
    totalKeywords: 0,
    discoveredCompetitors: 0,
    filteredOutCompetitors: 0,
    passedCompetitors: 0,
    matchedCandidates: 0,
    recommendedCount: 0,
    failedSourcingCount: 0,
  };
  const runId = randomUUID();
  const timestamp = now.toISOString();
  await database.execute(
    `
      INSERT INTO auto_selection_runs (
        run_id, category, status, config_json, progress_json, schedule_config_json,
        created_at, updated_at, started_at
      ) VALUES ($1, $2, 'running', $3, $4, $5, $6, $7, $8)
    `,
    [
      runId,
      config.category,
      JSON.stringify(config),
      JSON.stringify(initialProgress),
      JSON.stringify(scheduleConfig),
      timestamp,
      timestamp,
      timestamp,
    ],
  );
  const createdRun = (await getAutoSelectionRun(database, runId))!;
  const normalizedItems = input.seeds.map((seed) => ({
    productId: seed.productId?.trim()
      || /-p-(\d+)/.exec(seed.canonicalUrl)?.[1]
      || createHash("sha256").update(seed.canonicalUrl).digest("hex").slice(0, 16),
    ...(seed.productRelationId ? { productRelationId: seed.productRelationId.trim() } : {}),
    canonicalUrl: seed.canonicalUrl.trim(),
    title: seed.title.trim(),
    priceUsd: seed.priceUsd,
    reviewCount: Math.max(0, Math.trunc(seed.reviewCount ?? 0)),
    mainImageUrl: seed.mainImageUrl.trim(),
    isNewArrival: true,
    ...(seed.sourceKeyword ? { sourceKeyword: seed.sourceKeyword } : {}),
    ...(seed.rankingType ? { rankingType: seed.rankingType } : {}),
    ...(seed.rankSignal ? { rankSignal: seed.rankSignal } : {}),
    ...(seed.priceEstimated ? { priceEstimated: true } : {}),
  }));

  const stats = await ingestCompetitorSeeds(
    database,
    createdRun,
    normalizedItems,
    input.sourceKeywordDefault,
    input.rankingTypeDefault,
    now,
    input.channel ? { channel: input.channel } : undefined,
  );
  const nextProgress: AutoSelectionRunProgress = {
    ...initialProgress,
    discoveredCompetitors: stats.discoveredCount,
    filteredOutCompetitors: stats.filteredOutCount,
    passedCompetitors: stats.passedCount,
  };
  await database.execute(
    `UPDATE auto_selection_runs SET progress_json = $1, updated_at = $2 WHERE run_id = $3`,
    [JSON.stringify(nextProgress), timestamp, runId],
  );
  return (await getAutoSelectionRun(database, runId))!;
}

export async function createTrendingProductsAutoSelectionRun(
  database: AsyncServiceDatabase,
  storeService: StoreServiceClient,
  body: unknown,
  now: Date,
): Promise<AutoSelectionRunRecord> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new SelectionRequestError("invalid_request", "Provide a storeId to fetch trending products.", 400);
  }
  const rec = body as Record<string, unknown>;
  const storeId = typeof rec.storeId === "string" ? rec.storeId.trim() : "";
  if (!storeId) {
    throw new SelectionRequestError("invalid_request", "Provide a storeId to fetch trending products.", 400);
  }
  if (!storeService.fetchSheinTrendingProducts) {
    throw new SelectionRequestError("store_service_unavailable", "Trending products fetch is unavailable.", 409);
  }
  const category: ProductSelectionCategory = rec.category === "women_apparel" ? "women_apparel" : "women_shoes";
  const fetchLimit = typeof rec.fetchLimit === "number" && Number.isInteger(rec.fetchLimit)
    ? Math.max(1, Math.min(200, rec.fetchLimit))
    : 100;
  const rawBenchmark = Number(rec.benchmarkPriceUsd);
  const benchmarkPriceUsd = Number.isFinite(rawBenchmark) && rawBenchmark > 0 ? rawBenchmark : 25;
  const seeds = await prepareMarketRankingSeeds(
    database,
    storeService,
    { storeId, category, fetchLimit, benchmarkPriceUsd },
    now,
  );
  return await createSeededAutoSelectionRun(
    database,
    {
      sourceKeywordDefault: "channel:market_ranking",
      rankingTypeDefault: "fast_growing",
      seeds,
      configBody: body,
      channel: "bestsellers",
    },
    now,
  );
}

export async function listAutoSelectionRuns(
  database: AsyncServiceDatabase,
  limit = 20,
): Promise<{ items: AutoSelectionRunRecord[] }> {
  const rows = await database.query<AutoSelectionRunRow>(
    `
      SELECT ${runSelectColumns}
      FROM auto_selection_runs
      ORDER BY created_at DESC
      LIMIT $1
    `,
    [Math.max(1, Math.min(100, limit))],
  );
  return { items: rows.map(mapRunRow) };
}

export async function getAutoSelectionRun(
  database: AsyncServiceDatabase,
  runId: string,
): Promise<AutoSelectionRunRecord | undefined> {
  const row = await database.queryOne<AutoSelectionRunRow>(
    `SELECT ${runSelectColumns} FROM auto_selection_runs WHERE run_id = $1`,
    [runId],
  );
  return row ? mapRunRow(row) : undefined;
}

export async function resumeAutoSelectionRun(
  database: AsyncServiceDatabase,
  runId: string,
  now: Date,
): Promise<AutoSelectionRunRecord> {
  const run = await getAutoSelectionRun(database, runId);
  if (!run) throw new SelectionRequestError("not_found", "The auto selection run does not exist.", 404);
  if (run.status !== "paused_auth" && run.status !== "failed") {
    throw new SelectionRequestError(
      "invalid_run_state",
      `Run ${runId} cannot be resumed from status ${run.status}.`,
      409,
    );
  }
  await database.execute(
    `
      UPDATE auto_selection_runs
      SET status = 'running', pause_platform = NULL, pause_reason = NULL,
          pause_recovery_url = NULL, error_detail = NULL, updated_at = $1
      WHERE run_id = $2
    `,
    [now.toISOString(), runId],
  );
  return (await getAutoSelectionRun(database, runId))!;
}

export async function cancelAutoSelectionRun(
  database: AsyncServiceDatabase,
  runId: string,
  now: Date,
): Promise<AutoSelectionRunRecord> {
  const run = await getAutoSelectionRun(database, runId);
  if (!run) throw new SelectionRequestError("not_found", "The auto selection run does not exist.", 404);
  if (run.status === "completed" || run.status === "cancelled") {
    return run;
  }
  const timestamp = now.toISOString();
  await database.execute(
    `
      UPDATE auto_selection_runs
      SET status = 'cancelled', finished_at = $1, updated_at = $2
      WHERE run_id = $3
    `,
    [timestamp, timestamp, runId],
  );
  return (await getAutoSelectionRun(database, runId))!;
}

export async function listAutoSelectionCandidates(
  database: AsyncServiceDatabase,
  filters: {
    runId?: string;
    recommended?: boolean;
    reviewStatus?: "pending" | "promoted" | "rejected";
    weightEstimated?: boolean;
    filterStatus?: "passed" | "filtered_out";
    limit?: number;
    offset?: number;
  } = {},
): Promise<{ items: AutoSelectionCandidateRecord[]; total: number }> {
  const conditions: string[] = [];
  const params: Array<string | number> = [];
  const addParam = (value: string | number) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (filters.runId) conditions.push(`run_id = ${addParam(filters.runId)}`);
  if (filters.recommended !== undefined) conditions.push(`recommended = ${addParam(filters.recommended ? 1 : 0)}`);
  if (filters.reviewStatus) conditions.push(`review_status = ${addParam(filters.reviewStatus)}`);
  if (filters.weightEstimated !== undefined) {
    conditions.push(`weight_estimated = ${addParam(filters.weightEstimated ? 1 : 0)}`);
  }
  if (filters.filterStatus) {
    conditions.push(`filter_status = ${addParam(filters.filterStatus)}`);
  } else {
    conditions.push(`filter_status = 'passed'`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const countRow = await database.queryOne<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM auto_selection_candidates ${whereClause}`,
    params,
  );
  const limit = Math.max(1, Math.min(200, filters.limit ?? 50));
  const offset = Math.max(0, filters.offset ?? 0);
  const rows = await database.query<AutoSelectionCandidateRow>(
    `
      SELECT ${candidateSelectColumns}
      FROM auto_selection_candidates
      ${whereClause}
      ORDER BY recommended DESC, COALESCE(ai_score, 0) DESC, rank_score DESC, created_at DESC
      LIMIT ${addParam(limit)} OFFSET ${addParam(offset)}
    `,
    params,
  );
  const mapped = rows.map(mapCandidateRow);
  return {
    items: await attachActiveSelectionPricingPlans(database, mapped),
    total: Number(countRow?.total ?? 0),
  };
}

export async function updateAutoSelectionCandidate(
  database: AsyncServiceDatabase,
  candidateId: string,
  body: unknown,
  now: Date,
): Promise<AutoSelectionCandidateRecord> {
  const row = await database.queryOne<AutoSelectionCandidateRow>(
    `SELECT ${candidateSelectColumns} FROM auto_selection_candidates WHERE candidate_id = $1`,
    [candidateId],
  );
  if (!row) throw new SelectionRequestError("not_found", "The auto selection candidate does not exist.", 404);
  const candidate = mapCandidateRow(row);
  if (candidate.reviewStatus === "promoted") {
    throw new SelectionRequestError("candidate_already_promoted", "Promoted candidates cannot be edited.", 409);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new SelectionRequestError("invalid_request", "Provide candidate updates.", 400);
  }
  const rec = body as Record<string, unknown>;
  let selectedSupplierIndex = candidate.selectedSupplierIndex;
  let supplierProductId = candidate.supplierProductId;
  let supplierProductUrl = candidate.supplierProductUrl;
  let supplierPriceCny = candidate.supplierPriceCny;
  let shippingCostCny = candidate.shippingCostCny ?? 0;
  let shippingEstimated = candidate.shippingEstimated;
  let weightKg = candidate.weightKg;
  let weightEstimated = candidate.weightEstimated;
  let moq = candidate.moq;
  let coreSizeCoverage = candidate.coreSizeCoverage;
  let shoeType = candidate.shoeType;
  let productCode = candidate.productCode;
  let competitorPriceUsd = candidate.competitorPriceUsd;
  let priceEstimated = candidate.priceEstimated;

  if (typeof rec.selectedSupplierIndex === "number" && Number.isInteger(rec.selectedSupplierIndex)) {
    const match = candidate.supplierMatches[rec.selectedSupplierIndex];
    if (!match) {
      throw new SelectionRequestError("invalid_request", "Selected supplier index is out of range.", 400);
    }
    selectedSupplierIndex = rec.selectedSupplierIndex;
    supplierProductId = match.productId;
    supplierProductUrl = match.canonicalUrl;
    const resolved = resolveSupplierEffectiveCostInputs(match, candidate.competitorTitle);
    supplierPriceCny = resolved.supplierPriceCny;
    shippingCostCny = resolved.shippingCostCny;
    shippingEstimated = resolved.shippingEstimated;
    weightKg = resolved.weightKg;
    weightEstimated = resolved.weightEstimated;
    moq = match.moq;
    coreSizeCoverage = match.coreSizeCoverage;
    shoeType = resolved.shoeType;
    if (!productCode || productCode === candidate.supplierProductId) {
      productCode = match.productId;
    }
  }

  if (typeof rec.supplierPriceCny === "number" && rec.supplierPriceCny > 0) {
    supplierPriceCny = rec.supplierPriceCny;
  }
  if (typeof rec.shippingCostCny === "number" && rec.shippingCostCny >= 0) {
    shippingCostCny = rec.shippingCostCny;
    shippingEstimated = false;
  }
  if (typeof rec.weightKg === "number" && rec.weightKg > 0) {
    weightKg = rec.weightKg;
    weightEstimated = false;
  }
  if (typeof rec.productCode === "string" && rec.productCode.trim()) {
    productCode = rec.productCode.trim();
  }
  if (typeof rec.competitorPriceUsd === "number" && rec.competitorPriceUsd > 0) {
    competitorPriceUsd = rec.competitorPriceUsd;
    priceEstimated = false;
  }
  const forwarderId = typeof rec.forwarderId === "string" && rec.forwarderId.trim()
    ? rec.forwarderId.trim()
    : candidate.forwarderId;
  const forwarder = await requestForwarder(database, forwarderId ? { forwarderId } : {});

  let evaluation = candidate.evaluation;
  let recommended = candidate.recommended;
  let rankScore = candidate.rankScore;
  let aiScore = candidate.aiScore;
  let aiScoreDetail = candidate.aiScoreDetail;

  if (supplierProductUrl && supplierPriceCny !== null && weightKg !== null) {
    evaluation = evaluateWithForwarder({
      category: candidate.category,
      productCode: productCode || supplierProductId || candidate.competitorProductId,
      supplierProductUrl,
      supplierPriceCny,
      shippingCostCny,
      weightKg,
      competitorProductUrl: toSupportedSheinDetailUrl(candidate.competitorProductUrl),
      competitorPriceUsd,
      ...(forwarder?.forwarderId ? { forwarderId: forwarder.forwarderId } : {}),
    }, forwarder);
    const activeMatch = candidate.supplierMatches[selectedSupplierIndex];
    if (activeMatch) {
      rankScore = computeCandidateRankScore({
        evaluation,
        competitor: {
          productId: candidate.competitorProductId,
          canonicalUrl: candidate.competitorProductUrl,
          title: candidate.competitorTitle,
          priceUsd: competitorPriceUsd,
          reviewCount: candidate.competitorReviewCount,
          mainImageUrl: candidate.competitorImageUrl,
          isNewArrival: false,
        },
        supplier: activeMatch,
        maxMoq: 2,
        minCoreSizesCovered: 4,
        keywordRankingType: candidate.keywordRankingType,
      });
      const existingVlm = candidate.aiScoreDetail?.vlm ?? { status: "skipped_unconfigured" as const };
      const funnel = await evaluateCandidateFunnel(database, {
        category: candidate.category,
        productCode: productCode || supplierProductId || candidate.competitorProductId,
        supplierProductUrl,
        supplierPriceCny,
        shippingCostCny,
        weightKg,
        shoeType: shoeType ?? "other",
        forwarder,
        evaluation,
        competitor: {
          productId: candidate.competitorProductId,
          canonicalUrl: candidate.competitorProductUrl,
          title: candidate.competitorTitle,
          priceUsd: competitorPriceUsd,
          reviewCount: candidate.competitorReviewCount,
          mainImageUrl: candidate.competitorImageUrl,
          isNewArrival: false,
        },
        supplier: activeMatch,
        maxMoq: 2,
        minCoreSizesCovered: 4,
        keywordRankingType: candidate.keywordRankingType,
        rankSignal: candidate.rankSignal,
        existingVlm,
        now,
      });
      aiScore = funnel.breakdown.totalScore;
      aiScoreDetail = funnel.breakdown;
      recommended = funnel.recommended;
    } else {
      recommended = evaluation.recommendation.recommended;
    }
  }

  await database.execute(
    `
      UPDATE auto_selection_candidates
      SET selected_supplier_index = $1, supplier_product_id = $2, supplier_product_url = $3,
          supplier_price_cny = $4, shipping_cost_cny = $5, shipping_estimated = $6,
          weight_kg = $7, weight_estimated = $8, moq = $9, core_size_coverage_json = $10,
          shoe_type = $11, product_code = $12, forwarder_id = $13, evaluation_json = $14,
          recommended = $15, rank_score = $16, competitor_price_usd = $17, price_estimated = $18,
          ai_score = $19, ai_score_detail_json = $20, updated_at = $21
      WHERE candidate_id = $22
    `,
    [
      selectedSupplierIndex,
      supplierProductId,
      supplierProductUrl,
      supplierPriceCny,
      shippingCostCny,
      shippingEstimated ? 1 : 0,
      weightKg,
      weightEstimated ? 1 : 0,
      moq,
      coreSizeCoverage ? JSON.stringify(coreSizeCoverage) : null,
      shoeType,
      productCode,
      forwarder?.forwarderId ?? forwarderId,
      evaluation ? JSON.stringify(evaluation) : null,
      recommended ? 1 : 0,
      rankScore,
      competitorPriceUsd,
      priceEstimated ? 1 : 0,
      aiScore,
      aiScoreDetail ? JSON.stringify(aiScoreDetail) : null,
      now.toISOString(),
      candidateId,
    ],
  );
  const updated = await database.queryOne<AutoSelectionCandidateRow>(
    `SELECT ${candidateSelectColumns} FROM auto_selection_candidates WHERE candidate_id = $1`,
    [candidateId],
  );
  const [enriched] = await attachActiveSelectionPricingPlans(database, [mapCandidateRow(updated!)]);
  return enriched!;
}

export async function rejectAutoSelectionCandidate(
  database: AsyncServiceDatabase,
  candidateId: string,
  now: Date,
  options?: { reason?: RejectionReason; cooldownDays?: number } | number,
): Promise<AutoSelectionCandidateRecord> {
  const row = await database.queryOne<AutoSelectionCandidateRow>(
    `SELECT ${candidateSelectColumns} FROM auto_selection_candidates WHERE candidate_id = $1`,
    [candidateId],
  );
  if (!row) throw new SelectionRequestError("not_found", "The auto selection candidate does not exist.", 404);
  const reason: RejectionReason =
    typeof options === "object" && options?.reason
      ? options.reason
      : "temporary";
  const explicitDays = typeof options === "number" ? options : options?.cooldownDays;
  const cooldownDays = explicitDays ?? resolveRejectionCooldownDays(reason, defaultAutoSelectionConfig.rejectionCooldownDays);
  const cooldownUntil = new Date(now.getTime() + cooldownDays * 24 * 60 * 60 * 1000).toISOString();
  const ts = now.toISOString();
  await database.execute(
    `
      UPDATE auto_selection_candidates
      SET review_status = 'rejected', rejection_reason = $1, cooldown_until = $2, updated_at = $3
      WHERE candidate_id = $4
    `,
    [reason, cooldownUntil, ts, candidateId],
  );
  if (row.productRelationId) {
    await database.execute(
      `
        UPDATE auto_selection_candidates
        SET review_status = 'rejected', rejection_reason = $1, cooldown_until = $2, updated_at = $3
        WHERE run_id = $4 AND product_relation_id = $5 AND review_status = 'pending' AND candidate_id <> $6
      `,
      [reason, cooldownUntil, ts, row.runId, row.productRelationId, candidateId],
    );
  }
  const updated = await database.queryOne<AutoSelectionCandidateRow>(
    `SELECT ${candidateSelectColumns} FROM auto_selection_candidates WHERE candidate_id = $1`,
    [candidateId],
  );
  const [enriched] = await attachActiveSelectionPricingPlans(database, [mapCandidateRow(updated!)]);
  return enriched!;
}

export async function promoteAutoSelectionCandidate(
  database: AsyncServiceDatabase,
  candidateId: string,
  body: unknown,
  now: Date,
  collectionService: CollectionServiceClient,
) {
  let candidate = await updateAutoSelectionCandidate(
    database,
    candidateId,
    body && typeof body === "object" && !Array.isArray(body) ? body : {},
    now,
  );
  if (candidate.promotedSelectionId) {
    throw new SelectionRequestError("candidate_already_promoted", "This candidate has already been promoted.", 409);
  }
  if (!candidate.supplierProductUrl || candidate.supplierPriceCny === null || candidate.weightKg === null) {
    throw new SelectionRequestError(
      "candidate_missing_supplier",
      "Match a 1688 supplier with price and weight before promoting this candidate.",
      409,
    );
  }

  const saved = await saveSelectedProduct(
    database,
    {
      category: candidate.category,
      productCode: candidate.productCode || candidate.supplierProductId || candidate.competitorProductId,
      supplierProductUrl: candidate.supplierProductUrl,
      supplierPriceCny: candidate.supplierPriceCny,
      shippingCostCny: candidate.shippingCostCny ?? 0,
      weightKg: candidate.weightKg,
      competitorProductUrl: toSupportedSheinDetailUrl(candidate.competitorProductUrl),
      competitorPriceUsd: candidate.competitorPriceUsd,
      ...(candidate.forwarderId ? { forwarderId: candidate.forwarderId } : {}),
    },
    `auto-promote-${candidate.candidateId}`,
    now,
  );

  const backupUrls = candidate.supplierMatches
    .map((m) => m.canonicalUrl)
    .filter((url) => url !== candidate.supplierProductUrl)
    .slice(0, 10);
  if (backupUrls.length > 0) {
    await updateProductSelectionBackupLinks(
      database,
      saved.item.selectionId,
      { backupSupplierProductUrls: backupUrls },
      now,
    );
  }

  const collectedItem = await startProductSelectionCollection(
    database,
    saved.item.selectionId,
    now,
    collectionService,
  );

  await database.execute(
    `
      UPDATE auto_selection_candidates
      SET review_status = 'promoted', promoted_selection_id = $1, updated_at = $2
      WHERE candidate_id = $3
    `,
    [saved.item.selectionId, now.toISOString(), candidate.candidateId],
  );
  const refreshed = await database.queryOne<AutoSelectionCandidateRow>(
    `SELECT ${candidateSelectColumns} FROM auto_selection_candidates WHERE candidate_id = $1`,
    [candidate.candidateId],
  );
  const [enriched] = await attachActiveSelectionPricingPlans(database, [mapCandidateRow(refreshed!)]);
  candidate = enriched!;
  return {
    candidate,
    selection: collectedItem,
  };
}

export function toSupportedSheinDetailUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  return normalizeSourceUrl(trimmed, "detail")?.platform === "shein" ? trimmed : "";
}

export async function loadCompetitorDedupState(
  database: AsyncServiceDatabase,
  now: Date,
  currentRunId?: string,
): Promise<{
  existingCompetitorUrls: Set<string>;
  existingCompetitorIds: Set<string>;
  existingRelationIds: Set<string>;
  recentCandidateIds: Set<string>;
  recentImageDhashes: string[];
}> {
  const existingRows = await database.query<{ competitorProductUrl: string }>(
    `SELECT competitor_product_url AS "competitorProductUrl" FROM product_selections`,
  );
  const existingCompetitorUrls = new Set<string>();
  const existingCompetitorIds = new Set<string>();
  const existingRelationIds = new Set<string>();
  for (const row of existingRows) {
    const parsed = normalizeSourceUrl(row.competitorProductUrl, "detail");
    if (parsed?.canonicalUrl) existingCompetitorUrls.add(parsed.canonicalUrl);
    if (parsed?.productId) existingCompetitorIds.add(parsed.productId);
  }

  const nowIso = now.toISOString();
  const activeCandidateRows = await database.query<{
    competitorProductId: string;
    productRelationId: string | null;
    imageDhash: string | null;
  }>(
    `
      SELECT competitor_product_id AS "competitorProductId",
             product_relation_id AS "productRelationId",
             image_dhash AS "imageDhash"
      FROM auto_selection_candidates
      WHERE review_status = 'promoted'
         OR (review_status = 'rejected' AND cooldown_until IS NOT NULL AND cooldown_until > $1)
    `,
    [nowIso],
  );
  const recentImageDhashes: string[] = [];
  for (const row of activeCandidateRows) {
    if (row.competitorProductId) existingCompetitorIds.add(row.competitorProductId);
    if (row.productRelationId) existingRelationIds.add(row.productRelationId);
    if (row.imageDhash) recentImageDhashes.push(row.imageDhash);
  }

  const lookbackIso = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000).toISOString();
  const recentRows = await database.query<{ competitorProductId: string }>(
    currentRunId
      ? `SELECT competitor_product_id AS "competitorProductId" FROM auto_selection_candidates WHERE created_at >= $1 AND run_id <> $2`
      : `SELECT competitor_product_id AS "competitorProductId" FROM auto_selection_candidates WHERE created_at >= $1`,
    currentRunId ? [lookbackIso, currentRunId] : [lookbackIso],
  );
  const recentCandidateIds = new Set(recentRows.map((row) => row.competitorProductId));

  return {
    existingCompetitorUrls,
    existingCompetitorIds,
    existingRelationIds,
    recentCandidateIds,
    recentImageDhashes,
  };
}

function parseAutoSelectionConfig(
  body: unknown,
  options: { allowEmptyKeywords?: boolean } = {},
): AutoSelectionConfig {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new SelectionRequestError("invalid_request", "Provide auto selection run parameters.", 400);
  }
  const rec = body as Record<string, unknown>;
  const category: ProductSelectionCategory = rec.category === "women_apparel" ? "women_apparel" : "women_shoes";
  const rawKeywords = Array.isArray(rec.keywords) ? rec.keywords : [];
  const keywords = rawKeywords
    .map((item) => {
      if (typeof item === "string") {
        const kw = item.trim();
        return kw ? { keyword: kw, rankingType: "manual" as const } : null;
      }
      if (item && typeof item === "object") {
        const entry = item as Record<string, unknown>;
        const kw = typeof entry.keyword === "string" ? entry.keyword.trim() : "";
        if (!kw) return null;
        const rankingType: "popular" | "fast_growing" | "manual" = entry.rankingType === "fast_growing"
          ? "fast_growing"
          : entry.rankingType === "popular"
            ? "popular"
            : "manual";
        return {
          keyword: kw,
          rankingType,
          ...(typeof entry.translation === "string" && entry.translation.trim()
            ? { translation: entry.translation.trim() }
            : {}),
        };
      }
      return null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  const rawChannels = Array.isArray(rec.channels) ? rec.channels : [];
  const channels: Array<"new_arrivals" | "promotions" | "bestsellers"> = [];
  for (const ch of rawChannels) {
    if (ch === "new_arrivals" || ch === "promotions" || ch === "bestsellers") {
      if (!channels.includes(ch)) channels.push(ch);
    }
  }

  if (keywords.length === 0 && channels.length === 0 && !options.allowEmptyKeywords) {
    throw new SelectionRequestError(
      "invalid_request",
      "Select at least one discovery channel or keyword to start auto selection.",
      400,
    );
  }

  const bounded = (raw: unknown, fallback: number, min: number, max: number) => {
    const num = Number(raw);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(min, Math.min(max, num));
  };
  const minPriceUsd = bounded(rec.minPriceUsd, defaultAutoSelectionConfig.minPriceUsd, 1, 500);
  const maxPriceUsd = Math.max(minPriceUsd, bounded(rec.maxPriceUsd, defaultAutoSelectionConfig.maxPriceUsd, 1, 500));
  const brandBlocklist = Array.isArray(rec.brandBlocklist)
    ? rec.brandBlocklist.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [...defaultBrandBlocklist];

  return {
    category,
    keywords,
    ...(channels.length > 0 ? { channels } : {}),
    ...(rec.includeMarketRanking === true ? { includeMarketRanking: true } : {}),
    ...(rec.bypassCache === true ? { bypassCache: true } : {}),
    enableVlmReview: rec.enableVlmReview !== false,
    enableSeasonGate: rec.enableSeasonGate !== false,
    sort: rec.sort === "recommend" ? "recommend" : "newest",
    maxReviewCount: Math.trunc(bounded(rec.maxReviewCount, defaultAutoSelectionConfig.maxReviewCount, 0, 10_000)),
    minPriceUsd,
    maxPriceUsd,
    maxCompetitors: Math.trunc(bounded(rec.maxCompetitors, defaultAutoSelectionConfig.maxCompetitors, 1, 100)),
    perKeywordLimit: Math.trunc(bounded(rec.perKeywordLimit, defaultAutoSelectionConfig.perKeywordLimit, 1, 100)),
    imageSearchLimit: Math.trunc(bounded(rec.imageSearchLimit, defaultAutoSelectionConfig.imageSearchLimit, 1, 10)),
    maxMoq: Math.trunc(bounded(rec.maxMoq, defaultAutoSelectionConfig.maxMoq, 1, 50)),
    minCoreSizesCovered: Math.trunc(bounded(rec.minCoreSizesCovered, defaultAutoSelectionConfig.minCoreSizesCovered, 0, 5)),
    dhashMaxDistance: Math.trunc(bounded(rec.dhashMaxDistance, defaultAutoSelectionConfig.dhashMaxDistance, 0, 32)),
    rejectionCooldownDays: Math.trunc(bounded(rec.rejectionCooldownDays, defaultAutoSelectionConfig.rejectionCooldownDays, 1, 365)),
    ...(typeof rec.forwarderId === "string" && rec.forwarderId.trim() ? { forwarderId: rec.forwarderId.trim() } : {}),
    brandBlocklist,
  };
}

export async function loadShoeTypePriceBand(
  database: AsyncServiceDatabase,
  shoeType: WomenShoeType | string | null | undefined,
): Promise<ShoeTypePriceBand | null> {
  if (!shoeType) return null;
  const rows = await database.query<{ price: number }>(
    `
      SELECT competitor_price_usd AS "price"
      FROM auto_selection_candidates
      WHERE shoe_type = $1 AND competitor_price_usd > 0 AND COALESCE(price_estimated, 0) = 0
      ORDER BY created_at DESC
      LIMIT 100
    `,
    [shoeType],
  );
  const prices = rows
    .map((r) => Number(r.price))
    .filter((p) => Number.isFinite(p) && p > 0)
    .sort((a, b) => a - b);
  if (prices.length < 3) return null;
  const p25 = prices[Math.floor((prices.length - 1) * 0.25)]!;
  const p50 = prices[Math.floor((prices.length - 1) * 0.5)]!;
  return { p25, p50, sampleSize: prices.length };
}

export async function evaluateCandidateFunnel(
  database: AsyncServiceDatabase,
  input: {
    category: ProductSelectionCategory;
    productCode: string;
    supplierProductUrl: string;
    supplierPriceCny: number;
    shippingCostCny: number;
    weightKg: number;
    shoeType: WomenShoeType;
    forwarder: ForwarderRecord | null | undefined;
    evaluation: ProductSelectionEvaluation;
    competitor: SheinSearchCompetitorItem;
    supplier: AlibabaSupplierMatch;
    maxMoq: number;
    minCoreSizesCovered: number;
    keywordRankingType?: "popular" | "fast_growing" | "manual";
    rankSignal?: string | null;
    enableVlmReview?: boolean;
    enableSeasonGate?: boolean;
    vlmReviewer?: SelectionVlmReviewer | null;
    existingVlm?: VlmComparisonResult;
    now: Date;
  },
): Promise<{ breakdown: CandidateScoreBreakdown; recommended: boolean }> {
  let stressedMargin10Pct = input.evaluation.calculations.competitorMargin;
  try {
    const stressedPriceUsd = Math.max(1, Number((input.competitor.priceUsd * 0.9).toFixed(2)));
    const stressedEval = evaluateWithForwarder({
      category: input.category,
      productCode: input.productCode,
      supplierProductUrl: input.supplierProductUrl,
      supplierPriceCny: input.supplierPriceCny,
      shippingCostCny: input.shippingCostCny,
      weightKg: input.weightKg,
      competitorProductUrl: toSupportedSheinDetailUrl(input.competitor.canonicalUrl),
      competitorPriceUsd: stressedPriceUsd,
      ...(input.forwarder?.forwarderId ? { forwarderId: input.forwarder.forwarderId } : {}),
    }, input.forwarder);
    stressedMargin10Pct = stressedEval.calculations.competitorMargin;
  } catch {
    stressedMargin10Pct = input.evaluation.calculations.competitorMargin - 0.1;
  }

  const shoeTypePriceBand = await loadShoeTypePriceBand(database, input.shoeType);
  const localGate = evaluateCandidateHardGates({
    evaluation: input.evaluation,
    stressedMargin10Pct,
    competitorTitle: input.competitor.title,
    supplier: input.supplier,
    maxMoq: input.maxMoq,
    minCoreSizesCovered: input.minCoreSizesCovered,
    ...(input.enableSeasonGate !== undefined ? { enableSeasonGate: input.enableSeasonGate } : {}),
    now: input.now,
  });

  let vlm: VlmComparisonResult;
  if (input.existingVlm) {
    vlm = input.existingVlm;
  } else if (!localGate.passed) {
    vlm = { status: "skipped_hard_gate" };
  } else if (input.enableVlmReview === false) {
    vlm = { status: "skipped_disabled" };
  } else if (!input.vlmReviewer) {
    vlm = { status: "skipped_unconfigured" };
  } else {
    vlm = await input.vlmReviewer.compare({
      competitorTitle: input.competitor.title,
      competitorPriceUsd: input.competitor.priceUsd,
      competitorImageUrl: input.competitor.mainImageUrl,
      supplierTitle: input.supplier.title,
      supplierImageUrl: input.supplier.mainImageUrl,
    });
  }

  const breakdown = computeWeightedSelectionScore({
    evaluation: input.evaluation,
    stressedMargin10Pct,
    competitor: input.competitor,
    supplier: input.supplier,
    maxMoq: input.maxMoq,
    minCoreSizesCovered: input.minCoreSizesCovered,
    ...(input.keywordRankingType ? { keywordRankingType: input.keywordRankingType } : {}),
    ...(input.rankSignal !== undefined ? { rankSignal: input.rankSignal } : {}),
    shoeTypePriceBand,
    vlm,
    ...(input.enableSeasonGate !== undefined ? { enableSeasonGate: input.enableSeasonGate } : {}),
    now: input.now,
  });

  const recommended =
    breakdown.gateFailures.length === 0 &&
    (breakdown.decision === "green" ||
      (input.evaluation.recommendation.recommended && breakdown.totalScore >= 60));

  return { breakdown, recommended };
}

function resolveRepoDataDir(): string | null {
  const candidates = [
    resolve(process.cwd(), "docs/operations/data"),
    resolve(process.cwd(), "../../docs/operations/data"),
  ];
  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  return null;
}

async function parseKeywordCsvFile(
  filePath: string,
  rankingType: "popular" | "fast_growing",
): Promise<StoreMarketKeywordEntry[]> {
  if (!existsSync(filePath)) return [];
  const raw = await readFile(filePath, "utf8");
  const lines = raw.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length <= 1) return [];
  const entries: StoreMarketKeywordEntry[] = [];
  for (const line of lines.slice(1)) {
    const cols = parseCsvLine(line);
    const rank = Number(cols[0]);
    const keyword = (cols[1] ?? "").trim();
    if (!Number.isInteger(rank) || rank < 1 || !keyword) continue;
    entries.push({
      rank,
      keyword,
      translation: (cols[2] ?? "").trim(),
      category: (cols[3] ?? "").trim(),
      searchPopularity: (cols[4] ?? "0").trim(),
      searchGrowthRate: (cols[5] ?? "0").trim(),
      rankingType,
    });
  }
  return entries;
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === "\"") {
      if (inQuotes && line[i + 1] === "\"") {
        current += "\"";
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cells.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

function mapSnapshotRow(row: {
  snapshotId: string;
  category: ProductSelectionCategory;
  source: "store_market_analysis" | "csv_import" | "manual";
  storeId: string | null;
  statisticsPeriod: string;
  keywordsJson: string;
  createdAt: string;
}): AutoSelectionKeywordSnapshot {
  const parsed = JSON.parse(row.keywordsJson) as {
    popular?: StoreMarketKeywordEntry[];
    fastGrowing?: StoreMarketKeywordEntry[];
  };
  return {
    snapshotId: row.snapshotId,
    category: row.category,
    source: row.source,
    storeId: row.storeId,
    statisticsPeriod: row.statisticsPeriod,
    popular: Array.isArray(parsed.popular) ? parsed.popular : [],
    fastGrowing: Array.isArray(parsed.fastGrowing) ? parsed.fastGrowing : [],
    createdAt: row.createdAt,
  };
}

type AutoSelectionRunRow = {
  runId: string;
  category: ProductSelectionCategory;
  status: AutoSelectionRunStatus;
  configJson: string;
  progressJson: string;
  scheduleConfigJson: string;
  pausePlatform: "shein" | "1688" | null;
  pauseReason: string | null;
  pauseRecoveryUrl: string | null;
  errorDetail: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

const runSelectColumns = `
  run_id AS "runId", category, status, config_json AS "configJson",
  progress_json AS "progressJson", schedule_config_json AS "scheduleConfigJson",
  pause_platform AS "pausePlatform", pause_reason AS "pauseReason",
  pause_recovery_url AS "pauseRecoveryUrl", error_detail AS "errorDetail",
  created_at AS "createdAt", updated_at AS "updatedAt",
  started_at AS "startedAt", finished_at AS "finishedAt"
`;

function mapRunRow(row: AutoSelectionRunRow): AutoSelectionRunRecord {
  return {
    runId: row.runId,
    category: row.category,
    status: row.status,
    config: JSON.parse(row.configJson) as AutoSelectionConfig,
    progress: JSON.parse(row.progressJson) as AutoSelectionRunProgress,
    scheduleConfig: JSON.parse(row.scheduleConfigJson) as AutoSelectionScheduleConfig,
    pausePlatform: row.pausePlatform,
    pauseReason: row.pauseReason,
    pauseRecoveryUrl: row.pauseRecoveryUrl,
    errorDetail: row.errorDetail,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}

export type AutoSelectionCandidateRow = {
  candidateId: string;
  runId: string;
  category: ProductSelectionCategory;
  sourceKeyword: string;
  keywordRankingType: "popular" | "fast_growing" | "manual";
  competitorProductId: string;
  productRelationId: string | null;
  competitorProductUrl: string;
  competitorTitle: string;
  competitorPriceUsd: number;
  priceEstimated: number;
  competitorReviewCount: number;
  competitorImageUrl: string;
  imageDhash: string | null;
  rankSignal: string | null;
  shoeType: WomenShoeType | null;
  filterStatus: "passed" | "filtered_out";
  filterReason: string | null;
  supplierMatchesJson: string | null;
  selectedSupplierIndex: number;
  supplierProductId: string | null;
  supplierProductUrl: string | null;
  supplierPriceCny: number | null;
  shippingCostCny: number | null;
  shippingEstimated: number;
  weightKg: number | null;
  weightEstimated: number;
  moq: number | null;
  coreSizeCoverageJson: string | null;
  productCode: string;
  forwarderId: string | null;
  evaluationJson: string | null;
  recommended: number;
  rankScore: number;
  aiScore: number | null;
  aiScoreDetailJson: string | null;
  reviewStatus: "pending" | "promoted" | "rejected";
  rejectionReason: string | null;
  cooldownUntil: string | null;
  promotedSelectionId: string | null;
  sourcingError: string | null;
  createdAt: string;
  updatedAt: string;
};

export const candidateSelectColumns = `
  candidate_id AS "candidateId", run_id AS "runId", category,
  source_keyword AS "sourceKeyword", keyword_ranking_type AS "keywordRankingType",
  competitor_product_id AS "competitorProductId",
  product_relation_id AS "productRelationId",
  competitor_product_url AS "competitorProductUrl",
  competitor_title AS "competitorTitle",
  competitor_price_usd AS "competitorPriceUsd",
  price_estimated AS "priceEstimated",
  competitor_review_count AS "competitorReviewCount",
  competitor_image_url AS "competitorImageUrl",
  image_dhash AS "imageDhash", rank_signal AS "rankSignal", shoe_type AS "shoeType",
  filter_status AS "filterStatus", filter_reason AS "filterReason",
  supplier_matches_json AS "supplierMatchesJson",
  selected_supplier_index AS "selectedSupplierIndex",
  supplier_product_id AS "supplierProductId",
  supplier_product_url AS "supplierProductUrl",
  supplier_price_cny AS "supplierPriceCny",
  shipping_cost_cny AS "shippingCostCny",
  shipping_estimated AS "shippingEstimated",
  weight_kg AS "weightKg", weight_estimated AS "weightEstimated",
  moq, core_size_coverage_json AS "coreSizeCoverageJson",
  product_code AS "productCode", forwarder_id AS "forwarderId",
  evaluation_json AS "evaluationJson", recommended,
  rank_score AS "rankScore", ai_score AS "aiScore",
  ai_score_detail_json AS "aiScoreDetailJson",
  review_status AS "reviewStatus", rejection_reason AS "rejectionReason", cooldown_until AS "cooldownUntil",
  promoted_selection_id AS "promotedSelectionId",
  sourcing_error AS "sourcingError",
  created_at AS "createdAt", updated_at AS "updatedAt"
`;

export function buildCandidateCurrentPricingPlan(
  evaluation: ProductSelectionEvaluation,
  activeSelectionPlan?: { name: string; quoteUsd: number; discountRate: number } | null,
): CandidateCurrentPricingPlan {
  const round2 = (value: number) => Math.round(value * 100) / 100;
  const totalCostCny = evaluation.calculations.totalCostCny;
  const exchangeRate = evaluation.parameters.exchangeRateCnyPerUsd;
  const competitorPriceUsd = evaluation.input.competitorPriceUsd;
  const ppCodeTotalCostCny = evaluation.calculations.ppCodeTotalCostCny;

  const source: CandidateCurrentPricingPlan["source"] = activeSelectionPlan
    ? "selection_current_plan"
    : "default_plan";
  const planName = activeSelectionPlan?.name ?? "默认方案";
  const discountRate = activeSelectionPlan?.discountRate ?? evaluation.parameters.marketingDiscountRate;
  const quoteUsd = activeSelectionPlan
    ? round2(activeSelectionPlan.quoteUsd)
    : calculateQuoteUsdForProfitRate(totalCostCny, exchangeRate, discountRate, DEFAULT_FLOOR_PROFIT_RATE);

  const supplyPriceCny = round2(quoteUsd * exchangeRate * discountRate);
  const effectivePriceUsd = round2(quoteUsd * discountRate);
  const profitCny = round2(supplyPriceCny - totalCostCny);
  const profitRate = totalCostCny > 0 ? Number((profitCny / totalCostCny).toFixed(4)) : 0;
  const ppCodePriceUsd = Math.max(
    0.01,
    Math.ceil((ppCodeTotalCostCny / exchangeRate / discountRate - 1e-9) * 100) / 100,
  );
  const competitorRevenueCny = round2(competitorPriceUsd * exchangeRate);
  const competitorProfitCny = round2(competitorRevenueCny - totalCostCny);
  const competitorProfitRate = totalCostCny > 0 ? Number((competitorProfitCny / totalCostCny).toFixed(4)) : 0;
  const stressedRevenueCny = round2(competitorPriceUsd * 0.9 * exchangeRate);
  const stressedProfitCny10Pct = round2(stressedRevenueCny - totalCostCny);
  const stressedProfitRate10Pct = totalCostCny > 0
    ? Number((stressedProfitCny10Pct / totalCostCny).toFixed(4))
    : 0;
  const priceGapUsd = round2(competitorPriceUsd - effectivePriceUsd);

  return {
    source,
    planName,
    quoteUsd,
    discountRate,
    effectivePriceUsd,
    supplyPriceCny,
    profitCny,
    profitRate,
    ppCodePriceUsd,
    competitorProfitCny,
    competitorProfitRate,
    stressedProfitCny10Pct,
    stressedProfitRate10Pct,
    priceGapUsd,
  };
}

async function attachActiveSelectionPricingPlans(
  database: AsyncServiceDatabase,
  items: AutoSelectionCandidateRecord[],
): Promise<AutoSelectionCandidateRecord[]> {
  const selectionIds = Array.from(
    new Set(
      items
        .filter((item) => item.promotedSelectionId && item.evaluation)
        .map((item) => item.promotedSelectionId!),
    ),
  );
  if (selectionIds.length === 0) return items;

  const rows = await database.query<{
    selectionId: string;
    name: string;
    quoteUsd: number;
    discountRate: number;
  }>(
    `
      SELECT s.selection_id AS "selectionId", p.name, p.quote_usd AS "quoteUsd", p.discount_rate AS "discountRate"
      FROM product_selections s
      JOIN product_selection_pricing_plans p
        ON p.selection_id = s.selection_id
       AND (p.forwarder_id = s.forwarder_id OR s.forwarder_id IS NULL)
       AND p.is_current = 1
      WHERE s.selection_id = ANY($1::text[])
    `,
    [selectionIds],
  );
  const bySelectionId = new Map(rows.map((r) => [r.selectionId, r]));
  return items.map((item) => {
    if (!item.promotedSelectionId || !item.evaluation) return item;
    const activePlan = bySelectionId.get(item.promotedSelectionId);
    if (!activePlan) return item;
    return {
      ...item,
      currentPricingPlan: buildCandidateCurrentPricingPlan(item.evaluation, activePlan),
    };
  });
}

export function mapCandidateRow(row: AutoSelectionCandidateRow): AutoSelectionCandidateRecord {
  const evaluation = row.evaluationJson
    ? JSON.parse(row.evaluationJson) as ProductSelectionEvaluation
    : null;
  return {
    candidateId: row.candidateId,
    runId: row.runId,
    category: row.category,
    sourceKeyword: row.sourceKeyword,
    keywordRankingType: row.keywordRankingType,
    competitorProductId: row.competitorProductId,
    productRelationId: row.productRelationId ?? null,
    competitorProductUrl: row.competitorProductUrl,
    competitorTitle: row.competitorTitle,
    competitorPriceUsd: row.competitorPriceUsd,
    priceEstimated: Boolean(row.priceEstimated),
    competitorReviewCount: row.competitorReviewCount,
    competitorImageUrl: row.competitorImageUrl,
    imageDhash: row.imageDhash,
    rankSignal: row.rankSignal ?? null,
    shoeType: row.shoeType,
    filterStatus: row.filterStatus,
    filterReason: row.filterReason,
    supplierMatches: row.supplierMatchesJson
      ? JSON.parse(row.supplierMatchesJson) as AlibabaSupplierMatch[]
      : [],
    selectedSupplierIndex: row.selectedSupplierIndex,
    supplierProductId: row.supplierProductId,
    supplierProductUrl: row.supplierProductUrl,
    supplierPriceCny: row.supplierPriceCny,
    shippingCostCny: row.shippingCostCny,
    shippingEstimated: Boolean(row.shippingEstimated),
    weightKg: row.weightKg,
    weightEstimated: Boolean(row.weightEstimated),
    moq: row.moq,
    coreSizeCoverage: row.coreSizeCoverageJson
      ? JSON.parse(row.coreSizeCoverageJson) as { covered: number; total: number; missingSizes: string[] }
      : null,
    productCode: row.productCode,
    forwarderId: row.forwarderId,
    evaluation,
    currentPricingPlan: evaluation ? buildCandidateCurrentPricingPlan(evaluation) : null,
    recommended: Boolean(row.recommended),
    rankScore: row.rankScore,
    aiScore: row.aiScore,
    aiScoreDetail: row.aiScoreDetailJson
      ? JSON.parse(row.aiScoreDetailJson) as CandidateScoreBreakdown
      : null,
    reviewStatus: row.reviewStatus,
    rejectionReason: row.rejectionReason ?? null,
    cooldownUntil: row.cooldownUntil,
    promotedSelectionId: row.promotedSelectionId,
    sourcingError: row.sourcingError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
