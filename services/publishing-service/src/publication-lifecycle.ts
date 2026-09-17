import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { PublishingAdapters, TargetPlatform } from "./publishing-browser.js";
import {
  PublishingRequestError,
  targetStoreProfileDirectory,
  withTargetStoreProfile,
} from "./target-store.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import { hashJson } from "./json-hash.js";
import {
  addSqliteColumnIfMissing,
} from "@commerce/service-runtime";
import { settlePendingPublicationControls, settlePublicationControl } from "./publication-control.js";
import { isPostgresDatabase } from "@commerce/service-runtime/service-database";
import {
  isPublicationStep,
  type BrowserExecutionIdentity,
  type PublicationStep,
} from "@commerce/publishing-contracts";
import type { BrowserActionResult, BrowserBinding } from "./publishing-browser.js";
export type { PublicationStep } from "@commerce/publishing-contracts";

/**
 * 发布尝试的对外投影。读取路径共用同一份列清单，避免两处 SELECT 各写一遍后走样。
 */
const attemptColumns = `
  a.attempt_id AS attemptId, a.draft_id AS draftId, a.revision_id AS revisionId,
  a.store_id AS storeId, a.submission_mode AS submissionMode, a.status,
  a.current_step AS currentStep, a.next_attempt_at AS nextAttemptAt,
  a.heartbeat_at AS heartbeatAt, a.locked_by AS lockedBy,
  ${executionStateExpression()},
  a.platform_product_id AS platformProductId, a.platform_reason AS platformReason,
  a.browser_challenge_id AS browserChallengeId,
  a.browser_challenge_kind AS browserChallengeKind,
  a.browser_challenge_message AS browserChallengeMessage,
  a.browser_challenge_screenshot AS browserChallengeScreenshot,
  a.browser_challenge_expires_at AS browserChallengeExpiresAt,
  a.binding_external_store_id AS bindingExternalStoreId,
  a.binding_platform_store_id AS bindingPlatformStoreId,
  a.binding_target_id AS bindingTargetId,
  a.binding_revision_id AS bindingRevisionId,
  a.binding_product_code AS bindingProductCode,
  a.submitted_at AS submittedAt, a.last_synced_at AS lastSyncedAt, a.created_at AS createdAt`;

export function migratePublicationLifecycle(database: DatabaseSync): void {
  database.exec(`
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
    ) STRICT;
    CREATE TABLE IF NOT EXISTS publication_observations (
      observation_id TEXT PRIMARY KEY,
      attempt_id TEXT NOT NULL REFERENCES publication_attempts(attempt_id),
      status TEXT NOT NULL,
      platform_product_id TEXT,
      reason TEXT,
      observed_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS publication_step_evidence (
      attempt_id TEXT NOT NULL REFERENCES publication_attempts(attempt_id),
      step TEXT NOT NULL,
      status TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      completed_at TEXT NOT NULL,
      PRIMARY KEY (attempt_id, step)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS publication_attempts_store_status_idx
      ON publication_attempts(store_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS publication_observations_attempt_time_idx
      ON publication_observations(attempt_id, observed_at DESC);
  `);
  addSqliteColumnIfMissing(database, "publication_attempts", "browser_challenge_id", "TEXT");
  addSqliteColumnIfMissing(database, "publication_attempts", "browser_challenge_kind", "TEXT");
  addSqliteColumnIfMissing(database, "publication_attempts", "browser_challenge_message", "TEXT");
  addSqliteColumnIfMissing(database, "publication_attempts", "browser_challenge_screenshot", "TEXT");
  addSqliteColumnIfMissing(database, "publication_attempts", "browser_challenge_expires_at", "TEXT");
  // 调度器状态与业务状态分开保存：业务状态表达发布进度，下面的列只表达
  // 谁在执行、执行到哪一步、下次何时可以再领取，以及为什么在等待资源。
  addSqliteColumnIfMissing(database, "publication_attempts", "current_step", "TEXT");
  addSqliteColumnIfMissing(database, "publication_attempts", "execution_state", "TEXT");
  // 控制状态（暂停/继续/结束）与业务状态并存：业务状态描述发布进度，
  // 控制状态描述运营人员是否要求停止继续执行，两者不互相覆盖。
  addSqliteColumnIfMissing(database, "publication_attempts", "control_state", "TEXT");
  // 货号是运营人员的重复发布判断维度；在绑定时固化，避免每次查询解析修订内容。
  addSqliteColumnIfMissing(database, "publication_attempts", "product_code", "TEXT");
  // 发布历史的软删除标记：保留尝试、步骤证据和审计，只解除本地重复发布限制。
  addSqliteColumnIfMissing(database, "publication_attempts", "history_removed_at", "TEXT");
  database.exec(`
    DROP INDEX IF EXISTS publication_attempts_draft_revision_unique;
    -- 同一草稿修订默认只保留一条有效尝试；已结束或已从历史移除的尝试不再占用这个身份，
    -- 这样“删除历史后重新发布”才能创建全新尝试，而不是复用旧记录。
    CREATE UNIQUE INDEX IF NOT EXISTS publication_attempts_live_revision_unique
      ON publication_attempts(draft_id, revision_id)
      WHERE history_removed_at IS NULL AND status <> 'cancelled';
    CREATE INDEX IF NOT EXISTS publication_attempts_product_code_idx
      ON publication_attempts(store_id, product_code, history_removed_at);
  `);
  backfillPublicationProductCodes(database);
  addSqliteColumnIfMissing(database, "publication_attempts", "locked_by", "TEXT");
  addSqliteColumnIfMissing(database, "publication_attempts", "locked_at", "TEXT");
  addSqliteColumnIfMissing(database, "publication_attempts", "heartbeat_at", "TEXT");
  addSqliteColumnIfMissing(database, "publication_attempts", "next_attempt_at", "TEXT");
  // 浏览器执行绑定：首次进入编辑器时由店铺服务返回，这里只做查询与比对。
  addSqliteColumnIfMissing(database, "publication_attempts", "binding_external_store_id", "TEXT");
  addSqliteColumnIfMissing(database, "publication_attempts", "binding_platform_store_id", "TEXT");
  addSqliteColumnIfMissing(database, "publication_attempts", "binding_target_id", "TEXT");
  addSqliteColumnIfMissing(database, "publication_attempts", "binding_revision_id", "TEXT");
  addSqliteColumnIfMissing(database, "publication_attempts", "binding_product_code", "TEXT");
  database.exec(`
    CREATE INDEX IF NOT EXISTS publication_attempts_claim_idx
      ON publication_attempts(status, next_attempt_at, created_at);
  `);
}

export function confirmPublication(
  database: DatabaseSync,
  draftId: string,
  idempotencyKey: string,
  body: unknown,
  now: Date,
) {
  if ((body as { confirmed?: unknown })?.confirmed !== true) {
    throw new PublishingRequestError("publication_confirmation_required", "Confirm this revision explicitly.", 400);
  }
  const draft = database.prepare(`
    SELECT d.status, d.current_revision_id AS revisionId, r.content_json AS contentJson,
      t.store_id AS storeId, s.submission_mode AS submissionMode,
      r.content_hash AS contentHash
    FROM publishing_drafts d
    JOIN placement_tasks t ON t.task_id = d.task_id
    JOIN target_stores s ON s.store_id = t.store_id
    JOIN draft_revisions r ON r.revision_id = d.current_revision_id
    WHERE d.draft_id = ?
  `).get(draftId) as {
    status: string; revisionId: string; storeId: string;
    submissionMode: string; contentHash: string; contentJson: string;
  } | undefined;
  if (!draft) throw new PublishingRequestError("not_found", "The draft does not exist.", 404);
  const openingManualEditor = (body as { openEditor?: unknown })?.openEditor === true
    && draft.submissionMode === "manual";
  if (draft.status !== "ready" && !openingManualEditor) {
    throw new PublishingRequestError("draft_not_ready", "The current draft revision is not ready.", 409);
  }
  const requestHash = hashJson({ draftId, revisionId: draft.revisionId, contentHash: draft.contentHash });
  const existing = database.prepare(`
    SELECT attempt_id AS attemptId, request_hash AS requestHash
    FROM publication_attempts WHERE idempotency_key = ?
  `).get(idempotencyKey) as { attemptId: string; requestHash: string } | undefined;
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new PublishingRequestError("idempotency_key_reused", "The idempotency key was reused.", 409);
    }
    return { attemptId: requeueRetryableAttempt(database, existing.attemptId), idempotent: true };
  }
  const existingRevision = findLiveRevisionAttempt(database, draftId, draft.revisionId);
  if (existingRevision) {
    return { attemptId: requeueRetryableAttempt(database, existingRevision.attemptId), idempotent: true };
  }
  const attemptId = randomUUID();
  const inserted = database.prepare(`
    INSERT INTO publication_attempts (
      attempt_id, draft_id, revision_id, store_id, idempotency_key,
      request_hash, submission_mode, status, product_code, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)
    ON CONFLICT DO NOTHING
  `).run(
    attemptId, draftId, draft.revisionId, draft.storeId, idempotencyKey,
    requestHash, draft.submissionMode,
    normalizeProductCode(productCodeFromContent(draft.contentJson)), now.toISOString(),
  );
  if (inserted.changes === 1) return { attemptId, idempotent: false };
  // 并发确认时唯一索引只放一条进来；另一个请求收敛到赢家，不会产生第二条有效尝试。
  const winner = findLiveRevisionAttempt(database, draftId, draft.revisionId);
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

function findLiveRevisionAttempt(
  database: DatabaseSync,
  draftId: string,
  revisionId: string,
): { attemptId: string } | undefined {
  return database.prepare(`
    SELECT attempt_id AS attemptId FROM publication_attempts
    WHERE draft_id = ? AND revision_id = ?
      AND history_removed_at IS NULL AND status <> 'cancelled'
    LIMIT 1
  `).get(draftId, revisionId) as { attemptId: string } | undefined;
}

/** 历史列上线前的尝试也要能按货号查询，否则旧记录会在发布历史里失去身份。 */
export function backfillPublicationProductCodes(database: DatabaseSync): void {
  const rows = database.prepare(`
    SELECT a.attempt_id AS attemptId, r.content_json AS contentJson
    FROM publication_attempts a
    JOIN draft_revisions r ON r.revision_id = a.revision_id
    WHERE a.product_code IS NULL
  `).all() as unknown as Array<{ attemptId: string; contentJson: string }>;
  const update = database.prepare("UPDATE publication_attempts SET product_code = ? WHERE attempt_id = ?");
  for (const row of rows) update.run(normalizeProductCode(productCodeFromContent(row.contentJson)), row.attemptId);
}

/**
 * 一份草稿 revision 只保留一条尝试记录，再次确认同一次发布时复用它。
 * awaiting_connection 是店铺会话没建立起来就中断，failed / rejected 是提交没有成功过，
 * 这三种状态都要重新排队：否则界面会显示「已启动」，但浏览器不会重新打开，用户只看到没反应。
 * 已经开始提交或已有结果的尝试（queued/filling/submitting/result_unknown/published 等）不动。
 */
function requeueRetryableAttempt(database: DatabaseSync, attemptId: string): string {
  database.prepare(`
    UPDATE publication_attempts SET status = 'queued', platform_reason = NULL,
      current_step = NULL, execution_state = NULL, next_attempt_at = NULL,
      locked_by = NULL, locked_at = NULL, heartbeat_at = NULL
    WHERE attempt_id = ? AND status IN ('awaiting_connection', 'failed', 'rejected')
  `).run(attemptId);
  return attemptId;
}

export function getPublicationAttempt(database: DatabaseSync, attemptId: string) {
  const row = database.prepare(`
    SELECT ${attemptColumns}
    FROM publication_attempts a WHERE a.attempt_id = ?
  `).get(attemptId);
  if (!row) throw new PublishingRequestError("not_found", "The publication attempt does not exist.", 404);
  return withPublicationSteps(
    database,
    attemptId,
    withBrowserChallenge(withBrowserBinding(row as Record<string, unknown>)),
  );
}

export function listPublicationAttempts(
  database: DatabaseSync,
  filters: { storeId?: string | null; status?: string | null; limit?: number },
) {
  const clauses: string[] = [];
  const values: Array<string | number> = [];
  if (filters.storeId) { clauses.push("a.store_id = ?"); values.push(filters.storeId); }
  if (filters.status) { clauses.push("a.status = ?"); values.push(filters.status); }
  const requestedLimit = filters.limit ?? 100;
  values.push(Number.isFinite(requestedLimit)
    ? Math.min(500, Math.max(1, requestedLimit))
    : 100);
  return database.prepare(`
    SELECT ${attemptColumns}
    FROM publication_attempts a
    ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
    ORDER BY a.created_at DESC, a.rowid DESC LIMIT ?
  `).all(...values).map((row) => {
    const raw = row as Record<string, unknown>;
    const attempt = withBrowserChallenge(withBrowserBinding(raw));
    return withPublicationSteps(database, String(raw.attemptId), attempt);
  });
}

export async function confirmBrowserAuthorization(
  database: DatabaseSync,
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
  const context = getAttemptContext(database, attemptId);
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
    clearBrowserChallenge(database, attemptId, "queued");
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
  const result = await withTargetStoreProfile(database, context.storeId, now, () =>
    adapter.confirmAuthorization!({
      storeId: context.storeId,
      platformStoreId: context.platformStoreId,
      profileDirectory: targetStoreProfileDirectory(
        dataDir, context.platform, context.platformStoreId, context.storeId,
      ),
      challengeId: input.challengeId as string,
      maxPages: 2,
    }));
  applyBrowserActionResult(database, attemptId, result);
  return getPublicationAttempt(database, attemptId);
}

export function recordManualResult(
  database: DatabaseSync,
  attemptId: string,
  body: unknown,
  now: Date,
) {
  const input = body as { state?: unknown; platformProductId?: unknown; reason?: unknown };
  if (!["platform_processing", "result_unknown"].includes(String(input.state))) {
    throw new PublishingRequestError("invalid_request", "Record processing or result_unknown.", 400);
  }
  const result = database.prepare(`
    UPDATE publication_attempts SET status = ?, platform_product_id = ?,
      platform_reason = ?, submitted_at = ?
    WHERE attempt_id = ? AND status = 'awaiting_manual_submit'
  `).run(
    String(input.state), typeof input.platformProductId === "string" ? input.platformProductId : null,
    typeof input.reason === "string" ? input.reason : null, now.toISOString(), attemptId,
  );
  if (result.changes !== 1) throw new PublishingRequestError("attempt_not_waiting_manual", "The attempt is not waiting for manual submission.", 409);
  return getPublicationAttempt(database, attemptId);
}

export async function syncPublicationAttempt(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  attemptId: string,
  now: Date,
) {
  const context = getAttemptContext(database, attemptId);
  if (!["platform_processing", "result_unknown", "rejected"].includes(context.status)) {
    throw new PublishingRequestError("attempt_not_syncable", "The attempt is not awaiting platform status.", 409);
  }
  if (context.connectionStatus !== "connected") {
    throw new PublishingRequestError("store_connection_required", "Reconnect this store first.", 409);
  }
  setCurrentStep(database, attemptId, "status_sync");
  const adapter = adapters[context.platform];
  const productCode = publicationProductCode(context.content) ?? "";
  const stepResult = adapter.runPublicationStep
    ? await withTargetStoreProfile(database, context.storeId, now, () => adapter.runPublicationStep!({
      attemptId,
      step: "status_sync",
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
    recordBrowserFailure(database, context, "status_sync", stepResult, now);
    throw new PublishingRequestError(
      stepResult.state === "identity_mismatch" ? "store_identity_mismatch" : "status_sync_failed",
      stepResult.reason ?? ((stepResult.mismatches ?? []).join(", ") || "The browser status step failed."),
      409,
    );
  }
  const observation = stepResult
    ? publicationObservationFromStep(stepResult)
    : await withTargetStoreProfile(database, context.storeId, now, () => adapter.syncStatus({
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
    completePublicationStep(database, attemptId, "status_sync", executionIdentity(context, "status_sync", stepResult), now);
    return { ...getPublicationAttempt(database, attemptId), reconciliation: "not_found" };
  }
  applyObservation(database, attemptId, observation, now);
  completePublicationStep(database, attemptId, "status_sync", executionIdentity(context, "status_sync", stepResult), now);
  return getPublicationAttempt(database, attemptId);
}

export function setSubmissionMode(
  database: DatabaseSync,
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
    const eligible = database.prepare(`
      SELECT attempt_id AS attemptId FROM publication_attempts
      WHERE store_id = ? AND submission_mode = 'manual' AND status = 'published'
        AND submitted_at IS NOT NULL AND last_synced_at IS NOT NULL LIMIT 1
    `).get(storeId) as { attemptId: string } | undefined;
    if (!eligible) throw new PublishingRequestError("automatic_endpoint_gate_not_met", "Complete one manual published loop first.", 409);
    gateAttemptId = eligible.attemptId;
  }
  const result = database.prepare(`
    UPDATE target_stores SET submission_mode = ? WHERE store_id = ?
  `).run(input.mode, storeId);
  if (result.changes !== 1) throw new PublishingRequestError("not_found", "The store does not exist.", 404);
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
export function claimDuePublications(
  database: DatabaseSync,
  owner: string,
  now: Date,
  limit = publicationConcurrency(),
): ClaimedPublication[] {
  const nowIso = now.toISOString();
  const staleBefore = new Date(now.getTime() - claimLeaseMs()).toISOString();
  database.exec("BEGIN IMMEDIATE;");
  try {
    // PostgreSQL 的普通 BEGIN 不会像 SQLite BEGIN IMMEDIATE 一样串行化写入者，
    // 因此用事务级 advisory lock 保护同一份全局容量。
    if (isPostgresDatabase(database)) {
      database.exec("SELECT pg_advisory_xact_lock(hashtext('publication-attempt-claims'));");
    }
    const liveClaims = database.prepare(`
      SELECT COUNT(DISTINCT store_id) AS count FROM publication_attempts
      WHERE locked_by IS NOT NULL AND COALESCE(heartbeat_at, locked_at) > ?
    `).get(staleBefore) as { count: number } | undefined;
    const available = Math.max(0, limit - Number(liveClaims?.count ?? 0));
    if (!available) {
      database.exec("COMMIT;");
      return [];
    }
    const candidates = database.prepare(`
      SELECT a.attempt_id AS attemptId, a.store_id AS storeId
      FROM publication_attempts a
      WHERE a.status = 'queued'
        AND COALESCE(a.control_state, 'active') = 'active'
        AND (a.next_attempt_at IS NULL OR a.next_attempt_at <= ?)
        AND NOT EXISTS (
          SELECT 1 FROM publication_attempts earlier
          WHERE earlier.store_id = a.store_id AND earlier.status = 'queued'
            AND (earlier.created_at < a.created_at
              OR (earlier.created_at = a.created_at AND earlier.rowid < a.rowid))
        )
        AND NOT EXISTS (
          SELECT 1 FROM publication_attempts busy
          WHERE busy.store_id = a.store_id AND busy.locked_by IS NOT NULL
            AND COALESCE(busy.heartbeat_at, busy.locked_at) > ?
        )
      ORDER BY a.created_at, a.rowid LIMIT ?
    `).all(nowIso, staleBefore, available) as unknown as ClaimedPublication[];
    const claim = database.prepare(`
      UPDATE publication_attempts
      SET locked_by = ?, locked_at = ?, heartbeat_at = ?, execution_state = 'running'
      WHERE attempt_id = ? AND status = 'queued'
        AND COALESCE(control_state, 'active') = 'active'
        AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
        AND (locked_by IS NULL OR COALESCE(heartbeat_at, locked_at) <= ?)
        AND NOT EXISTS (
          SELECT 1 FROM publication_attempts earlier
          WHERE earlier.store_id = publication_attempts.store_id
            AND earlier.status = 'queued'
            AND (earlier.created_at < publication_attempts.created_at
              OR (earlier.created_at = publication_attempts.created_at
                AND earlier.rowid < publication_attempts.rowid))
        )
        AND NOT EXISTS (
          SELECT 1 FROM publication_attempts busy
          WHERE busy.store_id = publication_attempts.store_id
            AND busy.attempt_id <> publication_attempts.attempt_id
            AND busy.locked_by IS NOT NULL
            AND COALESCE(busy.heartbeat_at, busy.locked_at) > ?
        )
    `);
    const claimed: ClaimedPublication[] = [];
    for (const candidate of candidates) {
      if (claim.run(
        owner, nowIso, nowIso, candidate.attemptId, nowIso, staleBefore, staleBefore,
      ).changes === 1) {
        claimed.push(candidate);
      }
    }
    database.exec("COMMIT;");
    return claimed;
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
}

interface ClaimRelease {
  executionState?: PublicationExecutionState | null;
  nextAttemptAt?: string | null;
}

/** 每条结束路径都清空 claim 归属，店铺通道不会因为某次异常永久泄漏。 */
function releasePublicationClaim(
  database: DatabaseSync,
  attemptId: string,
  owner: string,
  release: ClaimRelease = {},
): void {
  database.prepare(`
    UPDATE publication_attempts
    SET locked_by = NULL, locked_at = NULL, heartbeat_at = NULL,
      execution_state = ?, next_attempt_at = ?
    WHERE attempt_id = ? AND locked_by = ?
  `).run(release.executionState ?? null, release.nextAttemptAt ?? null, attemptId, owner);
}

/** 长浏览器步骤期间持续刷新心跳，健康工作不会被当成陈旧 claim 回收。 */
function startClaimHeartbeat(
  database: DatabaseSync,
  attemptId: string,
  owner: string,
  now: Date,
): () => void {
  const refresh = (at: Date) => {
    database.prepare(`
      UPDATE publication_attempts SET heartbeat_at = ?
      WHERE attempt_id = ? AND locked_by = ?
    `).run(at.toISOString(), attemptId, owner);
  };
  refresh(now);
  const interval = setInterval(
    () => refresh(new Date()),
    positiveNumberFromEnv("PUBLICATION_HEARTBEAT_MS", heartbeatDefaultMs),
  );
  interval.unref?.();
  return () => clearInterval(interval);
}

/**
 * 只回收真正陈旧的 claim，而不是在进程启动时把所有 filling 行重置一遍：
 * 另一个仍存活的 worker 的进行中工作不能被抢走。提交前的陈旧工作可以安全重排队；
 * 已经进入提交流程的陈旧工作可能到达过 SHEIN，只能标成结果未知，不能自动重试。
 */
export function recoverInterruptedPublications(database: DatabaseSync, now: Date = new Date()): void {
  const staleBefore = new Date(now.getTime() - claimLeaseMs()).toISOString();
  const stale = "locked_by IS NOT NULL AND COALESCE(heartbeat_at, locked_at) <= ?";
  // 进程崩溃时仍挂在任务上的暂停/结束请求不能在陈旧 claim 清掉后失去收尾机会。
  database.prepare(`
    UPDATE publication_attempts
    SET locked_by = NULL, locked_at = NULL, heartbeat_at = NULL
    WHERE ${stale} AND COALESCE(control_state, 'active') IN ('pause_requested', 'cancel_requested')
  `).run(staleBefore);
  database.prepare(`
    UPDATE publication_attempts
    SET status = 'queued', platform_reason = NULL, execution_state = NULL,
      locked_by = NULL, locked_at = NULL, heartbeat_at = NULL, next_attempt_at = NULL
    WHERE ${stale} AND status IN ('queued', 'filling')
  `).run(staleBefore);
  database.prepare(`
    UPDATE publication_attempts
    SET status = 'result_unknown', platform_reason = ?, execution_state = NULL,
      locked_by = NULL, locked_at = NULL, heartbeat_at = NULL
    WHERE ${stale} AND status = 'submitting'
  `).run("The worker stopped while the platform submission was in flight.", staleBefore);
  settlePendingPublicationControls(database, now);
}

export async function processPublicationBatch(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  now: Date,
  owner: string = randomUUID(),
): Promise<boolean> {
  recoverInterruptedPublications(database, now);
  const claimed = claimDuePublications(database, owner, now);
  if (!claimed.length) return false;
  // 一家店铺失败不能取消另一家店铺的状态持久化，所以按店铺分别收敛。
  const results = await Promise.allSettled(claimed.map((claim) =>
    processClaimedPublication(database, dataDir, adapters, claim, owner, now)));
  let progressed = false;
  results.forEach((result, index) => {
    progressed = true;
    if (result.status === "fulfilled") return;
    const attemptId = claimed[index]!.attemptId;
    setAttemptStatus(database, attemptId, "failed", errorMessage(result.reason));
    releasePublicationClaim(database, attemptId, owner);
    recordPublishingOperation(database, "publication_browser_failed", "publication_attempt", attemptId, {
      status: "failed",
      reason: errorMessage(result.reason),
    }, now);
  });
  return progressed;
}

/**
 * 推进一家店铺的一个步骤。整个函数只有一条收尾路径（finally 里释放 claim），
 * 所以完成、失败、阻塞和等待资源都不会留下泄漏的店铺通道。
 */
async function processClaimedPublication(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  claim: ClaimedPublication,
  owner: string,
  now: Date,
): Promise<boolean> {
  const attemptId = claim.attemptId;
  const context = getAttemptContext(database, attemptId);
  let release: ClaimRelease = {};
  const stopHeartbeat = startClaimHeartbeat(database, attemptId, owner, now);
  try {
    if (context.connectionStatus !== "connected") {
      setAttemptStatus(database, attemptId, "awaiting_connection", "Reconnect this store first.");
      return true;
    }
    if (context.currentStep === "automatic_submission") {
      return await runSubmissionStep(database, dataDir, adapters, context, now, (next) => {
        release = next;
      });
    }
    if (adapters[context.platform].runPublicationStep) {
      return await runDurableBrowserStep(database, dataDir, adapters, context, now, (next) => {
        release = next;
      });
    }
    return await runFormStep(database, dataDir, adapters, context, now, (next) => {
      release = next;
    });
  } catch (error) {
    if (error instanceof PublishingRequestError && error.code === "store_profile_busy") {
      // 店铺档案租约是纵深防御；真正的排序由店铺通道和 claim 负责。
      setAttemptStatus(database, attemptId, "queued", null);
      release = defer(now, "waiting_for_store_lane");
      return true;
    }
    // 已经进入提交流程的失败可能是平台已经收单，只能记成结果未知。
    const failed = currentStatus(database, attemptId) === "submitting" ? "result_unknown" : "failed";
    setAttemptStatus(database, attemptId, failed, errorMessage(error));
    recordPublishingOperation(database, "publication_browser_failed", "publication_attempt", attemptId, {
      status: failed,
      reason: errorMessage(error),
    }, now);
    return true;
  } finally {
    stopHeartbeat();
    releasePublicationClaim(database, attemptId, owner, release);
    // claim 释放后才算安全停点：这里把挂起的暂停/结束请求落成稳定状态。
    settlePublicationControl(database, attemptId, now);
  }
}

async function runDurableBrowserStep(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  context: AttemptContext,
  now: Date,
  onRelease: (release: ClaimRelease) => void,
): Promise<boolean> {
  const attemptId = context.attemptId;
  const step = browserStepFor(context);
  setCurrentStep(database, attemptId, step);
  const productCode = publicationProductCode(context.content) ?? "";
  const result = await withTargetStoreProfile(database, context.storeId, now, () =>
    adapters[context.platform].runPublicationStep!({
      attemptId,
      step,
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
      productCode,
    }));
  if (result.state === "upload_busy") {
    onRelease(defer(now, "waiting_for_upload_dialog"));
    recordStepWait(database, context, step, result, "waiting_for_upload_dialog", now);
    return true;
  }
  if (result.state === "provider_busy") {
    onRelease(defer(now, "waiting_for_provider_switch"));
    recordStepWait(database, context, step, result, "waiting_for_provider_switch", now);
    return true;
  }
  // 命令超时是外部资源的可重试等待：保留当前步骤，退避后从页面已落位结果继续。
  if (result.state === "resource_timeout") {
    onRelease(defer(now, "waiting_for_upload_dialog"));
    recordStepWait(database, context, step, result, "waiting_for_upload_dialog", now);
    return true;
  }
  // 有界的媒体进度单元：这一步确实完成了一个文件，但整个步骤还没完成。
  // 保持当前步骤并立刻重新排队，让长任务在调度台持续有可见进展。
  if (result.state === "progressed") {
    recordStepProgress(database, context, step, result, now);
    setAttemptStatus(database, attemptId, "queued", null);
    onRelease({ executionState: null, nextAttemptAt: null });
    return true;
  }
  if (result.state === "authorization_required" && result.challenge) {
    saveBrowserChallenge(database, attemptId, result.challenge);
    recordPublishingOperation(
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
    clearBrowserChallenge(database, attemptId, "awaiting_connection", result.reason);
    recordBrowserFailure(database, context, step, result, now);
    return true;
  }
  if (result.state === "result_unknown") {
    clearBrowserChallenge(database, attemptId, "result_unknown", result.reason);
    recordBrowserFailure(database, context, step, result, now);
    return true;
  }
  if (result.state === "identity_mismatch") {
    setAttemptStatus(database, attemptId, "failed", result.reason ?? "The browser target identity changed.");
    recordBrowserFailure(database, context, step, result, now);
    return true;
  }
  if (!result.verified) {
    const reason = (result.mismatches ?? []).join(", ");
    setAttemptStatus(database, attemptId, "failed", reason);
    recordBrowserFailure(database, context, step, result, now);
    return true;
  }
  if (result.binding) {
    const mismatch = bindingMismatch(context, result.binding);
    if (mismatch) {
      setAttemptStatus(database, attemptId, "failed", mismatch);
      recordBrowserFailure(database, context, step, {
        state: "identity_mismatch",
        verified: false,
        reason: mismatch,
        ...(result.identity ? { identity: result.identity } : {}),
      }, now);
      return true;
    }
    saveBrowserBinding(database, attemptId, result.binding);
  }
  completePublicationStep(database, attemptId, step, result.identity, now);
  recordPublishingOperation(database, "publication_step_completed", "publication_attempt", attemptId, {
    step,
    ...flatExecutionIdentity(executionIdentity(context, step, result)),
    // 适配器在步骤成功时给出的说明也要留在证据里：例如包装数据缺项、本次填的是系统默认值。
    ...(result.reason ? { reason: result.reason } : {}),
  }, now);
  if (step === "manual_review") {
    setAttemptStatus(database, attemptId, "awaiting_manual_submit", null);
    return true;
  }
  const next = nextPublicationStep(context.submissionMode, step);
  setAttemptStatus(database, attemptId, "queued", null);
  if (next) setCurrentStep(database, attemptId, next);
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

function completePublicationStep(
  database: DatabaseSync,
  attemptId: string,
  step: PublicationStep,
  identity: BrowserExecutionIdentity | undefined,
  now: Date,
): void {
  database.prepare(`
    INSERT INTO publication_step_evidence (
      attempt_id, step, status, evidence_json, completed_at
    ) VALUES (?, ?, 'completed', ?, ?)
    ON CONFLICT (attempt_id, step) DO UPDATE SET
      status = 'completed', evidence_json = excluded.evidence_json,
      completed_at = excluded.completed_at
  `).run(attemptId, step, JSON.stringify({ ...(identity ? { identity } : {}) }), now.toISOString());
}

function recordBrowserFailure(
  database: DatabaseSync,
  context: AttemptContext,
  step: PublicationStep,
  result: BrowserActionResult,
  now: Date,
): void {
  recordPublishingOperation(database, "publication_browser_failed", "publication_attempt", context.attemptId, {
    step,
    reason: result.reason ?? ((result.mismatches ?? []).join(", ") || "unknown"),
    identity: executionIdentity(context, step, result),
    ...(result.expectedIdentity ? { expectedIdentity: result.expectedIdentity } : {}),
    ...(result.observedIdentity ? { observedIdentity: result.observedIdentity } : {}),
  }, now, "failed");
}

function recordStepWait(
  database: DatabaseSync,
  context: AttemptContext,
  step: PublicationStep,
  result: BrowserActionResult,
  executionState: PublicationExecutionState,
  now: Date,
): void {
  recordPublishingOperation(database, "publication_step_deferred", "publication_attempt", context.attemptId, {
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
function recordStepProgress(
  database: DatabaseSync,
  context: AttemptContext,
  step: PublicationStep,
  result: BrowserActionResult,
  now: Date,
): void {
  recordPublishingOperation(database, "publication_step_progress", "publication_attempt", context.attemptId, {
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
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  context: AttemptContext,
  now: Date,
  onRelease: (release: ClaimRelease) => void,
): Promise<boolean> {
  const attemptId = context.attemptId;
  setCurrentStep(database, attemptId, "browser_form");
  const verified = await withTargetStoreProfile(database, context.storeId, now, () =>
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
    setAttemptStatus(database, attemptId, "failed", verified.reason ?? "The browser target identity changed.");
    recordPublishingOperation(database, "publication_identity_mismatch", "publication_attempt", attemptId, {
      reason: verified.reason ?? "unknown",
    }, now);
    return true;
  }
  if (verified.state === "authorization_required" && verified.challenge) {
    saveBrowserChallenge(database, attemptId, verified.challenge);
    return true;
  }
  if (verified.state === "connection_required") {
    clearBrowserChallenge(database, attemptId, "awaiting_connection", verified.reason);
    return true;
  }
  if (verified.state === "result_unknown") {
    clearBrowserChallenge(database, attemptId, "result_unknown", verified.reason);
    return true;
  }
  if (!verified.verified) {
    database.prepare(`UPDATE publication_attempts SET status = 'failed', platform_reason = ? WHERE attempt_id = ?`)
      .run((verified.mismatches ?? []).join(", "), attemptId);
    recordPublishingOperation(database, "publication_form_failed", "publication_attempt", attemptId, {
      mismatchCount: verified.mismatches?.length ?? 0,
    }, now);
    return true;
  }
  if (verified.binding) {
    // 浏览器绑定必须与这次认领的修订/货号/店铺一致，否则同一店铺的两个商品可能串填。
    const mismatch = bindingMismatch(context, verified.binding);
    if (mismatch) {
      setAttemptStatus(database, attemptId, "failed", mismatch);
      recordPublishingOperation(
        database, "publication_binding_mismatch", "publication_attempt", attemptId, { mismatch }, now,
      );
      return true;
    }
    saveBrowserBinding(database, attemptId, verified.binding);
  }
  if (context.submissionMode === "manual") {
    setAttemptStatus(database, attemptId, "awaiting_manual_submit");
    recordPublishingOperation(database, "publication_form_verified", "publication_attempt", attemptId, {
      endpoint: "manual",
    }, now);
    return true;
  }
  // 自动终点：本周期只完成填表，提交留到下一个周期，步骤进度已经持久化。
  setAttemptStatus(database, attemptId, "queued", null);
  setCurrentStep(database, attemptId, "automatic_submission");
  return true;
}

async function runSubmissionStep(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  context: AttemptContext,
  now: Date,
  onRelease: (release: ClaimRelease) => void,
): Promise<boolean> {
  const attemptId = context.attemptId;
  setAttemptStatus(database, attemptId, "submitting", null);
  const adapter = adapters[context.platform];
  const productCode = publicationProductCode(context.content) ?? "";
  const stepResult = adapter.runPublicationStep
    ? await withTargetStoreProfile(database, context.storeId, now, () => adapter.runPublicationStep!({
      attemptId,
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
    }))
    : undefined;
  if (stepResult && !isPublicationObservationStep(stepResult)) {
    if (stepResult.state === "connection_required") {
      setAttemptStatus(database, attemptId, "awaiting_connection", stepResult.reason);
    } else {
      setAttemptStatus(
        database,
        attemptId,
        "failed",
        stepResult.reason ?? ((stepResult.mismatches ?? []).join(", ") || "The automatic submission step failed."),
      );
    }
    recordBrowserFailure(database, context, "automatic_submission", stepResult, now);
    return true;
  }
  const observation = stepResult
    ? publicationObservationFromStep(stepResult)
    : await withTargetStoreProfile(database, context.storeId, now, () => adapter.submit({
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
    setAttemptStatus(database, attemptId, "queued", null);
    onRelease(defer(now, "waiting_for_provider_switch"));
    return true;
  }
  applyObservation(database, attemptId, observation, now, true);
  completePublicationStep(
    database,
    attemptId,
    "automatic_submission",
    executionIdentity(context, "automatic_submission", stepResult),
    now,
  );
  recordPublishingOperation(database, "browser_submission_recorded", "publication_attempt", attemptId, {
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
} {
  if (result.state === "platform_processing" || result.state === "published" || result.state === "rejected" ||
    result.state === "result_unknown" || result.state === "provider_busy" || result.state === "not_found") {
    return {
      state: result.state,
      ...(result.platformProductId ? { platformProductId: result.platformProductId } : {}),
      ...(result.reason ? { reason: result.reason } : {}),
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

function setAttemptStatus(
  database: DatabaseSync,
  attemptId: string,
  status: string,
  reason?: string | null,
): void {
  if (status === "awaiting_connection") markAttemptStoreNeedsLogin(database, attemptId);
  if (reason === undefined) {
    database.prepare(`UPDATE publication_attempts SET status = ? WHERE attempt_id = ?`)
      .run(status, attemptId);
    return;
  }
  database.prepare(`UPDATE publication_attempts SET status = ?, platform_reason = ? WHERE attempt_id = ?`)
    .run(status, reason, attemptId);
}

function setCurrentStep(
  database: DatabaseSync,
  attemptId: string,
  step: PublicationStep | "browser_form",
): void {
  database.prepare(`UPDATE publication_attempts SET current_step = ? WHERE attempt_id = ?`)
    .run(step, attemptId);
}

function currentStatus(database: DatabaseSync, attemptId: string): string {
  const row = database.prepare(`SELECT status FROM publication_attempts WHERE attempt_id = ?`)
    .get(attemptId) as { status: string } | undefined;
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

function getAttemptContext(database: DatabaseSync, attemptId: string): AttemptContext {
  const row = database.prepare(`
    SELECT a.attempt_id AS attemptId, a.status, a.store_id AS storeId,
      a.submission_mode AS submissionMode, a.revision_id AS revisionId,
      a.current_step AS currentStep,
      a.platform_product_id AS platformProductId, a.submitted_at AS submittedAt,
      s.platform, s.platform_store_id AS platformStoreId,
      s.connection_status AS connectionStatus,
      t.category_id AS categoryId, r.content_json AS contentJson,
      t.source_product_id AS sourceProductId,
      a.browser_challenge_id AS browserChallengeId,
      a.browser_challenge_expires_at AS browserChallengeExpiresAt,
      a.binding_external_store_id AS bindingExternalStoreId,
      a.binding_target_id AS bindingTargetId
    FROM publication_attempts a
    JOIN target_stores s ON s.store_id = a.store_id
    JOIN publishing_drafts d ON d.draft_id = a.draft_id
    JOIN placement_tasks t ON t.task_id = d.task_id
    JOIN draft_revisions r ON r.revision_id = a.revision_id
    WHERE a.attempt_id = ?
  `).get(attemptId) as {
    attemptId: string; status: string; storeId: string; submissionMode: string;
    revisionId: string; currentStep: string | null;
    platformProductId: string | null; submittedAt: string | null;
    platform: TargetPlatform; platformStoreId: string; connectionStatus: string;
    categoryId: string; contentJson: string;
    sourceProductId: string;
    browserChallengeId: string | null; browserChallengeExpiresAt: string | null;
    bindingExternalStoreId: string | null; bindingTargetId: string | null;
  } | undefined;
  if (!row) throw new PublishingRequestError("not_found", "The publication attempt does not exist.", 404);
  return {
    ...row,
    currentStep: isPublicationStep(row.currentStep) ? row.currentStep : null,
    content: JSON.parse(row.contentJson) as PublicationContent,
  };
}

function saveBrowserBinding(database: DatabaseSync, attemptId: string, binding: BrowserBinding): void {
  database.prepare(`
    UPDATE publication_attempts
    SET binding_external_store_id = ?, binding_platform_store_id = ?,
      binding_target_id = ?, binding_revision_id = ?, binding_product_code = ?
    WHERE attempt_id = ?
  `).run(
    binding.externalStoreId, binding.platformStoreId, binding.targetId,
    binding.revisionId, binding.productCode, attemptId,
  );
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
  return `CASE WHEN a.status = 'queued' AND EXISTS (
      SELECT 1 FROM publication_attempts earlier
      WHERE earlier.store_id = a.store_id
        AND earlier.status IN ('queued', 'filling')
        AND earlier.attempt_id <> a.attempt_id
        AND (earlier.created_at < a.created_at
          OR (earlier.created_at = a.created_at AND earlier.rowid < a.rowid))
    ) THEN 'waiting_for_store_lane' ELSE a.execution_state END AS executionState`;
}

function saveBrowserChallenge(
  database: DatabaseSync,
  attemptId: string,
  challenge: NonNullable<BrowserActionResult['challenge']>,
) {
  database.prepare(`
    UPDATE publication_attempts SET status = 'awaiting_upload_authorization',
      browser_challenge_id = ?, browser_challenge_kind = ?,
      browser_challenge_message = ?, browser_challenge_screenshot = ?,
      browser_challenge_expires_at = ?, platform_reason = NULL
    WHERE attempt_id = ?
  `).run(
    challenge.challengeId, challenge.kind, challenge.message,
    challenge.screenshotFilePath ?? null, challenge.expiresAt, attemptId,
  );
}

function clearBrowserChallenge(
  database: DatabaseSync,
  attemptId: string,
  status: string,
  reason?: string,
) {
  if (status === "awaiting_connection") markAttemptStoreNeedsLogin(database, attemptId);
  database.prepare(`
    UPDATE publication_attempts SET status = ?, platform_reason = ?,
      browser_challenge_id = NULL, browser_challenge_kind = NULL,
      browser_challenge_message = NULL, browser_challenge_screenshot = NULL,
      browser_challenge_expires_at = NULL
    WHERE attempt_id = ?
  `).run(status, reason ?? null, attemptId);
}

function markAttemptStoreNeedsLogin(database: DatabaseSync, attemptId: string): void {
  database.prepare(`
    UPDATE target_stores SET connection_status = 'needs_login'
    WHERE store_id = (
      SELECT store_id FROM publication_attempts WHERE attempt_id = ?
    )
  `).run(attemptId);
}

function applyBrowserActionResult(
  database: DatabaseSync,
  attemptId: string,
  result: BrowserActionResult,
) {
  if (result.verified) {
    clearBrowserChallenge(database, attemptId, "queued");
  } else if (result.state === "authorization_required" && result.challenge) {
    saveBrowserChallenge(database, attemptId, result.challenge);
  } else if (result.state === "connection_required") {
    clearBrowserChallenge(database, attemptId, "awaiting_connection", result.reason ?? "Reconnect this store first.");
  } else if (result.state === "result_unknown") {
    clearBrowserChallenge(database, attemptId, "result_unknown", result.reason ?? "The browser result is unknown.");
  } else {
    clearBrowserChallenge(database, attemptId, "failed", (result.mismatches ?? []).join(", "));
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

function withPublicationSteps(
  database: DatabaseSync,
  attemptId: string,
  attempt: Record<string, unknown>,
) {
  const steps = database.prepare(`
    SELECT step, status FROM publication_step_evidence
    WHERE attempt_id = ? ORDER BY completed_at, step
  `).all(attemptId) as unknown as Array<{ step: string; status: string }>;
  return { ...attempt, steps };
}

interface PublicationContent {
  title: { value: string };
  skus: Array<{ enabled: boolean; storeSku: string }>;
  [key: string]: unknown;
}

function applyObservation(
  database: DatabaseSync,
  attemptId: string,
  observation: { state: string; platformProductId?: string; reason?: string },
  now: Date,
  submitted = false,
) {
  database.prepare(`
    UPDATE publication_attempts SET status = ?, platform_product_id = COALESCE(?, platform_product_id),
      platform_reason = ?, last_synced_at = ?, submitted_at = COALESCE(submitted_at, ?)
    WHERE attempt_id = ?
  `).run(
    observation.state, observation.platformProductId ?? null, observation.reason ?? null,
    now.toISOString(), submitted ? now.toISOString() : null, attemptId,
  );
  database.prepare(`
    INSERT INTO publication_observations (
      observation_id, attempt_id, status, platform_product_id, reason, observed_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    randomUUID(), attemptId, observation.state, observation.platformProductId ?? null,
    observation.reason ?? null, now.toISOString(),
  );
}
