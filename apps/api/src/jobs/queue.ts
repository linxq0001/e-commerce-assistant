import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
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
  return mapDrizzleJob(created);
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
        .where(eq(platformJobs.status, options.status))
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
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const selectResult = await client.query<RawJobRow>(
      `
        SELECT *
        FROM "platform"."jobs"
        WHERE "capability" = ANY($1::text[])
          AND (
            "status" = 'queued'
            OR (
              "status" = 'running'
              AND "lease_expires_at" IS NOT NULL
              AND "lease_expires_at" < $2
              AND "attempts" < "max_attempts"
            )
          )
        ORDER BY "created_at" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      `,
      [input.capabilities, now],
    );

    const candidate = selectResult.rows[0];
    if (!candidate) {
      await client.query("COMMIT");
      return null;
    }

    const updateResult = await client.query<RawJobRow>(
      `
        UPDATE "platform"."jobs"
        SET
          "status" = 'running',
          "worker_id" = $2,
          "lease_expires_at" = $3,
          "attempts" = "attempts" + 1,
          "updated_at" = $4
        WHERE "id" = $1
        RETURNING *
      `,
      [candidate.id, input.workerId, leaseExpiresAt, now],
    );
    await client.query("COMMIT");

    const claimed = updateResult.rows[0];
    return claimed ? mapRawJob(claimed) : null;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function assertActiveOwnedJob(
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
    .where(eq(platformJobs.id, jobId))
    .returning();

  if (!updated) {
    throw new Error("Failed to resume job.");
  }
  return mapDrizzleJob(updated);
}

export async function completeJob(
  db: AppDatabase,
  jobId: string,
  input: JobCompleteRequest,
  now = new Date(),
): Promise<JobRecord> {
  await assertActiveOwnedJob(db, jobId, input.workerId);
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
  const shouldRetry = input.retryable && existing.attempts < existing.maxAttempts;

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
): Promise<{ requeued: number; failed: number }> {
  const client = await pool.connect();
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
      `,
      [now],
    );
    const failRes = await client.query(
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
          AND "attempts" >= "max_attempts"
      `,
      [now],
    );
    await client.query("COMMIT");
    return {
      requeued: requeueRes.rowCount ?? 0,
      failed: failRes.rowCount ?? 0,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
