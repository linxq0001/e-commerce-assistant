import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { and, desc, eq, sql } from "drizzle-orm";
import type pg from "pg";
import type {
  CheckpointPayload,
  JobClaimRequest,
  JobCompleteRequest,
  JobFailRequest,
  JobProgressRequest,
  JobRecord,
  JobResumeRequest,
  JobStatus,
  WorkerCapability,
  WorkerHeartbeatRequest,
} from "@commerce/contracts";
import type { AppDatabase } from "../db/pool.js";
import { platformJobs, platformWorkers } from "../db/schema/platform.js";
import { AppError } from "../middleware/errors.js";

export interface EnqueueJobInput {
  id?: string;
  type: string;
  capability: WorkerCapability;
  payload: Record<string, unknown>;
  maxAttempts?: number;
}

export interface WorkerSnapshot {
  workerId: string;
  capabilities: string[];
  status: string;
  lastHeartbeatAt: string;
  metadata: Record<string, unknown>;
  updatedAt: string;
}

interface RawJobRow {
  id: string;
  type: string;
  capability: string;
  status: string;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  checkpoint: CheckpointPayload | null;
  worker_id: string | null;
  lease_expires_at: Date | string | null;
  attempts: number;
  max_attempts: number;
  error_code: string | null;
  error_detail: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapDrizzleJob(row: typeof platformJobs.$inferSelect): JobRecord {
  return {
    id: row.id,
    type: row.type,
    capability: row.capability as WorkerCapability,
    status: row.status as JobStatus,
    payload: row.payload,
    result: row.result,
    checkpoint: row.checkpoint,
    workerId: row.workerId,
    leaseExpiresAt: row.leaseExpiresAt ? row.leaseExpiresAt.toISOString() : null,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    errorCode: row.errorCode,
    errorDetail: row.errorDetail,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapRawJob(row: RawJobRow): JobRecord {
  return {
    id: row.id,
    type: row.type,
    capability: row.capability as WorkerCapability,
    status: row.status as JobStatus,
    payload: row.payload,
    result: row.result,
    checkpoint: row.checkpoint,
    workerId: row.worker_id,
    leaseExpiresAt: row.lease_expires_at ? toIsoString(row.lease_expires_at) : null,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    errorCode: row.error_code,
    errorDetail: row.error_detail,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

const jobWakeEmitter = new EventEmitter();
jobWakeEmitter.setMaxListeners(100);

export function notifyJobQueued(capability: string): void {
  jobWakeEmitter.emit("queued", capability);
}

/**
 * Waits until a job matching one of `capabilities` is queued/resumed, or until
 * `waitMs` elapses or `signal` aborts. Returns `true` if woken by an enqueue event.
 */
export function waitForQueuedJob(
  capabilities: readonly string[],
  waitMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (waitMs <= 0 || capabilities.length === 0 || signal?.aborted) {
    return Promise.resolve(false);
  }
  const capabilitySet = new Set(capabilities);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      jobWakeEmitter.off("queued", onQueued);
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (woken: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(woken);
    };
    const onQueued = (capability: string) => {
      if (capabilitySet.has(capability)) {
        finish(true);
      }
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), waitMs);
    timer.unref?.();
    jobWakeEmitter.on("queued", onQueued);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function enqueueJob(db: AppDatabase, input: EnqueueJobInput): Promise<JobRecord> {
  const id = input.id ?? randomUUID();
  const now = new Date();
  const [created] = await db
    .insert(platformJobs)
    .values({
      id,
      type: input.type,
      capability: input.capability,
      status: "queued",
      payload: input.payload,
      maxAttempts: input.maxAttempts ?? 3,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!created) {
    throw new Error("Failed to insert job record.");
  }
  const record = mapDrizzleJob(created);
  notifyJobQueued(record.capability);
  return record;
}

export interface JobStatusCounts {
  queued: number;
  running: number;
  paused_auth: number;
  succeeded: number;
  failed: number;
  cancelled: number;
}

// Keep historical pauses for auditing, but only offer recovery while the business task is active.
const actionablePause = sql`CASE WHEN ${platformJobs.status} <> 'paused_auth' THEN true ELSE
  CASE ${platformJobs.type}
    WHEN 'logistics.sync_run' THEN EXISTS (
      SELECT 1 FROM logistics.logistics_sync_runs WHERE run_id = ${platformJobs.payload}->>'runId' AND status IN ('queued','running'))
    WHEN 'logistics.refresh_run' THEN EXISTS (
      SELECT 1 FROM logistics.logistics_refresh_runs WHERE refresh_id = ${platformJobs.payload}->>'refreshId' AND status IN ('queued','running'))
    WHEN 'logistics.bind_run' THEN EXISTS (
      SELECT 1 FROM logistics.logistics_bind_runs WHERE bind_id = ${platformJobs.payload}->>'bindId' AND status IN ('queued','running'))
    WHEN 'logistics.import_inbound' THEN EXISTS (
      SELECT 1 FROM logistics.logistics_inbound_exports WHERE export_id = ${platformJobs.payload}->>'exportId'
        AND deleted_at IS NULL AND import_status = 'importing')
    ELSE true END END`;

export async function countJobsByStatus(db: AppDatabase): Promise<JobStatusCounts> {
  const rows = await db
    .select({
      status: platformJobs.status,
      count: sql<number>`COUNT(*)::int`,
    })
    .from(platformJobs)
    .where(actionablePause)
    .groupBy(platformJobs.status);

  const counts: JobStatusCounts = {
    queued: 0,
    running: 0,
    paused_auth: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const row of rows) {
    if (row.status in counts) {
      counts[row.status as keyof JobStatusCounts] = Number(row.count) || 0;
    }
  }
  return counts;
}

export async function getJob(db: AppDatabase, jobId: string): Promise<JobRecord | null> {
  const [row] = await db.select().from(platformJobs).where(eq(platformJobs.id, jobId)).limit(1);
  return row ? mapDrizzleJob(row) : null;
}

export async function listJobs(
  db: AppDatabase,
  options: { status?: JobStatus; limit?: number } = {},
): Promise<JobRecord[]> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const query = options.status
    ? db
        .select()
        .from(platformJobs)
        .where(and(eq(platformJobs.status, options.status), options.status === "paused_auth" ? actionablePause : undefined))
        .orderBy(desc(platformJobs.updatedAt))
        .limit(limit)
    : db.select().from(platformJobs).orderBy(desc(platformJobs.updatedAt)).limit(limit);

  const rows = await query;
  return rows.map(mapDrizzleJob);
}

export async function heartbeatWorker(
  db: AppDatabase,
  input: WorkerHeartbeatRequest,
  now = new Date(),
): Promise<WorkerSnapshot> {
  const metadata = input.metadata ?? {};
  const [row] = await db
    .insert(platformWorkers)
    .values({
      workerId: input.workerId,
      capabilities: input.capabilities,
      status: input.status,
      lastHeartbeatAt: now,
      metadata,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: platformWorkers.workerId,
      set: {
        capabilities: input.capabilities,
        status: input.status,
        lastHeartbeatAt: now,
        metadata,
        updatedAt: now,
      },
    })
    .returning();

  if (!row) {
    throw new Error("Failed to record worker heartbeat.");
  }

  return {
    workerId: row.workerId,
    capabilities: row.capabilities,
    status: row.status,
    lastHeartbeatAt: row.lastHeartbeatAt.toISOString(),
    metadata: row.metadata,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listWorkers(db: AppDatabase): Promise<WorkerSnapshot[]> {
  const rows = await db
    .select()
    .from(platformWorkers)
    .orderBy(desc(platformWorkers.lastHeartbeatAt));
  return rows.map((row) => ({
    workerId: row.workerId,
    capabilities: row.capabilities,
    status: row.status,
    lastHeartbeatAt: row.lastHeartbeatAt.toISOString(),
    metadata: row.metadata,
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function claimNextJob(
  pool: pg.Pool,
  input: JobClaimRequest,
  now = new Date(),
): Promise<JobRecord | null> {
  const leaseExpiresAt = new Date(now.getTime() + input.leaseSeconds * 1000);
  const preferredCapability = input.preferredCapability ?? null;
  const result = await pool.query<RawJobRow>(
    `
      WITH candidate AS (
        SELECT "id"
        FROM "platform"."jobs"
        WHERE "status" = 'queued'
          AND "capability" = ANY($1::text[])
        ORDER BY
          CASE WHEN $2::text IS NOT NULL AND "capability" = $2::text THEN 0 ELSE 1 END,
          "created_at" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE "platform"."jobs" AS j
      SET
        "status" = 'running',
        "worker_id" = $3,
        "lease_expires_at" = $4,
        "attempts" = j."attempts" + 1,
        "updated_at" = $5
      FROM candidate
      WHERE j."id" = candidate."id"
      RETURNING j.*
    `,
    [input.capabilities, preferredCapability, input.workerId, leaseExpiresAt, now],
  );

  const claimed = result.rows[0];
  return claimed ? mapRawJob(claimed) : null;
}

export async function assertActiveOwnedJob(
  db: AppDatabase,
  jobId: string,
  workerId: string,
): Promise<typeof platformJobs.$inferSelect> {
  const [job] = await db.select().from(platformJobs).where(eq(platformJobs.id, jobId)).limit(1);
  if (!job) {
    throw new AppError({
      status: 404,
      code: "job_not_found",
      title: "Job not found",
      detail: `Job ${jobId} does not exist.`,
    });
  }
  if (job.status !== "running") {
    throw new AppError({
      status: 409,
      code: "job_not_running",
      title: "Job is not running",
      detail: `Job ${jobId} is currently in status '${job.status}'.`,
    });
  }
  if (job.workerId !== workerId) {
    throw new AppError({
      status: 409,
      code: "job_lease_mismatch",
      title: "Job owned by another worker",
      detail: `Job ${jobId} is owned by '${job.workerId ?? "none"}', not '${workerId}'.`,
    });
  }
  return job;
}

export async function reportJobProgress(
  db: AppDatabase,
  jobId: string,
  input: JobProgressRequest,
  now = new Date(),
): Promise<JobRecord> {
  const existing = await assertActiveOwnedJob(db, jobId, input.workerId);
  const nextStatus: JobStatus = input.status;

  if (nextStatus === "paused_auth" && !input.checkpoint) {
    throw new AppError({
      status: 400,
      code: "checkpoint_required",
      title: "Checkpoint required",
      detail: "Reporting paused_auth requires a checkpoint payload.",
    });
  }

  const nextLease =
    nextStatus === "paused_auth"
      ? null
      : input.leaseSeconds
        ? new Date(now.getTime() + input.leaseSeconds * 1000)
        : existing.leaseExpiresAt;

  const nextResult = input.progress
    ? { ...(existing.result ?? {}), progress: input.progress }
    : existing.result;

  const [updated] = await db
    .update(platformJobs)
    .set({
      status: nextStatus,
      leaseExpiresAt: nextLease,
      checkpoint: input.checkpoint ?? existing.checkpoint,
      result: nextResult,
      updatedAt: now,
    })
    .where(
      and(
        eq(platformJobs.id, jobId),
        eq(platformJobs.status, "running"),
        eq(platformJobs.workerId, input.workerId),
      ),
    )
    .returning();

  if (!updated) {
    throw new AppError({
      status: 409,
      code: "job_not_running",
      title: "Job is not running",
      detail: `Job ${jobId} is no longer running for worker '${input.workerId}'.`,
    });
  }
  return mapDrizzleJob(updated);
}

export async function resumePausedJob(
  db: AppDatabase,
  jobId: string,
  input: JobResumeRequest = {},
  now = new Date(),
): Promise<JobRecord> {
  const [existing] = await db
    .select()
    .from(platformJobs)
    .where(eq(platformJobs.id, jobId))
    .limit(1);

  if (!existing) {
    throw new AppError({
      status: 404,
      code: "job_not_found",
      title: "Job not found",
      detail: `Job ${jobId} does not exist.`,
    });
  }
  if (existing.status !== "paused_auth") {
    throw new AppError({
      status: 409,
      code: "job_not_paused",
      title: "Job cannot be resumed",
      detail: `Only paused_auth jobs can be resumed (current: '${existing.status}').`,
    });
  }

  const nextPayload =
    input.note || input.metadata
      ? {
          ...existing.payload,
          resume: {
            resumedAt: now.toISOString(),
            ...(input.note ? { note: input.note } : {}),
            ...(input.metadata ? { metadata: input.metadata } : {}),
          },
        }
      : existing.payload;

  const [updated] = await db
    .update(platformJobs)
    .set({
      status: "queued",
      workerId: null,
      leaseExpiresAt: null,
      payload: nextPayload,
      updatedAt: now,
    })
    .where(and(eq(platformJobs.id, jobId), eq(platformJobs.status, "paused_auth"), actionablePause))
    .returning();

  if (!updated) {
    throw new AppError({ status: 409, code: "job_not_paused", title: "Task conflict", detail: "任务已恢复或原业务已结束，请勿重复操作。" });
  }
  const record = mapDrizzleJob(updated);
  notifyJobQueued(record.capability);
  return record;
}

export async function getActiveOwnedJobRecord(
  db: AppDatabase,
  jobId: string,
  workerId: string,
): Promise<JobRecord> {
  const row = await assertActiveOwnedJob(db, jobId, workerId);
  return mapDrizzleJob(row);
}

export async function completeJob(
  db: AppDatabase,
  jobId: string,
  input: JobCompleteRequest,
  now = new Date(),
  beforeSuccess?: (job: JobRecord) => Promise<void>,
): Promise<JobRecord> {
  const current = await assertActiveOwnedJob(db, jobId, input.workerId);
  if (beforeSuccess) await beforeSuccess(mapDrizzleJob(current));
  const [updated] = await db
    .update(platformJobs)
    .set({
      status: "succeeded",
      result: input.result,
      leaseExpiresAt: null,
      errorCode: null,
      errorDetail: null,
      updatedAt: now,
    })
    .where(eq(platformJobs.id, jobId))
    .returning();

  if (!updated) {
    throw new Error("Failed to complete job.");
  }
  return mapDrizzleJob(updated);
}

export async function failJob(
  db: AppDatabase,
  jobId: string,
  input: JobFailRequest,
  now = new Date(),
): Promise<JobRecord> {
  const existing = await assertActiveOwnedJob(db, jobId, input.workerId);
  const manualRetry = ["logistics.sync_run", "logistics.import_inbound", "logistics.bind_run"].includes(existing.type);
  const shouldRetry = !manualRetry && input.retryable && existing.attempts < existing.maxAttempts;

  const [updated] = await db
    .update(platformJobs)
    .set({
      status: shouldRetry ? "queued" : "failed",
      workerId: shouldRetry ? null : existing.workerId,
      leaseExpiresAt: null,
      errorCode: input.errorCode,
      errorDetail: input.errorDetail,
      updatedAt: now,
    })
    .where(eq(platformJobs.id, jobId))
    .returning();

  if (!updated) {
    throw new Error("Failed to mark job failed.");
  }
  return mapDrizzleJob(updated);
}

export async function reclaimExpiredLeases(
  pool: pg.Pool,
  now = new Date(),
  options?: { onJobFailed?: (job: JobRecord) => Promise<void> | void },
): Promise<{ requeued: number; failed: number; failedJobs: JobRecord[] }> {
  const client = await pool.connect();
  let requeued = 0;
  let failedJobs: JobRecord[] = [];
  try {
    await client.query("BEGIN");
    const requeueRes = await client.query(
      `
        UPDATE "platform"."jobs"
        SET
          "status" = 'queued',
          "worker_id" = NULL,
          "lease_expires_at" = NULL,
          "updated_at" = $1
        WHERE "status" = 'running'
          AND "lease_expires_at" IS NOT NULL
          AND "lease_expires_at" < $1
          AND "attempts" < "max_attempts"
          AND type NOT IN ('logistics.sync_run','logistics.import_inbound','logistics.bind_run')
      `,
      [now],
    );
    const failRes = await client.query<RawJobRow>(
      `
        UPDATE "platform"."jobs"
        SET
          "status" = 'failed',
          "lease_expires_at" = NULL,
          "error_code" = 'lease_expired',
          "error_detail" = 'Worker lease expired after maximum attempts.',
          "updated_at" = $1
        WHERE "status" = 'running'
          AND "lease_expires_at" IS NOT NULL
          AND "lease_expires_at" < $1
          AND ("attempts" >= "max_attempts" OR type IN ('logistics.sync_run','logistics.import_inbound','logistics.bind_run'))
        RETURNING *
      `,
      [now],
    );
    await client.query("COMMIT");
    requeued = requeueRes.rowCount ?? 0;
    failedJobs = failRes.rows.map(mapRawJob);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  if (options?.onJobFailed && failedJobs.length > 0) {
    for (const job of failedJobs) {
      try {
        await options.onJobFailed(job);
      } catch (error) {
        console.error(`Failed to handle expired-lease failure for job ${job.id}:`, error);
      }
    }
  }

  return {
    requeued,
    failed: failedJobs.length,
    failedJobs,
  };
}
