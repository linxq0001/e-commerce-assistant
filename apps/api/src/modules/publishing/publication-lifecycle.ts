import { validPadGroups } from "@commerce/contracts";
import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute } from "node:path";
import { type SchemaQueryable, type SchemaDatabase } from "../../db/schema-db.js";
import { addColumnIfMissing } from "../../db/schema-db.js";
import type { PublishingAdapters, TargetPlatform } from "./publishing-browser.js";
import {
  PublishingRequestError,
  targetStoreProfileDirectory,
  withTargetStoreProfile,
} from "./target-store.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import { hashJson } from "./json-hash.js";
import { settlePendingPublicationControls, settlePublicationControl } from "./publication-control.js";
import {
  isPublicationStep,
  type BrowserExecutionIdentity,
  type PublicationStep,
} from "@commerce/contracts";
import type { BrowserActionResult, BrowserBinding } from "./publishing-browser.js";
import { firstListingMedia } from "./first-listing-rules.js";
import { advanceReviewedListing, enrollFirstListing, migrateFirstListing, recordFirstListingSkcNames, refreshFirstListingQuote, type FirstListingBrowser, type ReviewBatch, type FirstListingPlan } from "./first-listing-workflow.js";
export type { PublicationStep } from "@commerce/contracts";

/**
 * 发布尝试的对外投影。读取路径共用同一份列清单，避免两处 SELECT 各写一遍后走样。
 */
function attemptColumns(): string {
  return `
  a.attempt_id AS "attemptId", a.draft_id AS "draftId", a.revision_id AS "revisionId",
  a.store_id AS "storeId", a.submission_mode AS "submissionMode", a.status,
  a.current_step AS "currentStep", a.next_attempt_at AS "nextAttemptAt",
  a.heartbeat_at AS "heartbeatAt", a.locked_by AS "lockedBy",
  ${executionStateExpression()},
  a.platform_product_id AS "platformProductId", a.platform_reason AS "platformReason",
  a.browser_challenge_id AS "browserChallengeId",
  a.browser_challenge_kind AS "browserChallengeKind",
  a.browser_challenge_message AS "browserChallengeMessage",
  a.browser_challenge_screenshot AS "browserChallengeScreenshot",
  a.browser_challenge_expires_at AS "browserChallengeExpiresAt",
  a.binding_external_store_id AS "bindingExternalStoreId",
  a.binding_platform_store_id AS "bindingPlatformStoreId",
  a.binding_target_id AS "bindingTargetId",
  a.binding_revision_id AS "bindingRevisionId",
  a.binding_product_code AS "bindingProductCode",
  a.submitted_at AS "submittedAt", a.last_synced_at AS "lastSyncedAt", a.created_at AS "createdAt"`;
}

export async function migratePublicationLifecycle(database: SchemaDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS publication_attempts (
      attempt_id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL REFERENCES publishing_drafts(draft_id),
      revision_id TEXT NOT NULL REFERENCES draft_revisions(revision_id),
      store_id TEXT NOT NULL REFERENCES target_stores(store_id),
      idempotency_key TEXT NOT NULL UNIQUE,
      request_hash TEXT NOT NULL,
      submission_mode TEXT NOT NULL,
      status TEXT NOT NULL,
      platform_product_id TEXT,
      platform_reason TEXT,
      submitted_at TEXT,
      last_synced_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS publication_observations (
      observation_id TEXT PRIMARY KEY,
      attempt_id TEXT NOT NULL REFERENCES publication_attempts(attempt_id),
      status TEXT NOT NULL,
      platform_product_id TEXT,
      reason TEXT,
      observed_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS publication_step_evidence (
      attempt_id TEXT NOT NULL REFERENCES publication_attempts(attempt_id),
      step TEXT NOT NULL,
      status TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      completed_at TEXT NOT NULL,
      PRIMARY KEY (attempt_id, step)
    );
    CREATE INDEX IF NOT EXISTS publication_attempts_store_status_idx
      ON publication_attempts(store_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS publication_observations_attempt_time_idx
      ON publication_observations(attempt_id, observed_at DESC);
  `);
  await addColumnIfMissing(database, "publication_attempts", "browser_challenge_id", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "browser_challenge_kind", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "browser_challenge_message", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "browser_challenge_screenshot", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "browser_challenge_screenshot_data", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "browser_challenge_expires_at", "TEXT");
  // 调度器状态与业务状态分开保存：业务状态表达发布进度，下面的列只表达
  // 谁在执行、执行到哪一步、下次何时可以再领取，以及为什么在等待资源。
  await addColumnIfMissing(database, "publication_attempts", "current_step", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "console_dismissed_at", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "execution_state", "TEXT");
  // 控制状态（暂停/继续/结束）与业务状态并存：业务状态描述发布进度，
  // 控制状态描述运营人员是否要求停止继续执行，两者不互相覆盖。
  await addColumnIfMissing(database, "publication_attempts", "control_state", "TEXT");
  // 货号是运营人员的重复发布判断维度；在绑定时固化，避免每次查询解析修订内容。
  await addColumnIfMissing(database, "publication_attempts", "product_code", "TEXT");
  // 发布历史的软删除标记：保留尝试、步骤证据和审计，只解除本地重复发布限制。
  await addColumnIfMissing(database, "publication_attempts", "history_removed_at", "TEXT");
  await database.exec(`
    DROP INDEX IF EXISTS publication_attempts_draft_revision_unique;
    -- 同一草稿修订默认只保留一条有效尝试；已结束或已从历史移除的尝试不再占用这个身份，
    -- 这样“删除历史后重新发布”才能创建全新尝试，而不是复用旧记录。
    CREATE UNIQUE INDEX IF NOT EXISTS publication_attempts_live_revision_unique
      ON publication_attempts(draft_id, revision_id)
      WHERE history_removed_at IS NULL AND status <> 'cancelled';
    CREATE INDEX IF NOT EXISTS publication_attempts_product_code_idx
      ON publication_attempts(store_id, product_code, history_removed_at);
  `);
  await backfillPublicationProductCodes(database);
  await addColumnIfMissing(database, "publication_attempts", "locked_by", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "locked_at", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "heartbeat_at", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "next_attempt_at", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "next_status_sync_at", "TEXT");
  // 浏览器执行绑定：首次进入编辑器时由店铺服务返回，这里只做查询与比对。
  await addColumnIfMissing(database, "publication_attempts", "binding_external_store_id", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "binding_platform_store_id", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "binding_target_id", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "binding_revision_id", "TEXT");
  await addColumnIfMissing(database, "publication_attempts", "binding_product_code", "TEXT");
  await database.exec(`
    CREATE INDEX IF NOT EXISTS publication_attempts_claim_idx
      ON publication_attempts(status, next_attempt_at, created_at);
  `);
  await migrateFirstListing(database);
}

export async function confirmPublication(
  database: SchemaDatabase,
  draftId: string,
  idempotencyKey: string,
  body: unknown,
  now: Date,
  firstListing?: FirstListingPlan,
  openApi = false,
  immediateListing = true,
) {
  if ((body as { confirmed?: unknown })?.confirmed !== true) {
    throw new PublishingRequestError("publication_confirmation_required", "Confirm this revision explicitly.", 400);
  }
  const draft = await database.queryOne<{
    status: string; revisionId: string; storeId: string;
    submissionMode: string; contentHash: string; contentJson: string;
  }>(`
    SELECT d.status, d.current_revision_id AS "revisionId", r.content_json AS "contentJson",
      t.store_id AS "storeId", s.submission_mode AS "submissionMode",
      r.content_hash AS "contentHash"
    FROM publishing_drafts d
    JOIN placement_tasks t ON t.task_id = d.task_id
    JOIN target_stores s ON s.store_id = t.store_id
    JOIN draft_revisions r ON r.revision_id = d.current_revision_id
    WHERE d.draft_id = $1
  `, [draftId]);
  if (!draft) throw new PublishingRequestError("not_found", "The draft does not exist.", 404);
  const openingManualEditor = (body as { openEditor?: unknown })?.openEditor === true
    && draft.submissionMode === "manual";
  if (draft.status !== "ready" && !openingManualEditor) {
    throw new PublishingRequestError("draft_not_ready", "The current draft revision is not ready.", 409);
  }
  const requestHash = hashJson({ draftId, revisionId: draft.revisionId, contentHash: draft.contentHash });
  const existing = await database.queryOne<{ attemptId: string; requestHash: string }>(`
    SELECT attempt_id AS "attemptId", request_hash AS "requestHash"
    FROM publication_attempts WHERE idempotency_key = $1
  `, [idempotencyKey]);
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new PublishingRequestError("idempotency_key_reused", "The idempotency key was reused.", 409);
    }
    await assertNotRejected(database, existing.attemptId);
    return { attemptId: await requeueRetryableAttempt(database, existing.attemptId), idempotent: true };
  }
  const existingRevision = await findLiveRevisionAttempt(database, draftId, draft.revisionId);
  if (existingRevision) {
    await assertNotRejected(database, existingRevision.attemptId);
    return { attemptId: await requeueRetryableAttempt(database, existingRevision.attemptId), idempotent: true };
  }
  const attemptId = randomUUID();
  const inserted = await database.transaction(async (tx) => {
    const result = await tx.execute(`
    INSERT INTO publication_attempts (
      attempt_id, draft_id, revision_id, store_id, idempotency_key,
      request_hash, submission_mode, status, product_code, binding_external_store_id, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued', $8, $9, $10)
    ON CONFLICT DO NOTHING
  `, [
    attemptId, draftId, draft.revisionId, draft.storeId, idempotencyKey,
    requestHash, draft.submissionMode,
    normalizeProductCode(productCodeFromContent(draft.contentJson)),
    openApi ? "openapi" : null,
    now.toISOString(),
  ]);
    if (result.rowCount === 1 && firstListing) await enrollFirstListing(tx, attemptId, draft.storeId, firstListing, immediateListing);
    return result;
  });
  if (inserted.rowCount === 1) return { attemptId, idempotent: false };
  // 并发确认时唯一索引只放一条进来；另一个请求收敛到赢家，不会产生第二条有效尝试。
  const winner = await findLiveRevisionAttempt(database, draftId, draft.revisionId);
  if (!winner) {
    throw new PublishingRequestError(
      "publication_already_active",
      "This draft revision already has a publication attempt.",
      409,
    );
  }
  return { attemptId: winner.attemptId, idempotent: true };
}

export function normalizeProductCode(value: string | null | undefined): string {
  // 货号身份只去掉首尾空白：不做大小写折叠，也不做包含匹配或模糊合并。
  return typeof value === "string" ? value.trim() : "";
}

function productCodeFromContent(contentJson: string): string {
  try {
    const content = JSON.parse(contentJson) as { productCode?: { value?: unknown } };
    return typeof content.productCode?.value === "string" ? content.productCode.value : "";
  } catch {
    return "";
  }
}

async function findLiveRevisionAttempt(
  database: SchemaQueryable,
  draftId: string,
  revisionId: string,
): Promise<{ attemptId: string } | undefined> {
  return database.queryOne<{ attemptId: string }>(`
    SELECT attempt_id AS "attemptId" FROM publication_attempts
    WHERE draft_id = $1 AND revision_id = $2
      AND history_removed_at IS NULL AND status <> 'cancelled'
    LIMIT 1
  `, [draftId, revisionId]);
}

/** 审核拒绝的尝试保持原样；商家必须修改内容形成新修订后才能产生新的发布尝试。 */
async function assertNotRejected(database: SchemaQueryable, attemptId: string): Promise<void> {
  const row = await database.queryOne<{ status: string }>(
    "SELECT status FROM publication_attempts WHERE attempt_id = $1",
    [attemptId],
  );
  if (row?.status === "rejected") {
    throw new PublishingRequestError(
      "publication_rejected_requires_revision",
      "This revision was rejected by the platform. Edit the draft to create a new revision first.",
      409,
    );
  }
}

/** 历史列上线前的尝试也要能按货号查询，否则旧记录会在发布历史里失去身份。 */
export async function backfillPublicationProductCodes(database: SchemaQueryable): Promise<void> {
  const rows = await database.query<{ attemptId: string; contentJson: string }>(`
    SELECT a.attempt_id AS "attemptId", r.content_json AS "contentJson"
    FROM publication_attempts a
    JOIN draft_revisions r ON r.revision_id = a.revision_id
    WHERE a.product_code IS NULL
  `);
  for (const row of rows) {
    await database.execute(
      "UPDATE publication_attempts SET product_code = $1 WHERE attempt_id = $2 AND history_removed_at IS NULL",
      [normalizeProductCode(productCodeFromContent(row.contentJson)), row.attemptId],
    );
  }
}

/**
 * 一份草稿 revision 只保留一条尝试记录，再次确认同一次发布时复用它。
 * awaiting_connection 是店铺会话没建立起来就中断，failed 是提交没有成功过，
 * 这两种状态都要重新排队：否则界面会显示「已启动」，但浏览器不会重新打开，用户只看到没反应。
 * rejected 是平台已经给出的结果，原尝试和原因保持不变，不在这里被改写。
 * 已经开始提交或已有结果的尝试（queued/filling/submitting/result_unknown/published 等）不动。
 */
async function requeueRetryableAttempt(database: SchemaQueryable, attemptId: string): Promise<string> {
  await database.execute(`
    UPDATE publication_attempts SET status = 'queued', platform_reason = NULL,
      current_step = NULL, execution_state = NULL, next_attempt_at = NULL,
      locked_by = NULL, locked_at = NULL, heartbeat_at = NULL
    WHERE attempt_id = $1 AND history_removed_at IS NULL AND status IN ('awaiting_connection', 'failed')
  `, [attemptId]);
  return attemptId;
}

export async function getPublicationAttempt(database: SchemaDatabase, attemptId: string) {
  const row = await database.queryOne<Record<string, unknown>>(`
    SELECT ${attemptColumns()}
    FROM publication_attempts a WHERE a.attempt_id = $1
  `, [attemptId]);
  if (!row) throw new PublishingRequestError("not_found", "The publication attempt does not exist.", 404);
  return withPublicationSteps(
    database,
    attemptId,
    withBrowserChallenge(withBrowserBinding(row)),
  );
}

export async function listPublicationAttempts(
  database: SchemaDatabase,
  filters: { storeId?: string | null; status?: string | null; limit?: number },
) {
  const orderColumn = "ctid";
  const clauses: string[] = ["a.history_removed_at IS NULL"];
  const values: Array<string | number> = [];
  if (filters.storeId) {
    values.push(filters.storeId);
    clauses.push(`a.store_id = $${values.length}`);
  }
  if (filters.status) {
    values.push(filters.status);
    clauses.push(`a.status = $${values.length}`);
  }
  const requestedLimit = filters.limit ?? 100;
  values.push(Number.isFinite(requestedLimit)
    ? Math.min(500, Math.max(1, requestedLimit))
    : 100);
  const rows = await database.query<Record<string, unknown>>(`
    SELECT ${attemptColumns()}
    FROM publication_attempts a
    ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
    ORDER BY a.created_at DESC, a.${orderColumn} DESC LIMIT $${values.length}
  `, values);
  return Promise.all(rows.map((row) => {
    const attempt = withBrowserChallenge(withBrowserBinding(row));
    return withPublicationSteps(database, String(row.attemptId), attempt);
  }));
}

export async function confirmBrowserAuthorization(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  attemptId: string,
  body: unknown,
  now: Date,
) {
  const input = body as { challengeId?: unknown; confirmed?: unknown };
  if (input.confirmed !== true || typeof input.challengeId !== "string") {
    throw new PublishingRequestError(
      "browser_authorization_confirmation_required",
      "Confirm the current browser authorization challenge explicitly.",
      400,
    );
  }
  const context = await getAttemptContext(database, attemptId);
  if (context.status !== "awaiting_upload_authorization" ||
    context.browserChallengeId !== input.challengeId) {
    throw new PublishingRequestError(
      "browser_authorization_expired",
      "The browser authorization challenge is no longer current.",
      409,
    );
  }
  if (context.browserChallengeExpiresAt &&
    new Date(context.browserChallengeExpiresAt).getTime() <= now.getTime()) {
    await clearBrowserChallenge(database, attemptId, "queued");
    throw new PublishingRequestError(
      "browser_authorization_expired",
      "The browser authorization challenge expired and will be regenerated.",
      409,
    );
  }
  const adapter = adapters[context.platform];
  if (!adapter.confirmAuthorization) {
    throw new PublishingRequestError(
      "browser_authorization_unavailable",
      "The active browser does not support upload authorization.",
      409,
    );
  }
  const result = await withPublicationProfile(database, context.storeId, attemptId, now, () =>
    adapter.confirmAuthorization!({
      storeId: context.storeId,
      platformStoreId: context.platformStoreId,
      profileDirectory: targetStoreProfileDirectory(
        dataDir, context.platform, context.platformStoreId, context.storeId,
      ),
      challengeId: input.challengeId as string,
      maxPages: 2,
    }));
  await saveFirstListingUploadProgress(database, attemptId, result, now);
  await applyBrowserActionResult(database, attemptId, result);
  return getPublicationAttempt(database, attemptId);
}

export async function recordManualResult(
  database: SchemaDatabase,
  attemptId: string,
  body: unknown,
  now: Date,
) {
  const input = body as { state?: unknown; platformProductId?: unknown; reason?: unknown };
  if (input.state === "submit_openapi") {
    const queued = await database.execute(`
      UPDATE publication_attempts SET status = 'queued', current_step = 'automatic_submission', next_attempt_at = NULL
      WHERE attempt_id = $1 AND status = 'awaiting_manual_submit' AND submission_mode = 'manual'
        AND binding_external_store_id = 'openapi' AND COALESCE(control_state, 'active') = 'active'
    `, [attemptId]);
    if (!queued.rowCount) throw new PublishingRequestError("attempt_not_waiting_manual", "该任务无法再次确认提交。", 409);
    return getPublicationAttempt(database, attemptId);
  }
  if (!["platform_processing", "result_unknown"].includes(String(input.state))) {
    throw new PublishingRequestError("invalid_request", "Record processing or result_unknown.", 400);
  }
  const result = await database.execute(`
    UPDATE publication_attempts SET status = $1, platform_product_id = $2,
      platform_reason = $3, submitted_at = $4
    WHERE attempt_id = $5 AND status = 'awaiting_manual_submit' AND COALESCE(binding_external_store_id, '') <> 'openapi'
  `, [
    String(input.state), typeof input.platformProductId === "string" ? input.platformProductId : null,
    typeof input.reason === "string" ? input.reason : null, now.toISOString(), attemptId,
  ]);
  if (result.rowCount !== 1) throw new PublishingRequestError("attempt_not_waiting_manual", "The attempt is not waiting for manual submission.", 409);
  return getPublicationAttempt(database, attemptId);
}

export async function syncDueApiPublications(
  database: SchemaDatabase, dataDir: string, adapters: PublishingAdapters, now: Date,
  observe?: FirstListingBrowser["observeFirstListing"],
) {
  const interval = 15 * 60_000;
  const due = `binding_external_store_id = 'openapi' AND binding_target_id IS NOT NULL
    AND status IN ('platform_processing', 'result_unknown') AND history_removed_at IS NULL
    AND COALESCE(control_state, 'active') = 'active' AND locked_by IS NULL
    AND NOT EXISTS (SELECT 1 FROM first_listing_runs r WHERE r.attempt_id = publication_attempts.attempt_id)
    AND COALESCE(last_synced_at, submitted_at, created_at) <= $1
    AND (next_status_sync_at IS NULL OR next_status_sync_at <= $2)`;
  const times = [new Date(now.getTime() - interval).toISOString(), now.toISOString()];
  const rows = await database.query<{ id: string }>(`
    SELECT attempt_id AS id FROM publication_attempts WHERE ${due}
    ORDER BY COALESCE(next_status_sync_at, last_synced_at, submitted_at, created_at) LIMIT 10
  `, times);
  for (const { id } of rows) {
    const claimed = await database.execute(`
      UPDATE publication_attempts SET next_status_sync_at = $3 WHERE attempt_id = $4 AND ${due}
    `, [...times, new Date(now.getTime() + interval).toISOString(), id]);
    if (!claimed.rowCount) continue;
    try {
      const result = await syncPublicationAttempt(database, dataDir, adapters, id, now, observe);
      if ("reconciliation" in result && result.reconciliation === "quote") continue;
      await recordPublishingOperation(database, "publication_status_synced", "publication_attempt", id,
        { status: "reconciliation" in result && result.reconciliation === "not_found" ? "not_found" : String((result as { status?: string }).status ?? "not_found"), step: "status_sync" }, now);
    } catch (error) {
      const reason = errorMessage(error);
      await recordPublishingOperation(database, "publication_status_sync_failed", "publication_attempt", id,
        { step: "status_sync", reason }, now, "failed");
      if (/IP is not in the whitelist/i.test(reason)) {
        await database.execute(
          "UPDATE publication_attempts SET next_status_sync_at = $1 WHERE attempt_id = $2",
          [new Date(now.getTime() + 30 * 60_000).toISOString(), id],
        );
        break;
      }
      const lastSynced = await database.queryOne<{ occurredAt: string }>(`
        SELECT occurred_at AS "occurredAt" FROM publishing_operations
        WHERE target_type = 'publication_attempt' AND target_id = $1 AND action = 'publication_status_synced'
        ORDER BY occurred_at DESC LIMIT 1
      `, [id]);
      const failedCount = await database.queryOne<{ count: number | string }>(`
        SELECT COUNT(*) AS count FROM publishing_operations
        WHERE target_type = 'publication_attempt' AND target_id = $1
          AND action = 'publication_status_sync_failed'
          AND ($2 = '' OR occurred_at > $2)
      `, [id, lastSynced?.occurredAt ?? ""]);
      const failures = Number(failedCount?.count ?? 1);
      const backoffMs = Math.min(120 * 60_000, interval * 2 ** Math.min(Math.max(failures - 1, 0), 3));
      await database.execute(
        "UPDATE publication_attempts SET next_status_sync_at = $1 WHERE attempt_id = $2",
        [new Date(now.getTime() + backoffMs).toISOString(), id],
      );
    }
  }
  return rows.length > 0;
}

export function listingReviewer(database: SchemaDatabase, dataDir: string, adapters: PublishingAdapters) {
  return async (id: string, batch: ReviewBatch, now: Date) => {
    await syncPublicationAttempt(database, dataDir, adapters, id, now, undefined, batch);
  };
}

export async function syncPublicationAttempt(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  attemptId: string,
  now: Date,
  observe?: FirstListingBrowser["observeFirstListing"],
  leasedBatch?: ReviewBatch,
) {
  const context = await getAttemptContext(database, attemptId);
  if (!["platform_processing", "result_unknown", "rejected"].includes(context.status)) {
    throw new PublishingRequestError("attempt_not_syncable", "The attempt is not awaiting platform status.", 409);
  }
  if (context.connectionStatus !== "connected") {
    throw new PublishingRequestError("store_connection_required", "Reconnect this store first.", 409);
  }
  if (observe && context.bindingExternalStoreId === "openapi" && context.status === "platform_processing") {
    try {
      if (await refreshFirstListingQuote(database, context.storeId, attemptId, now, observe)) {
        return { ...(await getPublicationAttempt(database, attemptId)), reconciliation: "quote" };
      }
    } catch {
      await recordPublishingOperation(database, "first_listing_quote_sync_failed", "publication_attempt", attemptId, {}, now, "failed");
    }
  }
  await setCurrentStep(database, attemptId, "status_sync");
  const adapter = adapters[context.platform];
  const productCode = publicationProductCode(context.content) ?? "";
  const underLease = <T>(run: () => Promise<T>) =>
    leasedBatch || context.bindingExternalStoreId === "openapi"
      ? run()
      : withPublicationProfile(database, context.storeId, attemptId, now, run);
  const stepResult = adapter.runPublicationStep
    ? await underLease(() => adapter.runPublicationStep!({
      attemptId,
      ...(leasedBatch && context.platformProductId && leasedBatch.spus.includes(context.platformProductId)
        ? { reviewBatch: leasedBatch } : {}),
      step: "status_sync",
      ...(context.bindingExternalStoreId === "openapi" ? { openApiTarget: context.bindingTargetId ?? "" } : {}),
      storeId: context.storeId,
      platformStoreId: context.platformStoreId,
      profileDirectory: targetStoreProfileDirectory(
        dataDir, context.platform, context.platformStoreId, context.storeId,
      ),
      categoryId: context.categoryId,
      content: context.content,
      revisionId: context.revisionId,
      productCode,
      submissionMode: context.submissionMode === "automatic" ? "automatic" : "manual",
      ...(context.platformProductId ? { platformProductId: context.platformProductId } : {}),
      storeSkus: context.content.skus.filter((sku) => sku.enabled).map((sku) => sku.storeSku),
      title: context.content.title.value,
      ...(context.submittedAt ? { submittedAt: context.submittedAt } : {}),
      maxPages: 2,
    }))
    : undefined;
  if (stepResult && !isPublicationObservationStep(stepResult)) {
    await recordBrowserFailure(database, context, "status_sync", stepResult, now);
    throw new PublishingRequestError(
      stepResult.state === "identity_mismatch" ? "store_identity_mismatch" : "status_sync_failed",
      stepResult.reason ?? ((stepResult.mismatches ?? []).join(", ") || "The browser status step failed."),
      409,
    );
  }
  const observation = stepResult
    ? publicationObservationFromStep(stepResult)
    : await underLease(() => adapter.syncStatus({
      storeId: context.storeId,
      platformStoreId: context.platformStoreId,
      profileDirectory: targetStoreProfileDirectory(
        dataDir, context.platform, context.platformStoreId, context.storeId,
      ),
      ...(context.platformProductId ? { platformProductId: context.platformProductId } : {}),
      storeSkus: context.content.skus.filter((sku) => sku.enabled).map((sku) => sku.storeSku),
      title: context.content.title.value,
      ...(context.submittedAt ? { submittedAt: context.submittedAt } : {}),
      maxPages: 2,
    }));
  if (observation.state === "not_found") {
    if (leasedBatch) await recordPublishingOperation(database, "publication_status_synced", "publication_attempt", attemptId,
      { status: "not_found", step: leasedBatch.manual ? "manual" : "status_sync" }, now);
    await completePublicationStep(database, attemptId, "status_sync", executionIdentity(context, "status_sync", stepResult), now);
    return { ...(await getPublicationAttempt(database, attemptId)), reconciliation: "not_found" };
  }
  if (leasedBatch && context.platformProductId && observation.platformProductId && context.platformProductId !== observation.platformProductId) {
    throw new PublishingRequestError("first_listing_identity_missing", "审核返回的 SPU 与原发布记录不一致。", 409);
  }
  await database.transaction(async (tx) => {
    await applyObservation(tx, attemptId, observation, now);
    if (leasedBatch) {
      await recordPublishingOperation(tx, "publication_status_synced", "publication_attempt", attemptId,
        { status: observation.state, step: leasedBatch.manual ? "manual" : "status_sync", reason: observation.reason }, now);
      if (observation.state !== "result_unknown") await tx.execute(
        "UPDATE publication_attempts SET submitted_at = COALESCE(submitted_at, $1) WHERE attempt_id = $2 AND history_removed_at IS NULL", [now.toISOString(), attemptId]);
    }
    if (!leasedBatch && observation.state === "published") await advanceReviewedListing(tx, context.storeId, attemptId, now);
  });
  await completePublicationStep(database, attemptId, "status_sync", executionIdentity(context, "status_sync", stepResult), now);
  return getPublicationAttempt(database, attemptId);
}

export async function setSubmissionMode(
  database: SchemaDatabase,
  storeId: string,
  body: unknown,
  now: Date,
) {
  const input = body as { mode?: unknown; confirmed?: unknown };
  if (input.mode !== "manual" && input.mode !== "automatic") {
    throw new PublishingRequestError("invalid_request", "Choose manual or automatic mode.", 400);
  }
  let gateAttemptId: string | undefined;
  if (input.mode === "automatic") {
    if (input.confirmed !== true) {
      throw new PublishingRequestError("submission_mode_confirmation_required", "Confirm automatic mode.", 400);
    }
    const eligible = await database.queryOne<{ attemptId: string }>(`
      SELECT attempt_id AS "attemptId" FROM publication_attempts
      WHERE store_id = $1 AND submission_mode = 'manual' AND status = 'published'
        AND submitted_at IS NOT NULL AND last_synced_at IS NOT NULL LIMIT 1
    `, [storeId]);
    if (!eligible) throw new PublishingRequestError("automatic_endpoint_gate_not_met", "Complete one manual published loop first.", 409);
    gateAttemptId = eligible.attemptId;
  }
  const result = await database.execute(`
    UPDATE target_stores SET submission_mode = $1 WHERE store_id = $2
  `, [input.mode, storeId]);
  if (result.rowCount !== 1) throw new PublishingRequestError("not_found", "The store does not exist.", 404);
  return {
    storeId,
    submissionMode: input.mode,
    changedAt: now.toISOString(),
    ...(gateAttemptId ? { gateAttemptId } : {}),
  };
}

/**
 * 发布执行步骤。一个 worker 周期对每家店铺只推进一步，进度写在
 * publication_attempts.current_step 上，worker 崩溃后从同一步继续。
 *
 * 浏览器步骤逐项持久化；等待上传授权、上传互斥或 provider 切换时保留当前步骤，
 * 下一周期从同一步恢复，不重复已经完成的步骤。
 */
/** 平台提交之前的浏览器步骤顺序；调度台的“下一步”和历史步骤进度都按它计算。 */
export const preSubmissionSteps = [
  "editor_binding",
  "basic_information",
  "attributes",
  "variants",
  "sales_package_data",
  "media_upload",
  "sku_verification",
] as const satisfies readonly PublicationStep[];

const claimLeaseDefaultMs = 5 * 60_000;
const heartbeatDefaultMs = 30_000;
const retryBackoffDefaultMs = 5_000;
const initialPublicationConcurrency = 2;

function positiveNumberFromEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * 首次上线的并发上限固定为 2。调到 4 是双店人工核对通过后的显式运维配置，
 * 系统不会根据 CPU、队列长度或成功率自动扩容。
 */
export function publicationConcurrency(): number {
  return initialPublicationConcurrency;
}

export function openApiPublicationConcurrency(): number {
  const parsed = Number(process.env.PUBLICATION_OPENAPI_CONCURRENCY);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.min(10, Math.trunc(parsed)) : 7;
}

export function claimLeaseMs(): number {
  return positiveNumberFromEnv("PUBLICATION_CLAIM_LEASE_MS", claimLeaseDefaultMs);
}

function retryBackoffMs(): number {
  return positiveNumberFromEnv("PUBLICATION_RETRY_BACKOFF_MS", retryBackoffDefaultMs);
}

export interface ClaimedPublication {
  attemptId: string;
  storeId: string;
}

/** 调度/资源状态；与业务状态分开，不把排队中的尝试改写成终态。 */
export type PublicationExecutionState =
  | "running"
  | "waiting_for_store_lane"
  | "waiting_for_upload_dialog"
  | "waiting_for_provider_switch";

/**
 * 领取到期的发布尝试：每个店铺最多一项，跳过仍有有效 claim 的店铺，最多
 * `limit` 家不同店铺。领取是条件更新而不是「先查再无条件写」，所以多个 worker
 * 同时看到同一个候选时只有一个能真正执行它。
 */
export async function claimDuePublications(
  database: SchemaDatabase,
  owner: string,
  now: Date,
  limit?: number,
): Promise<ClaimedPublication[]> {
  const baseLimit = limit ?? publicationConcurrency();
  const nowIso = now.toISOString();
  const staleBefore = new Date(now.getTime() - claimLeaseMs()).toISOString();
  const orderColumn = "ctid";
  return database.transaction(async (tx) => {
    // PostgreSQL 的普通 BEGIN 需要事务级 advisory lock 保护同一份全局容量。
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('publication-attempt-claims'));");
    const liveClaims = await tx.queryOne<{ count: number | string }>(`
      SELECT COUNT(DISTINCT store_id) AS count FROM publication_attempts
      WHERE history_removed_at IS NULL
        AND locked_by IS NOT NULL AND COALESCE(heartbeat_at, locked_at) > $1
    `, [staleBefore]);
    const liveCount = Number(liveClaims?.count ?? 0);
    const available = Math.max(0, baseLimit - liveCount);
    const claimCandidates = async (openApiOnly: boolean, maxCount: number): Promise<ClaimedPublication[]> => {
      if (maxCount <= 0) return [];
      const openApiClause = openApiOnly ? "AND a.binding_external_store_id = 'openapi'" : "";
      const candidates = await tx.query<{ attemptId: string; storeId: string }>(`
        SELECT a.attempt_id AS "attemptId", a.store_id AS "storeId"
        FROM publication_attempts a
        WHERE a.status = 'queued'
          AND a.history_removed_at IS NULL
          AND COALESCE(a.control_state, 'active') = 'active'
          AND (a.next_attempt_at IS NULL OR a.next_attempt_at <= $1)
          ${openApiClause}
          AND NOT EXISTS (
            SELECT 1 FROM publication_attempts earlier
            WHERE earlier.store_id = a.store_id AND earlier.status = 'queued'
              AND earlier.history_removed_at IS NULL
              AND COALESCE(earlier.control_state, 'active') = 'active'
              AND (earlier.created_at < a.created_at
                OR (earlier.created_at = a.created_at AND earlier.${orderColumn} < a.${orderColumn}))
          )
          AND NOT EXISTS (
            SELECT 1 FROM publication_attempts busy
            WHERE busy.store_id = a.store_id AND busy.history_removed_at IS NULL
              AND busy.locked_by IS NOT NULL
              AND COALESCE(busy.heartbeat_at, busy.locked_at) > $2
          )
        ORDER BY a.created_at, a.${orderColumn} LIMIT $3
      `, [nowIso, staleBefore, maxCount]);
      const claimed: ClaimedPublication[] = [];
      for (const candidate of candidates) {
        const result = await tx.execute(`
          UPDATE publication_attempts
          SET locked_by = $1, locked_at = $2, heartbeat_at = $3, execution_state = 'running'
          WHERE attempt_id = $4 AND status = 'queued'
            AND history_removed_at IS NULL
            AND COALESCE(control_state, 'active') = 'active'
            AND (next_attempt_at IS NULL OR next_attempt_at <= $5)
            AND (locked_by IS NULL OR COALESCE(heartbeat_at, locked_at) <= $6)
            AND NOT EXISTS (
              SELECT 1 FROM publication_attempts earlier
              WHERE earlier.store_id = publication_attempts.store_id
                AND earlier.status = 'queued'
                AND earlier.history_removed_at IS NULL
                AND COALESCE(earlier.control_state, 'active') = 'active'
                AND (earlier.created_at < publication_attempts.created_at
                  OR (earlier.created_at = publication_attempts.created_at
                    AND earlier.${orderColumn} < publication_attempts.${orderColumn}))
            )
            AND NOT EXISTS (
              SELECT 1 FROM publication_attempts busy
              WHERE busy.store_id = publication_attempts.store_id
                AND busy.history_removed_at IS NULL
                AND busy.attempt_id <> publication_attempts.attempt_id
                AND busy.locked_by IS NOT NULL
                AND COALESCE(busy.heartbeat_at, busy.locked_at) > $7
            )
        `, [owner, nowIso, nowIso, candidate.attemptId, nowIso, staleBefore, staleBefore]);
        if (result.rowCount === 1) claimed.push(candidate);
      }
      return claimed;
    };
    const claimed = await claimCandidates(false, available);
    if (limit === undefined) {
      const openApiLimit = openApiPublicationConcurrency();
      const extraAvailable = Math.max(0, openApiLimit - liveCount - claimed.length);
      if (extraAvailable > 0) {
        claimed.push(...await claimCandidates(true, extraAvailable));
      }
    }
    return claimed;
  });
}

interface ClaimRelease {
  executionState?: PublicationExecutionState | null;
  nextAttemptAt?: string | null;
}

/** 每条结束路径都清空 claim 归属，店铺通道不会因为某次异常永久泄漏。 */
async function releasePublicationClaim(
  database: SchemaQueryable,
  attemptId: string,
  owner: string,
  release: ClaimRelease = {},
): Promise<void> {
  await database.execute(`
    UPDATE publication_attempts
    SET locked_by = NULL, locked_at = NULL, heartbeat_at = NULL,
      execution_state = $1, next_attempt_at = $2
    WHERE attempt_id = $3 AND locked_by = $4
  `, [release.executionState ?? null, release.nextAttemptAt ?? null, attemptId, owner]);
}

/** 长浏览器步骤期间持续刷新心跳，健康工作不会被当成陈旧 claim 回收。 */
async function startClaimHeartbeat(
  database: SchemaQueryable,
  attemptId: string,
  owner: string,
  now: Date,
): Promise<() => void> {
  const refresh = async (at: Date) => {
    await database.execute(`
      UPDATE publication_attempts SET heartbeat_at = $1
      WHERE attempt_id = $2 AND locked_by = $3
    `, [at.toISOString(), attemptId, owner]);
  };
  await refresh(now);
  const interval = setInterval(() => {
    void refresh(new Date()).catch(() => undefined);
  }, positiveNumberFromEnv("PUBLICATION_HEARTBEAT_MS", heartbeatDefaultMs));
  interval.unref?.();
  return () => clearInterval(interval);
}

/**
 * 只回收真正陈旧的 claim，而不是在进程启动时把所有 filling 行重置一遍：
 * 另一个仍存活的 worker 的进行中工作不能被抢走。提交前的陈旧工作可以安全重排队；
 * 已经进入提交流程的陈旧工作可能到达过 SHEIN，只能标成结果未知，不能自动重试。
 */
export async function recoverInterruptedPublications(
  database: SchemaDatabase,
  now: Date = new Date(),
): Promise<void> {
  const staleBefore = new Date(now.getTime() - claimLeaseMs()).toISOString();
  const stale = "locked_by IS NOT NULL AND COALESCE(heartbeat_at, locked_at) <= $1";
  // 进程崩溃时仍挂在任务上的暂停/结束请求不能在陈旧 claim 清掉后失去收尾机会。
  await database.execute(`
    UPDATE publication_attempts
    SET locked_by = NULL, locked_at = NULL, heartbeat_at = NULL
    WHERE ${stale} AND COALESCE(control_state, 'active') IN ('pause_requested', 'cancel_requested')
  `, [staleBefore]);
  await database.execute(`
    UPDATE publication_attempts
    SET status = 'queued', platform_reason = NULL, execution_state = NULL,
      locked_by = NULL, locked_at = NULL, heartbeat_at = NULL, next_attempt_at = NULL
    WHERE ${stale} AND status IN ('queued', 'filling')
  `, [staleBefore]);
  await database.execute(`
    UPDATE publication_attempts
    SET status = 'result_unknown', platform_reason = $1, execution_state = NULL,
      locked_by = NULL, locked_at = NULL, heartbeat_at = NULL
    WHERE locked_by IS NOT NULL AND COALESCE(heartbeat_at, locked_at) <= $2 AND status = 'submitting'
  `, ["The worker stopped while the platform submission was in flight.", staleBefore]);
  await settlePendingPublicationControls(database, now);
}

export async function processPublicationBatch(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  now: Date,
  owner: string = randomUUID(),
  clock: () => Date = () => now,
): Promise<boolean> {
  await recoverInterruptedPublications(database, now);
  const claimed = await claimDuePublications(database, owner, now);
  if (!claimed.length) return false;
  // 一家店铺失败不能取消另一家店铺的状态持久化，所以按店铺分别收敛。
  const results = await Promise.allSettled(claimed.map((claim) =>
    processClaimedPublication(database, dataDir, adapters, claim, owner, now, clock)));
  let progressed = false;
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index]!;
    progressed = true;
    if (result.status === "fulfilled") continue;
    const attemptId = claimed[index]!.attemptId;
    await setAttemptStatus(database, attemptId, "failed", errorMessage(result.reason));
    await releasePublicationClaim(database, attemptId, owner);
    await recordPublishingOperation(database, "publication_browser_failed", "publication_attempt", attemptId, {
      status: "failed",
      reason: errorMessage(result.reason),
    }, clock());
  }
  return progressed;
}

async function withPublicationProfile<T>(
  database: SchemaDatabase,
  storeId: string,
  attemptId: string,
  now: Date,
  run: () => Promise<T>,
  options: { skipProfileLease?: boolean } = {},
): Promise<T> {
  const execute = async () => {
    const active = await database.queryOne(
      "SELECT 1 FROM publication_attempts WHERE attempt_id = $1 AND history_removed_at IS NULL", [attemptId],
    );
    if (!active) throw new PublishingRequestError("not_found", "Publication removed.", 404);
    return run();
  };
  return options.skipProfileLease
    ? execute()
    : withTargetStoreProfile(database, storeId, now, execute);
}

/**
 * 推进一家店铺的一个步骤。整个函数只有一条收尾路径（finally 里释放 claim），
 * 所以完成、失败、阻塞和等待资源都不会留下泄漏的店铺通道。
 */
async function processClaimedPublication(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  claim: ClaimedPublication,
  owner: string,
  now: Date,
  clock: () => Date = () => now,
): Promise<boolean> {
  const attemptId = claim.attemptId;
  let release: ClaimRelease = {};
  const stopHeartbeat = await startClaimHeartbeat(database, attemptId, owner, now);
  try {
    for (let stepRuns = 0; stepRuns < 100; stepRuns += 1) {
      release = {};
      const stepNow = clock();
      const context = await getAttemptContext(database, attemptId);
      if (context.connectionStatus !== "connected") {
        await setAttemptStatus(database, attemptId, "awaiting_connection", "Reconnect this store first.");
        return true;
      }
      if (context.currentStep === "automatic_submission") {
        await runSubmissionStep(database, dataDir, adapters, context, stepNow, (next) => {
          release = next;
        });
        break;
      }
      if (adapters[context.platform].runPublicationStep) {
        await runDurableBrowserStep(database, dataDir, adapters, context, stepNow, (next) => {
          release = next;
        });
      } else {
        await runFormStep(database, dataDir, adapters, context, stepNow, (next) => {
          release = next;
        });
      }
      if (context.bindingExternalStoreId !== "openapi" || release.nextAttemptAt || release.executionState) {
        break;
      }
      const nextState = await database.queryOne<{ status: string; controlState: string | null }>(`
        SELECT status, control_state AS "controlState" FROM publication_attempts
        WHERE attempt_id = $1 AND history_removed_at IS NULL
      `, [attemptId]);
      if (!nextState || nextState.status !== "queued" || (nextState.controlState ?? "active") !== "active") {
        break;
      }
    }
    return true;
  } catch (error) {
    const failNow = clock();
    if (error instanceof PublishingRequestError && error.code === "store_profile_busy") {
      // 店铺档案租约是纵深防御；真正的排序由店铺通道和 claim 负责。
      await setAttemptStatus(database, attemptId, "queued", null);
      release = defer(failNow, "waiting_for_store_lane");
      return true;
    }
    // 已经进入提交流程的失败可能是平台已经收单，只能记成结果未知。
    const statusNow = await currentStatus(database, attemptId);
    if (
      statusNow !== "submitting"
      && error instanceof PublishingRequestError
      && error.code === "shein_openapi_network_error"
    ) {
      const priorRetries = await database.queryOne<{ count: number }>(
        `SELECT COUNT(*)::int AS count FROM publishing_operations
         WHERE target_type = 'publication_attempt' AND target_id = $1 AND action = 'publication_network_retry'`,
        [attemptId],
      );
      const retryCount = priorRetries?.count ?? 0;
      if (retryCount < 3) {
        await setAttemptStatus(database, attemptId, "queued", null);
        await recordPublishingOperation(
          database,
          "publication_network_retry",
          "publication_attempt",
          attemptId,
          { reason: errorMessage(error), retry: retryCount + 1 },
          failNow,
          "pending",
        );
        release = defer(failNow, "waiting_for_store_lane");
        return true;
      }
    }
    const failed = statusNow === "submitting" ? "result_unknown" : "failed";
    await setAttemptStatus(database, attemptId, failed, errorMessage(error));
    await recordPublishingOperation(database, "publication_browser_failed", "publication_attempt", attemptId, {
      status: failed,
      reason: errorMessage(error),
    }, failNow);
    return true;
  } finally {
    stopHeartbeat();
    await releasePublicationClaim(database, attemptId, owner, release);
    // claim 释放后才算安全停点：这里把挂起的暂停/结束请求落成稳定状态。
    await settlePublicationControl(database, attemptId, clock());
  }
}

async function runDurableBrowserStep(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  context: AttemptContext,
  now: Date,
  onRelease: (release: ClaimRelease) => void,
): Promise<boolean> {
  const attemptId = context.attemptId;
  const step = browserStepFor(context);
  await setCurrentStep(database, attemptId, step);
  const productCode = publicationProductCode(context.content) ?? "";
  const mediaReceipts = await readApiReceipts(database, context, step);
  const uploadProgress = step === "media_upload" && Array.isArray(context.content.firstListingPadResourceIds)
    ? await readFirstListingUploadProgress(database, attemptId) : undefined;
  const result = await withPublicationProfile(database, context.storeId, attemptId, now, () =>
    adapters[context.platform].runPublicationStep!({
      attemptId,
      ...(context.bindingExternalStoreId === "openapi" && (step !== "editor_binding" || context.bindingTargetId)
        ? { openApiTarget: context.bindingTargetId ?? "" } : {}),
      ...(mediaReceipts ? { mediaReceipts } : {}),
      step,
      storeId: context.storeId,
      platformStoreId: context.platformStoreId,
      profileDirectory: targetStoreProfileDirectory(
        dataDir, context.platform, context.platformStoreId, context.storeId,
      ),
      categoryId: context.categoryId,
      content: uploadProgress?.length ? { ...context.content, firstListingUploadProgress: uploadProgress } : context.content,
      maxPages: 2,
      submissionMode: context.submissionMode === "automatic" ? "automatic" : "manual",
      revisionId: context.revisionId,
      productCode,
    }), { skipProfileLease: context.bindingExternalStoreId === "openapi" });
  if (step === "media_upload" && result.verified !== true) await saveFirstListingUploadProgress(database, attemptId, result, now);
  if (result.state === "upload_busy") {
    onRelease(defer(now, "waiting_for_upload_dialog"));
    await recordStepWait(database, context, step, result, "waiting_for_upload_dialog", now);
    return true;
  }
  if (result.state === "provider_busy") {
    onRelease(defer(now, "waiting_for_provider_switch"));
    await recordStepWait(database, context, step, result, "waiting_for_provider_switch", now);
    return true;
  }
  // 命令超时是外部资源的可重试等待：保留当前步骤，退避后从页面已落位结果继续。
  if (result.state === "resource_timeout") {
    onRelease(defer(now, "waiting_for_upload_dialog"));
    await recordStepWait(database, context, step, result, "waiting_for_upload_dialog", now);
    return true;
  }
  // 有界的媒体进度单元：这一步确实完成了一个文件，但整个步骤还没完成。
  // 保持当前步骤并立刻重新排队，让长任务在调度台持续有可见进展。
  if (result.state === "progressed") {
    await recordStepProgress(database, context, step, result, now);
    await setAttemptStatus(database, attemptId, "queued", null);
    onRelease({ executionState: null, nextAttemptAt: null });
    return true;
  }
  if (result.state === "authorization_required" && result.challenge) {
    await saveBrowserChallenge(database, attemptId, result.challenge);
    await recordPublishingOperation(
      database,
      "publication_step_authorization_required",
      "publication_attempt",
      attemptId,
      { step, identity: executionIdentity(context, step, result) },
      now,
    );
    return true;
  }
  if (result.state === "connection_required") {
    await clearBrowserChallenge(database, attemptId, "awaiting_connection", result.reason);
    await recordBrowserFailure(database, context, step, result, now);
    return true;
  }
  if (result.state === "result_unknown") {
    await clearBrowserChallenge(database, attemptId, "result_unknown", result.reason);
    await recordBrowserFailure(database, context, step, result, now);
    return true;
  }
  if (result.state === "identity_mismatch") {
    await setAttemptStatus(database, attemptId, "failed", result.reason ?? "The browser target identity changed.");
    await recordBrowserFailure(database, context, step, result, now);
    return true;
  }
  if (step === "media_upload" && result.verified && Array.isArray(context.content.firstListingPadResourceIds)
    && !hasOrderedPadReceipts(context.content.firstListingPadResourceIds, result)) {
    const reason = "垫图上传凭证缺失或未按选择顺序置顶，已停止提交。";
    await setAttemptStatus(database, attemptId, "failed", reason);
    await recordBrowserFailure(database, context, step, { state: "mismatch", verified: false, reason }, now);
    return true;
  }
  if (!result.verified) {
    const reason = (result.mismatches ?? []).join(", ");
    await setAttemptStatus(database, attemptId, "failed", reason);
    await recordBrowserFailure(database, context, step, result, now);
    return true;
  }
  if (result.binding) {
    const mismatch = bindingMismatch(context, result.binding);
    if (mismatch) {
      await setAttemptStatus(database, attemptId, "failed", mismatch);
      await recordBrowserFailure(database, context, step, {
        state: "identity_mismatch",
        verified: false,
        reason: mismatch,
        ...(result.identity ? { identity: result.identity } : {}),
      }, now);
      return true;
    }
    await saveBrowserBinding(database, attemptId, result.binding);
    if (step === "editor_binding" && context.platform === "shein-us-marketplace"
      && result.binding.externalStoreId === "openapi" && result.binding.targetId?.startsWith("openapi:")) {
      await database.execute("UPDATE publication_attempts SET submission_mode = 'automatic' WHERE attempt_id = $1 AND history_removed_at IS NULL", [attemptId]);
    }
  }
  await completePublicationStep(database, attemptId, step, result.identity, now, result);
  await recordPublishingOperation(database, "publication_step_completed", "publication_attempt", attemptId, {
    step,
    ...flatExecutionIdentity(executionIdentity(context, step, result)),
    // 适配器在步骤成功时给出的说明也要留在证据里：例如包装数据缺项、本次填的是系统默认值。
    ...(result.reason ? { reason: result.reason } : {}),
  }, now);
  if (step === "manual_review") {
    await setAttemptStatus(database, attemptId, "awaiting_manual_submit", null);
    return true;
  }
  const next = nextPublicationStep(context.submissionMode, step);
  await setAttemptStatus(database, attemptId, "queued", null);
  if (next) await setCurrentStep(database, attemptId, next);
  return true;
}

function browserStepFor(
  context: AttemptContext,
): Exclude<PublicationStep, "automatic_submission" | "status_sync"> {
  if (context.currentStep && context.currentStep !== "automatic_submission" && context.currentStep !== "status_sync") {
    return context.currentStep;
  }
  return "editor_binding";
}

/**
 * 这一步之后该做什么。调度台用它展示“下一步”，worker 用它推进任务，
 * 所以两边共用同一份顺序而不是各写一遍。
 */
export function nextPublicationStep(
  submissionMode: string,
  step: PublicationStep,
): PublicationStep | null {
  const index = preSubmissionSteps.indexOf(step as typeof preSubmissionSteps[number]);
  if (index >= 0 && index < preSubmissionSteps.length - 1) return preSubmissionSteps[index + 1]!;
  if (index === preSubmissionSteps.length - 1) {
    return submissionMode === "automatic" ? "automatic_submission" : "manual_review";
  }
  if (step === "automatic_submission") return "status_sync";
  return null;
}

export function hasOrderedPadReceipts(ids: string[], result: BrowserActionResult) {
  const pads = ids.map(id => result.firstListingPads?.find(pad => pad.resourceId === id));
  if (ids.some(id => id.startsWith("library:"))) {
    return result.firstListingPads?.length === ids.length && pads.every(Boolean)
      && validPadGroups(pads as NonNullable<BrowserActionResult["firstListingPads"]>, result.firstListingGalleries ?? []);
  }
  if (ids.length !== 3 || result.firstListingPads?.length !== 3 || pads.some(pad => !pad?.platformImageId)
    || new Set(pads.map(pad => pad?.platformImageId)).size !== 3) return false;
  return pads.every((pad, index) => {
    const offset = pads.slice(0, index).filter(other => other?.color === pad!.color).length;
    const galleries = result.firstListingGalleries?.filter(gallery => gallery.color === pad!.color);
    return galleries?.length === 1 && galleries[0]!.platformImageIds[offset] === pad!.platformImageId;
  });
}

async function completePublicationStep(
  database: SchemaQueryable,
  attemptId: string,
  step: PublicationStep,
  identity: BrowserExecutionIdentity | undefined,
  now: Date,
  result?: BrowserActionResult,
): Promise<void> {
  await database.execute(`
    INSERT INTO publication_step_evidence (
      attempt_id, step, status, evidence_json, completed_at
    ) VALUES ($1, $2, 'completed', $3, $4)
    ON CONFLICT (attempt_id, step) DO UPDATE SET
      status = 'completed', evidence_json = excluded.evidence_json,
      completed_at = excluded.completed_at
  `, [attemptId, step, JSON.stringify({ ...(identity ? { identity } : {}),
    ...(result?.mediaUpload ? { mediaUpload: result.mediaUpload } : {}),
    ...(result?.firstListingPads ? { firstListingPads: result.firstListingPads } : {}),
    ...(result?.firstListingGalleries ? { firstListingGalleries: result.firstListingGalleries } : {}) }), now.toISOString()]);
}

async function readApiReceipts(database: SchemaQueryable, context: AttemptContext, step: PublicationStep) {
  if (context.bindingExternalStoreId !== "openapi" ||
      !["media_upload", "sku_verification", "manual_review", "automatic_submission"].includes(step)) return;
  // 同店同授权的失败快照可复用未替换的图片，提交阶段只允许读取本次已完成的证据。
  const row = await database.queryOne<{ evidence: string }>(`
    SELECT e.evidence_json AS evidence FROM publication_step_evidence e
    JOIN publication_attempts a ON a.attempt_id = e.attempt_id
    JOIN publication_attempts current_attempt ON current_attempt.attempt_id = $1
    WHERE e.step = 'media_upload' AND a.draft_id = current_attempt.draft_id
      AND a.binding_target_id = current_attempt.binding_target_id AND a.store_id = current_attempt.store_id
      AND ((a.attempt_id = $1 AND ($2 = 'media_upload' OR e.status = 'completed'))
        OR ($2 = 'media_upload' AND a.status = 'failed' AND a.current_step = 'media_upload'
          AND a.created_at < current_attempt.created_at AND a.submitted_at IS NULL))
    ORDER BY a.created_at DESC LIMIT 1`, [context.attemptId, step]);
  const receipts = row ? JSON.parse(row.evidence).mediaUpload?.receipts as Record<string, string> | undefined : undefined;
  return receipts ?? (step === "media_upload" ? {} : undefined);
}

async function readFirstListingUploadProgress(database: SchemaQueryable, attemptId: string) {
  const row = await database.queryOne<{ evidenceJson: string }>(`SELECT evidence_json AS "evidenceJson"
    FROM publication_step_evidence WHERE attempt_id = $1 AND step = 'media_upload' AND status = 'progressed'`, [attemptId]);
  return row ? (JSON.parse(row.evidenceJson) as { firstListingPads?: BrowserActionResult["firstListingPads"] }).firstListingPads : undefined;
}

async function saveFirstListingUploadProgress(database: SchemaQueryable, attemptId: string, result: BrowserActionResult, now: Date) {
  if (!result.firstListingPads?.length && !result.mediaUpload) return;
  const prior = await readFirstListingUploadProgress(database, attemptId);
  const pads = new Map([...(prior ?? []), ...(result.firstListingPads ?? [])].map((pad) => [pad.resourceId, pad]));
  await database.execute(`INSERT INTO publication_step_evidence (attempt_id, step, status, evidence_json, completed_at)
    VALUES ($1, 'media_upload', 'progressed', $2, $3)
    ON CONFLICT (attempt_id, step) DO UPDATE SET evidence_json = excluded.evidence_json, completed_at = excluded.completed_at
    WHERE publication_step_evidence.status = 'progressed'`,
  [attemptId, JSON.stringify({ firstListingPads: [...pads.values()], mediaUpload: result.mediaUpload }), now.toISOString()]);
}

async function recordBrowserFailure(
  database: SchemaQueryable,
  context: AttemptContext,
  step: PublicationStep,
  result: BrowserActionResult,
  now: Date,
): Promise<void> {
  await recordPublishingOperation(database, "publication_browser_failed", "publication_attempt", context.attemptId, {
    step,
    reason: result.reason ?? ((result.mismatches ?? []).join(", ") || "unknown"),
    identity: executionIdentity(context, step, result),
    ...(result.expectedIdentity ? { expectedIdentity: result.expectedIdentity } : {}),
    ...(result.observedIdentity ? { observedIdentity: result.observedIdentity } : {}),
  }, now, "failed");
}

async function recordStepWait(
  database: SchemaQueryable,
  context: AttemptContext,
  step: PublicationStep,
  result: BrowserActionResult,
  executionState: PublicationExecutionState,
  now: Date,
): Promise<void> {
  await recordPublishingOperation(database, "publication_step_deferred", "publication_attempt", context.attemptId, {
    step,
    executionState,
    reason: result.reason ?? "The browser resource is busy.",
    identity: executionIdentity(context, step, result),
  }, now);
}

/**
 * 媒体上传按「一个文件」推进：每个成功进度都留一条操作记录，
 * 调度台的最近进展时间和原因因此能反映当前颜色与槽位。
 */
async function recordStepProgress(
  database: SchemaQueryable,
  context: AttemptContext,
  step: PublicationStep,
  result: BrowserActionResult,
  now: Date,
): Promise<void> {
  await recordPublishingOperation(database, "publication_step_progress", "publication_attempt", context.attemptId, {
    step,
    reason: result.reason ?? "The step advanced one file.",
    identity: executionIdentity(context, step, result),
  }, now);
}

function executionIdentity(
  context: AttemptContext,
  step: PublicationStep,
  result?: BrowserActionResult,
): BrowserExecutionIdentity {
  const reported = result?.identity;
  const targetId = reported?.targetId ?? context.bindingTargetId ?? undefined;
  return {
    storeId: context.storeId,
    attemptId: context.attemptId,
    step,
    externalStoreId: reported?.externalStoreId ?? context.bindingExternalStoreId ?? context.storeId,
    platformStoreId: context.platformStoreId,
    ...(targetId ? { targetId } : {}),
    revisionId: context.revisionId,
    productCode: publicationProductCode(context.content) ?? "",
  };
}

function flatExecutionIdentity(identity: BrowserExecutionIdentity): Record<string, string> {
  return {
    storeId: identity.storeId,
    attemptId: identity.attemptId,
    step: identity.step,
    externalStoreId: identity.externalStoreId,
    platformStoreId: identity.platformStoreId,
    ...(identity.targetId ? { targetId: identity.targetId } : {}),
    revisionId: identity.revisionId,
    productCode: identity.productCode,
  };
}

async function runFormStep(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  context: AttemptContext,
  now: Date,
  onRelease: (release: ClaimRelease) => void,
): Promise<boolean> {
  const attemptId = context.attemptId;
  await setCurrentStep(database, attemptId, "browser_form");
  const verified = await withPublicationProfile(database, context.storeId, attemptId, now, () =>
    adapters[context.platform].fillAndVerify({
      attemptId,
      storeId: context.storeId,
      platformStoreId: context.platformStoreId,
      profileDirectory: targetStoreProfileDirectory(
        dataDir, context.platform, context.platformStoreId, context.storeId,
      ),
      categoryId: context.categoryId,
      content: context.content,
      maxPages: 2,
      submissionMode: context.submissionMode === "automatic" ? "automatic" : "manual",
      revisionId: context.revisionId,
      ...(publicationProductCode(context.content)
        ? { productCode: publicationProductCode(context.content)! }
        : {}),
    }));
  if (verified.state === "upload_busy") {
    onRelease(defer(now, "waiting_for_upload_dialog"));
    return true;
  }
  if (verified.state === "provider_busy") {
    onRelease(defer(now, "waiting_for_provider_switch"));
    return true;
  }
  if (verified.state === "identity_mismatch") {
    await setAttemptStatus(database, attemptId, "failed", verified.reason ?? "The browser target identity changed.");
    await recordPublishingOperation(database, "publication_identity_mismatch", "publication_attempt", attemptId, {
      reason: verified.reason ?? "unknown",
    }, now);
    return true;
  }
  if (verified.state === "authorization_required" && verified.challenge) {
    await saveBrowserChallenge(database, attemptId, verified.challenge);
    return true;
  }
  if (verified.state === "connection_required") {
    await clearBrowserChallenge(database, attemptId, "awaiting_connection", verified.reason);
    return true;
  }
  if (verified.state === "result_unknown") {
    await clearBrowserChallenge(database, attemptId, "result_unknown", verified.reason);
    return true;
  }
  if (!verified.verified) {
    await database.execute(
      "UPDATE publication_attempts SET status = 'failed', platform_reason = $1 WHERE attempt_id = $2 AND history_removed_at IS NULL",
      [(verified.mismatches ?? []).join(", "), attemptId],
    );
    await recordPublishingOperation(database, "publication_form_failed", "publication_attempt", attemptId, {
      mismatchCount: verified.mismatches?.length ?? 0,
    }, now);
    return true;
  }
  if (verified.binding) {
    // 浏览器绑定必须与这次认领的身份一致：
    const mismatch = bindingMismatch(context, verified.binding);
    if (mismatch) {
      await setAttemptStatus(database, attemptId, "failed", mismatch);
      await recordPublishingOperation(
        database, "publication_binding_mismatch", "publication_attempt", attemptId, { mismatch }, now,
      );
      return true;
    }
    await saveBrowserBinding(database, attemptId, verified.binding);
  }
  if (context.submissionMode === "manual") {
    await setAttemptStatus(database, attemptId, "awaiting_manual_submit");
    await recordPublishingOperation(database, "publication_form_verified", "publication_attempt", attemptId, {
      endpoint: "manual",
    }, now);
    return true;
  }
  // 自动终点：本周期只完成填表，提交留到下一个周期，步骤进度已经持久化。
  await setAttemptStatus(database, attemptId, "queued", null);
  await setCurrentStep(database, attemptId, "automatic_submission");
  return true;
}

async function runSubmissionStep(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  context: AttemptContext,
  now: Date,
  onRelease: (release: ClaimRelease) => void,
): Promise<boolean> {
  const attemptId = context.attemptId;
  await setAttemptStatus(database, attemptId, "submitting", null);
  const adapter = adapters[context.platform];
  const productCode = publicationProductCode(context.content) ?? "";
  const mediaReceipts = await readApiReceipts(database, context, "automatic_submission");
  const stepResult = adapter.runPublicationStep
    ? await withPublicationProfile(database, context.storeId, attemptId, now, () => adapter.runPublicationStep!({
      attemptId,
      ...(context.bindingExternalStoreId === "openapi" ? { openApiTarget: context.bindingTargetId ?? "" } : {}),
      ...(mediaReceipts ? { mediaReceipts } : {}),
      step: "automatic_submission",
      storeId: context.storeId,
      platformStoreId: context.platformStoreId,
      profileDirectory: targetStoreProfileDirectory(
        dataDir, context.platform, context.platformStoreId, context.storeId,
      ),
      categoryId: context.categoryId,
      content: context.content,
      revisionId: context.revisionId,
      productCode,
      submissionMode: "automatic",
      maxPages: 2,
    }), { skipProfileLease: context.bindingExternalStoreId === "openapi" })
    : undefined;
  if (stepResult && !isPublicationObservationStep(stepResult)) {
    if (stepResult.state === "connection_required") {
      await setAttemptStatus(database, attemptId, "awaiting_connection", stepResult.reason);
    } else {
      // 目标身份不一致或平台同步明确拒绝（未生成 SPU 的业务校验错误）可以直接定性为失败；
      // 其余异常可能发生在平台收单之后，只能记成结果未知，不能被当成可重试的失败。
      const confirmedFailed = stepResult.state === "identity_mismatch" || stepResult.state === "submission_rejected";
      await setAttemptStatus(
        database,
        attemptId,
        confirmedFailed ? "failed" : "result_unknown",
        stepResult.reason ?? ((stepResult.mismatches ?? []).join(", ") || "The automatic submission step failed."),
      );
    }
    await recordBrowserFailure(database, context, "automatic_submission", stepResult, now);
    return true;
  }
  const observation = stepResult
    ? publicationObservationFromStep(stepResult)
    : await withPublicationProfile(database, context.storeId, attemptId, now, () => adapter.submit({
      attemptId,
      storeId: context.storeId,
      platformStoreId: context.platformStoreId,
      profileDirectory: targetStoreProfileDirectory(
        dataDir, context.platform, context.platformStoreId, context.storeId,
      ),
      revisionId: context.revisionId,
      productCode,
      maxPages: 2,
    }));
  if (observation.state === "provider_busy") {
    await setAttemptStatus(database, attemptId, "queued", null);
    onRelease(defer(now, "waiting_for_provider_switch"));
    return true;
  }
  await applyObservation(database, attemptId, observation, now, true);
  await completePublicationStep(
    database,
    attemptId,
    "automatic_submission",
    executionIdentity(context, "automatic_submission", stepResult),
    now,
  );
  await recordPublishingOperation(database, "browser_submission_recorded", "publication_attempt", attemptId, {
    status: observation.state,
    step: "automatic_submission",
    ...flatExecutionIdentity(executionIdentity(context, "automatic_submission", stepResult)),
  }, now);
  return true;
}

function publicationObservationFromStep(result: BrowserActionResult): {
  state: "platform_processing" | "published" | "rejected" | "result_unknown" | "provider_busy" | "not_found";
  platformProductId?: string;
  reason?: string;
  skcNames?: string[];
} {
  if (result.state === "platform_processing" || result.state === "published" || result.state === "rejected" ||
    result.state === "result_unknown" || result.state === "provider_busy" || result.state === "not_found") {
    return {
      state: result.state,
      ...(result.platformProductId ? { platformProductId: result.platformProductId } : {}),
      ...(result.reason ? { reason: result.reason } : {}),
      ...(result.skcNames?.length ? { skcNames: result.skcNames } : {}),
    };
  }
  return {
    state: "result_unknown",
    reason: result.reason ?? ((result.mismatches ?? []).join(", ") || "The browser step returned no publication result."),
  };
}

function isPublicationObservationStep(result: BrowserActionResult): boolean {
  return result.state === "platform_processing" || result.state === "published" ||
    result.state === "rejected" || result.state === "result_unknown" ||
    result.state === "provider_busy" || result.state === "not_found";
}

function defer(now: Date, executionState: PublicationExecutionState): ClaimRelease {
  return {
    executionState,
    nextAttemptAt: new Date(now.getTime() + retryBackoffMs()).toISOString(),
  };
}

async function setAttemptStatus(
  database: SchemaQueryable,
  attemptId: string,
  status: string,
  reason?: string | null,
): Promise<void> {
  if (status === "awaiting_connection") await markAttemptStoreNeedsLogin(database, attemptId);
  if (reason === undefined) {
    await database.execute(
      "UPDATE publication_attempts SET status = $1 WHERE attempt_id = $2 AND history_removed_at IS NULL",
      [status, attemptId],
    );
    return;
  }
  await database.execute(
    "UPDATE publication_attempts SET status = $1, platform_reason = $2 WHERE attempt_id = $3 AND history_removed_at IS NULL",
    [status, reason, attemptId],
  );
}

async function setCurrentStep(
  database: SchemaQueryable,
  attemptId: string,
  step: PublicationStep | "browser_form",
): Promise<void> {
  await database.execute(
    "UPDATE publication_attempts SET current_step = $1 WHERE attempt_id = $2 AND history_removed_at IS NULL",
    [step, attemptId],
  );
}

async function currentStatus(database: SchemaQueryable, attemptId: string): Promise<string> {
  const row = await database.queryOne<{ status: string }>(
    "SELECT status FROM publication_attempts WHERE attempt_id = $1",
    [attemptId],
  );
  return row?.status ?? "unknown";
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "The browser step failed.";
}

function publicationProductCode(content: PublicationContent): string | undefined {
  const code = (content as { productCode?: { value?: unknown } }).productCode?.value;
  return typeof code === "string" && code.trim() ? code.trim() : undefined;
}

/**
 * 店铺服务回报的浏览器绑定必须和这次认领的身份一致：
 * 平台店铺 ID 防止复用的登录态落到别的店铺，修订和货号防止同一店铺里两个商品串填。
 */
function bindingMismatch(context: AttemptContext, binding: BrowserBinding): string | undefined {
  const target = binding.targetId ? ` (target ${binding.targetId})` : "";
  if (binding.platformStoreId && binding.platformStoreId !== context.platformStoreId) {
    return `The browser binding belongs to platform store ${binding.platformStoreId}${target}.`;
  }
  if (binding.revisionId && binding.revisionId !== context.revisionId) {
    return `The browser binding was established for revision ${binding.revisionId}${target}.`;
  }
  const productCode = publicationProductCode(context.content);
  if (binding.productCode && productCode && binding.productCode !== productCode) {
    return `The browser binding was established for product ${binding.productCode}${target}.`;
  }
  return undefined;
}

interface AttemptContext {
  attemptId: string;
  status: string;
  storeId: string;
  submissionMode: string;
  platformProductId: string | null;
  sourceProductId: string;
  submittedAt: string | null;
  platform: TargetPlatform;
  platformStoreId: string;
  connectionStatus: string;
  categoryId: string;
  revisionId: string;
  currentStep: PublicationStep | null;
  content: PublicationContent;
  browserChallengeId: string | null;
  browserChallengeExpiresAt: string | null;
  bindingExternalStoreId: string | null;
  bindingTargetId: string | null;
}

async function getAttemptContext(
  database: SchemaQueryable,
  attemptId: string,
): Promise<AttemptContext> {
  const row = await database.queryOne<{
    attemptId: string; status: string; storeId: string; submissionMode: string;
    revisionId: string; currentStep: string | null;
    platformProductId: string | null; submittedAt: string | null;
    platform: TargetPlatform; platformStoreId: string; connectionStatus: string;
    categoryId: string; contentJson: string; firstListingPlan: string | null;
    sourceProductId: string;
    browserChallengeId: string | null; browserChallengeExpiresAt: string | null;
    bindingExternalStoreId: string | null; bindingTargetId: string | null;
  }>(`
    SELECT a.attempt_id AS "attemptId", a.status, a.store_id AS "storeId",
      a.submission_mode AS "submissionMode", a.revision_id AS "revisionId",
      a.current_step AS "currentStep",
      a.platform_product_id AS "platformProductId", a.submitted_at AS "submittedAt",
      s.platform, s.platform_store_id AS "platformStoreId",
      s.connection_status AS "connectionStatus",
      t.category_id AS "categoryId", r.content_json AS "contentJson", f.plan_json AS "firstListingPlan",
      t.source_product_id AS "sourceProductId",
      a.browser_challenge_id AS "browserChallengeId",
      a.browser_challenge_expires_at AS "browserChallengeExpiresAt",
      a.binding_external_store_id AS "bindingExternalStoreId",
      a.binding_target_id AS "bindingTargetId"
    FROM publication_attempts a
    JOIN target_stores s ON s.store_id = a.store_id
    JOIN publishing_drafts d ON d.draft_id = a.draft_id
    JOIN placement_tasks t ON t.task_id = d.task_id
    JOIN draft_revisions r ON r.revision_id = a.revision_id
    LEFT JOIN first_listing_runs f ON f.attempt_id = a.attempt_id
    WHERE a.attempt_id = $1 AND a.history_removed_at IS NULL
  `, [attemptId]);
  if (!row) throw new PublishingRequestError("not_found", "The publication attempt does not exist.", 404);
  const content = JSON.parse(row.contentJson) as PublicationContent;
  if (!row.submittedAt && row.firstListingPlan && ["queued", "filling", "submitting"].includes(row.status)) {
    const ids = (JSON.parse(row.firstListingPlan) as FirstListingPlan).padResourceIds;
    content.firstListingPadResourceIds = ids;
    if (Array.isArray(content.media)) content.media = firstListingMedia(content.media, ids).initial;
  }
  return {
    ...row,
    currentStep: isPublicationStep(row.currentStep) ? row.currentStep : null,
    content,
  };
}

async function saveBrowserBinding(
  database: SchemaQueryable,
  attemptId: string,
  binding: BrowserBinding,
): Promise<void> {
  await database.execute(`
    UPDATE publication_attempts
    SET binding_external_store_id = $1, binding_platform_store_id = $2,
      binding_target_id = $3, binding_revision_id = $4, binding_product_code = $5
    WHERE attempt_id = $6 AND history_removed_at IS NULL
  `, [
    binding.externalStoreId, binding.platformStoreId, binding.targetId,
    binding.revisionId, binding.productCode, attemptId,
  ]);
}

function withBrowserBinding(row: Record<string, unknown>) {
  const {
    bindingExternalStoreId, bindingPlatformStoreId, bindingTargetId,
    bindingRevisionId, bindingProductCode, ...attempt
  } = row;
  // 没有固定到具体目标页面就不算绑定：空 targetId 不能对外宣称已绑定。
  const bound = typeof bindingTargetId === "string" && bindingTargetId.length > 0
    && typeof bindingExternalStoreId === "string" && bindingExternalStoreId.length > 0;
  return {
    ...attempt,
    browserBinding: bound ? {
      externalStoreId: bindingExternalStoreId as string,
      platformStoreId: bindingPlatformStoreId as string,
      targetId: bindingTargetId as string,
      revisionId: bindingRevisionId as string,
      productCode: bindingProductCode as string,
    } : null,
  };
}

/**
 * 排在更早的同店尝试后面的尝试对外显示为在等店铺通道；这只影响展示，不改写业务状态。
 */
export function executionStateExpression(): string {
  return `CASE WHEN a.status = 'queued'
      AND COALESCE(a.control_state, 'active') = 'active'
      AND EXISTS (
      SELECT 1 FROM publication_attempts earlier
      WHERE earlier.store_id = a.store_id
        AND earlier.history_removed_at IS NULL
        AND (
          earlier.status = 'filling'
          OR (earlier.status = 'queued' AND COALESCE(earlier.control_state, 'active') = 'active')
        )
        AND earlier.attempt_id <> a.attempt_id
        AND (earlier.created_at < a.created_at
          OR (earlier.created_at = a.created_at AND earlier.ctid < a.ctid))
    ) THEN 'waiting_for_store_lane' ELSE a.execution_state END AS "executionState"`;
}

async function saveBrowserChallenge(
  database: SchemaQueryable,
  attemptId: string,
  challenge: NonNullable<BrowserActionResult["challenge"]>,
): Promise<void> {
  const screenshotData = challenge.screenshotFilePath
    ? await readScreenshotDataUri(challenge.screenshotFilePath, 2 * 1024 * 1024)
    : null;
  await database.execute(`
    UPDATE publication_attempts SET status = 'awaiting_upload_authorization',
      browser_challenge_id = $1, browser_challenge_kind = $2,
      browser_challenge_message = $3, browser_challenge_screenshot = $4,
      browser_challenge_screenshot_data = $5,
      browser_challenge_expires_at = $6, platform_reason = NULL
    WHERE attempt_id = $7 AND history_removed_at IS NULL
  `, [
    challenge.challengeId, challenge.kind, challenge.message,
    challenge.screenshotFilePath ?? null, screenshotData, challenge.expiresAt, attemptId,
  ]);
}

async function clearBrowserChallenge(
  database: SchemaQueryable,
  attemptId: string,
  status: string,
  reason?: string,
): Promise<void> {
  if (status === "awaiting_connection") await markAttemptStoreNeedsLogin(database, attemptId);
  await database.execute(`
    UPDATE publication_attempts SET status = $1, platform_reason = $2,
      browser_challenge_id = NULL, browser_challenge_kind = NULL,
      browser_challenge_message = NULL, browser_challenge_screenshot = NULL,
      browser_challenge_screenshot_data = NULL,
      browser_challenge_expires_at = NULL
    WHERE attempt_id = $3 AND history_removed_at IS NULL
  `, [status, reason ?? null, attemptId]);
}

export async function getBrowserChallengeScreenshot(
  database: SchemaQueryable,
  attemptId: string,
): Promise<{ mimeType: string; body: Uint8Array } | null> {
  const row = await database.queryOne<{
    screenshotPath: string | null;
    screenshotData: string | null;
  }>(`
    SELECT browser_challenge_screenshot AS "screenshotPath",
      browser_challenge_screenshot_data AS "screenshotData"
    FROM publication_attempts
    WHERE attempt_id = $1 AND history_removed_at IS NULL
  `, [attemptId]);
  if (!row) return null;

  if (typeof row.screenshotData === "string") {
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(row.screenshotData);
    if (match) {
      const mimeType = match[1]!;
      const body = new Uint8Array(Buffer.from(match[2]!, "base64"));
      if (hasValidImageSignature(body, mimeType)) {
        return { mimeType, body };
      }
    }
  }

  if (typeof row.screenshotPath === "string") {
    return readLocalScreenshotFile(row.screenshotPath, 10 * 1024 * 1024);
  }
  return null;
}

const CHALLENGE_IMAGE_MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

async function readLocalScreenshotFile(
  filePath: string,
  maxBytes: number,
): Promise<{ mimeType: string; body: Uint8Array } | null> {
  if (!filePath || !isAbsolute(filePath)) return null;
  const mimeType = CHALLENGE_IMAGE_MIME_TYPES[extname(filePath).toLowerCase()];
  if (!mimeType) return null;
  try {
    const metadata = await stat(filePath);
    if (!metadata.isFile() || metadata.size > maxBytes) return null;
    const body = new Uint8Array(await readFile(filePath));
    if (!hasValidImageSignature(body, mimeType)) return null;
    return { mimeType, body };
  } catch {
    return null;
  }
}

async function readScreenshotDataUri(filePath: string, maxBytes: number): Promise<string | null> {
  const file = await readLocalScreenshotFile(filePath, maxBytes);
  if (!file) return null;
  return `data:${file.mimeType};base64,${Buffer.from(file.body).toString("base64")}`;
}

function hasValidImageSignature(file: Uint8Array, mimeType: string): boolean {
  if (mimeType === "image/png") {
    return file.length >= 8
      && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => file[index] === byte);
  }
  if (mimeType === "image/jpeg") {
    return file.length >= 2 && file[0] === 0xff && file[1] === 0xd8;
  }
  return file.length >= 12
    && new TextDecoder().decode(file.slice(0, 4)) === "RIFF"
    && new TextDecoder().decode(file.slice(8, 12)) === "WEBP";
}

async function markAttemptStoreNeedsLogin(database: SchemaQueryable, attemptId: string): Promise<void> {
  await database.execute(`
    UPDATE target_stores SET connection_status = 'needs_login'
    WHERE store_id = (
      SELECT store_id FROM publication_attempts WHERE attempt_id = $1
    )
  `, [attemptId]);
}

async function applyBrowserActionResult(
  database: SchemaQueryable,
  attemptId: string,
  result: BrowserActionResult,
): Promise<void> {
  if (result.verified) {
    await clearBrowserChallenge(database, attemptId, "queued");
  } else if (result.state === "authorization_required" && result.challenge) {
    await saveBrowserChallenge(database, attemptId, result.challenge);
  } else if (result.state === "connection_required") {
    await clearBrowserChallenge(database, attemptId, "awaiting_connection", result.reason ?? "Reconnect this store first.");
  } else if (result.state === "result_unknown") {
    await clearBrowserChallenge(database, attemptId, "result_unknown", result.reason ?? "The browser result is unknown.");
  } else if ((result.mismatches ?? []).some((item) => /authorization expired/i.test(item))) {
    // 授权过期（含店铺服务重启后丢失待确认挑战）不是发布失败：重新排队以生成新的授权挑战。
    await clearBrowserChallenge(database, attemptId, "queued");
  } else {
    await clearBrowserChallenge(database, attemptId, "failed", (result.mismatches ?? []).join(", "));
  }
}

function withBrowserChallenge(row: Record<string, unknown>) {
  const {
    browserChallengeId,
    browserChallengeKind,
    browserChallengeMessage,
    browserChallengeScreenshot,
    browserChallengeExpiresAt,
    ...attempt
  } = row;
  return {
    ...attempt,
    browserChallenge: typeof browserChallengeId === "string" ? {
      challengeId: browserChallengeId,
      kind: browserChallengeKind,
      message: browserChallengeMessage,
      ...(typeof browserChallengeScreenshot === "string"
        ? { screenshotFilePath: browserChallengeScreenshot }
        : {}),
      expiresAt: browserChallengeExpiresAt,
    } : null,
  };
}

async function withPublicationSteps(
  database: SchemaQueryable,
  attemptId: string,
  attempt: Record<string, unknown>,
) {
  const steps = await database.query<{ step: string; status: string }>(`
    SELECT step, status FROM publication_step_evidence
    WHERE attempt_id = $1 AND status = 'completed' ORDER BY completed_at, step
  `, [attemptId]);
  return { ...attempt, steps };
}

interface PublicationContent {
  title: { value: string };
  skus: Array<{ enabled: boolean; storeSku: string }>;
  [key: string]: unknown;
}

async function applyObservation(
  database: SchemaQueryable,
  attemptId: string,
  observation: { state: string; platformProductId?: string; reason?: string; skcNames?: string[] },
  now: Date,
  submitted = false,
): Promise<void> {
  await database.execute(`
    UPDATE publication_attempts SET status = $1, platform_product_id = COALESCE($2, platform_product_id),
      platform_reason = $3, last_synced_at = $4, submitted_at = COALESCE(submitted_at, $5)
    WHERE attempt_id = $6 AND history_removed_at IS NULL
  `, [
    observation.state, observation.platformProductId ?? null, observation.reason ?? null,
    now.toISOString(), submitted ? now.toISOString() : null, attemptId,
  ]);
  await database.execute(`
    INSERT INTO publication_observations (
      observation_id, attempt_id, status, platform_product_id, reason, observed_at
    ) VALUES ($1, $2, $3, $4, $5, $6)
  `, [
    randomUUID(), attemptId, observation.state, observation.platformProductId ?? null,
    observation.reason ?? null, now.toISOString(),
  ]);
  if (observation.skcNames?.length) {
    await recordFirstListingSkcNames(database, attemptId, observation.skcNames);
  }
}
