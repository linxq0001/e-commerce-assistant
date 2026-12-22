import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { sendJson, type AsyncServiceDatabase } from "@commerce/service-runtime";
import { createAutoSelectionRun } from "../auto-selection-store.js";
import type { CollectionServiceClient } from "../collection-service-client.js";
import { saveSelectedProduct, startProductSelectionCollection } from "../product-selection.js";
import { SelectionRequestError } from "../selection-errors.js";
import { parseBoundedInteger, readRequestJson, sendSelectionError } from "../selection-http.js";
import type { StoreServiceClient } from "../store-service-client.js";
import type { SignalSourceType } from "./connector-types.js";
import { createExternalTrendConnector } from "./connectors/external-trend-connectors.js";
import { createSheinMarketConnector } from "./connectors/shein-market-connector.js";
import { parseThirdPartyCsvImport, type ThirdPartyImportFormat } from "./connectors/third-party-import-connector.js";
import { runMarketPullEngine, runSupplierPushEngine, type PullCompetitorSeed, type PushSupplierSeed } from "./engines/dual-engine-runner.js";
import type { SettlementFeedbackClient } from "./feedback/settlement-feedback-client.js";
import { applyCalibrationProposal, generateSettlementCalibrationProposal } from "./feedback/weight-calibrator.js";
import { listWatchlistTimeline, recordCompetitorSnapshot } from "./monitors/watchlist-monitor.js";
import { persistSignalSnapshot, rebuildNichesForStrategyPack } from "./niche-aggregator.js";
import {
  enrollCompetitorInWatchlist,
  hasBootKeyword,
  pickRadarKeywordsForNiche,
  runWatchlistInspection,
} from "./radar-automation.js";
import { listStrategyPacks, readStrategyPack } from "./radar-schema.js";
import { createRiskRule, deleteRiskRule, listRiskRules, type RiskRuleType } from "./risk-rules.js";
import {
  buildCustomStrategyPack,
  normalizeDimensionWeights,
  type CategoryStrategyPack,
  type RadarAutomationConfig,
  type RadarPlatform,
} from "./strategy-packs.js";

export interface RadarRouteDependencies {
  now: () => Date;
  collectionService: CollectionServiceClient;
  storeService?: StoreServiceClient;
  settlementService?: SettlementFeedbackClient;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  );
}

function normalizeCategoryScopeUpdate(
  current: CategoryStrategyPack["categoryScope"],
  patch: Record<string, unknown>,
): NonNullable<CategoryStrategyPack["categoryScope"]> {
  const next: NonNullable<CategoryStrategyPack["categoryScope"]> = {
    ...(current ?? {}),
  };
  if (typeof patch.platformCategoryUrl === "string") {
    const trimmed = patch.platformCategoryUrl.trim();
    if (trimmed) next.platformCategoryUrl = trimmed;
    else delete next.platformCategoryUrl;
  }
  if (typeof patch.platformPromoSlug === "string") {
    const trimmed = patch.platformPromoSlug.trim();
    if (trimmed) next.platformPromoSlug = trimmed;
    else delete next.platformPromoSlug;
  }
  if (typeof patch.searchAnchorTerm === "string") {
    const trimmed = patch.searchAnchorTerm.trim();
    if (trimmed) next.searchAnchorTerm = trimmed;
    else delete next.searchAnchorTerm;
  }
  const catIds = normalizeStringList(patch.platformCategoryIds);
  if (catIds !== undefined) next.platformCategoryIds = catIds;
  const includes = normalizeStringList(patch.includeTerms);
  if (includes !== undefined) next.includeTerms = includes;
  const excludes = normalizeStringList(patch.excludeTerms);
  if (excludes !== undefined) next.excludeTerms = excludes;
  return next;
}

function normalizeAutomationUpdate(
  current: RadarAutomationConfig | undefined,
  patch: Record<string, unknown>,
): RadarAutomationConfig {
  const next: RadarAutomationConfig = { ...(current ?? {}) };
  if (typeof patch.autoRefreshEnabled === "boolean") next.autoRefreshEnabled = patch.autoRefreshEnabled;
  if (
    patch.refreshMode === "local_csv" ||
    patch.refreshMode === "live_store" ||
    patch.refreshMode === "external_google_trends"
  ) {
    next.refreshMode = patch.refreshMode;
  }
  if (typeof patch.refreshStoreId === "string") {
    const trimmed = patch.refreshStoreId.trim();
    if (trimmed) next.refreshStoreId = trimmed;
    else delete next.refreshStoreId;
  }
  if (typeof patch.refreshIntervalHours === "number" && Number.isFinite(patch.refreshIntervalHours)) {
    next.refreshIntervalHours = Math.max(1, Math.min(168, Math.trunc(patch.refreshIntervalHours)));
  }
  if (typeof patch.autoDispatchEnabled === "boolean") next.autoDispatchEnabled = patch.autoDispatchEnabled;
  if (typeof patch.autoDispatchMinScore === "number" && Number.isFinite(patch.autoDispatchMinScore)) {
    next.autoDispatchMinScore = Math.max(0, Math.min(100, patch.autoDispatchMinScore));
  }
  if (typeof patch.autoDispatchCooldownDays === "number" && Number.isFinite(patch.autoDispatchCooldownDays)) {
    next.autoDispatchCooldownDays = Math.max(1, Math.min(90, Math.trunc(patch.autoDispatchCooldownDays)));
  }
  if (
    typeof patch.autoDispatchMaxNichesPerCycle === "number" &&
    Number.isFinite(patch.autoDispatchMaxNichesPerCycle)
  ) {
    next.autoDispatchMaxNichesPerCycle = Math.max(1, Math.min(8, Math.trunc(patch.autoDispatchMaxNichesPerCycle)));
  }
  if (typeof patch.watchlistAutoCheckEnabled === "boolean") {
    next.watchlistAutoCheckEnabled = patch.watchlistAutoCheckEnabled;
  }
  if (
    typeof patch.watchlistCheckIntervalHours === "number" &&
    Number.isFinite(patch.watchlistCheckIntervalHours)
  ) {
    next.watchlistCheckIntervalHours = Math.max(6, Math.min(720, Math.trunc(patch.watchlistCheckIntervalHours)));
  }
  return next;
}

function requirePackId(value: unknown): string {
  const id = typeof value === "string" && value.trim() ? value.trim() : "shein-us-women-shoes";
  return id;
}

async function requireStrategyPack(database: AsyncServiceDatabase, packId: string): Promise<CategoryStrategyPack> {
  const pack = await readStrategyPack(database, packId);
  if (!pack) {
    throw new SelectionRequestError("not_found", `Unknown strategy pack: ${packId}`, 404);
  }
  return pack;
}

export async function handleRadarRequest(
  request: IncomingMessage,
  response: ServerResponse,
  database: AsyncServiceDatabase,
  url: URL,
  deps: RadarRouteDependencies,
): Promise<boolean> {
  if (!url.pathname.startsWith("/v2/radar/")) return false;
  const method = request.method ?? "GET";
  const path = url.pathname.slice("/v2/radar".length);

  try {
    // 1. Strategy packs
    if (method === "GET" && path === "/strategy-packs") {
      sendJson(response, 200, { items: await listStrategyPacks(database) });
      return true;
    }

    if (method === "POST" && path === "/strategy-packs") {
      const body = asObject(await readRequestJson(request));
      const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
      const rawCategoryCode = typeof body.categoryCode === "string" ? body.categoryCode.trim() : "";
      const categoryCode = rawCategoryCode.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
      if (!displayName || !categoryCode) {
        throw new SelectionRequestError("invalid_request", "请填写品类名称和英文品类编码（如 pet_supplies）。", 400);
      }
      const platform: RadarPlatform =
        body.platform === "amazon" || body.platform === "temu" || body.platform === "tiktok_shop" || body.platform === "noon"
          ? body.platform
          : "shein";
      const market = typeof body.market === "string" && body.market.trim() ? body.market.trim().toUpperCase() : "US";
      const rawId = typeof body.id === "string" && body.id.trim()
        ? body.id.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-")
        : `${platform}-${market.toLowerCase()}-${categoryCode.replace(/_/g, "-")}`;
      const existing = await readStrategyPack(database, rawId);
      if (existing) {
        throw new SelectionRequestError("conflict", `品类策略包 ${rawId} 已存在，请更换品类编码。`, 409);
      }
      const categoryScope = body.categoryScope && typeof body.categoryScope === "object" && !Array.isArray(body.categoryScope)
        ? normalizeCategoryScopeUpdate(undefined, body.categoryScope as Record<string, unknown>)
        : undefined;
      const automation = body.automation && typeof body.automation === "object" && !Array.isArray(body.automation)
        ? normalizeAutomationUpdate(undefined, body.automation as Record<string, unknown>)
        : undefined;
      const pack = buildCustomStrategyPack({
        id: rawId,
        displayName,
        categoryCode,
        platform,
        market,
        ...(typeof body.minNetMarginPct === "number" ? { minNetMarginPct: body.minNetMarginPct } : {}),
        ...(typeof body.returnBufferRate === "number" ? { returnBufferRate: body.returnBufferRate } : {}),
        ...(categoryScope ? { categoryScope } : {}),
        ...(automation ? { automation } : {}),
      });
      const nowIso = deps.now().toISOString();
      await database.execute(
        `
          INSERT INTO radar_strategy_packs (id, platform, market, category_code, config_json, version, updated_at)
          VALUES ($1, $2, $3, $4, $5::jsonb, 1, $6)
        `,
        [pack.id, pack.platform, pack.market, pack.categoryCode, JSON.stringify(pack), nowIso],
      );
      sendJson(response, 201, { id: pack.id, version: 1, updatedAt: nowIso, config: pack });
      return true;
    }

    const packMatch = /^\/strategy-packs\/([^/]+)$/.exec(path);
    if (method === "PUT" && packMatch) {
      const packId = decodeURIComponent(packMatch[1]!);
      const current = await requireStrategyPack(database, packId);
      const body = asObject(await readRequestJson(request));
      const updated: CategoryStrategyPack = {
        ...current,
        ...(body.dimensionWeights && typeof body.dimensionWeights === "object"
          ? { dimensionWeights: normalizeDimensionWeights(body.dimensionWeights as CategoryStrategyPack["dimensionWeights"]) }
          : {}),
        ...(body.hardGates && typeof body.hardGates === "object"
          ? { hardGates: { ...current.hardGates, ...(body.hardGates as Partial<CategoryStrategyPack["hardGates"]>) } }
          : {}),
        ...(body.verdictThresholds && typeof body.verdictThresholds === "object"
          ? { verdictThresholds: { ...current.verdictThresholds, ...(body.verdictThresholds as Partial<CategoryStrategyPack["verdictThresholds"]>) } }
          : {}),
        ...(typeof body.returnBufferRate === "number" && body.returnBufferRate >= 0 && body.returnBufferRate <= 0.6
          ? { returnBufferRate: body.returnBufferRate }
          : {}),
        ...(typeof body.seasonLeadDays === "number" && body.seasonLeadDays >= 0 && body.seasonLeadDays <= 120
          ? { seasonLeadDays: Math.trunc(body.seasonLeadDays) }
          : {}),
        ...(body.coreSizeTemplate !== undefined
          ? { coreSizeTemplate: (body.coreSizeTemplate ?? null) as NonNullable<CategoryStrategyPack["coreSizeTemplate"]> | null }
          : {}),
        ...(typeof body.defaultWeightKg === "number" && body.defaultWeightKg > 0
          ? { defaultWeightKg: body.defaultWeightKg }
          : {}),
        ...(Array.isArray(body.weightRules)
          ? { weightRules: body.weightRules as NonNullable<CategoryStrategyPack["weightRules"]> }
          : {}),
        ...(Array.isArray(body.offSeasonRules)
          ? { offSeasonRules: body.offSeasonRules as NonNullable<CategoryStrategyPack["offSeasonRules"]> }
          : {}),
        ...(body.categoryScope && typeof body.categoryScope === "object" && !Array.isArray(body.categoryScope)
          ? {
              categoryScope: normalizeCategoryScopeUpdate(
                current.categoryScope,
                body.categoryScope as Record<string, unknown>,
              ),
            }
          : {}),
        ...(body.automation && typeof body.automation === "object" && !Array.isArray(body.automation)
          ? {
              automation: normalizeAutomationUpdate(
                current.automation,
                body.automation as Record<string, unknown>,
              ),
            }
          : {}),
      };
      const updatedAt = deps.now().toISOString();
      await database.execute(
        `
          UPDATE radar_strategy_packs
          SET config_json = $2::jsonb, version = version + 1, updated_at = $3
          WHERE id = $1
        `,
        [packId, JSON.stringify(updated), updatedAt],
      );
      sendJson(response, 200, { id: packId, config: updated, updatedAt });
      return true;
    }

    // 2. Signals: snapshots, refresh, CSV import
    if (method === "GET" && path === "/signals/snapshots") {
      const packId = requirePackId(url.searchParams.get("strategyPackId"));
      const rows = await database.query<Record<string, unknown>>(
        `
          SELECT id, strategy_pack_id AS "strategyPackId", source_type AS "sourceType",
            source_label AS "sourceLabel", observed_period AS "observedPeriod",
            item_count AS "itemCount", status, error_message AS "errorMessage",
            created_at AS "createdAt"
          FROM radar_signal_snapshots
          WHERE strategy_pack_id = $1
          ORDER BY created_at DESC
          LIMIT 40
        `,
        [packId],
      );
      sendJson(response, 200, { items: rows });
      return true;
    }

    if (method === "POST" && path === "/signals/refresh") {
      const body = asObject(await readRequestJson(request));
      const packId = requirePackId(body.strategyPackId);
      const pack = await requireStrategyPack(database, packId);
      const sourceType = (typeof body.sourceType === "string" ? body.sourceType : "shein_market_analysis") as SignalSourceType;
      const now = deps.now();

      let fetchResult;
      if (sourceType === "shein_market_analysis") {
        const connector = createSheinMarketConnector({
          ...(deps.storeService ? { storeService: deps.storeService } : {}),
          ...(typeof body.operationsDataDir === "string" ? { operationsDataDir: body.operationsDataDir } : {}),
        });
        fetchResult = await connector.fetchSignals({
          strategyPack: pack,
          now,
          options: body,
        });
      } else if (
        sourceType === "external_google_trends" ||
        sourceType === "external_pinterest_trends" ||
        sourceType === "external_amazon_movers" ||
        sourceType === "external_tiktok_creative"
      ) {
        const connector = createExternalTrendConnector(sourceType);
        fetchResult = await connector.fetchSignals({ strategyPack: pack, now, options: body });
      } else {
        throw new SelectionRequestError("invalid_request", `Unsupported refresh source: ${sourceType}`, 400);
      }

      const snapshot = await persistSignalSnapshot(database, pack.id, fetchResult, now);
      const riskRules = await listRiskRules(database, pack.id);
      const niches = await rebuildNichesForStrategyPack(database, pack, riskRules, now);
      sendJson(response, 200, {
        snapshot,
        errorMessage: fetchResult.errorMessage ?? null,
        nicheCount: niches.length,
        blockedNicheCount: niches.filter((n) => n.riskStatus.startsWith("blocked")).length,
      });
      return true;
    }

    if (method === "POST" && path === "/signals/import") {
      const body = asObject(await readRequestJson(request));
      const packId = requirePackId(body.strategyPackId);
      const pack = await requireStrategyPack(database, packId);
      const csvText = typeof body.csvText === "string" ? body.csvText : "";
      if (!csvText.trim()) {
        throw new SelectionRequestError("invalid_request", "Provide non-empty csvText to import.", 400);
      }
      const format = (typeof body.format === "string" ? body.format : "auto") as ThirdPartyImportFormat;
      const parsed = parseThirdPartyCsvImport(csvText, format);
      const now = deps.now();
      const snapshot = await persistSignalSnapshot(
        database,
        pack.id,
        {
          sourceType: parsed.sourceType,
          sourceLabel: typeof body.sourceLabel === "string" && body.sourceLabel.trim()
            ? body.sourceLabel.trim()
            : `导入数据 (${parsed.format})`,
          observedPeriod: typeof body.observedPeriod === "string" ? body.observedPeriod : now.toISOString().slice(0, 10),
          status: parsed.items.length > 0 ? "completed" : "partial",
          items: parsed.items,
        },
        now,
      );
      const riskRules = await listRiskRules(database, pack.id);
      const niches = await rebuildNichesForStrategyPack(database, pack, riskRules, now);
      sendJson(response, 201, {
        format: parsed.format,
        snapshot,
        nicheCount: niches.length,
        blockedNicheCount: niches.filter((n) => n.riskStatus.startsWith("blocked")).length,
      });
      return true;
    }

    // 3. Opportunity Niches & Visual Combo Trends
    if (method === "GET" && path === "/niches") {
      const packId = requirePackId(url.searchParams.get("strategyPackId"));
      const includeBlocked = url.searchParams.get("includeBlocked") !== "false";
      const limit = parseBoundedInteger(url.searchParams.get("limit"), 100, 300);
      const rows = await database.query<Record<string, unknown>>(
        `
          SELECT id, strategy_pack_id AS "strategyPackId", cluster_key AS "clusterKey",
            display_name AS "displayName", canonical_keywords AS "canonicalKeywords",
            intent_clusters_json AS "intentClusters", lifecycle_stage AS "lifecycleStage",
            weighted_search_volume AS "weightedSearchVolume",
            top_competitor_coverage_pct AS "topCompetitorCoveragePct",
            blue_ocean_gap_score AS "blueOceanGapScore", demand_index AS "demandIndex",
            momentum_index AS "momentumIndex", external_convergence_score AS "externalConvergenceScore",
            seasonality_stability_score AS "seasonalityStabilityScore",
            niche_opportunity_score AS "nicheOpportunityScore",
            data_completeness_ratio AS "dataCompletenessRatio",
            missing_fields_json AS "missingFields",
            risk_status AS "riskStatus", risk_reasons AS "riskReasons",
            source_signal_count AS "sourceSignalCount",
            delta_status AS "deltaStatus", prev_opportunity_score AS "prevOpportunityScore",
            last_dispatched_at AS "lastDispatchedAt", updated_at AS "updatedAt"
          FROM radar_opportunity_niches
          WHERE strategy_pack_id = $1
            ${includeBlocked ? "" : "AND risk_status NOT LIKE 'blocked%'"}
          ORDER BY niche_opportunity_score DESC, weighted_search_volume DESC NULLS LAST
          LIMIT $2
        `,
        [packId, limit],
      );
      sendJson(response, 200, { items: rows });
      return true;
    }

    if (method === "POST" && path === "/niches/dispatch") {
      const body = asObject(await readRequestJson(request));
      const packId = requirePackId(body.strategyPackId);
      const pack = await requireStrategyPack(database, packId);
      const rawNicheIds = Array.isArray(body.nicheIds)
        ? body.nicheIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0).map((id) => id.trim())
        : [];
      if (rawNicheIds.length === 0) {
        throw new SelectionRequestError("invalid_request", "请至少选择一个蓝海机会方向后再下发自动选品。", 400);
      }
      const nicheRows = await database.query<{
        id: string;
        displayName: string;
        canonicalKeywords: string[] | string;
        lifecycleStage: string;
        nicheOpportunityScore: number;
        blueOceanGapScore: number;
        riskStatus: string;
      }>(
        `
          SELECT id, display_name AS "displayName", canonical_keywords AS "canonicalKeywords",
            lifecycle_stage AS "lifecycleStage",
            niche_opportunity_score AS "nicheOpportunityScore",
            blue_ocean_gap_score AS "blueOceanGapScore",
            risk_status AS "riskStatus"
          FROM radar_opportunity_niches
          WHERE strategy_pack_id = $1 AND id = ANY($2::text[])
          ORDER BY niche_opportunity_score DESC
        `,
        [pack.id, rawNicheIds],
      );
      const allowBlocked = body.allowBlocked === true;
      const eligibleNiches = nicheRows.filter((n) => allowBlocked || !String(n.riskStatus ?? "").startsWith("blocked"));
      if (eligibleNiches.length === 0) {
        throw new SelectionRequestError(
          "invalid_request",
          "所选方向不存在或已被禁卖词/侵权规则拦截，请取消勾选受限方向后重试。",
          400,
        );
      }
      const keywordsPerNiche = typeof body.keywordsPerNiche === "number" && Number.isInteger(body.keywordsPerNiche)
        ? Math.max(1, Math.min(3, body.keywordsPerNiche))
        : 1;
      const seenSignatures = new Set<string>();
      const keywords: Array<{
        keyword: string;
        rankingType: "popular" | "fast_growing" | "manual";
        translation?: string;
        nicheId: string;
        nicheMeta: {
          nicheId: string;
          displayName: string;
          lifecycleStage: string;
          nicheOpportunityScore: number;
          blueOceanGapScore: number;
        };
      }> = [];
      for (const niche of eligibleNiches) {
        const rawList = Array.isArray(niche.canonicalKeywords)
          ? niche.canonicalKeywords
          : typeof niche.canonicalKeywords === "string"
            ? niche.canonicalKeywords.split(",")
            : [];
        const candidates = rawList.map((k) => String(k).trim()).filter(Boolean);
        const selected = pickRadarKeywordsForNiche(candidates, niche.displayName, keywordsPerNiche, seenSignatures);
        const rankingType = niche.lifecycleStage === "emerging" || niche.lifecycleStage === "growing"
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
          if (keywords.length >= 15) break;
        }
        if (keywords.length >= 15) break;
      }
      const dispatchSort = body.sort === "newest" ? "newest" : "recommend";
      const defaultMinReview = dispatchSort === "newest" ? 0 : 5;
      const defaultMaxPriceUsd = hasBootKeyword(keywords) ? 65 : 55;
      const run = await createAutoSelectionRun(
        database,
        {
          category: pack.categoryCode,
          keywords,
          sort: dispatchSort,
          maxCompetitors: typeof body.maxCompetitors === "number" ? body.maxCompetitors : undefined,
          perKeywordLimit: typeof body.perKeywordLimit === "number" ? body.perKeywordLimit : 30,
          minReviewCount: typeof body.minReviewCount === "number" ? body.minReviewCount : defaultMinReview,
          maxReviewCount: typeof body.maxReviewCount === "number" ? body.maxReviewCount : 200,
          minPriceUsd: typeof body.minPriceUsd === "number" ? body.minPriceUsd : 10,
          maxPriceUsd: typeof body.maxPriceUsd === "number" ? body.maxPriceUsd : defaultMaxPriceUsd,
          enableVlmReview: body.enableVlmReview !== false,
          enableSeasonGate: body.enableSeasonGate !== false,
          ...(typeof body.forwarderId === "string" && body.forwarderId.trim() ? { forwarderId: body.forwarderId.trim() } : {}),
          ...(body.scheduleConfig && typeof body.scheduleConfig === "object" ? { scheduleConfig: body.scheduleConfig } : {}),
        },
        deps.now(),
        deps.storeService,
      );
      const nowIso = deps.now().toISOString();
      await database.execute(
        `
          UPDATE radar_opportunity_niches
          SET last_dispatched_at = $2, updated_at = $2
          WHERE id = ANY($1::text[])
        `,
        [eligibleNiches.map((n) => n.id), nowIso],
      );
      sendJson(response, 201, {
        run,
        dispatchedNiches: eligibleNiches.map((n) => ({ id: n.id, displayName: n.displayName })),
        keywordCount: keywords.length,
      });
      return true;
    }

    if (method === "GET" && path === "/visual-combos") {
      const packId = requirePackId(url.searchParams.get("strategyPackId"));
      const limit = parseBoundedInteger(url.searchParams.get("limit"), 40, 120);
      const rows = await database.query<Record<string, unknown>>(
        `
          SELECT id, week_start AS "weekStart", combo_key AS "comboKey",
            combo_labels_json AS "comboLabels", combo_arity AS "comboArity",
            item_count AS "itemCount", prev_week_item_count AS "prevWeekItemCount",
            wow_slope_pct AS "wowSlopePct", avg_price_usd AS "avgPriceUsd",
            sample_image_urls AS "sampleImageUrls"
          FROM radar_visual_combo_trends
          WHERE strategy_pack_id = $1
          ORDER BY week_start DESC, wow_slope_pct DESC NULLS LAST, item_count DESC
          LIMIT $2
        `,
        [packId, limit],
      );
      sendJson(response, 200, { items: rows });
      return true;
    }

    // 4. Dual Engine Runs (Pull & Push)
    if (method === "POST" && path === "/runs/pull") {
      const body = asObject(await readRequestJson(request));
      const pack = await requireStrategyPack(database, requirePackId(body.strategyPackId));
      const result = await runMarketPullEngine(
        database,
        pack,
        {
          ...(typeof body.nicheId === "string" ? { nicheId: body.nicheId } : {}),
          limit: typeof body.limit === "number" ? body.limit : 10,
          ...(Array.isArray(body.competitors) ? { competitors: body.competitors as PullCompetitorSeed[] } : {}),
        },
        { collectionService: deps.collectionService, now: deps.now },
      );
      sendJson(response, 201, result);
      return true;
    }

    if (method === "POST" && path === "/runs/push") {
      const body = asObject(await readRequestJson(request));
      const pack = await requireStrategyPack(database, requirePackId(body.strategyPackId));
      const offers = Array.isArray(body.offers) ? (body.offers as PushSupplierSeed[]) : [];
      if (offers.length === 0) {
        throw new SelectionRequestError("invalid_request", "Provide at least one 1688 offer in offers[] for Push engine.", 400);
      }
      const result = await runSupplierPushEngine(
        database,
        pack,
        { offers },
        { collectionService: deps.collectionService, now: deps.now },
      );
      sendJson(response, 201, result);
      return true;
    }

    // 5. Candidates List, Detail, Promote, Watchlist, Reject
    if (method === "GET" && path === "/candidates") {
      const packId = requirePackId(url.searchParams.get("strategyPackId"));
      const verdict = url.searchParams.get("verdict");
      const engineOrigin = url.searchParams.get("engineOrigin");
      const reviewStatus = url.searchParams.get("reviewStatus");
      const limit = parseBoundedInteger(url.searchParams.get("limit"), 60, 200);

      const conditions = ["c.strategy_pack_id = $1"];
      const values: unknown[] = [packId];
      if (verdict) {
        values.push(verdict);
        conditions.push(`c.verdict = $${values.length}`);
      }
      if (engineOrigin) {
        values.push(engineOrigin);
        conditions.push(`c.engine_origin = $${values.length}`);
      }
      if (reviewStatus) {
        values.push(reviewStatus);
        conditions.push(`c.review_status = $${values.length}`);
      }
      values.push(limit);

      const rows = await database.query<Record<string, unknown>>(
        `
          SELECT c.id, c.strategy_pack_id AS "strategyPackId", c.niche_id AS "nicheId",
            n.display_name AS "nicheName",
            c.engine_origin AS "engineOrigin", c.title,
            c.primary_image_url AS "primaryImageUrl",
            c.visual_dna_json AS "visualDna", c.matched_combo_keys AS "matchedComboKeys",
            c.in_store_duplicate_status AS "inStoreDuplicateStatus",
            c.benchmark_platform AS "benchmarkPlatform", c.benchmark_product_url AS "benchmarkProductUrl",
            c.benchmark_price_usd AS "benchmarkPriceUsd", c.benchmark_rating AS "benchmarkRating",
            c.benchmark_review_count AS "benchmarkReviewCount",
            c.similar_competitor_count AS "similarCompetitorCount",
            c.gate_status AS "gateStatus", c.gate_reasons AS "gateReasons",
            c.data_completeness_ratio AS "dataCompletenessRatio",
            c.missing_fields_json AS "missingFields",
            c.verdict, c.opportunity_score AS "opportunityScore",
            c.opportunity_raw_ratio AS "opportunityRawRatio",
            c.score_breakdown_json AS "scoreBreakdown",
            c.profit_simulation_json AS "profitSimulation",
            c.review_status AS "reviewStatus", c.reject_reason_code AS "rejectReasonCode",
            c.promoted_selection_id AS "promotedSelectionId",
            c.created_at AS "createdAt", c.updated_at AS "updatedAt"
          FROM radar_candidates c
          LEFT JOIN radar_opportunity_niches n ON n.id = c.niche_id
          WHERE ${conditions.join(" AND ")}
          ORDER BY c.opportunity_score DESC, c.created_at DESC
          LIMIT $${values.length}
        `,
        values,
      );

      // Attach primary supplier & supplier count cleanly
      const enriched = [];
      for (const row of rows) {
        const suppliers = await database.query<Record<string, unknown>>(
          `
            SELECT id, offer_id AS "offerId", offer_url AS "offerUrl", supplier_name AS "supplierName",
              unit_cost_cny AS "unitCostCny", domestic_freight_cny AS "domesticFreightCny",
              moq, repeat_buyer_rate AS "repeatBuyerRate", ship_within_hours AS "shipWithinHours",
              available_sizes_json AS "availableSizes", us_size_coverage_ratio AS "usSizeCoverageRatio",
              weight_grams AS "weightGrams", supply_resilience_score AS "supplyResilienceScore",
              is_primary AS "isPrimary"
            FROM radar_candidate_suppliers
            WHERE candidate_id = $1
            ORDER BY is_primary DESC, supply_resilience_score DESC
          `,
          [row.id],
        );
        const voc = await database.queryOne<Record<string, unknown>>(
          `
            SELECT sampled_competitor_count AS "sampledCompetitorCount",
              sampled_review_count AS "sampledReviewCount",
              negative_review_count AS "negativeReviewCount",
              category_common_complaints AS "categoryCommonComplaints",
              competitor_unique_weaknesses AS "competitorUniqueWeaknesses",
              must_have_selling_points AS "mustHaveSellingPoints",
              return_drivers AS "returnDrivers",
              micro_innovation_tips AS "microInnovationTips",
              listing_copy_hints AS "listingCopyHints"
            FROM radar_candidate_voc
            WHERE candidate_id = $1
          `,
          [row.id],
        );
        enriched.push({ ...row, suppliers, voc: voc ?? null });
      }

      sendJson(response, 200, { items: enriched });
      return true;
    }

    const candDetailMatch = /^\/candidates\/([^/]+)$/.exec(path);
    if (method === "GET" && candDetailMatch) {
      const candidateId = decodeURIComponent(candDetailMatch[1]!);
      const row = await database.queryOne<Record<string, unknown>>(
        `SELECT * FROM radar_candidates WHERE id = $1`,
        [candidateId],
      );
      if (!row) throw new SelectionRequestError("not_found", "Radar candidate not found.", 404);
      const suppliers = await database.query<Record<string, unknown>>(
        `SELECT * FROM radar_candidate_suppliers WHERE candidate_id = $1 ORDER BY is_primary DESC, supply_resilience_score DESC`,
        [candidateId],
      );
      const voc = await database.queryOne<Record<string, unknown>>(
        `SELECT * FROM radar_candidate_voc WHERE candidate_id = $1`,
        [candidateId],
      );
      const snapshots = await database.query<Record<string, unknown>>(
        `SELECT * FROM radar_competitor_snapshots WHERE candidate_id = $1 ORDER BY observed_date ASC`,
        [candidateId],
      );
      sendJson(response, 200, { candidate: row, suppliers, voc: voc ?? null, timeline: snapshots });
      return true;
    }

    const candActionMatch = /^\/candidates\/([^/]+)\/(promote|watchlist|reject)$/.exec(path);
    if (method === "POST" && candActionMatch) {
      const candidateId = decodeURIComponent(candActionMatch[1]!);
      const action = candActionMatch[2]!;
      const body = asObject(await readRequestJson(request));
      const now = deps.now();

      const candidate = await database.queryOne<{
        id: string;
        strategyPackId: string;
        title: string;
        benchmarkProductUrl: string | null;
        benchmarkPriceUsd: number | null;
        reviewStatus: string;
        promotedSelectionId: string | null;
      }>(
        `
          SELECT id, strategy_pack_id AS "strategyPackId", title,
            benchmark_product_url AS "benchmarkProductUrl",
            benchmark_price_usd AS "benchmarkPriceUsd",
            review_status AS "reviewStatus",
            promoted_selection_id AS "promotedSelectionId"
          FROM radar_candidates
          WHERE id = $1
        `,
        [candidateId],
      );
      if (!candidate) throw new SelectionRequestError("not_found", "Radar candidate not found.", 404);

      if (action === "watchlist") {
        await database.execute(
          `UPDATE radar_candidates SET review_status = 'watchlist', updated_at = $2 WHERE id = $1`,
          [candidateId, now.toISOString()],
        );
        sendJson(response, 200, { candidateId, reviewStatus: "watchlist" });
        return true;
      }

      if (action === "reject") {
        const reasonCode = typeof body.rejectReasonCode === "string" && body.rejectReasonCode.trim()
          ? body.rejectReasonCode.trim()
          : "other";
        const rejectNote = typeof body.rejectNote === "string" ? body.rejectNote.trim() : null;
        await database.execute(
          `
            UPDATE radar_candidates
            SET review_status = 'rejected', reject_reason_code = $2, reject_note = $3, updated_at = $4
            WHERE id = $1
          `,
          [candidateId, reasonCode, rejectNote, now.toISOString()],
        );
        sendJson(response, 200, { candidateId, reviewStatus: "rejected", rejectReasonCode: reasonCode });
        return true;
      }

      // action === "promote" -> create formal product_selections record
      const pack = await requireStrategyPack(database, candidate.strategyPackId);
      const primarySupplier = await database.queryOne<{
        offerUrl: string;
        unitCostCny: number;
        domesticFreightCny: number | null;
        weightGrams: number | null;
      }>(
        `
          SELECT offer_url AS "offerUrl", unit_cost_cny AS "unitCostCny",
            domestic_freight_cny AS "domesticFreightCny", weight_grams AS "weightGrams"
          FROM radar_candidate_suppliers
          WHERE candidate_id = $1
          ORDER BY is_primary DESC, supply_resilience_score DESC
          LIMIT 1
        `,
        [candidateId],
      );
      const supplierUrl = typeof body.supplierProductUrl === "string" && body.supplierProductUrl.trim()
        ? body.supplierProductUrl.trim()
        : (primarySupplier?.offerUrl ?? "");
      const competitorUrl = typeof body.competitorProductUrl === "string" && body.competitorProductUrl.trim()
        ? body.competitorProductUrl.trim()
        : (candidate.benchmarkProductUrl ?? "");
      if (!supplierUrl || !competitorUrl) {
        throw new SelectionRequestError(
          "invalid_request",
          "入选正式选品需要同时具备 1688 货源链接与对标竞品链接，请补齐后再入选。",
          400,
        );
      }

      const productCode = typeof body.productCode === "string" && body.productCode.trim()
        ? body.productCode.trim()
        : `RADAR-${candidateId.slice(0, 8).toUpperCase()}`;
      const weightKg = typeof body.weightKg === "number" && body.weightKg > 0
        ? body.weightKg
        : (primarySupplier?.weightGrams ? Number((primarySupplier.weightGrams / 1000).toFixed(3)) : (pack.categoryCode === "women_shoes" ? 0.65 : 0.35));
      const supplierPriceCny = typeof body.supplierPriceCny === "number" && body.supplierPriceCny > 0
        ? body.supplierPriceCny
        : Number(primarySupplier?.unitCostCny ?? 35);
      const shippingCostCny = typeof body.shippingCostCny === "number" && body.shippingCostCny >= 0
        ? body.shippingCostCny
        : Number(primarySupplier?.domesticFreightCny ?? 0);
      const competitorPriceUsd = typeof body.competitorPriceUsd === "number" && body.competitorPriceUsd > 0
        ? body.competitorPriceUsd
        : Number(candidate.benchmarkPriceUsd ?? 29.99);

      const saved = await saveSelectedProduct(
        database,
        {
          category: pack.categoryCode,
          productCode,
          supplierProductUrl: supplierUrl,
          supplierPriceCny,
          shippingCostCny,
          weightKg,
          competitorProductUrl: competitorUrl,
          competitorPriceUsd,
          ...(typeof body.forwarderId === "string" ? { forwarderId: body.forwarderId } : {}),
        },
        `radar-promote:${candidateId}`,
        now,
      );

      await database.execute(
        `
          UPDATE radar_candidates
          SET review_status = 'promoted', promoted_selection_id = $2, updated_at = $3
          WHERE id = $1
        `,
        [candidateId, saved.item.selectionId, now.toISOString()],
      );

      let collectionTriggered = false;
      if (body.triggerCollection === true) {
        try {
          await startProductSelectionCollection(database, saved.item.selectionId, now, deps.collectionService);
          collectionTriggered = true;
        } catch {
          collectionTriggered = false;
        }
      }

      sendJson(response, 200, {
        candidateId,
        reviewStatus: "promoted",
        selectionId: saved.item.selectionId,
        productCode,
        collectionTriggered,
      });
      return true;
    }

    // 6. Watchlist Timeline Monitoring
    if (method === "GET" && path === "/watchlist/timeline") {
      const packId = requirePackId(url.searchParams.get("strategyPackId"));
      sendJson(response, 200, { items: await listWatchlistTimeline(database, packId) });
      return true;
    }

    if (method === "POST" && path === "/watchlist/enroll") {
      const body = asObject(await readRequestJson(request));
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const productUrl = typeof body.productUrl === "string" ? body.productUrl.trim() : "";
      if (!title || !productUrl) {
        throw new SelectionRequestError("invalid_request", "title 和 productUrl 为必填项。", 400);
      }
      const enrolled = await enrollCompetitorInWatchlist(
        database,
        {
          ...(typeof body.strategyPackId === "string" ? { strategyPackId: body.strategyPackId } : {}),
          ...(typeof body.category === "string" ? { category: body.category } : {}),
          title,
          productUrl,
          imageUrl: typeof body.imageUrl === "string" ? body.imageUrl : null,
          priceUsd: typeof body.priceUsd === "number" ? body.priceUsd : null,
          reviewCount: typeof body.reviewCount === "number" ? body.reviewCount : null,
          rating: typeof body.rating === "number" ? body.rating : null,
          opportunityScore: typeof body.opportunityScore === "number" ? body.opportunityScore : null,
        },
        deps.now(),
      );
      sendJson(response, 201, enrolled);
      return true;
    }

    if (method === "POST" && path === "/watchlist/inspect") {
      const body = asObject(await readRequestJson(request));
      const packId = requirePackId(body.strategyPackId);
      await requireStrategyPack(database, packId);
      const summary = await runWatchlistInspection(database, packId, deps.collectionService, deps.now());
      sendJson(response, 200, { strategyPackId: packId, ...summary });
      return true;
    }

    if (method === "POST" && path === "/watchlist/snapshots") {
      const body = asObject(await readRequestJson(request));
      const candidateId = typeof body.candidateId === "string" ? body.candidateId.trim() : "";
      if (!candidateId) throw new SelectionRequestError("invalid_request", "candidateId is required.", 400);
      const observedDate = typeof body.observedDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.observedDate)
        ? body.observedDate
        : deps.now().toISOString().slice(0, 10);
      const record = await recordCompetitorSnapshot(
        database,
        {
          candidateId,
          observedDate,
          priceUsd: typeof body.priceUsd === "number" ? body.priceUsd : null,
          rating: typeof body.rating === "number" ? body.rating : null,
          reviewCount: typeof body.reviewCount === "number" ? Math.trunc(body.reviewCount) : null,
          negativeReviewRatePct: typeof body.negativeReviewRatePct === "number" ? body.negativeReviewRatePct : null,
          newNegativeTopics: Array.isArray(body.newNegativeTopics) ? body.newNegativeTopics.map(String) : [],
        },
        deps.now(),
      );
      sendJson(response, 201, record);
      return true;
    }

    // 7. Risk Rules Management
    if (method === "GET" && path === "/risk-rules") {
      const packId = url.searchParams.get("strategyPackId") ?? undefined;
      sendJson(response, 200, { items: await listRiskRules(database, packId) });
      return true;
    }

    if (method === "POST" && path === "/risk-rules") {
      const body = asObject(await readRequestJson(request));
      const pattern = typeof body.pattern === "string" ? body.pattern.trim() : "";
      if (!pattern) throw new SelectionRequestError("invalid_request", "pattern is required.", 400);
      const rule = await createRiskRule(
        database,
        {
          strategyPackId: typeof body.strategyPackId === "string" ? body.strategyPackId : null,
          ruleType: (typeof body.ruleType === "string" ? body.ruleType : "trademark_term") as RiskRuleType,
          pattern,
          matchMode: body.matchMode === "exact" || body.matchMode === "regex" ? body.matchMode : "token",
          severity: body.severity === "warn" ? "warn" : "block",
          note: typeof body.note === "string" ? body.note : null,
        },
        deps.now(),
      );
      sendJson(response, 201, rule);
      return true;
    }

    const ruleDeleteMatch = /^\/risk-rules\/([^/]+)$/.exec(path);
    if (method === "DELETE" && ruleDeleteMatch) {
      const deleted = await deleteRiskRule(database, decodeURIComponent(ruleDeleteMatch[1]!));
      sendJson(response, deleted ? 200 : 404, { deleted });
      return true;
    }

    // 8. 1688 Supplier Watchlist Management
    if (method === "GET" && path === "/supplier-watchlist") {
      const packId = requirePackId(url.searchParams.get("strategyPackId"));
      const rows = await database.query<Record<string, unknown>>(
        `
          SELECT id, strategy_pack_id AS "strategyPackId", supplier_name AS "supplierName",
            supplier_url AS "supplierUrl", supplier_platform AS "supplierPlatform",
            reliability_tier AS "reliabilityTier", avg_ship_hours AS "avgShipHours",
            repeat_buyer_rate AS "repeatBuyerRate", enabled, last_scanned_at AS "lastScannedAt",
            created_at AS "createdAt"
          FROM radar_supplier_watchlist
          WHERE strategy_pack_id = $1
          ORDER BY created_at DESC
        `,
        [packId],
      );
      sendJson(response, 200, { items: rows });
      return true;
    }

    if (method === "POST" && path === "/supplier-watchlist") {
      const body = asObject(await readRequestJson(request));
      const packId = requirePackId(body.strategyPackId);
      await requireStrategyPack(database, packId);
      const supplierName = typeof body.supplierName === "string" ? body.supplierName.trim() : "";
      const supplierUrl = typeof body.supplierUrl === "string" ? body.supplierUrl.trim() : "";
      if (!supplierName || !supplierUrl) {
        throw new SelectionRequestError("invalid_request", "supplierName and supplierUrl are required.", 400);
      }
      const id = randomUUID();
      const nowIso = deps.now().toISOString();
      await database.execute(
        `
          INSERT INTO radar_supplier_watchlist (
            id, strategy_pack_id, supplier_name, supplier_url, supplier_platform,
            reliability_tier, avg_ship_hours, repeat_buyer_rate, enabled, created_at
          ) VALUES ($1, $2, $3, $4, '1688', $5, $6, $7, TRUE, $8)
        `,
        [
          id,
          packId,
          supplierName,
          supplierUrl,
          body.reliabilityTier === "gold" || body.reliabilityTier === "verified" ? body.reliabilityTier : "standard",
          typeof body.avgShipHours === "number" ? Math.trunc(body.avgShipHours) : null,
          typeof body.repeatBuyerRate === "number" ? body.repeatBuyerRate : null,
          nowIso,
        ],
      );
      sendJson(response, 201, { id, strategyPackId: packId, supplierName, supplierUrl, createdAt: nowIso });
      return true;
    }

    const supplierDeleteMatch = /^\/supplier-watchlist\/([^/]+)$/.exec(path);
    if (method === "DELETE" && supplierDeleteMatch) {
      const result = await database.execute(`DELETE FROM radar_supplier_watchlist WHERE id = $1`, [
        decodeURIComponent(supplierDeleteMatch[1]!),
      ]);
      sendJson(response, result.rowCount > 0 ? 200 : 404, { deleted: result.rowCount > 0 });
      return true;
    }

    // 9. Settlement Closed-Loop Calibration
    if (method === "GET" && path === "/calibration/proposals") {
      const packId = requirePackId(url.searchParams.get("strategyPackId"));
      const rows = await database.query<Record<string, unknown>>(
        `
          SELECT id, strategy_pack_id AS "strategyPackId", period_start AS "periodStart",
            period_end AS "periodEnd", sample_selection_count AS "sampleSelectionCount",
            performance_summary_json AS "performanceSummary",
            current_weights_json AS "currentWeights",
            proposed_weights_json AS "proposedWeights",
            status, created_at AS "createdAt", applied_at AS "appliedAt"
          FROM radar_calibration_proposals
          WHERE strategy_pack_id = $1
          ORDER BY created_at DESC
          LIMIT 20
        `,
        [packId],
      );
      sendJson(response, 200, { items: rows });
      return true;
    }

    if (method === "POST" && path === "/calibration/proposals") {
      const body = asObject(await readRequestJson(request));
      const pack = await requireStrategyPack(database, requirePackId(body.strategyPackId));
      const now = deps.now();
      const periodEnd = typeof body.periodEnd === "string" ? body.periodEnd : now.toISOString().slice(0, 10);
      const defaultStart = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
      const periodStart = typeof body.periodStart === "string" ? body.periodStart : defaultStart;

      const proposal = await generateSettlementCalibrationProposal(database, pack, deps.settlementService, {
        periodStart,
        periodEnd,
        ...(Array.isArray(body.overrideProfits) ? { overrideProfits: body.overrideProfits } : {}),
        ...(Array.isArray(body.overrideReturns) ? { overrideReturns: body.overrideReturns } : {}),
        now,
      });
      sendJson(response, 201, proposal);
      return true;
    }

    const applyPropMatch = /^\/calibration\/proposals\/([^/]+)\/apply$/.exec(path);
    if (method === "POST" && applyPropMatch) {
      const result = await applyCalibrationProposal(database, decodeURIComponent(applyPropMatch[1]!), deps.now());
      if (!result.applied) {
        throw new SelectionRequestError("conflict", "Proposal not found or already applied.", 409);
      }
      sendJson(response, 200, result);
      return true;
    }

    return false;
  } catch (error) {
    sendSelectionError(response, error);
    return true;
  }
}
