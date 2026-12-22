import { randomUUID } from "node:crypto";
import type { AsyncServiceDatabase } from "./async-database.js";

export type PersistedJobStatus =
  | "queued"
  | "running"
  | "paused_auth"
  | "completed"
  | "failed";

export interface PersistedJobRecord<
  TPayload = Record<string, unknown>,
  TCheckpoint = Record<string, unknown>,
  TResult = Record<string, unknown>,
> {
  jobId: string;
  kind: string;
  status: PersistedJobStatus;
  payload: TPayload;
  requiredCapabilities: string[];
  claimedBy: string | null;
  claimedAt: string | null;
  checkpoint: TCheckpoint | null;
  result: TResult | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EnqueuePersistedJobInput<TPayload = Record<string, unknown>> {
  jobId?: string;
  kind: string;
  payload: TPayload;
  requiredCapabilities?: string[];
  now?: Date;
}

export interface ClaimPersistedJobOptions {
  workerId: string;
  capabilities?: string[];
  kinds?: string[];
  now?: Date;
}

export interface PausePersistedJobForAuthInput<TCheckpoint = Record<string, unknown>> {
  checkpoint: TCheckpoint;
  reason?: string;
  now?: Date;
}

interface PersistedJobRow extends Record<string, unknown> {
  jobId: string;
  kind: string;
  status: string;
  payloadJson: string;
  requiredCapabilitiesJson: string | null;
  claimedBy: string | null;
  claimedAt: string | null;
  checkpointJson: string | null;
  resultJson: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export function normalizeCapabilities(capabilities: readonly string[] = []): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of capabilities) {
    const token = item.trim().toLowerCase();
    if (!token || seen.has(token)) continue;
    seen.add(token);
    normalized.push(token);
  }
  return normalized;
}

export function parseCapabilitiesCsv(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  return normalizeCapabilities(raw.split(","));
}

export function workerSatisfiesCapabilities(
  workerCapabilities: readonly string[],
  requiredCapabilities: readonly string[],
): boolean {
  if (requiredCapabilities.length === 0) return true;
  const available = new Set(normalizeCapabilities(workerCapabilities));
  return normalizeCapabilities(requiredCapabilities).every((cap) => available.has(cap));
}

export async function enqueuePersistedJob<TPayload = Record<string, unknown>>(
  database: AsyncServiceDatabase,
  input: EnqueuePersistedJobInput<TPayload>,
): Promise<PersistedJobRecord<TPayload>> {
  const jobId = input.jobId?.trim() || randomUUID();
  const timestamp = (input.now ?? new Date()).toISOString();
  const requiredCapabilities = normalizeCapabilities(input.requiredCapabilities);

  await database.execute(
    `
      INSERT INTO persisted_jobs (
        job_id,
        kind,
        status,
        payload_json,
        required_capabilities_json,
        claimed_by,
        claimed_at,
        checkpoint_json,
        result_json,
        error_message,
        created_at,
        updated_at
      )
      VALUES ($1, $2, 'queued', $3, $4, NULL, NULL, NULL, NULL, NULL, $5, $5)
    `,
    [
      jobId,
      input.kind,
      JSON.stringify(input.payload),
      JSON.stringify(requiredCapabilities),
      timestamp,
    ],
  );

  return {
    jobId,
    kind: input.kind,
    status: "queued",
    payload: input.payload,
    requiredCapabilities,
    claimedBy: null,
    claimedAt: null,
    checkpoint: null,
    result: null,
    errorMessage: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

/**
 * Atomically claims the next eligible queued job using `FOR UPDATE SKIP LOCKED`,
 * enforcing node capability isolation (e.g. `ziniao` jobs are only claimed by
 * workers advertising the `ziniao` capability).
 */
export async function claimNextPersistedJob<
  TPayload = Record<string, unknown>,
  TCheckpoint = Record<string, unknown>,
>(
  database: AsyncServiceDatabase,
  options: ClaimPersistedJobOptions,
): Promise<PersistedJobRecord<TPayload, TCheckpoint> | undefined> {
  const workerCapabilities = normalizeCapabilities(options.capabilities);
  const timestamp = (options.now ?? new Date()).toISOString();
  const hasKindFilter = Boolean(options.kinds && options.kinds.length > 0);

  return database.transaction(async (tx) => {
    const candidates = await tx.query<PersistedJobRow>(
      hasKindFilter
        ? `
            SELECT
              job_id AS "jobId",
              kind,
              status,
              payload_json AS "payloadJson",
              required_capabilities_json AS "requiredCapabilitiesJson",
              claimed_by AS "claimedBy",
              claimed_at AS "claimedAt",
              checkpoint_json AS "checkpointJson",
              result_json AS "resultJson",
              error_message AS "errorMessage",
              created_at AS "createdAt",
              updated_at AS "updatedAt"
            FROM persisted_jobs
            WHERE status = 'queued' AND kind = ANY($1::text[])
            ORDER BY created_at ASC
            FOR UPDATE SKIP LOCKED
            LIMIT 20
          `
        : `
            SELECT
              job_id AS "jobId",
              kind,
              status,
              payload_json AS "payloadJson",
              required_capabilities_json AS "requiredCapabilitiesJson",
              claimed_by AS "claimedBy",
              claimed_at AS "claimedAt",
              checkpoint_json AS "checkpointJson",
              result_json AS "resultJson",
              error_message AS "errorMessage",
              created_at AS "createdAt",
              updated_at AS "updatedAt"
            FROM persisted_jobs
            WHERE status = 'queued'
            ORDER BY created_at ASC
            FOR UPDATE SKIP LOCKED
            LIMIT 20
          `,
      hasKindFilter ? [options.kinds] : [],
    );

    const eligible = candidates.find((row) => {
      const required = parseJsonArray(row.requiredCapabilitiesJson);
      return workerSatisfiesCapabilities(workerCapabilities, required);
    });
    if (!eligible) {
      return undefined;
    }

    await tx.execute(
      `
        UPDATE persisted_jobs
        SET status = 'running',
            claimed_by = $2,
            claimed_at = $3,
            updated_at = $3
        WHERE job_id = $1
      `,
      [eligible.jobId, options.workerId, timestamp],
    );

    return mapJobRow<TPayload, TCheckpoint>({
      ...eligible,
      status: "running",
      claimedBy: options.workerId,
      claimedAt: timestamp,
      updatedAt: timestamp,
    });
  });
}

export async function pausePersistedJobForAuth<TCheckpoint = Record<string, unknown>>(
  database: AsyncServiceDatabase,
  jobId: string,
  input: PausePersistedJobForAuthInput<TCheckpoint>,
): Promise<boolean> {
  const timestamp = (input.now ?? new Date()).toISOString();
  const result = await database.execute(
    `
      UPDATE persisted_jobs
      SET status = 'paused_auth',
          checkpoint_json = $2,
          error_message = $3,
          claimed_by = NULL,
          updated_at = $4
      WHERE job_id = $1
    `,
    [jobId, JSON.stringify(input.checkpoint), input.reason ?? null, timestamp],
  );
  return result.rowCount > 0;
}

export async function resumePersistedJob(
  database: AsyncServiceDatabase,
  jobId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const timestamp = now.toISOString();
  const result = await database.execute(
    `
      UPDATE persisted_jobs
      SET status = 'queued',
          claimed_by = NULL,
          claimed_at = NULL,
          error_message = NULL,
          updated_at = $2
      WHERE job_id = $1 AND status = 'paused_auth'
    `,
    [jobId, timestamp],
  );
  return result.rowCount > 0;
}

export async function completePersistedJob<TResult = Record<string, unknown>>(
  database: AsyncServiceDatabase,
  jobId: string,
  resultPayload?: TResult,
  now: Date = new Date(),
): Promise<boolean> {
  const timestamp = now.toISOString();
  const result = await database.execute(
    `
      UPDATE persisted_jobs
      SET status = 'completed',
          result_json = $2,
          error_message = NULL,
          updated_at = $3
      WHERE job_id = $1
    `,
    [jobId, resultPayload === undefined ? null : JSON.stringify(resultPayload), timestamp],
  );
  return result.rowCount > 0;
}

export async function failPersistedJob(
  database: AsyncServiceDatabase,
  jobId: string,
  errorMessage: string,
  now: Date = new Date(),
): Promise<boolean> {
  const timestamp = now.toISOString();
  const result = await database.execute(
    `
      UPDATE persisted_jobs
      SET status = 'failed',
          error_message = $2,
          updated_at = $3
      WHERE job_id = $1
    `,
    [jobId, errorMessage, timestamp],
  );
  return result.rowCount > 0;
}

export async function getPersistedJob<
  TPayload = Record<string, unknown>,
  TCheckpoint = Record<string, unknown>,
  TResult = Record<string, unknown>,
>(
  database: AsyncServiceDatabase,
  jobId: string,
): Promise<PersistedJobRecord<TPayload, TCheckpoint, TResult> | undefined> {
  const row = await database.queryOne<PersistedJobRow>(
    `
      SELECT
        job_id AS "jobId",
        kind,
        status,
        payload_json AS "payloadJson",
        required_capabilities_json AS "requiredCapabilitiesJson",
        claimed_by AS "claimedBy",
        claimed_at AS "claimedAt",
        checkpoint_json AS "checkpointJson",
        result_json AS "resultJson",
        error_message AS "errorMessage",
        created_at AS "createdAt",
        updated_at AS "updatedAt"
      FROM persisted_jobs
      WHERE job_id = $1
    `,
    [jobId],
  );
  return row ? mapJobRow<TPayload, TCheckpoint, TResult>(row) : undefined;
}

export async function listPersistedJobs(
  database: AsyncServiceDatabase,
  options: { status?: PersistedJobStatus; limit?: number } = {},
): Promise<PersistedJobRecord[]> {
  const limit = Math.max(1, Math.min(options.limit ?? 50, 200));
  const rows = options.status
    ? await database.query<PersistedJobRow>(
        `
          SELECT
            job_id AS "jobId",
            kind,
            status,
            payload_json AS "payloadJson",
            required_capabilities_json AS "requiredCapabilitiesJson",
            claimed_by AS "claimedBy",
            claimed_at AS "claimedAt",
            checkpoint_json AS "checkpointJson",
            result_json AS "resultJson",
            error_message AS "errorMessage",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
          FROM persisted_jobs
          WHERE status = $1
          ORDER BY created_at DESC
          LIMIT $2
        `,
        [options.status, limit],
      )
    : await database.query<PersistedJobRow>(
        `
          SELECT
            job_id AS "jobId",
            kind,
            status,
            payload_json AS "payloadJson",
            required_capabilities_json AS "requiredCapabilitiesJson",
            claimed_by AS "claimedBy",
            claimed_at AS "claimedAt",
            checkpoint_json AS "checkpointJson",
            result_json AS "resultJson",
            error_message AS "errorMessage",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
          FROM persisted_jobs
          ORDER BY created_at DESC
          LIMIT $1
        `,
        [limit],
      );

  return rows.map((row) => mapJobRow(row));
}

function mapJobRow<
  TPayload = Record<string, unknown>,
  TCheckpoint = Record<string, unknown>,
  TResult = Record<string, unknown>,
>(row: PersistedJobRow): PersistedJobRecord<TPayload, TCheckpoint, TResult> {
  return {
    jobId: row.jobId,
    kind: row.kind,
    status: row.status as PersistedJobStatus,
    payload: parseJsonValue<TPayload>(row.payloadJson, {} as TPayload),
    requiredCapabilities: parseJsonArray(row.requiredCapabilitiesJson),
    claimedBy: row.claimedBy,
    claimedAt: row.claimedAt,
    checkpoint: row.checkpointJson ? parseJsonValue<TCheckpoint>(row.checkpointJson, {} as TCheckpoint) : null,
    result: row.resultJson ? parseJsonValue<TResult>(row.resultJson, {} as TResult) : null,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function parseJsonArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizeCapabilities(parsed.map(String)) : [];
  } catch {
    return [];
  }
}

function parseJsonValue<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
