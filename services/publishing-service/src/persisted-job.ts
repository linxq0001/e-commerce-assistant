import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "@commerce/service-runtime";

export interface PersistedJobPayload {
  attempts: number;
  nextAttemptAt: string;
}

export async function enqueuePersistedJob(
  database: AsyncDatabaseQueryable,
  jobId: string,
  kind: string,
  payload: PersistedJobPayload,
  now: Date,
): Promise<void> {
  const timestamp = now.toISOString();
  await database.execute(
    `
      INSERT INTO persisted_jobs (
        job_id, kind, status, payload_json, created_at, updated_at
      ) VALUES ($1, $2, 'queued', $3, $4, $5)
      ON CONFLICT(job_id) DO NOTHING
    `,
    [jobId, kind, JSON.stringify(payload), timestamp, timestamp],
  );
}

/**
 * 重新排队一个已经结束的作业。正在排队或执行中的作业保持不变，
 * 避免重置它的重试退避时间。
 */
export async function requeuePersistedJob(
  database: AsyncDatabaseQueryable,
  jobId: string,
  kind: string,
  payload: PersistedJobPayload,
  now: Date,
): Promise<void> {
  const timestamp = now.toISOString();
  await database.execute(
    `
      INSERT INTO persisted_jobs (
        job_id, kind, status, payload_json, created_at, updated_at
      ) VALUES ($1, $2, 'queued', $3, $4, $5)
      ON CONFLICT(job_id) DO UPDATE SET
        status = 'queued',
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at
      WHERE persisted_jobs.status <> 'queued'
    `,
    [jobId, kind, JSON.stringify(payload), timestamp, timestamp],
  );
}

export async function nextPersistedJob<T extends PersistedJobPayload>(
  database: AsyncServiceDatabase,
  kind: string,
  now: Date,
): Promise<{ jobId: string; payload: T } | undefined> {
  const jobs = await database.query<{ jobId: string; payloadJson: string }>(
    `
      SELECT job_id AS "jobId", payload_json AS "payloadJson"
      FROM persisted_jobs WHERE kind = $1 AND status = 'queued' ORDER BY created_at, job_id
    `,
    [kind],
  );
  return jobs
    .map((row) => ({ jobId: row.jobId, payload: JSON.parse(row.payloadJson) as T }))
    .find((row) => Date.parse(row.payload.nextAttemptAt) <= now.getTime());
}

/**
 * 原子领取：多个 worker 同时看到同一个作业时，只有一个能把 queued 改成 running，
 * 于是同一个作业不会被执行两次。
 */
export async function claimPersistedJob(
  database: AsyncServiceDatabase,
  jobId: string,
  now: Date,
): Promise<boolean> {
  const result = await database.execute(
    `
      UPDATE persisted_jobs SET status = 'running', updated_at = $1
      WHERE job_id = $2 AND status = 'queued'
    `,
    [now.toISOString(), jobId],
  );
  return result.rowCount === 1;
}

export async function retryPersistedJob<T extends PersistedJobPayload>(
  database: AsyncServiceDatabase,
  job: { jobId: string; payload: T },
  now: Date,
  maxAttempts = 10,
  options: { maxDelayMs?: number } = {},
): Promise<void> {
  const attempts = job.payload.attempts + 1;
  if (attempts > maxAttempts) {
    await completePersistedJob(database, job.jobId, "failed", now);
    return;
  }
  const delay = Math.min(options.maxDelayMs ?? 600_000, 30_000 * 4 ** Math.min(attempts - 1, 3));
  await database.execute(
    "UPDATE persisted_jobs SET status = 'queued', payload_json = $1, updated_at = $2 WHERE job_id = $3",
    [
      JSON.stringify({
        ...job.payload,
        attempts,
        nextAttemptAt: new Date(now.getTime() + delay).toISOString(),
      }),
      now.toISOString(),
      job.jobId,
    ],
  );
}

export async function completePersistedJob(
  database: AsyncServiceDatabase,
  jobId: string,
  status: string,
  now: Date,
): Promise<void> {
  await database.execute(
    "UPDATE persisted_jobs SET status = 'completed', payload_json = $1, updated_at = $2 WHERE job_id = $3",
    [JSON.stringify({ result: status }), now.toISOString(), jobId],
  );
}

// A web request and a worker can reach the same draft through different processes.
export async function runDraftGeneration<T>(
  database: AsyncDatabaseQueryable,
  platformProductId: string,
  action: "category" | "attributes",
  generate: () => Promise<T>,
): Promise<T | undefined> {
  const id = `draft-generation:${action}:${platformProductId}`;
  const now = new Date();
  const payload = JSON.stringify({ platformProductId, owner: randomUUID() });
  const { rowCount } = await database.execute(`
    INSERT INTO persisted_jobs (job_id, kind, status, payload_json, created_at, updated_at)
    VALUES ($1, 'draft_generation', 'running', $2, $3, $3)
    ON CONFLICT (job_id) DO UPDATE
    SET payload_json = excluded.payload_json, updated_at = excluded.updated_at
    WHERE persisted_jobs.updated_at < $4
  `, [id, payload, now.toISOString(), new Date(now.getTime() - 300_000).toISOString()]);
  if (!rowCount) {
    const deadline = now.getTime() + 60_000;
    while (Date.now() < deadline && await database.queryOne("SELECT 1 FROM persisted_jobs WHERE job_id = $1", [id])) {
      await delay(1000);
    }
    return undefined;
  }
  try {
    return await generate();
  } finally {
    await database.execute("DELETE FROM persisted_jobs WHERE job_id = $1 AND payload_json = $2", [id, payload]);
  }
}
