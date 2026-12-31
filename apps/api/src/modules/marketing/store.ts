import { randomUUID } from "node:crypto";
import type {
  MarketingActionMode,
  MarketingCampaignStatus,
  MarketingDiscountCampaignView,
  MarketingMatchSource,
  MarketingPlatformCampaignView,
  MarketingProposalItemView,
  MarketingProposalStatus,
  MarketingProposalSummary,
  MarketingProposalView,
  MarketingRiskFlag,
  MarketingStockMode,
  MarketingStoreSkcView,
  PlatformCampaignRecommendation,
  PlatformCampaignStatus,
} from "@commerce/contracts";
import type { SchemaDatabase, SchemaQueryable } from "../../db/schema-db.js";
import { remainingDaysUntil, type GeneratedProposal } from "./proposal-engine.js";
import { APPEND_MIN_REMAINING_DAYS } from "./pricing-engine.js";

export async function migrateMarketing(database: SchemaDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS store_skc_snapshots (
      store_id TEXT NOT NULL,
      skc TEXT NOT NULL,
      spu TEXT NOT NULL,
      product_code TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '',
      image_url TEXT NOT NULL DEFAULT '',
      shelf_status TEXT NOT NULL DEFAULT 'online',
      first_shelf_time TEXT,
      main_price_usd DOUBLE PRECISION,
      pp_price_usd DOUBLE PRECISION,
      main_inventory INTEGER NOT NULL DEFAULT 0,
      pp_inventory INTEGER NOT NULL DEFAULT 0,
      total_inventory INTEGER NOT NULL DEFAULT 0,
      regular_size_prices_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      matched_selection_id TEXT,
      matched_plan_id TEXT,
      matched_plan_name TEXT,
      matched_plan_quote_usd DOUBLE PRECISION,
      matched_discount_rate DOUBLE PRECISION,
      target_drop_pct INTEGER,
      match_source TEXT NOT NULL DEFAULT 'unmatched',
      total_cost_cny DOUBLE PRECISION,
      quote_drift_note TEXT,
      raw_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      captured_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (store_id, skc)
    );
    CREATE INDEX IF NOT EXISTS store_skc_snapshots_store_spu_idx
      ON store_skc_snapshots(store_id, spu);
    CREATE INDEX IF NOT EXISTS store_skc_snapshots_store_code_idx
      ON store_skc_snapshots(store_id, product_code);

    CREATE TABLE IF NOT EXISTS discount_campaigns (
      store_id TEXT NOT NULL,
      activity_id TEXT NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      tool_id TEXT NOT NULL DEFAULT '30',
      drop_pct DOUBLE PRECISION,
      stock_mode TEXT NOT NULL DEFAULT 'unknown',
      purchase_limit_mode TEXT NOT NULL DEFAULT 'unknown',
      start_at TIMESTAMPTZ,
      end_at TIMESTAMPTZ,
      skc_count INTEGER NOT NULL DEFAULT 0,
      skc_names_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      skc_details_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      detail_url TEXT,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (store_id, activity_id)
    );
    CREATE INDEX IF NOT EXISTS discount_campaigns_store_status_idx
      ON discount_campaigns(store_id, status, end_at);

    CREATE TABLE IF NOT EXISTS platform_campaigns (
      store_id TEXT NOT NULL,
      campaign_id TEXT NOT NULL,
      name TEXT NOT NULL,
      campaign_type TEXT NOT NULL DEFAULT 'unknown',
      status TEXT NOT NULL,
      hosted_count INTEGER,
      eligible_count INTEGER,
      merchant_funded_pct DOUBLE PRECISION,
      stacks_with_limited_discount BOOLEAN NOT NULL DEFAULT FALSE,
      non_cancellable BOOLEAN NOT NULL DEFAULT FALSE,
      start_at TIMESTAMPTZ,
      end_at TIMESTAMPTZ,
      recommendation TEXT NOT NULL DEFAULT 'eligible',
      risk_flags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      risk_reason TEXT,
      raw_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (store_id, campaign_id)
    );

    CREATE TABLE IF NOT EXISTS discount_proposals (
      proposal_id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL,
      action_mode TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_approval',
      activity_name TEXT NOT NULL,
      target_activity_id TEXT,
      source_activity_id TEXT,
      target_drop_pct INTEGER NOT NULL,
      stock_mode TEXT NOT NULL DEFAULT 'unlimited',
      purchase_limit_mode TEXT NOT NULL DEFAULT 'unlimited',
      duration_days INTEGER NOT NULL DEFAULT 29,
      planned_start_at TIMESTAMPTZ,
      planned_end_at TIMESTAMPTZ,
      dry_run BOOLEAN NOT NULL DEFAULT FALSE,
      execution_job_id TEXT,
      result_activity_id TEXT,
      risk_flags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      receipt_json JSONB,
      error_code TEXT,
      error_detail TEXT,
      approved_at TIMESTAMPTZ,
      approved_by TEXT,
      rejected_at TIMESTAMPTZ,
      rejected_reason TEXT,
      executed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS discount_proposals_store_status_idx
      ON discount_proposals(store_id, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS discount_proposal_items (
      proposal_id TEXT NOT NULL REFERENCES discount_proposals(proposal_id) ON DELETE CASCADE,
      skc TEXT NOT NULL,
      spu TEXT NOT NULL,
      product_code TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      included BOOLEAN NOT NULL DEFAULT TRUE,
      main_price_usd DOUBLE PRECISION,
      pp_price_usd DOUBLE PRECISION,
      main_inventory INTEGER NOT NULL DEFAULT 0,
      pp_inventory INTEGER NOT NULL DEFAULT 0,
      total_inventory INTEGER NOT NULL DEFAULT 0,
      current_activity_id TEXT,
      current_drop_pct DOUBLE PRECISION,
      matched_plan_id TEXT,
      matched_plan_name TEXT,
      matched_plan_quote_usd DOUBLE PRECISION,
      matched_discount_rate DOUBLE PRECISION,
      plan_target_drop_pct INTEGER,
      match_source TEXT NOT NULL DEFAULT 'unmatched',
      total_cost_cny DOUBLE PRECISION,
      target_drop_pct INTEGER NOT NULL,
      estimated_activity_usd DOUBLE PRECISION,
      estimated_pp_activity_usd DOUBLE PRECISION,
      estimated_settlement_cny DOUBLE PRECISION,
      estimated_profit_cny DOUBLE PRECISION,
      estimated_cost_margin_pct DOUBLE PRECISION,
      risk_flags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      risk_notes TEXT,
      verified BOOLEAN,
      verified_activity_usd DOUBLE PRECISION,
      PRIMARY KEY (proposal_id, skc)
    );
  `);
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const str = String(value);
  const ms = Date.parse(str);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function asNumberArray(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((item): item is number => typeof item === "number" && Number.isFinite(item))
    : [];
}

export interface UpsertSkcSnapshotInput {
  storeId: string;
  skc: string;
  spu: string;
  productCode: string;
  title: string;
  color: string;
  imageUrl: string;
  shelfStatus: "online" | "offline";
  firstShelfTime: string | null;
  mainPriceUsd: number | null;
  ppPriceUsd: number | null;
  mainInventory: number;
  ppInventory: number;
  totalInventory: number;
  regularSizePricesUsd: number[];
  matchedSelectionId: string | null;
  matchedPlanId: string | null;
  matchedPlanName: string | null;
  matchedPlanQuoteUsd: number | null;
  matchedDiscountRate: number | null;
  targetDropPct: number | null;
  matchSource: MarketingMatchSource;
  totalCostCny: number | null;
  quoteDriftNote: string | null;
  capturedAt: Date;
}

async function insertOrUpsertStoreSkcSnapshot(
  database: SchemaQueryable,
  item: UpsertSkcSnapshotInput,
  upsert: boolean,
): Promise<void> {
  const conflictClause = upsert
    ? `
        ON CONFLICT (store_id, skc) DO UPDATE SET
          spu = excluded.spu,
          product_code = excluded.product_code,
          title = excluded.title,
          color = excluded.color,
          image_url = excluded.image_url,
          shelf_status = excluded.shelf_status,
          first_shelf_time = excluded.first_shelf_time,
          main_price_usd = excluded.main_price_usd,
          pp_price_usd = excluded.pp_price_usd,
          main_inventory = excluded.main_inventory,
          pp_inventory = excluded.pp_inventory,
          total_inventory = excluded.total_inventory,
          regular_size_prices_json = excluded.regular_size_prices_json,
          matched_selection_id = excluded.matched_selection_id,
          matched_plan_id = excluded.matched_plan_id,
          matched_plan_name = excluded.matched_plan_name,
          matched_plan_quote_usd = excluded.matched_plan_quote_usd,
          matched_discount_rate = excluded.matched_discount_rate,
          target_drop_pct = excluded.target_drop_pct,
          match_source = excluded.match_source,
          total_cost_cny = excluded.total_cost_cny,
          quote_drift_note = excluded.quote_drift_note,
          captured_at = excluded.captured_at
      `
    : "";
  await database.execute(
    `
      INSERT INTO store_skc_snapshots (
        store_id, skc, spu, product_code, title, color, image_url, shelf_status,
        first_shelf_time, main_price_usd, pp_price_usd, main_inventory, pp_inventory,
        total_inventory, regular_size_prices_json, matched_selection_id, matched_plan_id,
        matched_plan_name, matched_plan_quote_usd, matched_discount_rate, target_drop_pct,
        match_source, total_cost_cny, quote_drift_note, captured_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8,
        $9, $10, $11, $12, $13,
        $14, $15::jsonb, $16, $17,
        $18, $19, $20, $21,
        $22, $23, $24, $25
      )
      ${conflictClause}
    `,
    [
      item.storeId,
      item.skc,
      item.spu,
      item.productCode,
      item.title,
      item.color,
      item.imageUrl,
      item.shelfStatus,
      item.firstShelfTime,
      item.mainPriceUsd,
      item.ppPriceUsd,
      item.mainInventory,
      item.ppInventory,
      item.totalInventory,
      JSON.stringify(item.regularSizePricesUsd),
      item.matchedSelectionId,
      item.matchedPlanId,
      item.matchedPlanName,
      item.matchedPlanQuoteUsd,
      item.matchedDiscountRate,
      item.targetDropPct,
      item.matchSource,
      item.totalCostCny,
      item.quoteDriftNote,
      item.capturedAt.toISOString(),
    ],
  );
}

export async function replaceStoreSkcSnapshots(
  database: SchemaQueryable,
  storeId: string,
  items: readonly UpsertSkcSnapshotInput[],
): Promise<void> {
  await database.execute(`DELETE FROM store_skc_snapshots WHERE store_id = $1`, [storeId]);
  for (const item of items) {
    await insertOrUpsertStoreSkcSnapshot(database, item, false);
  }
}

export async function upsertStoreSkcSnapshots(
  database: SchemaQueryable,
  items: readonly UpsertSkcSnapshotInput[],
): Promise<void> {
  for (const item of items) {
    await insertOrUpsertStoreSkcSnapshot(database, item, true);
  }
}

export async function reconcileMissingDiscountCampaigns(
  database: SchemaQueryable,
  storeId: string,
  seenActivityIds: readonly string[],
  now: Date,
): Promise<number> {
  const timestamp = now.toISOString();
  if (seenActivityIds.length === 0) {
    const res = await database.execute(
      `
        UPDATE discount_campaigns
        SET status = 'ended', synced_at = $2
        WHERE store_id = $1 AND status IN ('active', 'pending')
      `,
      [storeId, timestamp],
    );
    return res.rowCount;
  }
  const res = await database.execute(
    `
      UPDATE discount_campaigns
      SET status = 'ended', synced_at = $2
      WHERE store_id = $1
        AND status IN ('active', 'pending')
        AND NOT (activity_id = ANY($3::text[]))
    `,
    [storeId, timestamp, [...seenActivityIds]],
  );
  return res.rowCount;
}

export async function reconcileMissingPlatformCampaigns(
  database: SchemaQueryable,
  storeId: string,
  seenCampaignIds: readonly string[],
  now: Date,
): Promise<number> {
  const timestamp = now.toISOString();
  if (seenCampaignIds.length === 0) {
    const res = await database.execute(
      `
        UPDATE platform_campaigns
        SET status = 'ended', synced_at = $2
        WHERE store_id = $1 AND status IN ('hosted', 'enrolled', 'available')
      `,
      [storeId, timestamp],
    );
    return res.rowCount;
  }
  const res = await database.execute(
    `
      UPDATE platform_campaigns
      SET status = 'ended', synced_at = $2
      WHERE store_id = $1
        AND status IN ('hosted', 'enrolled', 'available')
        AND NOT (campaign_id = ANY($3::text[]))
    `,
    [storeId, timestamp, [...seenCampaignIds]],
  );
  return res.rowCount;
}

export interface UpsertDiscountCampaignInput {
  storeId: string;
  activityId: string;
  name: string;
  status: MarketingCampaignStatus;
  toolId: string;
  dropPct: number | null;
  stockMode: MarketingStockMode;
  purchaseLimitMode: MarketingStockMode;
  startAt: string | null;
  endAt: string | null;
  skcCount: number;
  skcNames: string[];
  skcDetails: unknown[];
  detailUrl: string | null;
  syncedAt: Date;
}

export async function upsertDiscountCampaigns(
  database: SchemaQueryable,
  campaigns: readonly UpsertDiscountCampaignInput[],
): Promise<void> {
  for (const c of campaigns) {
    await database.execute(
      `
        INSERT INTO discount_campaigns (
          store_id, activity_id, name, status, tool_id, drop_pct, stock_mode,
          purchase_limit_mode, start_at, end_at, skc_count, skc_names_json,
          skc_details_json, detail_url, synced_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12::jsonb,
          $13::jsonb, $14, $15
        )
        ON CONFLICT (store_id, activity_id) DO UPDATE SET
          name = excluded.name,
          status = excluded.status,
          tool_id = excluded.tool_id,
          drop_pct = excluded.drop_pct,
          stock_mode = excluded.stock_mode,
          purchase_limit_mode = excluded.purchase_limit_mode,
          start_at = excluded.start_at,
          end_at = excluded.end_at,
          skc_count = excluded.skc_count,
          skc_names_json = excluded.skc_names_json,
          skc_details_json = excluded.skc_details_json,
          detail_url = excluded.detail_url,
          synced_at = excluded.synced_at
      `,
      [
        c.storeId,
        c.activityId,
        c.name,
        c.status,
        c.toolId,
        c.dropPct,
        c.stockMode,
        c.purchaseLimitMode,
        c.startAt && Number.isFinite(Date.parse(c.startAt)) ? new Date(c.startAt).toISOString() : null,
        c.endAt && Number.isFinite(Date.parse(c.endAt)) ? new Date(c.endAt).toISOString() : null,
        c.skcCount,
        JSON.stringify(c.skcNames),
        JSON.stringify(c.skcDetails),
        c.detailUrl,
        c.syncedAt.toISOString(),
      ],
    );
  }
}

export interface UpsertPlatformCampaignInput {
  storeId: string;
  campaignId: string;
  name: string;
  campaignType: string;
  status: PlatformCampaignStatus;
  hostedCount: number | null;
  eligibleCount: number | null;
  merchantFundedPct: number | null;
  stacksWithLimitedDiscount: boolean;
  nonCancellable: boolean;
  startAt: string | null;
  endAt: string | null;
  recommendation: PlatformCampaignRecommendation;
  riskFlags: MarketingRiskFlag[];
  riskReason: string | null;
  rawJson: Record<string, unknown>;
  syncedAt: Date;
}

export async function upsertPlatformCampaigns(
  database: SchemaQueryable,
  campaigns: readonly UpsertPlatformCampaignInput[],
): Promise<void> {
  for (const c of campaigns) {
    await database.execute(
      `
        INSERT INTO platform_campaigns (
          store_id, campaign_id, name, campaign_type, status, hosted_count,
          eligible_count, merchant_funded_pct, stacks_with_limited_discount,
          non_cancellable, start_at, end_at, recommendation, risk_flags_json,
          risk_reason, raw_json, synced_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9,
          $10, $11, $12, $13, $14::jsonb,
          $15, $16::jsonb, $17
        )
        ON CONFLICT (store_id, campaign_id) DO UPDATE SET
          name = excluded.name,
          campaign_type = excluded.campaign_type,
          status = excluded.status,
          hosted_count = excluded.hosted_count,
          eligible_count = excluded.eligible_count,
          merchant_funded_pct = excluded.merchant_funded_pct,
          stacks_with_limited_discount = excluded.stacks_with_limited_discount,
          non_cancellable = excluded.non_cancellable,
          start_at = excluded.start_at,
          end_at = excluded.end_at,
          recommendation = excluded.recommendation,
          risk_flags_json = excluded.risk_flags_json,
          risk_reason = excluded.risk_reason,
          raw_json = excluded.raw_json,
          synced_at = excluded.synced_at
      `,
      [
        c.storeId,
        c.campaignId,
        c.name,
        c.campaignType,
        c.status,
        c.hostedCount,
        c.eligibleCount,
        c.merchantFundedPct,
        c.stacksWithLimitedDiscount,
        c.nonCancellable,
        c.startAt && Number.isFinite(Date.parse(c.startAt)) ? new Date(c.startAt).toISOString() : null,
        c.endAt && Number.isFinite(Date.parse(c.endAt)) ? new Date(c.endAt).toISOString() : null,
        c.recommendation,
        JSON.stringify(c.riskFlags),
        c.riskReason,
        JSON.stringify(c.rawJson),
        c.syncedAt.toISOString(),
      ],
    );
  }
}

export async function supersedePendingProposals(
  database: SchemaQueryable,
  storeId: string,
  now: Date,
): Promise<number> {
  const res = await database.execute(
    `
      UPDATE discount_proposals
      SET status = 'superseded', updated_at = $2
      WHERE store_id = $1 AND status IN ('pending_approval', 'dry_run_verified')
    `,
    [storeId, now.toISOString()],
  );
  return res.rowCount;
}

export async function insertGeneratedProposals(
  database: SchemaQueryable,
  storeId: string,
  proposals: readonly GeneratedProposal[],
  now: Date,
): Promise<string[]> {
  const ids: string[] = [];
  const timestamp = now.toISOString();
  for (const proposal of proposals) {
    const proposalId = randomUUID();
    ids.push(proposalId);
    await database.execute(
      `
        INSERT INTO discount_proposals (
          proposal_id, store_id, action_mode, status, activity_name,
          target_activity_id, source_activity_id, target_drop_pct, stock_mode,
          purchase_limit_mode, duration_days, planned_start_at, planned_end_at,
          dry_run, risk_flags_json, summary_json, created_at, updated_at
        ) VALUES (
          $1, $2, $3, 'pending_approval', $4,
          $5, $6, $7, 'unlimited',
          'unlimited', $8, $9, $10,
          FALSE, $11::jsonb, $12::jsonb, $13, $14
        )
      `,
      [
        proposalId,
        storeId,
        proposal.actionMode,
        proposal.activityName,
        proposal.targetActivityId,
        proposal.sourceActivityId,
        proposal.targetDropPct,
        proposal.durationDays,
        proposal.plannedStartAt,
        proposal.plannedEndAt,
        JSON.stringify(proposal.riskFlags),
        JSON.stringify(proposal.summary),
        timestamp,
        timestamp,
      ],
    );

    for (const item of proposal.items) {
      await database.execute(
        `
          INSERT INTO discount_proposal_items (
            proposal_id, skc, spu, product_code, color, title, included,
            main_price_usd, pp_price_usd, main_inventory, pp_inventory, total_inventory,
            current_activity_id, current_drop_pct, matched_plan_id, matched_plan_name,
            matched_plan_quote_usd, matched_discount_rate, plan_target_drop_pct,
            match_source, total_cost_cny, target_drop_pct, estimated_activity_usd,
            estimated_pp_activity_usd, estimated_settlement_cny, estimated_profit_cny,
            estimated_cost_margin_pct, risk_flags_json, risk_notes
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            $8, $9, $10, $11, $12,
            $13, $14, $15, $16,
            $17, $18, $19,
            $20, $21, $22, $23,
            $24, $25, $26,
            $27, $28::jsonb, $29
          )
        `,
        [
          proposalId,
          item.skc,
          item.spu,
          item.productCode,
          item.color,
          item.title,
          item.included,
          item.mainPriceUsd,
          item.ppPriceUsd,
          item.mainInventory,
          item.ppInventory,
          item.totalInventory,
          item.currentActivityId,
          item.currentDropPct,
          item.matchedPlanId,
          item.matchedPlanName,
          item.matchedPlanQuoteUsd,
          item.matchedDiscountRate,
          item.planTargetDropPct,
          item.matchSource,
          item.totalCostCny,
          item.targetDropPct,
          item.estimatedActivityUsd,
          item.estimatedPpActivityUsd,
          item.estimatedSettlementCny,
          item.estimatedProfitCny,
          item.estimatedCostMarginPct,
          JSON.stringify(item.riskFlags),
          item.riskNotes,
        ],
      );
    }
  }
  return ids;
}

export async function listDiscountCampaignViews(
  database: SchemaQueryable,
  storeId: string,
  now: Date,
): Promise<MarketingDiscountCampaignView[]> {
  const rows = await database.query<Record<string, unknown>>(
    `
      SELECT
        store_id AS "storeId",
        activity_id AS "activityId",
        name,
        status,
        tool_id AS "toolId",
        drop_pct AS "dropPct",
        stock_mode AS "stockMode",
        purchase_limit_mode AS "purchaseLimitMode",
        start_at AS "startAt",
        end_at AS "endAt",
        skc_count AS "skcCount",
        skc_names_json AS "skcNamesJson",
        detail_url AS "detailUrl",
        synced_at AS "syncedAt"
      FROM discount_campaigns
      WHERE store_id = $1
      ORDER BY
        CASE status WHEN 'active' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
        end_at ASC NULLS LAST,
        activity_id DESC
    `,
    [storeId],
  );

  const pendingCampaigns = rows.filter((r) => r.status === "pending");

  return rows.map((row) => {
    const startAt = toIso(row.startAt);
    const endAt = toIso(row.endAt);
    const skcNames = asStringArray(row.skcNamesJson);
    const remainingDaysRaw = remainingDaysUntil(endAt, now);
    const remainingDays = remainingDaysRaw !== null ? Math.round(remainingDaysRaw * 10) / 10 : null;
    const status = String(row.status) as MarketingCampaignStatus;
    const expiringSoon =
      status === "active" && remainingDays !== null && remainingDays <= APPEND_MIN_REMAINING_DAYS;
    const endMs = endAt ? Date.parse(endAt) : NaN;
    const hasPendingRenewal =
      status === "active"
      && Number.isFinite(endMs)
      && skcNames.length > 0
      && pendingCampaigns.some((p) => {
        const pStart = toIso(p.startAt);
        const pStartMs = pStart ? Date.parse(pStart) : NaN;
        if (!Number.isFinite(pStartMs) || pStartMs < endMs - 60_000) return false;
        const pSkcs = new Set(asStringArray(p.skcNamesJson));
        return skcNames.every((s) => pSkcs.has(s));
      });

    return {
      storeId: String(row.storeId),
      activityId: String(row.activityId),
      name: String(row.name),
      status,
      toolId: String(row.toolId ?? "30"),
      dropPct: typeof row.dropPct === "number" ? row.dropPct : null,
      stockMode: String(row.stockMode ?? "unknown") as MarketingStockMode,
      purchaseLimitMode: String(row.purchaseLimitMode ?? "unknown") as MarketingStockMode,
      startAt,
      endAt,
      remainingDays,
      expiringSoon,
      hasPendingRenewal,
      skcCount: Number(row.skcCount ?? 0),
      skcNames,
      detailUrl: typeof row.detailUrl === "string" ? row.detailUrl : null,
      syncedAt: toIso(row.syncedAt) ?? now.toISOString(),
    };
  });
}

export async function listPlatformCampaignViews(
  database: SchemaQueryable,
  storeId: string,
): Promise<MarketingPlatformCampaignView[]> {
  const rows = await database.query<Record<string, unknown>>(
    `
      SELECT
        store_id AS "storeId",
        campaign_id AS "campaignId",
        name,
        campaign_type AS "campaignType",
        status,
        hosted_count AS "hostedCount",
        eligible_count AS "eligibleCount",
        merchant_funded_pct AS "merchantFundedPct",
        stacks_with_limited_discount AS "stacksWithLimitedDiscount",
        non_cancellable AS "nonCancellable",
        start_at AS "startAt",
        end_at AS "endAt",
        recommendation,
        risk_flags_json AS "riskFlagsJson",
        risk_reason AS "riskReason",
        synced_at AS "syncedAt"
      FROM platform_campaigns
      WHERE store_id = $1
      ORDER BY
        CASE recommendation WHEN 'skip_recommended' THEN 0 WHEN 'review' THEN 1 WHEN 'eligible' THEN 2 ELSE 3 END,
        campaign_id DESC
    `,
    [storeId],
  );

  return rows.map((row) => ({
    storeId: String(row.storeId),
    campaignId: String(row.campaignId),
    name: String(row.name),
    campaignType: String(row.campaignType ?? "unknown"),
    status: String(row.status) as PlatformCampaignStatus,
    hostedCount: typeof row.hostedCount === "number" ? row.hostedCount : null,
    eligibleCount: typeof row.eligibleCount === "number" ? row.eligibleCount : null,
    merchantFundedPct: typeof row.merchantFundedPct === "number" ? row.merchantFundedPct : null,
    stacksWithLimitedDiscount: Boolean(row.stacksWithLimitedDiscount),
    nonCancellable: Boolean(row.nonCancellable),
    startAt: toIso(row.startAt),
    endAt: toIso(row.endAt),
    recommendation: String(row.recommendation) as PlatformCampaignRecommendation,
    riskFlags: asStringArray(row.riskFlagsJson) as MarketingRiskFlag[],
    riskReason: typeof row.riskReason === "string" ? row.riskReason : null,
    syncedAt: toIso(row.syncedAt) ?? new Date().toISOString(),
  }));
}

export async function listRawStoreSkcSnapshots(
  database: SchemaQueryable,
  storeId: string,
): Promise<
  Array<
    Omit<
      MarketingStoreSkcView,
      | "activeActivityId"
      | "activeDropPct"
      | "activeEndAt"
      | "activeStockMode"
      | "pendingActivityId"
      | "pendingDropPct"
      | "pendingStartAt"
      | "estimatedActivityUsd"
      | "estimatedSettlementCny"
      | "estimatedProfitCny"
      | "estimatedCostMarginPct"
      | "riskFlags"
    >
  >
> {
  const rows = await database.query<Record<string, unknown>>(
    `
      SELECT
        store_id AS "storeId",
        skc,
        spu,
        product_code AS "productCode",
        title,
        color,
        image_url AS "imageUrl",
        shelf_status AS "shelfStatus",
        first_shelf_time AS "firstShelfTime",
        main_price_usd AS "mainPriceUsd",
        pp_price_usd AS "ppPriceUsd",
        main_inventory AS "mainInventory",
        pp_inventory AS "ppInventory",
        total_inventory AS "totalInventory",
        regular_size_prices_json AS "regularSizePricesJson",
        matched_selection_id AS "matchedSelectionId",
        matched_plan_id AS "matchedPlanId",
        matched_plan_name AS "matchedPlanName",
        matched_plan_quote_usd AS "matchedPlanQuoteUsd",
        matched_discount_rate AS "matchedDiscountRate",
        target_drop_pct AS "targetDropPct",
        match_source AS "matchSource",
        total_cost_cny AS "totalCostCny",
        quote_drift_note AS "quoteDriftNote",
        captured_at AS "capturedAt"
      FROM store_skc_snapshots
      WHERE store_id = $1
      ORDER BY first_shelf_time DESC NULLS LAST, spu ASC, skc ASC
    `,
    [storeId],
  );
  return rows.map((row) => ({
    storeId: String(row.storeId),
    skc: String(row.skc),
    spu: String(row.spu),
    productCode: String(row.productCode ?? ""),
    title: String(row.title ?? ""),
    color: String(row.color ?? ""),
    imageUrl: String(row.imageUrl ?? ""),
    shelfStatus: row.shelfStatus === "offline" ? "offline" : "online",
    firstShelfTime: typeof row.firstShelfTime === "string" ? row.firstShelfTime : null,
    mainPriceUsd: typeof row.mainPriceUsd === "number" ? row.mainPriceUsd : null,
    ppPriceUsd: typeof row.ppPriceUsd === "number" ? row.ppPriceUsd : null,
    mainInventory: Number(row.mainInventory ?? 0),
    ppInventory: Number(row.ppInventory ?? 0),
    totalInventory: Number(row.totalInventory ?? 0),
    regularSizePricesUsd: asNumberArray(row.regularSizePricesJson),
    matchedSelectionId: typeof row.matchedSelectionId === "string" ? row.matchedSelectionId : null,
    matchedPlanId: typeof row.matchedPlanId === "string" ? row.matchedPlanId : null,
    matchedPlanName: typeof row.matchedPlanName === "string" ? row.matchedPlanName : null,
    matchedPlanQuoteUsd: typeof row.matchedPlanQuoteUsd === "number" ? row.matchedPlanQuoteUsd : null,
    matchedDiscountRate: typeof row.matchedDiscountRate === "number" ? row.matchedDiscountRate : null,
    targetDropPct: typeof row.targetDropPct === "number" ? row.targetDropPct : null,
    matchSource: String(row.matchSource ?? "unmatched") as MarketingMatchSource,
    totalCostCny: typeof row.totalCostCny === "number" ? row.totalCostCny : null,
    quoteDriftNote: typeof row.quoteDriftNote === "string" ? row.quoteDriftNote : null,
    capturedAt: toIso(row.capturedAt) ?? new Date().toISOString(),
  }));
}

function mapProposalItemRow(row: Record<string, unknown>): MarketingProposalItemView {
  return {
    proposalId: String(row.proposalId),
    skc: String(row.skc),
    spu: String(row.spu),
    productCode: String(row.productCode ?? ""),
    color: String(row.color ?? ""),
    title: String(row.title ?? ""),
    included: Boolean(row.included),
    mainPriceUsd: typeof row.mainPriceUsd === "number" ? row.mainPriceUsd : null,
    ppPriceUsd: typeof row.ppPriceUsd === "number" ? row.ppPriceUsd : null,
    mainInventory: Number(row.mainInventory ?? 0),
    ppInventory: Number(row.ppInventory ?? 0),
    totalInventory: Number(row.totalInventory ?? 0),
    currentActivityId: typeof row.currentActivityId === "string" ? row.currentActivityId : null,
    currentDropPct: typeof row.currentDropPct === "number" ? row.currentDropPct : null,
    matchedPlanId: typeof row.matchedPlanId === "string" ? row.matchedPlanId : null,
    matchedPlanName: typeof row.matchedPlanName === "string" ? row.matchedPlanName : null,
    matchedPlanQuoteUsd: typeof row.matchedPlanQuoteUsd === "number" ? row.matchedPlanQuoteUsd : null,
    matchedDiscountRate: typeof row.matchedDiscountRate === "number" ? row.matchedDiscountRate : null,
    planTargetDropPct: typeof row.planTargetDropPct === "number" ? row.planTargetDropPct : null,
    matchSource: String(row.matchSource ?? "unmatched") as MarketingMatchSource,
    totalCostCny: typeof row.totalCostCny === "number" ? row.totalCostCny : null,
    targetDropPct: Number(row.targetDropPct ?? 0),
    estimatedActivityUsd: typeof row.estimatedActivityUsd === "number" ? row.estimatedActivityUsd : null,
    estimatedPpActivityUsd: typeof row.estimatedPpActivityUsd === "number" ? row.estimatedPpActivityUsd : null,
    estimatedSettlementCny: typeof row.estimatedSettlementCny === "number" ? row.estimatedSettlementCny : null,
    estimatedProfitCny: typeof row.estimatedProfitCny === "number" ? row.estimatedProfitCny : null,
    estimatedCostMarginPct: typeof row.estimatedCostMarginPct === "number" ? row.estimatedCostMarginPct : null,
    riskFlags: asStringArray(row.riskFlagsJson) as MarketingRiskFlag[],
    riskNotes: typeof row.riskNotes === "string" ? row.riskNotes : null,
    verified: typeof row.verified === "boolean" ? row.verified : null,
    verifiedActivityUsd: typeof row.verifiedActivityUsd === "number" ? row.verifiedActivityUsd : null,
  };
}

function mapProposalRow(
  row: Record<string, unknown>,
  items: MarketingProposalItemView[],
  storeNames: Map<string, string>,
): MarketingProposalView {
  const storeId = String(row.storeId);
  const rawSummary = (row.summaryJson ?? {}) as Partial<MarketingProposalSummary>;
  const summary: MarketingProposalSummary = {
    totalSkcCount: Number(rawSummary.totalSkcCount ?? items.length),
    includedSkcCount: Number(rawSummary.includedSkcCount ?? items.filter((i) => i.included).length),
    lossRiskCount: Number(rawSummary.lossRiskCount ?? 0),
    legacyMismatchCount: Number(rawSummary.legacyMismatchCount ?? 0),
    unmatchedCount: Number(rawSummary.unmatchedCount ?? 0),
    limitedStockExistingCount: Number(rawSummary.limitedStockExistingCount ?? 0),
    requiresHighDropModal: Boolean(rawSummary.requiresHighDropModal),
    minProfitCny: typeof rawSummary.minProfitCny === "number" ? rawSummary.minProfitCny : null,
    avgCostMarginPct: typeof rawSummary.avgCostMarginPct === "number" ? rawSummary.avgCostMarginPct : null,
  };
  return {
    proposalId: String(row.proposalId),
    storeId,
    storeName: storeNames.get(storeId) ?? null,
    actionMode: String(row.actionMode) as MarketingActionMode,
    status: String(row.status) as MarketingProposalStatus,
    activityName: String(row.activityName),
    targetActivityId: typeof row.targetActivityId === "string" ? row.targetActivityId : null,
    sourceActivityId: typeof row.sourceActivityId === "string" ? row.sourceActivityId : null,
    targetDropPct: Number(row.targetDropPct ?? 0),
    stockMode: "unlimited",
    purchaseLimitMode: "unlimited",
    durationDays: Number(row.durationDays ?? 29),
    plannedStartAt: toIso(row.plannedStartAt),
    plannedEndAt: toIso(row.plannedEndAt),
    dryRun: Boolean(row.dryRun),
    executionJobId: typeof row.executionJobId === "string" ? row.executionJobId : null,
    resultActivityId: typeof row.resultActivityId === "string" ? row.resultActivityId : null,
    riskFlags: asStringArray(row.riskFlagsJson) as MarketingRiskFlag[],
    summary,
    receipt:
      row.receiptJson && typeof row.receiptJson === "object" && !Array.isArray(row.receiptJson)
        ? (row.receiptJson as Record<string, unknown>)
        : null,
    errorCode: typeof row.errorCode === "string" ? row.errorCode : null,
    errorDetail: typeof row.errorDetail === "string" ? row.errorDetail : null,
    approvedAt: toIso(row.approvedAt),
    approvedBy: typeof row.approvedBy === "string" ? row.approvedBy : null,
    rejectedAt: toIso(row.rejectedAt),
    rejectedReason: typeof row.rejectedReason === "string" ? row.rejectedReason : null,
    executedAt: toIso(row.executedAt),
    createdAt: toIso(row.createdAt) ?? new Date().toISOString(),
    updatedAt: toIso(row.updatedAt) ?? new Date().toISOString(),
    items,
  };
}

const PROPOSAL_SELECT_COLUMNS = `
  proposal_id AS "proposalId",
  store_id AS "storeId",
  action_mode AS "actionMode",
  status,
  activity_name AS "activityName",
  target_activity_id AS "targetActivityId",
  source_activity_id AS "sourceActivityId",
  target_drop_pct AS "targetDropPct",
  stock_mode AS "stockMode",
  purchase_limit_mode AS "purchaseLimitMode",
  duration_days AS "durationDays",
  planned_start_at AS "plannedStartAt",
  planned_end_at AS "plannedEndAt",
  dry_run AS "dryRun",
  execution_job_id AS "executionJobId",
  result_activity_id AS "resultActivityId",
  risk_flags_json AS "riskFlagsJson",
  summary_json AS "summaryJson",
  receipt_json AS "receiptJson",
  error_code AS "errorCode",
  error_detail AS "errorDetail",
  approved_at AS "approvedAt",
  approved_by AS "approvedBy",
  rejected_at AS "rejectedAt",
  rejected_reason AS "rejectedReason",
  executed_at AS "executedAt",
  created_at AS "createdAt",
  updated_at AS "updatedAt"
`;

const PROPOSAL_ITEM_SELECT_COLUMNS = `
  proposal_id AS "proposalId",
  skc,
  spu,
  product_code AS "productCode",
  color,
  title,
  included,
  main_price_usd AS "mainPriceUsd",
  pp_price_usd AS "ppPriceUsd",
  main_inventory AS "mainInventory",
  pp_inventory AS "ppInventory",
  total_inventory AS "totalInventory",
  current_activity_id AS "currentActivityId",
  current_drop_pct AS "currentDropPct",
  matched_plan_id AS "matchedPlanId",
  matched_plan_name AS "matchedPlanName",
  matched_plan_quote_usd AS "matchedPlanQuoteUsd",
  matched_discount_rate AS "matchedDiscountRate",
  plan_target_drop_pct AS "planTargetDropPct",
  match_source AS "matchSource",
  total_cost_cny AS "totalCostCny",
  target_drop_pct AS "targetDropPct",
  estimated_activity_usd AS "estimatedActivityUsd",
  estimated_pp_activity_usd AS "estimatedPpActivityUsd",
  estimated_settlement_cny AS "estimatedSettlementCny",
  estimated_profit_cny AS "estimatedProfitCny",
  estimated_cost_margin_pct AS "estimatedCostMarginPct",
  risk_flags_json AS "riskFlagsJson",
  risk_notes AS "riskNotes",
  verified,
  verified_activity_usd AS "verifiedActivityUsd"
`;

export async function getProposalView(
  database: SchemaQueryable,
  proposalId: string,
  storeNames: Map<string, string> = new Map(),
): Promise<MarketingProposalView | null> {
  const row = await database.queryOne<Record<string, unknown>>(
    `SELECT ${PROPOSAL_SELECT_COLUMNS} FROM discount_proposals WHERE proposal_id = $1`,
    [proposalId],
  );
  if (!row) return null;
  const itemRows = await database.query<Record<string, unknown>>(
    `
      SELECT ${PROPOSAL_ITEM_SELECT_COLUMNS}
      FROM discount_proposal_items
      WHERE proposal_id = $1
      ORDER BY spu ASC, skc ASC
    `,
    [proposalId],
  );
  return mapProposalRow(row, itemRows.map(mapProposalItemRow), storeNames);
}

export async function listProposalViews(
  database: SchemaQueryable,
  filters: { storeId?: string; status?: string; limit?: number } = {},
  storeNames: Map<string, string> = new Map(),
): Promise<MarketingProposalView[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (filters.storeId) {
    params.push(filters.storeId);
    conditions.push(`store_id = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const limit = Math.max(1, Math.min(filters.limit ?? 100, 200));
  params.push(limit);
  const rows = await database.query<Record<string, unknown>>(
    `
      SELECT ${PROPOSAL_SELECT_COLUMNS}
      FROM discount_proposals
      ${where}
      ORDER BY
        CASE status
          WHEN 'pending_approval' THEN 0
          WHEN 'approved' THEN 1
          WHEN 'executing' THEN 2
          WHEN 'blocked_captcha' THEN 3
          WHEN 'failed' THEN 4
          WHEN 'dry_run_verified' THEN 5
          WHEN 'executed' THEN 6
          ELSE 7
        END,
        created_at DESC
      LIMIT $${params.length}
    `,
    params,
  );
  if (rows.length === 0) return [];
  const ids = rows.map((r) => String(r.proposalId));
  const itemRows = await database.query<Record<string, unknown>>(
    `
      SELECT ${PROPOSAL_ITEM_SELECT_COLUMNS}
      FROM discount_proposal_items
      WHERE proposal_id = ANY($1::text[])
      ORDER BY spu ASC, skc ASC
    `,
    [ids],
  );
  const itemsByProposal = new Map<string, MarketingProposalItemView[]>();
  for (const row of itemRows) {
    const mapped = mapProposalItemRow(row);
    const list = itemsByProposal.get(mapped.proposalId) ?? [];
    list.push(mapped);
    itemsByProposal.set(mapped.proposalId, list);
  }
  return rows.map((row) =>
    mapProposalRow(row, itemsByProposal.get(String(row.proposalId)) ?? [], storeNames),
  );
}
