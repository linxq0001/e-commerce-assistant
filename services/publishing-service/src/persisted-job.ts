import type { DatabaseSync } from "node:sqlite";

export interface PersistedJobPayload {
  attempts: number;
  nextAttemptAt: string;
}

export function enqueuePersistedJob(
  database: DatabaseSync,
  jobId: string,
  kind: string,
  payload: PersistedJobPayload,
  now: Date,
): void {
  database.prepare(`INSERT OR IGNORE INTO persisted_jobs (
    job_id, kind, status, payload_json, created_at, updated_at
  ) VALUES (?, ?, 'queued', ?, ?, ?)`).run(
    jobId, kind, JSON.stringify(payload), now.toISOString(), now.toISOString(),
  );
}

/**
 * 重新排队一个已经结束的作业。正在排队或执行中的作业保持不变，
 * 避免重置它的重试退避时间。
 */
export function requeuePersistedJob(
  database: DatabaseSync,
  jobId: string,
  kind: string,
  payload: PersistedJobPayload,
  now: Date,
): void {
  database.prepare(`INSERT INTO persisted_jobs (
    job_id, kind, status, payload_json, created_at, updated_at
  ) VALUES (?, ?, 'queued', ?, ?, ?)
  ON CONFLICT(job_id) DO UPDATE SET
    status = 'queued',
    payload_json = excluded.payload_json,
    updated_at = excluded.updated_at
  WHERE persisted_jobs.status <> 'queued'`).run(
    jobId, kind, JSON.stringify(payload), now.toISOString(), now.toISOString(),
  );
}

export function nextPersistedJob<T extends PersistedJobPayload>(
  database: DatabaseSync,
  kind: string,
  now: Date,
): { jobId: string; payload: T } | undefined {
  const jobs = database.prepare(`SELECT job_id AS jobId, payload_json AS payloadJson
    FROM persisted_jobs WHERE kind = ? AND status = 'queued' ORDER BY created_at, job_id`).all(kind) as
    Array<{ jobId: string; payloadJson: string }>;
  return jobs.map((row) => ({ jobId: row.jobId, payload: JSON.parse(row.payloadJson) as T }))
    .find((row) => Date.parse(row.payload.nextAttemptAt) <= now.getTime());
}

/**
 * 原子领取：多个 worker 同时看到同一个作业时，只有一个能把 queued 改成 running，
 * 于是同一个作业不会被执行两次。
 */
export function claimPersistedJob(database: DatabaseSync, jobId: string, now: Date): boolean {
  return database.prepare(`
    UPDATE persisted_jobs SET status = 'running', updated_at = ?
    WHERE job_id = ? AND status = 'queued'
  `).run(now.toISOString(), jobId).changes === 1;
}

export function retryPersistedJob<T extends PersistedJobPayload>(
  database: DatabaseSync,
  job: { jobId: string; payload: T },
  now: Date,
  maxAttempts = 10,
  options: { maxDelayMs?: number } = {},
): void {
  const attempts = job.payload.attempts + 1;
  if (attempts > maxAttempts) {
    completePersistedJob(database, job.jobId, "failed", now);
    return;
  }
  const delay = Math.min(options.maxDelayMs ?? 600_000, 30_000 * 4 ** Math.min(attempts - 1, 3));
  database.prepare("UPDATE persisted_jobs SET status = 'queued', payload_json = ?, updated_at = ? WHERE job_id = ?").run(
    JSON.stringify({
      ...job.payload,
      attempts,
      nextAttemptAt: new Date(now.getTime() + delay).toISOString(),
    }),
    now.toISOString(),
    job.jobId,
  );
}

export function completePersistedJob(
  database: DatabaseSync,
  jobId: string,
  status: string,
  now: Date,
): void {
  database.prepare("UPDATE persisted_jobs SET status = 'completed', payload_json = ?, updated_at = ? WHERE job_id = ?")
    .run(JSON.stringify({ result: status }), now.toISOString(), jobId);
}
