import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { PublishingAdapters, TargetPlatform } from "./publishing-browser.js";
import { PublishingRequestError, withTargetStoreProfile } from "./target-store.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import { hashJson } from "./json-hash.js";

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
    CREATE INDEX IF NOT EXISTS publication_attempts_store_status_idx
      ON publication_attempts(store_id, status, created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS publication_attempts_draft_revision_unique
      ON publication_attempts(draft_id, revision_id);
    CREATE INDEX IF NOT EXISTS publication_observations_attempt_time_idx
      ON publication_observations(attempt_id, observed_at DESC);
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
    SELECT d.status, d.current_revision_id AS revisionId,
      t.store_id AS storeId, s.submission_mode AS submissionMode,
      r.content_hash AS contentHash
    FROM publishing_drafts d
    JOIN placement_tasks t ON t.task_id = d.task_id
    JOIN target_stores s ON s.store_id = t.store_id
    JOIN draft_revisions r ON r.revision_id = d.current_revision_id
    WHERE d.draft_id = ?
  `).get(draftId) as {
    status: string; revisionId: string; storeId: string;
    submissionMode: string; contentHash: string;
  } | undefined;
  if (!draft) throw new PublishingRequestError("not_found", "The draft does not exist.", 404);
  if (draft.status !== "ready") {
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
    return { attemptId: existing.attemptId, idempotent: true };
  }
  const existingRevision = database.prepare(`
    SELECT attempt_id AS attemptId FROM publication_attempts
    WHERE draft_id = ? AND revision_id = ? LIMIT 1
  `).get(draftId, draft.revisionId) as { attemptId: string } | undefined;
  if (existingRevision) {
    return { attemptId: existingRevision.attemptId, idempotent: true };
  }
  const attemptId = randomUUID();
  database.prepare(`
    INSERT INTO publication_attempts (
      attempt_id, draft_id, revision_id, store_id, idempotency_key,
      request_hash, submission_mode, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?)
  `).run(
    attemptId, draftId, draft.revisionId, draft.storeId, idempotencyKey,
    requestHash, draft.submissionMode, now.toISOString(),
  );
  return { attemptId, idempotent: false };
}

export function getPublicationAttempt(database: DatabaseSync, attemptId: string) {
  const row = database.prepare(`
    SELECT attempt_id AS attemptId, draft_id AS draftId, revision_id AS revisionId,
      store_id AS storeId, submission_mode AS submissionMode, status,
      platform_product_id AS platformProductId, platform_reason AS platformReason,
      submitted_at AS submittedAt, last_synced_at AS lastSyncedAt, created_at AS createdAt
    FROM publication_attempts WHERE attempt_id = ?
  `).get(attemptId);
  if (!row) throw new PublishingRequestError("not_found", "The publication attempt does not exist.", 404);
  return row;
}

export function listPublicationAttempts(
  database: DatabaseSync,
  filters: { storeId?: string | null; status?: string | null; limit?: number },
) {
  const clauses: string[] = [];
  const values: Array<string | number> = [];
  if (filters.storeId) { clauses.push("store_id = ?"); values.push(filters.storeId); }
  if (filters.status) { clauses.push("status = ?"); values.push(filters.status); }
  const requestedLimit = filters.limit ?? 100;
  values.push(Number.isFinite(requestedLimit)
    ? Math.min(500, Math.max(1, requestedLimit))
    : 100);
  return database.prepare(`
    SELECT attempt_id AS attemptId, draft_id AS draftId, revision_id AS revisionId,
      store_id AS storeId, submission_mode AS submissionMode, status,
      platform_product_id AS platformProductId, platform_reason AS platformReason,
      submitted_at AS submittedAt, last_synced_at AS lastSyncedAt, created_at AS createdAt
    FROM publication_attempts
    ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
    ORDER BY created_at DESC, rowid DESC LIMIT ?
  `).all(...values);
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
  const observation = await withTargetStoreProfile(database, context.storeId, now, () =>
    adapters[context.platform].syncStatus({
      storeId: context.storeId,
      profileDirectory: join(dataDir, "profiles", context.storeId),
      ...(context.platformProductId ? { platformProductId: context.platformProductId } : {}),
      storeSkus: context.content.skus.filter((sku) => sku.enabled).map((sku) => sku.storeSku),
      title: context.content.title.value,
      ...(context.submittedAt ? { submittedAt: context.submittedAt } : {}),
      maxPages: 2,
    }));
  if (observation.state === "not_found") {
    return { ...getPublicationAttempt(database, attemptId), reconciliation: "not_found" };
  }
  applyObservation(database, attemptId, observation, now);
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

export async function processNextPublication(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  now: Date,
  selectedAttemptId?: string,
): Promise<boolean> {
  const attempt = selectedAttemptId
    ? database.prepare(`
        SELECT attempt_id AS attemptId FROM publication_attempts
        WHERE attempt_id = ? AND status = 'queued'
      `).get(selectedAttemptId) as { attemptId: string } | undefined
    : database.prepare(`
        SELECT attempt_id AS attemptId FROM publication_attempts
        WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1
      `).get() as { attemptId: string } | undefined;
  if (!attempt) return false;
  database.prepare(`UPDATE publication_attempts SET status = 'filling' WHERE attempt_id = ? AND status = 'queued'`)
    .run(attempt.attemptId);
  const context = getAttemptContext(database, attempt.attemptId);
  if (context.connectionStatus !== "connected") {
    database.prepare(`UPDATE publication_attempts SET status = 'awaiting_connection' WHERE attempt_id = ?`)
      .run(attempt.attemptId);
    return true;
  }
  let submissionMayHaveReachedPlatform = false;
  try {
    await withTargetStoreProfile(database, context.storeId, now, async () => {
      const verified = await adapters[context.platform].fillAndVerify({
        storeId: context.storeId,
        profileDirectory: join(dataDir, "profiles", context.storeId),
        categoryId: context.categoryId,
        content: context.content,
        maxPages: 2,
      });
      if (!verified.verified) {
        database.prepare(`UPDATE publication_attempts SET status = 'failed', platform_reason = ? WHERE attempt_id = ?`)
          .run((verified.mismatches ?? []).join(", "), attempt.attemptId);
        recordPublishingOperation(database, "publication_form_failed", "publication_attempt", attempt.attemptId, {
          mismatchCount: verified.mismatches?.length ?? 0,
        }, now);
        return;
      }
      if (context.submissionMode === "manual") {
        database.prepare(`UPDATE publication_attempts SET status = 'awaiting_manual_submit' WHERE attempt_id = ?`)
          .run(attempt.attemptId);
        recordPublishingOperation(database, "publication_form_verified", "publication_attempt", attempt.attemptId, {
          endpoint: "manual",
        }, now);
        return;
      }
      database.prepare(`UPDATE publication_attempts SET status = 'submitting' WHERE attempt_id = ?`)
        .run(attempt.attemptId);
      submissionMayHaveReachedPlatform = true;
      const observation = await adapters[context.platform].submit({
        storeId: context.storeId,
        profileDirectory: join(dataDir, "profiles", context.storeId),
        maxPages: 2,
      });
      applyObservation(database, attempt.attemptId, observation, now, true);
      recordPublishingOperation(database, "browser_submission_recorded", "publication_attempt", attempt.attemptId, {
        status: observation.state,
      }, now);
    });
  } catch (error) {
    if (error instanceof PublishingRequestError && error.code === "store_profile_busy") {
      database.prepare(`UPDATE publication_attempts SET status = 'queued' WHERE attempt_id = ?`)
        .run(attempt.attemptId);
      return false;
    }
    database.prepare(`UPDATE publication_attempts SET status = ? WHERE attempt_id = ?`)
      .run(submissionMayHaveReachedPlatform ? "result_unknown" : "failed", attempt.attemptId);
    recordPublishingOperation(database, "publication_browser_failed", "publication_attempt", attempt.attemptId, {
      status: submissionMayHaveReachedPlatform ? "result_unknown" : "failed",
    }, now);
  }
  return true;
}

export async function processPublicationBatch(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  now: Date,
): Promise<boolean> {
  const attempts = database.prepare(`
    SELECT a.attempt_id AS attemptId
    FROM publication_attempts a
    WHERE a.status = 'queued'
      AND NOT EXISTS (
        SELECT 1 FROM publication_attempts earlier
        WHERE earlier.store_id = a.store_id AND earlier.status = 'queued'
          AND (earlier.created_at < a.created_at OR
            (earlier.created_at = a.created_at AND earlier.rowid < a.rowid))
      )
    ORDER BY a.created_at, a.rowid LIMIT 16
  `).all() as Array<{ attemptId: string }>;
  if (!attempts.length) return false;
  const results = await Promise.all(attempts.map(({ attemptId }) =>
    processNextPublication(database, dataDir, adapters, now, attemptId)));
  return results.some(Boolean);
}

export function recoverInterruptedPublications(database: DatabaseSync): void {
  database.exec(`
    UPDATE publication_attempts SET status = 'queued' WHERE status = 'filling';
    UPDATE publication_attempts SET status = 'result_unknown' WHERE status = 'submitting';
  `);
}

function getAttemptContext(database: DatabaseSync, attemptId: string) {
  const row = database.prepare(`
    SELECT a.status, a.store_id AS storeId, a.submission_mode AS submissionMode,
      a.platform_product_id AS platformProductId, a.submitted_at AS submittedAt,
      s.platform, s.connection_status AS connectionStatus,
      t.category_id AS categoryId, r.content_json AS contentJson
    FROM publication_attempts a
    JOIN target_stores s ON s.store_id = a.store_id
    JOIN publishing_drafts d ON d.draft_id = a.draft_id
    JOIN placement_tasks t ON t.task_id = d.task_id
    JOIN draft_revisions r ON r.revision_id = a.revision_id
    WHERE a.attempt_id = ?
  `).get(attemptId) as {
    status: string; storeId: string; submissionMode: string;
    platformProductId: string | null; submittedAt: string | null;
    platform: TargetPlatform; connectionStatus: string;
    categoryId: string; contentJson: string;
  } | undefined;
  if (!row) throw new PublishingRequestError("not_found", "The publication attempt does not exist.", 404);
  return { ...row, content: JSON.parse(row.contentJson) as PublicationContent };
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
