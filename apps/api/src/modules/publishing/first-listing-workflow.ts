import { validPadGroups } from "@commerce/contracts";
import type { DraftContent } from "./publishing-draft-readiness.js";
import { randomUUID } from "node:crypto";
import { addColumnIfMissing, type SchemaQueryable, type SchemaDatabase } from "../../db/schema-db.js";
import type { FirstListingAction, FirstListingObservation, FirstListingTarget } from "@commerce/contracts";
import { firstListingWarehouse, type FirstListingQuote, type FirstListingSku } from "./first-listing-rules.js";
import { PublishingRequestError, withStoreTableLease } from "./target-store.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import { nextFirstListingCheckAt, QUOTA_EXHAUSTED_CHECK_INTERVAL_MS } from "./first-listing-schedule.js";

const STALE_PENDING_ACTION_MS = 2 * 60 * 60_000;
const STALE_LIST_PROBE_MS = 30 * 60_000;
const IP_WHITELIST_BACKOFF_MS = 60 * 60_000;
const MANUAL_RECOLOR_REVIEW_CHECK_INTERVAL_MS = 60 * 60_000;
const LISTING_QUOTA_EXHAUSTED_PATTERN = /额度|上限|超限|可上架|在售.*数|已满|数量限制|上下架操作失败|quota|limit/i;

function isIpWhitelistError(reason: string): boolean {
  return /IP is not in the whitelist/i.test(reason);
}

function isListingQuotaExhaustedError(error: unknown): boolean {
  if (!(error instanceof PublishingRequestError)) return false;
  if (error.code === "shein_listing_quota_exhausted") return true;
  return LISTING_QUOTA_EXHAUSTED_PATTERN.test(error.message);
}

export type FirstListingStage = "awaiting_quote" | "awaiting_review" | "checking_recolor" | "awaiting_recolor" | "recolor_review"
  | "pricing" | "stock" | "ready_to_list" | "awaiting_listing_quota" | "listed" | "rejected";

export interface FirstListingPlan extends FirstListingQuote {
  padResourceIds: string[];
  skus: FirstListingSku[];
}

export interface FirstListingListedEvent {
  storeId: string;
  attemptId: string;
  spu: string;
  skcNames: string[];
  listedAt: Date;
}

export type ReviewBatch = { id: string; spus: string[]; manual?: boolean };
export interface FirstListingBrowser {
  now?: () => Date;
  review?: (attemptId: string, batch: ReviewBatch, checkedAt: Date) => Promise<void>;
  onListed?: (event: FirstListingListedEvent) => Promise<void> | void;
  observeFirstListing(storeId: string, target: FirstListingTarget): Promise<FirstListingObservation | null>;
  applyFirstListing(storeId: string, target: FirstListingTarget, action: FirstListingAction, observedQuote?: number):
    Promise<"submitted" | "not_applied" | "unknown">;
}

export function mergeSkcNamesJson(
  existingJson: string | null | undefined,
  incoming: readonly string[] | undefined,
): string | null {
  const merged = new Set<string>();
  if (existingJson) {
    try {
      const parsed = JSON.parse(existingJson) as unknown;
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (typeof entry === "string" && entry.trim()) merged.add(entry.trim());
        }
      }
    } catch {
      // Ignore malformed legacy JSON and rebuild from incoming SKCs.
    }
  }
  for (const name of incoming ?? []) {
    if (typeof name === "string" && name.trim()) merged.add(name.trim());
  }
  return merged.size > 0 ? JSON.stringify([...merged]) : null;
}

function parseSkcNamesList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export async function recordFirstListingSkcNames(
  database: SchemaQueryable,
  attemptId: string,
  skcNames: readonly string[],
): Promise<void> {
  const cleaned = [...new Set(skcNames.map((n) => n.trim()).filter(Boolean))];
  if (!cleaned.length) return;
  const row = await database.queryOne<{ skcNamesJson: string | null }>(
    `SELECT skc_names AS "skcNamesJson" FROM first_listing_runs WHERE attempt_id = $1`,
    [attemptId],
  );
  if (!row) return;
  const mergedJson = mergeSkcNamesJson(row.skcNamesJson, cleaned);
  if (!mergedJson || mergedJson === row.skcNamesJson) return;
  await database.execute(
    `UPDATE first_listing_runs SET skc_names = $1 WHERE attempt_id = $2`,
    [mergedJson, attemptId],
  );
}

export type FirstListingDecision = { stage: FirstListingStage; reason?: string; action?: FirstListingAction };

export function nextFirstListingStep(
  stage: FirstListingStage,
  plan: FirstListingPlan,
  view: FirstListingObservation,
  manualListing = false,
  immediateListing = true,
): FirstListingDecision {
  const quote = view.quoteCents;
  switch (stage) {
    case "awaiting_quote":
      if (view.quoteStatus === "rejected") return { stage: "rejected" };
      if (quote === undefined) return { stage, reason: view.quoteBlockedReason ?? "等待平台提供整款核价。" };
      if (view.quoteStatus === "actionable") {
        const accept = quote > plan.quoteCents;
        const oppositeStatus = accept ? "rejected" : "accepted";
        if (view.quoteTickets?.some(({ status }) => status === oppositeStatus)) {
          return { stage, reason: "至少一张议价单已有相反的处理结果，请核对平台状态。" };
        }
        return { stage, action: accept ? "accept_quote" : "reject_quote" };
      }
      if (quote <= plan.quoteCents) return { stage, reason: "整款核价未达到门槛，平台当前无拒绝入口。" };
      if (view.quoteStatus === "accepted" || view.pendingListing) return { stage: "checking_recolor" };
      return { stage, reason: "等待平台确认核价结果。" };
    case "awaiting_review": return { stage, reason: "等待商品发布审核通过。" };
    case "checking_recolor":
    case "awaiting_recolor":
      if (view.recolorVerified) return { stage: "pricing" };
      if (!view.pendingListing || !view.canRecolor) {
        return { stage: "checking_recolor", reason: view.recolorBlockedReason ?? "等待商品进入待上线并开放复色。" };
      }
      return stage === "checking_recolor" ? { stage: "awaiting_recolor" } : { stage, action: "recolor" };
    case "recolor_review":
      return view.recolorVerified ? { stage: "pricing" } : { stage, reason: "等待平台确认复色生效。" };
    case "pricing":
      if (!view.recolorVerified) return { stage, reason: "未能验证复色已生效。" };
      return view.pricesVerified ? { stage: "stock" } : { stage, action: "price" };
    case "stock":
      if (!view.recolorVerified || !view.pricesVerified) return { stage, reason: "未能验证复色和价格。" };
      if (!immediateListing && !manualListing) {
        if (view.listed) return { stage: "listed" };
        return { stage: "stock" };
      }
      if (!view.automaticShelf && view.manualShelf !== true) return view.canHoldListing ? { stage, action: "hold_listing" }
        : { stage, reason: "尚未确认美国站处于不计划上架状态，库存暂未更新。" };
      return view.inventoryVerified ? { stage: "ready_to_list" } : { stage, action: "stock" };
    case "ready_to_list":
      if (!hasVerifiedListingChanges(view)) {
        return { stage, reason: "平台回读未通过，暂不可上架。" };
      }
      if (view.listed) return { stage: "listed" };
      if (!view.canList) return { stage, reason: "平台暂未开放上架。" };
      return view.automaticShelf || manualListing ? { stage, action: "list" } : { stage };
    case "awaiting_listing_quota":
      if (!hasVerifiedListingChanges(view)) {
        return { stage, reason: "平台回读未通过，暂不可上架。" };
      }
      if (view.listed) return { stage: "listed" };
      if (!view.canList) return { stage, reason: "平台暂未开放上架。" };
      return view.automaticShelf || manualListing ? { stage, action: "list" } : { stage };
    default:
      return { stage };
  }
}

function hasVerifiedListingChanges(view: FirstListingObservation): boolean {
  return view.recolorVerified && view.pricesVerified && view.inventoryVerified;
}

export async function migrateFirstListing(database: SchemaDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS first_listing_stores (
      store_id TEXT PRIMARY KEY REFERENCES target_stores(store_id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      next_scan_at TEXT NOT NULL,
      scan_lease_owner TEXT,
      scan_lease_expires_at TEXT
    );
    CREATE TABLE IF NOT EXISTS first_listing_runs (
      attempt_id TEXT PRIMARY KEY REFERENCES publication_attempts(attempt_id) ON DELETE CASCADE,
      store_id TEXT NOT NULL REFERENCES target_stores(store_id) ON DELETE CASCADE,
      spu TEXT,
      stage TEXT NOT NULL,
      plan_json TEXT NOT NULL,
      quote_cents INTEGER,
      reason TEXT,
      pending_action TEXT,
      pending_quote_ticket TEXT,
      can_list INTEGER NOT NULL DEFAULT 0,
      checked_at TEXT,
      UNIQUE (store_id, spu)
    );
    CREATE INDEX IF NOT EXISTS first_listing_runs_store_stage_idx ON first_listing_runs(store_id, stage);
  `);
  await addColumnIfMissing(database, "first_listing_stores", "scan_lease_owner", "TEXT");
  await addColumnIfMissing(database, "first_listing_stores", "scan_lease_expires_at", "TEXT");
  await addColumnIfMissing(database, "first_listing_stores", "immediate_listing", "INTEGER NOT NULL DEFAULT 1");
  await addColumnIfMissing(database, "first_listing_runs", "pending_quote_ticket", "TEXT");
  await addColumnIfMissing(database, "first_listing_runs", "can_list", "INTEGER NOT NULL DEFAULT 0");
  await addColumnIfMissing(database, "first_listing_runs", "immediate_listing", "INTEGER NOT NULL DEFAULT 1");
  await addColumnIfMissing(database, "first_listing_runs", "skc_names", "TEXT");
  for (const column of ["stage_entered_at", "next_check_at", "alerted_at"]) {
    await addColumnIfMissing(database, "first_listing_runs", column, "TEXT");
  }
  for (const column of ["manual_required", "failures"]) {
    await addColumnIfMissing(database, "first_listing_runs", column, "INTEGER NOT NULL DEFAULT 0");
  }
  await database.exec(`
    CREATE INDEX IF NOT EXISTS first_listing_due_idx ON first_listing_runs(store_id, next_check_at);
    UPDATE first_listing_runs SET stage_entered_at = checked_at,
      next_check_at = (SELECT next_scan_at FROM first_listing_stores c WHERE c.store_id = first_listing_runs.store_id),
      stage = CASE WHEN stage IN ('checking_recolor','awaiting_recolor') AND pending_action IS NULL AND EXISTS
        (SELECT 1 FROM publication_attempts a WHERE a.attempt_id = first_listing_runs.attempt_id AND a.status = 'platform_processing')
        THEN 'awaiting_review' ELSE stage END
      WHERE checked_at IS NOT NULL AND stage_entered_at IS NULL AND stage NOT IN ('listed','rejected');
    UPDATE publication_attempts
      SET status = 'rejected',
        platform_reason = COALESCE(
          (SELECT r.reason FROM first_listing_runs r WHERE r.attempt_id = publication_attempts.attempt_id),
          publication_attempts.platform_reason,
          '首次上架核价未通过，已拒绝报价。'
        ),
        next_status_sync_at = NULL
      WHERE status IN ('platform_processing', 'result_unknown')
        AND history_removed_at IS NULL
        AND EXISTS (
          SELECT 1 FROM first_listing_runs r
          WHERE r.attempt_id = publication_attempts.attempt_id AND r.stage = 'rejected'
        );
  `);
}

export async function getFirstListingStoreSettings(
  database: SchemaQueryable,
  storeId: string,
): Promise<{ enabled: boolean; immediateListing: boolean }> {
  const row = await database.queryOne<{ enabled: number; immediateListing: number }>(
    `SELECT enabled, COALESCE(immediate_listing, 1) AS "immediateListing" FROM first_listing_stores WHERE store_id = $1`,
    [storeId],
  );
  return {
    enabled: row?.enabled === 1,
    immediateListing: row ? row.immediateListing !== 0 : true,
  };
}

export async function isFirstListingEnabled(database: SchemaQueryable, storeId: string): Promise<boolean> {
  return (await getFirstListingStoreSettings(database, storeId)).enabled;
}

export async function enrollFirstListing(
  database: SchemaQueryable,
  attemptId: string,
  storeId: string,
  plan: FirstListingPlan,
  immediateListing = true,
): Promise<void> {
  await database.execute(`
    INSERT INTO first_listing_runs (attempt_id, store_id, stage, plan_json, immediate_listing)
    VALUES ($1, $2, 'awaiting_quote', $3, $4) ON CONFLICT (attempt_id) DO NOTHING
  `, [attemptId, storeId, JSON.stringify(plan), Number(immediateListing)]);
}

/**
 * 首次上架扫描只序列化同一店铺的巡检/回读/改价/上架动作，不抢占 target_stores.lease_owner，
 * 避免与发布预检、OpenAPI 规则读取等无冲突操作互相阻塞。
 */
async function withFirstListingScanLease<T>(
  database: SchemaDatabase,
  storeId: string,
  now: Date,
  action: () => Promise<T>,
): Promise<T> {
  return withStoreTableLease(
    database,
    "first_listing_stores",
    "scan_lease_owner",
    "scan_lease_expires_at",
    storeId,
    now,
    action,
  );
}

export async function updateFirstListingStoreSettings(
  database: SchemaDatabase,
  storeId: string,
  patch: { enabled?: boolean; immediateListing?: boolean },
  now: Date,
): Promise<{ enabled: boolean; immediateListing: boolean }> {
  const store = await database.queryOne<{ platform: string }>("SELECT platform FROM target_stores WHERE store_id = $1", [storeId]);
  if (!store || store.platform !== "shein-us-marketplace") {
    throw new PublishingRequestError("first_listing_store_invalid", "首次上架流程仅适用于 SHEIN 美国站店铺。", 409);
  }
  await database.execute(`
    INSERT INTO first_listing_stores (store_id, enabled, immediate_listing, next_scan_at) VALUES ($1, $2, $3, $4)
    ON CONFLICT (store_id) DO NOTHING
  `, [storeId, Number(patch.enabled ?? false), Number(patch.immediateListing ?? true), now.toISOString()]);
  return withFirstListingScanLease(database, storeId, now, async () => {
    const sets: string[] = ["next_scan_at = $2"];
    const values: Array<string | number> = [storeId, now.toISOString()];
    if (patch.enabled !== undefined) {
      values.push(Number(patch.enabled));
      sets.push(`enabled = $${values.length}`);
    }
    if (patch.immediateListing !== undefined) {
      values.push(Number(patch.immediateListing));
      sets.push(`immediate_listing = $${values.length}`);
    }
    await database.execute(`
      UPDATE first_listing_stores SET ${sets.join(", ")}
      WHERE store_id = $1
    `, values);
    return getFirstListingStoreSettings(database, storeId);
  });
}

export async function setFirstListingEnabled(database: SchemaDatabase, storeId: string, enabled: boolean, now: Date) {
  const settings = await updateFirstListingStoreSettings(database, storeId, { enabled }, now);
  return { enabled: settings.enabled };
}

type RunRow = {
  status: string;
  failures: number;
  platformReason: string | null;
  stageEnteredAt: string | null;
  quoteCents: number | null;
  batch?: ReviewBatch;
  mode?: string;
  reviewed?: boolean;
  attemptId: string;
  planJson: string;
  stage: FirstListingStage;
  pendingAction: FirstListingAction | null;
  pendingQuoteTicket: string | null;
  immediateListing: number;
  spu: string | null;
  skcNamesJson: string | null;
  productCode: string;
  submittedAt: string;
  mediaEvidence: string | null;
  openApiTarget: string | null;
};

const runColumns = `a.status, r.failures, r.stage_entered_at AS "stageEnteredAt", a.platform_reason AS "platformReason", r.quote_cents AS "quoteCents", r.attempt_id AS "attemptId", r.plan_json AS "planJson", r.stage,
  r.pending_action AS "pendingAction", r.pending_quote_ticket AS "pendingQuoteTicket", COALESCE(r.immediate_listing, 1) AS "immediateListing", COALESCE(r.spu, a.platform_product_id) AS spu,
  r.skc_names AS "skcNamesJson",
  a.product_code AS "productCode", COALESCE(a.submitted_at, a.created_at) AS "submittedAt",
  CASE WHEN a.binding_external_store_id = 'openapi' THEN COALESCE(a.binding_target_id, '') END AS "openApiTarget",
  (SELECT evidence_json FROM publication_step_evidence e
    WHERE e.attempt_id = r.attempt_id AND e.step = 'media_upload' AND e.status = 'completed') AS "mediaEvidence"`;

const activeRun = `a.history_removed_at IS NULL AND COALESCE(a.control_state, 'active') = 'active'
  AND a.locked_by IS NULL AND a.status IN ('published','platform_processing','result_unknown')
  AND r.stage NOT IN ('listed','rejected')`;

export async function scanFirstListingStore(
  database: SchemaDatabase, browser: FirstListingBrowser, storeId: string, now: Date,
  options: { scheduled?: boolean; recheckAttemptId?: string; listAttemptId?: string } = {},
): Promise<{ checked: number }> {
  const registered = await database.queryOne("SELECT 1 FROM first_listing_stores WHERE store_id = $1", [storeId]);
  if (!registered) {
    if (options.scheduled) return { checked: 0 };
    throw new PublishingRequestError("first_listing_disabled", "店铺尚未启用首次上架流程。", 409);
  }
  return withFirstListingScanLease(database, storeId, now, async () => {
    if (!await isFirstListingEnabled(database, storeId)) {
      if (options.scheduled) return { checked: 0 };
      throw new PublishingRequestError("first_listing_disabled", "店铺尚未启用首次上架流程。", 409);
    }
    const occupied = await database.queryOne(`SELECT 1 FROM publication_attempts WHERE store_id = $1
      AND status IN ('filling', 'submitting', 'awaiting_manual_submit', 'awaiting_upload_authorization') LIMIT 1`, [storeId]);
    if (occupied) {
      if (options.scheduled) return { checked: 0 };
      throw new PublishingRequestError("store_profile_busy", "店铺还有待完成的发布编辑，请完成后再扫描或上架。", 409);
    }
    const selected = options.listAttemptId ?? options.recheckAttemptId;
    const rows = await database.query<RunRow>(`
      SELECT ${runColumns} FROM first_listing_runs r JOIN publication_attempts a ON a.attempt_id = r.attempt_id
      JOIN target_stores s ON s.store_id = r.store_id
      WHERE r.store_id = $1 AND ${activeRun} AND s.connection_status = 'connected'
        AND ($2 = '' OR r.attempt_id = $2)
        AND ($3 = 0 OR (
          (r.manual_required = 0 AND (r.next_check_at IS NULL OR r.next_check_at <= $4))
          OR (r.manual_required = 1 AND r.stage = 'recolor_review' AND r.next_check_at IS NOT NULL AND r.next_check_at <= $4)
        ))
        AND ($5 = 1 OR (a.status <> 'result_unknown' AND r.stage <> 'awaiting_review'))
      ORDER BY CASE WHEN r.stage = 'awaiting_quote' THEN 0 ELSE 1 END, r.next_check_at, a.submitted_at, a.attempt_id
    `, [storeId, selected ?? "", Number(!!options.scheduled), now.toISOString(), Number(!!browser.review)]);
    if (options.recheckAttemptId && !rows.length) {
      throw new PublishingRequestError("first_listing_inactive", "商品已结束或当前不可复核。", 409);
    }
    if (
      options.listAttemptId
      && rows[0]?.stage !== "ready_to_list"
      && rows[0]?.stage !== "awaiting_listing_quota"
      && !(rows[0]?.stage === "stock" && rows[0]?.immediateListing === 0)
    ) {
      throw new PublishingRequestError("first_listing_not_ready", "复色、改价和库存确认全部完成后才能上架。", 409);
    }
    const batch = { id: randomUUID(), manual: !options.scheduled, spus: rows.flatMap(row =>
      row.openApiTarget !== null && row.spu && row.status === "platform_processing"
      && (row.stage === "awaiting_review" || row.stage === "awaiting_quote")
        ? [row.spu]
        : []) };
    for (const row of rows) {
      now = browser.now?.() ?? now;
      row.batch = batch;
      row.mode = options.scheduled ? "自动" : "手动";
      const enteredAt = row.stageEnteredAt ?? row.submittedAt;
      let stopStoreScan = false;
      await database.execute(`UPDATE first_listing_runs SET manual_required = 0,
        stage_entered_at = COALESCE(stage_entered_at, $1), next_check_at = $2, checked_at = $3
        WHERE attempt_id = $4`, [row.submittedAt, nextFirstListingCheckAt(row.stage, enteredAt, now, row.failures), now.toISOString(), row.attemptId]);
      if (options.listAttemptId && row.immediateListing === 0) {
        await database.execute(
          `UPDATE first_listing_runs SET immediate_listing = 1 WHERE attempt_id = $1`,
          [row.attemptId],
        );
        row.immediateListing = 1;
        await recordPublishingOperation(
          database,
          "first_listing_manual_release",
          "publication_attempt",
          row.attemptId,
          { storeId, step: row.mode, stage: row.stage },
          now,
        );
      }
      try {
        await processFirstListing(database, browser, storeId, row, now, !!options.listAttemptId);
        if (row.failures) await database.execute("UPDATE first_listing_runs SET failures = 0 WHERE attempt_id = $1", [row.attemptId]);
      } catch (error) {
        const manual = error instanceof ListingConflict || (error instanceof PublishingRequestError &&
          ["first_listing_identity_missing", "store_identity_mismatch", "invalid_request"].includes(error.code));
        const reason = error instanceof PublishingRequestError ? error.message : "平台请求异常，稍后重新核实。";
        const ipBlocked = isIpWhitelistError(reason);
        const retryAt = manual
          ? (row.stage === "recolor_review"
              ? new Date(now.getTime() + MANUAL_RECOLOR_REVIEW_CHECK_INTERVAL_MS).toISOString()
              : null)
          : ipBlocked
            ? new Date(now.getTime() + IP_WHITELIST_BACKOFF_MS).toISOString()
            : nextFirstListingCheckAt(row.stage, enteredAt, now, row.failures + 1);
        await database.execute(`UPDATE first_listing_runs SET reason = $1, manual_required = $2, failures = failures + 1,
          next_check_at = $3, can_list = 0 WHERE attempt_id = $4`,
        [reason, Number(manual), retryAt, row.attemptId]);
        if (options.listAttemptId) throw error;
        if (ipBlocked) stopStoreScan = true;
      } finally {
        now = browser.now?.() ?? now;
        const result = await database.queryOne<{ stage: string; reason: string | null; manual: number; entered: string; failures: number }>(
          `SELECT stage, reason, manual_required AS manual, stage_entered_at AS entered, failures FROM first_listing_runs WHERE attempt_id = $1`, [row.attemptId]);
        const nextCheckAt = result && !result.manual && !["listed", "rejected"].includes(result.stage)
          ? nextFirstListingCheckAt(result.stage, result.entered, now, result.failures)
          : null;
        await database.execute(`UPDATE first_listing_runs SET checked_at = $1,
          next_check_at = CASE WHEN failures = 0 AND manual_required = 0 AND stage NOT IN ('listed','rejected')
            THEN $2 ELSE next_check_at END WHERE attempt_id = $3`,
          [now.toISOString(), nextCheckAt, row.attemptId]);
        if (result && !["listed","rejected","awaiting_listing_quota"].includes(result.stage)) {
          if (!result.manual && now.getTime() - Date.parse(result.entered) >= 86400000) {
            await database.execute("UPDATE first_listing_runs SET alerted_at = COALESCE(alerted_at, $1) WHERE attempt_id = $2",
              [now.toISOString(), row.attemptId]);
          }
          const reviewLogged = row.reviewed && !result.manual && ["awaiting_review", "awaiting_quote"].includes(result.stage);
          if (!reviewLogged) {
            await recordPublishingOperation(database, "first_listing_checked", "publication_attempt", row.attemptId,
              { stage: result.stage, reason: result.reason, step: row.mode }, now, result.manual ? "failed" : "pending");
          }
        }
      }
      if (stopStoreScan) break;
    }
    return { checked: rows.length };
  });
}

async function originallyZero(database: SchemaQueryable, attemptId: string, plan: FirstListingPlan) {
  const revision = await database.queryOne<{ content: string }>(`
    SELECT d.content_json AS content FROM publication_attempts a
    JOIN draft_revisions d ON d.revision_id = a.revision_id WHERE a.attempt_id = $1
  `, [attemptId]);
  const original = revision && JSON.parse(revision.content) as DraftContent;
  const enabled = Array.isArray(original?.skus) ? original.skus.filter(sku => sku.enabled === true) : [];
  return original?.defaults?.warehouse === firstListingWarehouse && enabled.length === plan.skus.length
    && plan.skus.every(sku => enabled.filter(item => item.storeSku === sku.storeSku && item.inventory === 0).length === 1);
}

// 旧版把整款空库存永久转人工。只恢复已确认改价、从未发起库存写入的任务一次。
export async function resumeBlockedInitialStock(database: SchemaDatabase, now: Date) {
  const rows = await database.query<{ attemptId: string; planJson: string; reason: string }>(`
    SELECT r.attempt_id AS "attemptId", r.plan_json AS "planJson", r.reason
    FROM first_listing_runs r JOIN publication_attempts a ON a.attempt_id = r.attempt_id
    JOIN first_listing_stores c ON c.store_id = r.store_id AND c.enabled = 1
    WHERE ${activeRun} AND a.status = 'published' AND a.binding_external_store_id = 'openapi'
      AND r.stage = 'stock' AND r.manual_required = 1 AND r.pending_action IS NULL
      AND r.reason LIKE '%整款未返回库存记录%'
      AND EXISTS (SELECT 1 FROM publishing_operations o WHERE o.target_id = r.attempt_id
        AND o.target_type = 'publication_attempt' AND o.action = 'first_listing_price_confirmed' AND o.result = 'succeeded')
      AND NOT EXISTS (SELECT 1 FROM publishing_operations o WHERE o.target_id = r.attempt_id
        AND o.target_type = 'publication_attempt' AND o.action IN ('first_listing_stock','first_listing_stock_confirmed','first_listing_stock_resumed'))
  `);
  for (const row of rows) {
    const plan = JSON.parse(row.planJson) as FirstListingPlan;
    if (!Array.isArray(plan?.skus) || !plan.skus.length
      || row.reason !== `${firstListingWarehouse} 整款未返回库存记录（${plan.skus.length} 个 SKU），无法确认实际库存。`
      || !await originallyZero(database, row.attemptId, plan)) continue;
    await database.transaction(async tx => {
      const updated = await tx.execute(`UPDATE first_listing_runs SET manual_required = 0, next_check_at = $1,
        failures = 0, reason = NULL WHERE attempt_id = $2 AND stage = 'stock' AND manual_required = 1
        AND pending_action IS NULL AND reason = $3`, [now.toISOString(), row.attemptId, row.reason]);
      if (updated.rowCount) await recordPublishingOperation(tx, "first_listing_stock_resumed", "publication_attempt",
        row.attemptId, { stage: "stock", step: "自动" }, now);
    });
  }
}

/**
 * 为存量处于复色审核阶段且已转人工（next_check_at 为空）的活跃任务补齐定时巡检时间。
 */
export async function scheduleManualRecolorReviews(database: SchemaDatabase, now: Date): Promise<number> {
  const updated = await database.execute(`
    UPDATE first_listing_runs r
    SET next_check_at = $1
    FROM publication_attempts a, first_listing_stores c
    WHERE a.attempt_id = r.attempt_id
      AND c.store_id = r.store_id
      AND c.enabled = 1
      AND ${activeRun}
      AND r.stage = 'recolor_review'
      AND r.manual_required = 1
      AND r.next_check_at IS NULL
  `, [now.toISOString()]);
  return updated.rowCount;
}

export async function markAttemptAwaitingListingQuota(
  database: SchemaDatabase,
  attemptId: string,
  reason: string | undefined,
  now: Date,
): Promise<{ attemptId: string; storeId: string; stage: FirstListingStage; nextCheckAt: string }> {
  const existing = await database.queryOne<{ storeId: string; stage: string }>(
    `SELECT store_id AS "storeId", stage FROM first_listing_runs WHERE attempt_id = $1`,
    [attemptId],
  );
  if (!existing) {
    throw new PublishingRequestError("not_found", "未找到该商品的首次上架记录。", 404);
  }
  if (!["ready_to_list", "awaiting_listing_quota"].includes(existing.stage)) {
    throw new PublishingRequestError("invalid_state", "仅待上架阶段支持标记为等待上线额度。", 409);
  }
  const nextCheckAt = new Date(now.getTime() + QUOTA_EXHAUSTED_CHECK_INTERVAL_MS).toISOString();
  const detail = reason?.trim() || "人工标记为等待上线额度，每 6 小时自动重试。";
  await database.transaction(async (tx) => {
    await writeFirstListingRun(tx, attemptId, now, {
      stage: "awaiting_listing_quota",
      pendingAction: null,
      pendingQuoteTicket: null,
      reason: detail,
      canList: false,
    });
    await tx.execute(
      `UPDATE first_listing_runs SET manual_required = 0, failures = 0, alerted_at = NULL, next_check_at = $1 WHERE attempt_id = $2`,
      [nextCheckAt, attemptId],
    );
    await recordPublishingOperation(
      tx,
      "first_listing_list_quota_exhausted",
      "publication_attempt",
      attemptId,
      { storeId: existing.storeId, stage: "awaiting_listing_quota", reason: detail, manual: true },
      now,
      "pending",
    );
  });
  return { attemptId, storeId: existing.storeId, stage: "awaiting_listing_quota", nextCheckAt };
}

export async function retryStoreQuotaExhaustedListings(
  database: SchemaDatabase,
  browser: FirstListingBrowser,
  storeId: string,
  now: Date,
): Promise<{ resetCount: number; checked: number }> {
  const updated = await database.execute(
    `
      UPDATE first_listing_runs
      SET next_check_at = $1, pending_action = NULL, manual_required = 0, failures = 0, alerted_at = NULL
      WHERE store_id = $2 AND stage = 'awaiting_listing_quota'
    `,
    [now.toISOString(), storeId],
  );
  const scanResult = updated.rowCount > 0
    ? await scanFirstListingStore(database, browser, storeId, now, { scheduled: false })
    : { checked: 0 };
  return { resetCount: updated.rowCount, checked: scanResult.checked };
}

export async function processScheduledFirstListings(database: SchemaDatabase, browser: FirstListingBrowser, now: Date) {
  const due = await database.query<{ storeId: string }>(`
    SELECT c.store_id AS "storeId" FROM first_listing_stores c
    JOIN target_stores s ON s.store_id = c.store_id
    JOIN first_listing_runs r ON r.store_id = c.store_id
    JOIN publication_attempts a ON a.attempt_id = r.attempt_id
    WHERE c.enabled = 1 AND ${activeRun}
      AND (
        (r.manual_required = 0 AND (r.next_check_at IS NULL OR r.next_check_at <= $1))
        OR (r.manual_required = 1 AND r.stage = 'recolor_review' AND r.next_check_at IS NOT NULL AND r.next_check_at <= $1)
      )
      AND s.connection_status = 'connected'
      AND NOT EXISTS (SELECT 1 FROM publication_attempts a WHERE a.store_id = c.store_id
        AND a.status IN ('filling', 'submitting', 'awaiting_manual_submit', 'awaiting_upload_authorization'))
    GROUP BY c.store_id ORDER BY MIN(COALESCE(r.next_check_at, a.created_at)), c.store_id LIMIT 10
  `, [now.toISOString()]);
  const results = await Promise.allSettled(due.map(({ storeId }) => scanFirstListingStore(database, browser, storeId, now, { scheduled: true })));
  return results.some((result) => result.status === "fulfilled" && result.value.checked > 0);
}

function firstListingTarget(row: RunRow) {
  const plan = JSON.parse(row.planJson) as FirstListingPlan;
  if (!Array.isArray(plan?.padResourceIds) || !Array.isArray(plan.skus)) throw new ListingConflict("缺少锁定的垫图或规格方案。");
  const receipt = row.mediaEvidence ? JSON.parse(row.mediaEvidence) as {
    firstListingPads?: FirstListingTarget["pads"]; firstListingGalleries?: FirstListingTarget["galleries"];
  } : {};
  const pads = (receipt.firstListingPads ?? []).filter(({ resourceId }) => plan.padResourceIds.includes(resourceId));
  if (row.openApiTarget === "") throw new ListingConflict("缺少原店铺 API 授权标识。");
  const target: FirstListingTarget = {
    ...(row.openApiTarget !== null ? { openApiTarget: row.openApiTarget } : {}),
    ...(row.spu ? { spu: row.spu } : {}), productCode: row.productCode, submittedAt: row.submittedAt,
    warehouse: firstListingWarehouse, skus: plan.skus, pads, galleries: receipt.firstListingGalleries ?? [],
    requiresQuote: row.stage === "awaiting_quote",
    ...(row.pendingQuoteTicket ? { quoteTicketId: row.pendingQuoteTicket } : {}),
  };
  return { plan, pads, target };
}

class ListingConflict extends PublishingRequestError {
  constructor(message: string) { super("first_listing_conflict", message, 409); }
}

export async function advanceReviewedListing(
  database: SchemaQueryable, storeId: string, attemptId: string, now: Date,
) {
  const updated = await database.execute(`
    UPDATE first_listing_runs SET stage = 'checking_recolor', reason = NULL, checked_at = $1, stage_entered_at = $1, alerted_at = NULL, next_check_at = $1
    WHERE attempt_id = $2 AND stage = 'awaiting_review' AND pending_action IS NULL
  `, [now.toISOString(), attemptId]);
  if (!updated.rowCount) return;
  await recordPublishingOperation(database, "first_listing_advanced", "publication_attempt", attemptId,
    { stage: "checking_recolor", storeId }, now);
}

export async function refreshFirstListingQuote(
  database: SchemaDatabase, storeId: string, attemptId: string, now: Date,
  observe: FirstListingBrowser["observeFirstListing"],
) {
  const row = await database.queryOne<RunRow>(`
    SELECT ${runColumns} FROM first_listing_runs r JOIN publication_attempts a ON a.attempt_id = r.attempt_id
    JOIN first_listing_stores c ON c.store_id = r.store_id
    WHERE r.attempt_id = $1 AND r.store_id = $2 AND c.enabled = 1 AND r.stage = 'awaiting_quote'
      AND r.pending_action IS NULL AND a.history_removed_at IS NULL AND a.submitted_at IS NOT NULL
      AND a.binding_external_store_id = 'openapi' AND a.binding_target_id IS NOT NULL
  `, [attemptId, storeId]);
  if (!row?.spu) return;
  return withFirstListingScanLease(database, storeId, now, async () => {
    const { target } = firstListingTarget(row);
    const view = await observe(storeId, target);
    if (view?.spu !== row.spu || view.quoteStatus !== "actionable"
      || !view.quoteTickets?.some(({ status }) => status === "actionable")) return;
    await database.transaction(async (tx) => {
      const updated = await tx.execute(`
        UPDATE first_listing_runs SET quote_cents = $1, reason = $2, checked_at = $3, next_check_at = $3, stage_entered_at = COALESCE(stage_entered_at, $3)
        WHERE attempt_id = $4 AND stage = 'awaiting_quote' AND pending_action IS NULL
      `, [view.quoteCents ?? null, view.quoteBlockedReason ?? null, now.toISOString(), attemptId]);
      if (!updated.rowCount || view.quoteCents === undefined || view.quoteBlockedReason) return;

      if (view.quoteCents !== row.quoteCents) {
        await recordPublishingOperation(tx, "first_listing_quote_received", "publication_attempt", attemptId,
          { quoteUsd: (view.quoteCents / 100).toFixed(2) }, now);
      }
    });
    return true;
  });
}

// 旧版在请求前登记待确认操作。只恢复本次操作的首条记录已明确拒绝的情况。
async function legacyWriteRejected(database: SchemaQueryable, row: RunRow) {
  if (!row.stageEnteredAt || !row.openApiTarget) return false;
  const first = await database.queryOne<{ action: string; details: string }>(`
    SELECT action, details_json AS details FROM publishing_operations
    WHERE target_type = 'publication_attempt' AND target_id = $1 AND occurred_at >= $2
      AND action IN ($3, 'first_listing_checked', $4)
    ORDER BY occurred_at, action LIMIT 1
  `, [row.attemptId, row.stageEnteredAt, `first_listing_${row.pendingAction}`, `first_listing_${row.pendingAction}_confirmed`]);
  if (first?.action !== "first_listing_checked") return false;
  const details = JSON.parse(first.details);
  if (row.pendingAction === "stock") return row.stage === "stock" && details.stage === "stock"
    && details.reason === "签名错误:请求头参数异常，未通过验签策略，请检查";
  return row.stage === "pricing" && details.stage === "pricing" && details.reason === "skc_info can not empty";
}

async function hasPendingActionSubmissionLog(database: SchemaQueryable, row: RunRow): Promise<boolean> {
  if (!row.pendingAction || !row.stageEnteredAt) return false;
  const existing = await database.queryOne(`
    SELECT 1 FROM publishing_operations
    WHERE target_type = 'publication_attempt' AND target_id = $1
      AND action = $2 AND occurred_at >= $3
    LIMIT 1
  `, [row.attemptId, `first_listing_${row.pendingAction}`, row.stageEnteredAt]);
  return Boolean(existing);
}

async function processFirstListing(
  database: SchemaDatabase, browser: FirstListingBrowser, storeId: string, row: RunRow, now: Date, manualListing: boolean,
  verifiedView?: FirstListingObservation,
): Promise<void> {
  const stillVisible = () => database.queryOne(
    "SELECT 1 FROM publication_attempts WHERE attempt_id = $1 AND history_removed_at IS NULL", [row.attemptId],
  );
  if (!await stillVisible()) return;
  now = browser.now?.() ?? now;
  const { plan, pads, target } = firstListingTarget(row);
  if (!Number.isSafeInteger(plan.quoteCents) || plan.quoteCents <= 0 || !plan.skus.length ||
    plan.skus.some(sku => !sku.storeSku || !sku.color || !Number.isInteger(sku.size))) {
    throw new ListingConflict("原报价、SKU 或尺码不完整。");
  }
  const review = async () => {
    if (!browser.review || !row.batch) return false;
    await browser.review(row.attemptId, row.batch, now);
    row.reviewed = true;
    const updated = await database.queryOne<RunRow>(`SELECT ${runColumns} FROM first_listing_runs r
      JOIN publication_attempts a ON a.attempt_id = r.attempt_id WHERE r.attempt_id = $1`, [row.attemptId]);
    if (!updated) throw new ListingConflict("无法找到原发布记录。");
    if (updated.status === "rejected") {
      const reason = updated.platformReason || "商品审核驳回，请查看平台原因。";
      await writeFirstListingRun(database, row.attemptId, now, { stage: "rejected", reason });
      return false;
    }
    if (updated.status === "result_unknown") {
      await writeFirstListingRun(database, row.attemptId, now, { reason: "提交结果待确认，仅查询原商品。" });
      return false;
    }
    Object.assign(row, updated);
    return true;
  };
  if (row.status === "result_unknown" || (row.stage === "awaiting_review" && !row.pendingAction)) {
    if (row.status !== "published" && !await review()) return;
    if (row.stage === "awaiting_review" && row.status === "published") {
      await advanceReviewedListing(database, storeId, row.attemptId, now);
      row.stage = "checking_recolor";
    }
    if (row.stage === "awaiting_review") {
      await writeFirstListingRun(database, row.attemptId, now, { reason: "等待商品发布审核通过。" });
      return;
    }
    return processFirstListing(database, browser, storeId, row, now, false);
  }
  if (row.stage !== "awaiting_quote" && plan.padResourceIds.length > 0 && (!target.galleries.length || pads.length !== plan.padResourceIds.length
    || !validPadGroups(pads, target.galleries))) {
    throw new ListingConflict("缺少原始图库或各颜色的垫图上传凭证。");
  }
  if (!row.pendingAction && row.batch && target.requiresQuote) target.scanId = row.batch.id;
  if (row.stage === "recolor_review" || row.pendingAction === "recolor") target.verifyRecolor = true;
  if (row.stage === "stock" || row.stage === "ready_to_list" || row.stage === "awaiting_listing_quota") target.verifyStock = true;
  if (row.pendingAction === "stock") target.stockMode = "confirm";
  if (row.stage === "stock" && !row.pendingAction && row.openApiTarget && row.status === "published") {
    if (await originallyZero(database, row.attemptId, plan)) target.stockMode = "initialize";
  }
  const view = verifiedView ?? await browser.observeFirstListing(storeId, target);
  if (!view?.spu || (row.spu && row.spu !== view.spu)) {
    throw new ListingConflict("未能唯一确认该商品的原 SPU。");
  }
  now = browser.now?.() ?? now;
  if (view.conflict || view.quoteBlockedReason) throw new ListingConflict(view.conflict ?? view.quoteBlockedReason!);
  const tickets = view.quoteTickets ?? [];
  if (row.pendingQuoteTicket && tickets.length && view.quoteCents !== undefined
    && row.quoteCents !== null && row.quoteCents !== view.quoteCents) throw new ListingConflict("待确认议价单的整款核价发生变化。");
  if (row.stage === "awaiting_quote" && !row.pendingAction) {
    if (!tickets.length && view.quoteStatus !== "actionable" && view.quoteStatus !== "rejected") {
      if (row.status !== "published" && !await review()) return;
      if (row.status !== "published") {
        if (row.status === "platform_processing") await writeFirstListingRun(database, row.attemptId, now,
          { reason: "等待平台返回该 SPU 的议价单或审核结果。" });
        return;
      }
      if (view.quoteStatus !== "accepted" || view.quoteCents === undefined || view.quoteCents === 9900
        || view.quoteCents <= plan.quoteCents) throw new ListingConflict("无议价单，无法确认符合锁定报价的核定供货价。");
    }
    if ((view.quoteStatus === "actionable" && !tickets.some(t => t.status === "actionable")) || (tickets.length && !view.quoteCents)) throw new ListingConflict("议价单或尺码核价不完整。");
    if (tickets.some(t => t.status === "accepted") && tickets.some(t => t.status === "rejected")) {
      throw new ListingConflict("同款议价单处理结果冲突。");
    }
    if (view.quoteCents !== undefined && tickets.some(t => t.status === (view.quoteCents! > plan.quoteCents ? "rejected" : "accepted"))) {
      throw new ListingConflict("已有议价结果与锁定报价规则冲突。");
    }
  }
  await writeFirstListingRun(database, row.attemptId, now, { spu: view.spu,
    quoteCents: row.stage === "awaiting_quote" && (tickets.length > 0 || row.status === "published") ? view.quoteCents : undefined,
    reason: null, canList: false,
    ...(view.skcNames?.length ? { skcNames: view.skcNames } : {}) });
  if (view.skcNames?.length) {
    row.skcNamesJson = mergeSkcNamesJson(row.skcNamesJson, view.skcNames);
  }
  const immediateListing = row.immediateListing !== 0;
  const advance = async (next: FirstListingStage, observed: FirstListingObservation, action?: FirstListingAction, reason?: string) => {
    const stage = row.status !== "published" && next === "checking_recolor" ? "awaiting_review" : next;
    const isManualStockHold = stage === "stock" && !immediateListing
      && observed.recolorVerified && observed.pricesVerified && !observed.listed;
    const mergedSkcNamesJson = mergeSkcNamesJson(row.skcNamesJson, observed.skcNames);
    await database.transaction(async (tx) => {
      await writeFirstListingRun(tx, row.attemptId, now, {
        stage, pendingAction: null, pendingQuoteTicket: null, reason: reason ?? null,
        canList: (stage === "ready_to_list" && !observed.automaticShelf && observed.canList && hasVerifiedListingChanges(observed))
          || isManualStockHold,
        ...(observed.skcNames?.length ? { skcNames: observed.skcNames } : {}),
      });
      if (!action && stage === row.stage) return;
      await recordPublishingOperation(tx, action ? `first_listing_${action}_confirmed` : "first_listing_advanced",
        "publication_attempt", row.attemptId, { storeId, step: row.mode, spu: observed.spu, stage, ticket: row.pendingQuoteTicket, reason: reason ?? null }, now);
    });
    if (mergedSkcNamesJson) {
      row.skcNamesJson = mergedSkcNamesJson;
    }
    if (!reason && row.stage !== "listed" && stage === "listed" && browser.onListed) {
      try {
        await browser.onListed({
          storeId,
          attemptId: row.attemptId,
          spu: observed.spu,
          skcNames: parseSkcNamesList(mergedSkcNamesJson),
          listedAt: now,
        });
      } catch {
        // Read-only post-listing marketing inspection hook must never fail listing confirmation.
      }
    }
    if (!reason && (isManualStockHold || (stage === "ready_to_list" && !observed.automaticShelf && observed.canList && !observed.listed))) {
      await database.execute("UPDATE first_listing_runs SET next_check_at = NULL, manual_required = 1 WHERE attempt_id = $1", [row.attemptId]);
      return;
    }
    if (reason || stage === "listed" || stage === "rejected") return;
    const moreTickets = stage === "awaiting_quote" && !!action;
    if (stage === row.stage && action !== "hold_listing" && !moreTickets) return;
    if (stage === "awaiting_review" && !browser.review) return;
    await processFirstListing(database, browser, storeId, {
      ...row, stage, spu: observed.spu, pendingAction: null, pendingQuoteTicket: null,
    }, now, false, stage === "checking_recolor" || stage === "awaiting_recolor" || (stage === "stock" && !target.verifyStock) ? undefined : observed);
  };
  if (row.pendingAction === "stock" && !view.inventoryVerified && await legacyWriteRejected(database, row)) {
    const reason = "上次库存请求未通过 SHEIN 验签，重新核对实际库存。";
    await database.transaction(async tx => {
      await writeFirstListingRun(tx, row.attemptId, now, { pendingAction: null, reason });
      await recordPublishingOperation(tx, "first_listing_stock", "publication_attempt", row.attemptId,
        { stage: row.stage, step: row.mode, reason, outcome: "not_applied" }, now, "failed");
    });
    return processFirstListing(database, browser, storeId, { ...row, pendingAction: null }, now, manualListing);
  }
  if (row.pendingAction === "price" && !view.pricesVerified && await legacyWriteRejected(database, row)) {
    await database.transaction(async tx => {
      await writeFirstListingRun(tx, row.attemptId, now, { pendingAction: null });
      await recordPublishingOperation(tx, "first_listing_price", "publication_attempt", row.attemptId,
        { stage: "pricing", step: row.mode, reason: "上次改价缺少 SKC 分组，平台明确拒绝。已重新核对价格。" }, now, "failed");
    });
    row.pendingAction = null;
  }
  if (row.pendingAction) {
    if (row.pendingQuoteTicket) {
      const expected = row.pendingAction === "accept_quote" ? "accepted" : "rejected";
      if (tickets.some(t => t.status !== expected && t.status !== "actionable")) throw new ListingConflict("议价回执与提交操作冲突。");
    }
    const stage = reconciledStage(row.pendingAction, row.stage, view, plan.quoteCents, row.pendingQuoteTicket ?? undefined);
    if (!stage) {
      if (row.pendingQuoteTicket && !tickets.some(t => t.id === row.pendingQuoteTicket)) throw new ListingConflict("未找到待确认的原议价单。");
      if (manualListing) throw new PublishingRequestError("first_listing_result_unknown", "上一次平台操作结果待核实。", 409);
      const enteredMs = row.stageEnteredAt ? Date.parse(row.stageEnteredAt) : NaN;
      if (
        (row.stage === "ready_to_list" || row.stage === "awaiting_listing_quota")
        && row.pendingAction === "list"
        && Number.isFinite(enteredMs)
        && now.getTime() - enteredMs >= STALE_LIST_PROBE_MS
      ) {
        await database.transaction(async (tx) => {
          await writeFirstListingRun(tx, row.attemptId, now, {
            pendingAction: null,
            pendingQuoteTicket: null,
            reason: "上架确认超时未生效，正在自动重新探测上架状态与店铺额度。",
          });
          await recordPublishingOperation(tx, "first_listing_list", "publication_attempt", row.attemptId,
            { stage: row.stage, step: row.mode, outcome: "stale_list_probe" }, now, "pending");
        });
        return processFirstListing(
          database, browser, storeId, { ...row, pendingAction: null, pendingQuoteTicket: null }, now, manualListing, view,
        );
      }
      if (
        row.stage !== "recolor_review"
        && row.pendingAction !== "stock"
        && Number.isFinite(enteredMs)
        && now.getTime() - enteredMs >= STALE_PENDING_ACTION_MS
        && !(await hasPendingActionSubmissionLog(database, row))
      ) {
        const pendingAction = row.pendingAction;
        await database.transaction(async (tx) => {
          await writeFirstListingRun(tx, row.attemptId, now, {
            pendingAction: null,
            pendingQuoteTicket: null,
            reason: "上次平台操作中断且超时未生效，已自动重置并重试。",
          });
          await recordPublishingOperation(tx, `first_listing_${pendingAction}`, "publication_attempt", row.attemptId,
            { stage: row.stage, step: row.mode, outcome: "stale_reset" }, now, "failed");
        });
        return processFirstListing(
          database, browser, storeId, { ...row, pendingAction: null, pendingQuoteTicket: null }, now, manualListing, view,
        );
      }
      const reason = row.pendingAction === "price"
        ? "尚未确认各尺码供货价已生效，仅回读核实，暂不补库存。"
        : "已请求平台操作，等待回读确认。";
      await writeFirstListingRun(database, row.attemptId, now, { reason });
      return;
    }
    await advance(stage, view, row.pendingAction);
    return;
  }
  const decision = nextFirstListingStep(row.stage, plan, view, manualListing, immediateListing);
  if (!decision.action) {
    await advance(decision.stage, view, undefined, decision.reason);
    if (manualListing && decision.stage !== "listed") {
      throw new PublishingRequestError("first_listing_not_ready", decision.reason ?? "平台暂未开放上架。", 409);
    }
    return;
  }
  const ticket = row.stage === "awaiting_quote" ? tickets.find(({ status }) => status === "actionable")?.id : undefined;
  if (ticket) {
    const confirmations = await database.query<{ details: string }>(`
      SELECT details_json AS details FROM publishing_operations WHERE target_type = 'publication_attempt' AND target_id = $1
        AND action IN ('first_listing_accept_quote_confirmed', 'first_listing_reject_quote_confirmed')
    `, [row.attemptId]);
    if (confirmations.some(({ details }) => JSON.parse(details).ticket === ticket)) {
      throw new ListingConflict("已确认的议价单重新显示待处理，请核对平台记录。");
    }
  }
  delete target.scanId;
  const actionTarget = { ...target, spu: view.spu, ...(ticket ? { quoteTicketId: ticket } : {}) };
  await writeFirstListingRun(database, row.attemptId, now, { pendingAction: decision.action, pendingQuoteTicket: ticket ?? null, canList: false });
  if (ticket) await recordPublishingOperation(database, "first_listing_quote_received", "publication_attempt", row.attemptId,
    { quoteUsd: (view.quoteCents! / 100).toFixed(2), ticket, step: row.mode }, now);
  let outcome: Awaited<ReturnType<FirstListingBrowser["applyFirstListing"]>>;
  try {
    if (!await stillVisible()) return;
    outcome = await browser.applyFirstListing(storeId, actionTarget, decision.action, view.quoteCents);
  } catch (error) {
    if (decision.action === "list" && isListingQuotaExhaustedError(error)) {
      const reason = error instanceof PublishingRequestError ? error.message : "店铺上架额度不足，请先下架部分旧品后重试。";
      const nextCheckAt = new Date(now.getTime() + QUOTA_EXHAUSTED_CHECK_INTERVAL_MS).toISOString();
      await database.transaction(async (tx) => {
        await writeFirstListingRun(tx, row.attemptId, now, {
          stage: "awaiting_listing_quota",
          pendingAction: null,
          pendingQuoteTicket: null,
          reason,
          canList: false,
        });
        await tx.execute(
          `UPDATE first_listing_runs SET manual_required = 0, failures = 0, alerted_at = NULL, next_check_at = $1 WHERE attempt_id = $2`,
          [nextCheckAt, row.attemptId],
        );
        // Back off other ready_to_list rows in the same store (do not block new drafts)
        await tx.execute(
          `
            UPDATE first_listing_runs
            SET next_check_at = $1
            WHERE store_id = $2
              AND attempt_id <> $3
              AND stage = 'ready_to_list'
              AND (next_check_at IS NULL OR next_check_at < $1)
          `,
          [nextCheckAt, storeId, row.attemptId],
        );
        await recordPublishingOperation(
          tx,
          "first_listing_list_quota_exhausted",
          "publication_attempt",
          row.attemptId,
          { storeId, stage: "awaiting_listing_quota", step: row.mode, reason },
          now,
          "pending",
        );
      });
      return;
    }
    if (error instanceof PublishingRequestError && (
      error.code === "shein_openapi_rejected"
      || error.code === `first_listing_${decision.action}_rejected`
    )) {
      await database.transaction(async (tx) => {
        await writeFirstListingRun(tx, row.attemptId, now, {
          pendingAction: null,
          pendingQuoteTicket: null,
          reason: error.message,
        });
        await recordPublishingOperation(tx, `first_listing_${decision.action}`, "publication_attempt", row.attemptId,
          { stage: row.stage, step: row.mode, reason: error.message }, now, "failed");
      });
      throw new ListingConflict(error.message);
    }
    if (error instanceof PublishingRequestError && ["store_service_unavailable", "first_listing_store_invalid"].includes(error.code)) {
      await database.transaction(async (tx) => {
        await writeFirstListingRun(tx, row.attemptId, now, {
          pendingAction: null,
          pendingQuoteTicket: null,
          reason: error.message,
        });
        await recordPublishingOperation(tx, `first_listing_${decision.action}`, "publication_attempt", row.attemptId,
          { stage: row.stage, step: row.mode, reason: error.message, outcome: "not_applied" }, now, "failed");
      });
    }
    throw error;
  }
  now = browser.now?.() ?? now;
  await recordPublishingOperation(database, `first_listing_${decision.action}`, "publication_attempt", row.attemptId,
    { storeId, step: row.mode, spu: view.spu, outcome, ...(outcome === "submitted" && decision.action === "recolor" ? { stage: "recolor_review" } : {}) }, now, outcome === "not_applied" ? "failed" : "pending");
  if (outcome === "not_applied") {
    if (decision.action === "recolor") {
      await advance("checking_recolor", view, undefined, "平台未执行复色，下次扫描将重新检查编辑权限和图库。");
      return;
    }
    await writeFirstListingRun(database, row.attemptId, now, { pendingAction: null, pendingQuoteTicket: null, reason: "平台条件已变化或该操作目前不可执行。" });
    if (manualListing) throw new PublishingRequestError("first_listing_not_ready", "平台当前无法执行上架。", 409);
    return;
  }
  if (outcome === "submitted" && decision.action === "recolor") {
    await writeFirstListingRun(database, row.attemptId, now, {
      stage: "recolor_review",
      reason: "已提交复色图片，等待平台审核。",
    });
    return;
  }
  await processFirstListing(database, browser, storeId, {
    ...row, spu: view.spu, quoteCents: view.quoteCents ?? row.quoteCents,
    pendingAction: decision.action, pendingQuoteTicket: ticket ?? null, stageEnteredAt: null,
  }, now, false);
}

function reconciledStage(
  action: FirstListingAction, stage: FirstListingStage, view: FirstListingObservation, threshold: number,
  ticketId?: string,
): FirstListingStage | undefined {
  if (ticketId && (action === "accept_quote" || action === "reject_quote")) {
    const resolved = view.quoteTickets?.find(({ id }) => id === ticketId)?.status;
    const expected = action === "accept_quote" ? "accepted" : "rejected";
    if (resolved !== expected) return undefined;
    if (view.quoteTickets?.some(({ status }) => status === "actionable")) return stage;
  }
  switch (action) {
    case "accept_quote":
      return (view.quoteStatus === "accepted" || (view.pendingListing && view.quoteStatus === undefined))
        && view.quoteCents !== undefined && view.quoteCents > threshold ? "checking_recolor" : undefined;
    case "reject_quote": return view.quoteStatus === "rejected" ? "rejected" : undefined;
    case "recolor": return view.recolorVerified ? "pricing" : undefined;
    case "price": return view.recolorVerified && view.pricesVerified ? "stock" : undefined;
    case "hold_listing": return view.manualShelf === true ? "stock" : undefined;
    case "stock":
      if ((!view.automaticShelf && !view.manualShelf) || !hasVerifiedListingChanges(view)) return undefined;
      return view.listed ? "listed" : "ready_to_list";
    case "list": return view.listed && hasVerifiedListingChanges(view) ? "listed" : undefined;
    default: return stage;
  }
}

async function writeFirstListingRun(
  database: SchemaQueryable, attemptId: string, now: Date,
  updates: { stage?: FirstListingStage; reason?: string | null; pendingAction?: FirstListingAction | null; spu?: string;
    quoteCents?: number | undefined; canList?: boolean; pendingQuoteTicket?: string | null; skcNames?: string[] },
) {
  await database.execute(`
    UPDATE first_listing_runs SET checked_at = $1,
      stage_entered_at = CASE WHEN COALESCE($2, stage) <> stage OR ($7 = 1 AND COALESCE($8,'') <> COALESCE(pending_action,'')) THEN $1 ELSE stage_entered_at END,
      alerted_at = CASE WHEN COALESCE($2, stage) <> stage OR ($7 = 1 AND COALESCE($8,'') <> COALESCE(pending_action,'')) THEN NULL ELSE alerted_at END,
      next_check_at = CASE WHEN COALESCE($2, stage) IN ('listed','rejected') THEN NULL ELSE next_check_at END,
      stage = COALESCE($2, stage), spu = COALESCE($3, spu),
      quote_cents = COALESCE($4, quote_cents), reason = CASE WHEN $5 = 1 THEN $6 ELSE reason END,
      pending_action = CASE WHEN $7 = 1 THEN $8 ELSE pending_action END,
      can_list = COALESCE($9, can_list), pending_quote_ticket = CASE WHEN $10 = 1 THEN $11 ELSE pending_quote_ticket END
    WHERE attempt_id = $12
  `, [now.toISOString(), updates.stage ?? null, updates.spu ?? null, updates.quoteCents ?? null,
    Number("reason" in updates), updates.reason ?? null, Number("pendingAction" in updates), updates.pendingAction ?? null,
    updates.canList === undefined ? null : Number(updates.canList),
    Number("pendingQuoteTicket" in updates), updates.pendingQuoteTicket ?? null, attemptId]);
  if (updates.skcNames?.length) {
    await recordFirstListingSkcNames(database, attemptId, updates.skcNames);
  }
  if (updates.stage === "rejected") {
    const reason = updates.reason ?? "首次上架核价未通过，已拒绝报价。";
    const closed = await database.execute(`
      UPDATE publication_attempts
      SET status = 'rejected',
          platform_reason = COALESCE(platform_reason, $1),
          last_synced_at = $2,
          next_status_sync_at = NULL
      WHERE attempt_id = $3
        AND status IN ('platform_processing', 'result_unknown')
        AND history_removed_at IS NULL
    `, [reason, now.toISOString(), attemptId]);
    if (closed.rowCount > 0) {
      await database.execute(`
        INSERT INTO publication_observations (
          observation_id, attempt_id, status, platform_product_id, reason, observed_at
        )
        SELECT $1, attempt_id, 'rejected', platform_product_id, platform_reason, $2
        FROM publication_attempts
        WHERE attempt_id = $3
      `, [randomUUID(), now.toISOString(), attemptId]);
    }
  }
}

export async function batchListFirstListingAttempts(
  database: SchemaDatabase,
  browser: FirstListingBrowser,
  attemptIds: readonly string[],
  now: Date,
): Promise<{
  items: Array<{ attemptId: string; ok: boolean; code?: string; detail?: string }>;
  summary: { succeeded: number; failed: number; total: number };
}> {
  const uniqueIds = [...new Set(attemptIds.map((id) => id.trim()).filter(Boolean))];
  if (!uniqueIds.length) {
    return { items: [], summary: { succeeded: 0, failed: 0, total: 0 } };
  }
  const rows = await database.query<{ attemptId: string; storeId: string }>(
    `SELECT attempt_id AS "attemptId", store_id AS "storeId" FROM first_listing_runs WHERE attempt_id = ANY($1::text[])`,
    [uniqueIds],
  );
  const storeByAttempt = new Map(rows.map((row) => [row.attemptId, row.storeId]));
  const grouped = new Map<string, string[]>();
  const results = new Map<string, { attemptId: string; ok: boolean; code?: string; detail?: string }>();
  for (const attemptId of uniqueIds) {
    const storeId = storeByAttempt.get(attemptId);
    if (!storeId) {
      results.set(attemptId, { attemptId, ok: false, code: "not_found", detail: "未找到该商品的首次上架记录。" });
      continue;
    }
    const list = grouped.get(storeId) ?? [];
    list.push(attemptId);
    grouped.set(storeId, list);
  }
  await Promise.all(
    Array.from(grouped.entries()).map(async ([storeId, storeAttemptIds]) => {
      for (const attemptId of storeAttemptIds) {
        try {
          await scanFirstListingStore(database, browser, storeId, now, { listAttemptId: attemptId });
          results.set(attemptId, { attemptId, ok: true });
        } catch (error) {
          if (error instanceof PublishingRequestError) {
            results.set(attemptId, { attemptId, ok: false, code: error.code, detail: error.message });
          } else {
            results.set(attemptId, {
              attemptId,
              ok: false,
              code: "first_listing_list_failed",
              detail: error instanceof Error ? error.message : "提交上架失败。",
            });
          }
        }
      }
    }),
  );
  const items = uniqueIds.map((attemptId) => results.get(attemptId)!);
  const succeeded = items.filter((item) => item.ok).length;
  return {
    items,
    summary: { succeeded, failed: items.length - succeeded, total: items.length },
  };
}

export { firstListingWarehouse };
