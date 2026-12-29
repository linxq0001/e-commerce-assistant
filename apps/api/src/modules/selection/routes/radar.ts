import { randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import type { WorkerCapability } from "@commerce/contracts";
import type { AppDatabase } from "../../../db/pool.js";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import { enqueueJob } from "../../../jobs/queue.js";
import { createAutoSelectionRun } from "../auto-selection-store.js";
import { SelectionRequestError } from "../errors.js";
import type {
  SelectionCollectionPort,
  SelectionStorePort,
  SettlementFeedbackPort,
} from "../ports.js";
import { saveSelectedProduct, startProductSelectionCollection } from "../product-selection.js";
import type { SignalSourceType } from "../radar/connector-types.js";
import { createExternalTrendConnector } from "../radar/connectors/external-trend-connectors.js";
import { createSheinMarketConnector } from "../radar/connectors/shein-market-connector.js";
import {
  parseThirdPartyCsvImport,
  type ThirdPartyImportFormat,
} from "../radar/connectors/third-party-import-connector.js";
import {
  runMarketPullEngine,
  runSupplierPushEngine,
  type PullCompetitorSeed,
  type PushSupplierSeed,
} from "../radar/engines/dual-engine-runner.js";
import {
  applyCalibrationProposal,
  generateSettlementCalibrationProposal,
} from "../radar/feedback/weight-calibrator.js";
import { listWatchlistTimeline, recordCompetitorSnapshot } from "../radar/monitors/watchlist-monitor.js";
import { persistSignalSnapshot, rebuildNichesForStrategyPack } from "../radar/niche-aggregator.js";
import {
  enrollCompetitorInWatchlist,
  hasBootKeyword,
  pickRadarKeywordsForNiche,
  runWatchlistInspection,
} from "../radar/radar-automation.js";
import { listStrategyPacks, readStrategyPack } from "../radar/radar-schema.js";
import { createRiskRule, deleteRiskRule, listRiskRules, type RiskRuleType } from "../radar/risk-rules.js";
import {
  buildCustomStrategyPack,
  normalizeDimensionWeights,
  type CategoryStrategyPack,
  type RadarAutomationConfig,
  type RadarPlatform,
} from "../radar/strategy-packs.js";
import { asObject, parseBoundedInteger, readJsonBody } from "./helpers.js";

export interface SelectionRadarRouteDeps {
  database: SchemaDatabase;
  appDb?: AppDatabase;
  collectionPort: SelectionCollectionPort;
  storePort?: SelectionStorePort;
  settlementFeedbackPort?: SettlementFeedbackPort;
  radarExecuteInline?: boolean;
  now: () => Date;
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
  return typeof value === "string" && value.trim() ? value.trim() : "shein-us-women-shoes";
}

async function requireStrategyPack(database: SchemaDatabase, packId: string): Promise<CategoryStrategyPack> {
  const pack = await readStrategyPack(database, packId);
  if (!pack) {
    throw new SelectionRequestError("not_found", `Unknown strategy pack: ${packId}`, 404);
  }
  return pack;
}

async function enrichRadarJobBody(
  deps: SelectionRadarRouteDeps,
  subPath: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (subPath !== "signals/refresh" || !deps.storePort?.listStores) {
    return body;
  }
  const hasExternalStoreId =
    typeof body.externalStoreId === "string" && body.externalStoreId.trim().length > 0;
  if (hasExternalStoreId) {
    return body;
  }
  const requestedStoreId = typeof body.storeId === "string" ? body.storeId.trim() : "";
  if (!requestedStoreId && body.mode !== "live_store") {
    return body;
  }
  try {
    const stores = await deps.storePort.listStores();
    const matched = requestedStoreId
      ? stores.find((s) => s.storeId === requestedStoreId)
      : stores.find((s) => s.connectionStatus === "connected") ?? stores[0];
    if (!matched) return body;
    const externalStoreId = matched.externalStoreId ?? matched.platformStoreId;
    return {
      ...body,
      ...(requestedStoreId ? {} : { storeId: matched.storeId }),
      ...(externalStoreId ? { externalStoreId } : {}),
    };
  } catch {
    return body;
  }
}

async function tryEnqueueRadarJob(
  c: Context,
  deps: SelectionRadarRouteDeps,
  subPath: string,
  body: Record<string, unknown>,
  requiredCapabilities: readonly WorkerCapability[],
) {
  if (deps.radarExecuteInline || !deps.appDb) {
    return null;
  }
  const url = new URL(c.req.url, "http://api.local");
  const enrichedBody = await enrichRadarJobBody(deps, subPath, body);
  const job = await enqueueJob(deps.appDb, {
    type: "selection.radar.command",
    capability: requiredCapabilities[0]!,
    payload: {
      method: "POST",
      path: `/v2/radar/${subPath}${url.search}`,
      body: enrichedBody,
      requiredCapabilities: [...requiredCapabilities],
    },
  });
  return c.json(
    {
      queued: true,
      jobId: job.id,
      status: job.status,
      requiredCapabilities: [...requiredCapabilities],
    },
    202,
  );
}

async function handleCandidateReviewAction(
  deps: SelectionRadarRouteDeps,
  candidateId: string,
  action: "promote" | "watchlist" | "reject",
  body: Record<string, unknown>,
) {
  const now = deps.now();
  const candidate = await deps.database.queryOne<{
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
  if (!candidate) {
    throw new SelectionRequestError("not_found", "Radar candidate not found.", 404);
  }

  if (action === "watchlist") {
    await deps.database.execute(
      `UPDATE radar_candidates SET review_status = 'watchlist', updated_at = $2 WHERE id = $1`,
      [candidateId, now.toISOString()],
    );
    return { candidateId, reviewStatus: "watchlist" };
  }

  if (action === "reject") {
    const reasonCode =
      typeof body.rejectReasonCode === "string" && body.rejectReasonCode.trim()
        ? body.rejectReasonCode.trim()
        : "other";
    const rejectNote = typeof body.rejectNote === "string" ? body.rejectNote.trim() : null;
    await deps.database.execute(
      `
        UPDATE radar_candidates
        SET review_status = 'rejected', reject_reason_code = $2, reject_note = $3, updated_at = $4
        WHERE id = $1
      `,
      [candidateId, reasonCode, rejectNote, now.toISOString()],
    );
    return { candidateId, reviewStatus: "rejected", rejectReasonCode: reasonCode };
  }

  const pack = await requireStrategyPack(deps.database, candidate.strategyPackId);
  const primarySupplier = await deps.database.queryOne<{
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
  const supplierUrl =
    typeof body.supplierProductUrl === "string" && body.supplierProductUrl.trim()
      ? body.supplierProductUrl.trim()
      : (primarySupplier?.offerUrl ?? "");
  const competitorUrl =
    typeof body.competitorProductUrl === "string" && body.competitorProductUrl.trim()
      ? body.competitorProductUrl.trim()
      : (candidate.benchmarkProductUrl ?? "");
  if (!supplierUrl || !competitorUrl) {
    throw new SelectionRequestError(
      "invalid_request",
      "入选正式选品需要同时具备 1688 货源链接与对标竞品链接，请补齐后再入选。",
      400,
    );
  }

  const productCode =
    typeof body.productCode === "string" && body.productCode.trim()
      ? body.productCode.trim()
      : `RADAR-${candidateId.slice(0, 8).toUpperCase()}`;
  const weightKg =
    typeof body.weightKg === "number" && body.weightKg > 0
      ? body.weightKg
      : primarySupplier?.weightGrams
        ? Number((primarySupplier.weightGrams / 1000).toFixed(3))
        : pack.defaultWeightKg ?? (pack.categoryCode === "women_shoes"
          ? 0.65
          : 0.35);
  const supplierPriceCny =
    typeof body.supplierPriceCny === "number" && body.supplierPriceCny > 0
      ? body.supplierPriceCny
      : Number(primarySupplier?.unitCostCny ?? 35);
  const shippingCostCny =
    typeof body.shippingCostCny === "number" && body.shippingCostCny >= 0
      ? body.shippingCostCny
      : Number(primarySupplier?.domesticFreightCny ?? 0);
  const competitorPriceUsd =
    typeof body.competitorPriceUsd === "number" && body.competitorPriceUsd > 0
      ? body.competitorPriceUsd
      : Number(candidate.benchmarkPriceUsd ?? 29.99);

  const saved = await saveSelectedProduct(
    deps.database,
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

  await deps.database.execute(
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
      await startProductSelectionCollection(
        deps.database,
        saved.item.selectionId,
        now,
        deps.collectionPort,
      );
      collectionTriggered = true;
    } catch {
      collectionTriggered = false;
    }
  }

  return {
    candidateId,
    reviewStatus: "promoted",
    selectionId: saved.item.selectionId,
    productCode,
    collectionTriggered,
  };
}

export function createRadarRoutes(deps: SelectionRadarRouteDeps) {
  return new Hono()
    // 1. Strategy packs
    .get("/strategy-packs", async (c) => {
      return c.json({ items: await listStrategyPacks(deps.database) }, 200);
    })
    .post("/strategy-packs", async (c) => {
      const body = asObject(await readJsonBody(c));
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
      const rawId =
        typeof body.id === "string" && body.id.trim()
          ? body.id.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-")
          : `${platform}-${market.toLowerCase()}-${categoryCode.replace(/_/g, "-")}`;
      const existing = await readStrategyPack(deps.database, rawId);
      if (existing) {
        throw new SelectionRequestError("conflict", `品类策略包 ${rawId} 已存在，请更换品类编码。`, 409);
      }
      const categoryScope =
        body.categoryScope && typeof body.categoryScope === "object" && !Array.isArray(body.categoryScope)
          ? normalizeCategoryScopeUpdate(undefined, body.categoryScope as Record<string, unknown>)
          : undefined;
      const automation =
        body.automation && typeof body.automation === "object" && !Array.isArray(body.automation)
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
      await deps.database.execute(
        `
          INSERT INTO radar_strategy_packs (id, platform, market, category_code, config_json, version, updated_at)
          VALUES ($1, $2, $3, $4, $5::jsonb, 1, $6)
        `,
        [pack.id, pack.platform, pack.market, pack.categoryCode, JSON.stringify(pack), nowIso],
      );
      return c.json({ id: pack.id, version: 1, updatedAt: nowIso, config: pack }, 201);
    })
    .put("/strategy-packs/:packId", async (c) => {
      const packId = decodeURIComponent(c.req.param("packId"));
      const current = await requireStrategyPack(deps.database, packId);
      const body = asObject(await readJsonBody(c));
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
      await deps.database.execute(
        `
          UPDATE radar_strategy_packs
          SET config_json = $2::jsonb, version = version + 1, updated_at = $3
          WHERE id = $1
        `,
        [packId, JSON.stringify(updated), updatedAt],
      );
      return c.json({ id: packId, config: updated, updatedAt }, 200);
    })

    // 2. Signals: snapshots, refresh, CSV import
    .get("/signals/snapshots", async (c) => {
      const packId = requirePackId(c.req.query("strategyPackId"));
      const rows = await deps.database.query<Record<string, unknown>>(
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
      return c.json({ items: rows }, 200);
    })
    .post("/signals/refresh", async (c) => {
      const body = asObject(await readJsonBody(c));
      const queued = await tryEnqueueRadarJob(c, deps, "signals/refresh", body, ["ziniao"]);
      if (queued) return queued;

      const packId = requirePackId(body.strategyPackId);
      const pack = await requireStrategyPack(deps.database, packId);
      const sourceType = (typeof body.sourceType === "string" ? body.sourceType : "shein_market_analysis") as SignalSourceType;
      const now = deps.now();

      let fetchResult;
      if (sourceType === "shein_market_analysis") {
        const connector = createSheinMarketConnector({
          ...(deps.storePort ? { storeService: deps.storePort } : {}),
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

      const snapshot = await persistSignalSnapshot(deps.database, pack.id, fetchResult, now);
      const riskRules = await listRiskRules(deps.database, pack.id);
      const niches = await rebuildNichesForStrategyPack(deps.database, pack, riskRules, now);
      return c.json(
        {
          snapshot,
          errorMessage: fetchResult.errorMessage ?? null,
          nicheCount: niches.length,
          blockedNicheCount: niches.filter((n) => n.riskStatus.startsWith("blocked")).length,
        },
        200,
      );
    })
    .post("/signals/import", async (c) => {
      const body = asObject(await readJsonBody(c));
      const packId = requirePackId(body.strategyPackId);
      const pack = await requireStrategyPack(deps.database, packId);
      const csvText = typeof body.csvText === "string" ? body.csvText : "";
      if (!csvText.trim()) {
        throw new SelectionRequestError("invalid_request", "Provide non-empty csvText to import.", 400);
      }
      const format = (typeof body.format === "string" ? body.format : "auto") as ThirdPartyImportFormat;
      const parsed = parseThirdPartyCsvImport(csvText, format);
      const now = deps.now();
      const snapshot = await persistSignalSnapshot(
        deps.database,
        pack.id,
        {
          sourceType: parsed.sourceType,
          sourceLabel:
            typeof body.sourceLabel === "string" && body.sourceLabel.trim()
              ? body.sourceLabel.trim()
              : `导入数据 (${parsed.format})`,
          observedPeriod: typeof body.observedPeriod === "string" ? body.observedPeriod : now.toISOString().slice(0, 10),
          status: parsed.items.length > 0 ? "completed" : "partial",
          items: parsed.items,
        },
        now,
      );
      const riskRules = await listRiskRules(deps.database, pack.id);
      const niches = await rebuildNichesForStrategyPack(deps.database, pack, riskRules, now);
      return c.json(
        {
          format: parsed.format,
          snapshot,
          nicheCount: niches.length,
          blockedNicheCount: niches.filter((n) => n.riskStatus.startsWith("blocked")).length,
        },
        201,
      );
    })

    // 3. Opportunity Niches & Visual Combo Trends
    .get("/niches", async (c) => {
      const packId = requirePackId(c.req.query("strategyPackId"));
      const includeBlocked = c.req.query("includeBlocked") !== "false";
      const limit = parseBoundedInteger(c.req.query("limit"), 100, 300);
      const rows = await deps.database.query<Record<string, unknown>>(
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
      return c.json({ items: rows }, 200);
    })
    .post("/niches/dispatch", async (c) => {
      const body = asObject(await readJsonBody(c));
      const queued = await tryEnqueueRadarJob(c, deps, "niches/dispatch", body, ["1688", "shein"]);
      if (queued) return queued;

      const packId = requirePackId(body.strategyPackId);
      const pack = await requireStrategyPack(deps.database, packId);
      const rawNicheIds = Array.isArray(body.nicheIds)
        ? body.nicheIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0).map((id) => id.trim())
        : [];
      if (rawNicheIds.length === 0) {
        throw new SelectionRequestError("invalid_request", "请至少选择一个蓝海机会方向后再下发自动选品。", 400);
      }
      const nicheRows = await deps.database.query<{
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
      const keywordsPerNiche =
        typeof body.keywordsPerNiche === "number" && Number.isInteger(body.keywordsPerNiche)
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
        const rankingType =
          niche.lifecycleStage === "emerging" || niche.lifecycleStage === "growing" ? "fast_growing" : "popular";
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
        deps.database,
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
        deps.storePort,
      );
      const nowIso = deps.now().toISOString();
      await deps.database.execute(
        `
          UPDATE radar_opportunity_niches
          SET last_dispatched_at = $2, updated_at = $2
          WHERE id = ANY($1::text[])
        `,
        [eligibleNiches.map((n) => n.id), nowIso],
      );
      return c.json(
        {
          run,
          dispatchedNiches: eligibleNiches.map((n) => ({ id: n.id, displayName: n.displayName })),
          keywordCount: keywords.length,
        },
        201,
      );
    })
    .get("/visual-combos", async (c) => {
      const packId = requirePackId(c.req.query("strategyPackId"));
      const limit = parseBoundedInteger(c.req.query("limit"), 40, 120);
      const rows = await deps.database.query<Record<string, unknown>>(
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
      return c.json({ items: rows }, 200);
    })

    // 4. Dual Engine Runs (Pull & Push)
    .post("/runs/pull", async (c) => {
      const body = asObject(await readJsonBody(c));
      const queued = await tryEnqueueRadarJob(c, deps, "runs/pull", body, ["1688", "shein"]);
      if (queued) return queued;

      const pack = await requireStrategyPack(deps.database, requirePackId(body.strategyPackId));
      const result = await runMarketPullEngine(
        deps.database,
        pack,
        {
          ...(typeof body.nicheId === "string" ? { nicheId: body.nicheId } : {}),
          limit: typeof body.limit === "number" ? body.limit : 10,
          ...(Array.isArray(body.competitors) ? { competitors: body.competitors as PullCompetitorSeed[] } : {}),
        },
        { collectionService: deps.collectionPort, now: deps.now },
      );
      return c.json(result, 201);
    })
    .post("/runs/push", async (c) => {
      const body = asObject(await readJsonBody(c));
      const queued = await tryEnqueueRadarJob(c, deps, "runs/push", body, ["shein"]);
      if (queued) return queued;

      const pack = await requireStrategyPack(deps.database, requirePackId(body.strategyPackId));
      const offers = Array.isArray(body.offers) ? (body.offers as PushSupplierSeed[]) : [];
      if (offers.length === 0) {
        throw new SelectionRequestError("invalid_request", "Provide at least one 1688 offer in offers[] for Push engine.", 400);
      }
      const result = await runSupplierPushEngine(
        deps.database,
        pack,
        { offers },
        { collectionService: deps.collectionPort, now: deps.now },
      );
      return c.json(result, 201);
    })

    // 5. Candidates List, Detail, Promote, Watchlist, Reject
    .get("/candidates", async (c) => {
      const packId = requirePackId(c.req.query("strategyPackId"));
      const verdict = c.req.query("verdict");
      const engineOrigin = c.req.query("engineOrigin");
      const reviewStatus = c.req.query("reviewStatus");
      const limit = parseBoundedInteger(c.req.query("limit"), 60, 200);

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

      const rows = await deps.database.query<Record<string, unknown>>(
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

      const enriched = await Promise.all(
        rows.map(async (row) => {
          const [suppliers, voc] = await Promise.all([
            deps.database.query<Record<string, unknown>>(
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
            ),
            deps.database.queryOne<Record<string, unknown>>(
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
            ),
          ]);
          return { ...row, suppliers, voc: voc ?? null };
        }),
      );

      return c.json({ items: enriched }, 200);
    })
    .get("/candidates/:candidateId", async (c) => {
      const candidateId = decodeURIComponent(c.req.param("candidateId"));
      const row = await deps.database.queryOne<Record<string, unknown>>(
        `SELECT * FROM radar_candidates WHERE id = $1`,
        [candidateId],
      );
      if (!row) {
        throw new SelectionRequestError("not_found", "Radar candidate not found.", 404);
      }
      const [suppliers, voc, snapshots] = await Promise.all([
        deps.database.query<Record<string, unknown>>(
          `SELECT * FROM radar_candidate_suppliers WHERE candidate_id = $1 ORDER BY is_primary DESC, supply_resilience_score DESC`,
          [candidateId],
        ),
        deps.database.queryOne<Record<string, unknown>>(
          `SELECT * FROM radar_candidate_voc WHERE candidate_id = $1`,
          [candidateId],
        ),
        deps.database.query<Record<string, unknown>>(
          `SELECT * FROM radar_competitor_snapshots WHERE candidate_id = $1 ORDER BY observed_date ASC`,
          [candidateId],
        ),
      ]);
      return c.json({ candidate: row, suppliers, voc: voc ?? null, timeline: snapshots }, 200);
    })
    .post("/candidates/:candidateId/promote", async (c) => {
      const candidateId = decodeURIComponent(c.req.param("candidateId"));
      const body = asObject(await readJsonBody(c));
      return c.json(await handleCandidateReviewAction(deps, candidateId, "promote", body), 200);
    })
    .post("/candidates/:candidateId/watchlist", async (c) => {
      const candidateId = decodeURIComponent(c.req.param("candidateId"));
      const body = asObject(await readJsonBody(c));
      return c.json(await handleCandidateReviewAction(deps, candidateId, "watchlist", body), 200);
    })
    .post("/candidates/:candidateId/reject", async (c) => {
      const candidateId = decodeURIComponent(c.req.param("candidateId"));
      const body = asObject(await readJsonBody(c));
      return c.json(await handleCandidateReviewAction(deps, candidateId, "reject", body), 200);
    })

    // 6. Watchlist Timeline Monitoring
    .get("/watchlist/timeline", async (c) => {
      const packId = requirePackId(c.req.query("strategyPackId"));
      return c.json({ items: await listWatchlistTimeline(deps.database, packId) }, 200);
    })
    .post("/watchlist/enroll", async (c) => {
      const body = asObject(await readJsonBody(c));
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const productUrl = typeof body.productUrl === "string" ? body.productUrl.trim() : "";
      if (!title || !productUrl) {
        throw new SelectionRequestError("invalid_request", "title 和 productUrl 为必填项。", 400);
      }
      const enrolled = await enrollCompetitorInWatchlist(
        deps.database,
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
      return c.json(enrolled, 201);
    })
    .post("/watchlist/inspect", async (c) => {
      const body = asObject(await readJsonBody(c));
      const queued = await tryEnqueueRadarJob(c, deps, "watchlist/inspect", body, ["ziniao"]);
      if (queued) return queued;

      const packId = requirePackId(body.strategyPackId);
      await requireStrategyPack(deps.database, packId);
      const summary = await runWatchlistInspection(deps.database, packId, deps.collectionPort, deps.now());
      return c.json({ strategyPackId: packId, ...summary }, 200);
    })
    .post("/watchlist/snapshots", async (c) => {
      const body = asObject(await readJsonBody(c));
      const candidateId = typeof body.candidateId === "string" ? body.candidateId.trim() : "";
      if (!candidateId) {
        throw new SelectionRequestError("invalid_request", "candidateId is required.", 400);
      }
      const observedDate =
        typeof body.observedDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.observedDate)
          ? body.observedDate
          : deps.now().toISOString().slice(0, 10);
      const record = await recordCompetitorSnapshot(
        deps.database,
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
      return c.json(record, 201);
    })

    // 7. Risk Rules Management
    .get("/risk-rules", async (c) => {
      const packId = c.req.query("strategyPackId") ?? undefined;
      return c.json({ items: await listRiskRules(deps.database, packId) }, 200);
    })
    .post("/risk-rules", async (c) => {
      const body = asObject(await readJsonBody(c));
      const pattern = typeof body.pattern === "string" ? body.pattern.trim() : "";
      if (!pattern) {
        throw new SelectionRequestError("invalid_request", "pattern is required.", 400);
      }
      const rule = await createRiskRule(
        deps.database,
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
      return c.json(rule, 201);
    })
    .delete("/risk-rules/:ruleId", async (c) => {
      const deleted = await deleteRiskRule(deps.database, decodeURIComponent(c.req.param("ruleId")));
      return c.json({ deleted }, deleted ? 200 : 404);
    })

    // 8. 1688 Supplier Watchlist Management
    .get("/supplier-watchlist", async (c) => {
      const packId = requirePackId(c.req.query("strategyPackId"));
      const rows = await deps.database.query<Record<string, unknown>>(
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
      return c.json({ items: rows }, 200);
    })
    .post("/supplier-watchlist", async (c) => {
      const body = asObject(await readJsonBody(c));
      const packId = requirePackId(body.strategyPackId);
      await requireStrategyPack(deps.database, packId);
      const supplierName = typeof body.supplierName === "string" ? body.supplierName.trim() : "";
      const supplierUrl = typeof body.supplierUrl === "string" ? body.supplierUrl.trim() : "";
      if (!supplierName || !supplierUrl) {
        throw new SelectionRequestError("invalid_request", "supplierName and supplierUrl are required.", 400);
      }
      const id = randomUUID();
      const nowIso = deps.now().toISOString();
      await deps.database.execute(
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
      return c.json({ id, strategyPackId: packId, supplierName, supplierUrl, createdAt: nowIso }, 201);
    })
    .delete("/supplier-watchlist/:supplierId", async (c) => {
      const result = await deps.database.execute(
        `DELETE FROM radar_supplier_watchlist WHERE id = $1`,
        [decodeURIComponent(c.req.param("supplierId"))],
      );
      return c.json({ deleted: result.rowCount > 0 }, result.rowCount > 0 ? 200 : 404);
    })

    // 9. Settlement Closed-Loop Calibration
    .get("/calibration/proposals", async (c) => {
      const packId = requirePackId(c.req.query("strategyPackId"));
      const rows = await deps.database.query<Record<string, unknown>>(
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
      return c.json({ items: rows }, 200);
    })
    .post("/calibration/proposals", async (c) => {
      const body = asObject(await readJsonBody(c));
      const pack = await requireStrategyPack(deps.database, requirePackId(body.strategyPackId));
      const now = deps.now();
      const periodEnd = typeof body.periodEnd === "string" ? body.periodEnd : now.toISOString().slice(0, 10);
      const defaultStart = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
      const periodStart = typeof body.periodStart === "string" ? body.periodStart : defaultStart;

      const proposal = await generateSettlementCalibrationProposal(
        deps.database,
        pack,
        deps.settlementFeedbackPort,
        {
          periodStart,
          periodEnd,
          ...(Array.isArray(body.overrideProfits) ? { overrideProfits: body.overrideProfits } : {}),
          ...(Array.isArray(body.overrideReturns) ? { overrideReturns: body.overrideReturns } : {}),
          now,
        },
      );
      return c.json(proposal, 201);
    })
    .post("/calibration/proposals/:proposalId/apply", async (c) => {
      const result = await applyCalibrationProposal(
        deps.database,
        decodeURIComponent(c.req.param("proposalId")),
        deps.now(),
      );
      if (!result.applied) {
        throw new SelectionRequestError("conflict", "Proposal not found or already applied.", 409);
      }
      return c.json(result, 200);
    });
}
