import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  readCollectedProduct,
  type CollectionServiceConnection,
} from "./collection-service-import.js";
import {
  applyGeneratedPlatformCopy,
  getPlatformProduct,
  setPlatformCopyGeneration,
  type PlatformProductContent,
} from "./platform-products.js";
import {
  DraftCopyAiError,
  type DraftCopyAiBoundary,
  type DraftCopyEvidence,
} from "./draft-copy-ai.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import {
  claimPersistedJob,
  completePersistedJob,
  retryPersistedJob,
} from "./persisted-job.js";

export const DRAFT_COPY_JOB_KIND = "platform_draft_copy";
export const defaultDraftCopyMaxAttempts = 3;
/** 超过这个时长还停在 running 的作业说明 worker 已经不在了，重新排队继续。 */
const runningLeaseMs = 10 * 60_000;

export interface DraftCopyJobPayload {
  attempts: number;
  nextAttemptAt: string;
  platformProductId: string;
  baseRevisionId: string;
}

export function draftCopyJobId(platformProductId: string, baseRevisionId: string): string {
  return `${DRAFT_COPY_JOB_KIND}:${platformProductId}:${baseRevisionId}`;
}

/**
 * 认领草稿时只排队，不等模型：外部接口变慢不能把领取动作一起拖住。
 * 没有配置文案 AI 时也照常排队，由 worker 记录一条可见的失败原因。
 */
export function enqueueDraftCopyJob(
  database: DatabaseSync,
  platformProductId: string,
  baseRevisionId: string,
  now: Date,
): void {
  const jobId = draftCopyJobId(platformProductId, baseRevisionId);
  const payload: DraftCopyJobPayload = {
    attempts: 0,
    nextAttemptAt: now.toISOString(),
    platformProductId,
    baseRevisionId,
  };
  database.prepare(`INSERT OR IGNORE INTO persisted_jobs (
    job_id, kind, status, payload_json, created_at, updated_at
  ) VALUES (?, ?, 'queued', ?, ?, ?)`).run(
    jobId, DRAFT_COPY_JOB_KIND, JSON.stringify(payload), now.toISOString(), now.toISOString(),
  );
  setPlatformCopyGeneration(database, platformProductId, { status: "queued" }, now);
}

/**
 * 处理排队中的文案作业。每轮受 limit 限制，作业用条件更新领取，
 * 多个 worker 同时看到同一个作业时只有一个能真正执行它。
 */
export async function processDraftCopyJobs(
  database: DatabaseSync,
  ai: DraftCopyAiBoundary | undefined,
  collectionService: CollectionServiceConnection | undefined,
  now: Date,
  limit = 2,
  maxAttempts = defaultDraftCopyMaxAttempts,
): Promise<boolean> {
  recoverStaleDraftCopyJobs(database, now);
  let progressed = false;
  for (let index = 0; index < limit; index += 1) {
    const job = claimNextDraftCopyJob(database, now);
    if (!job) break;
    progressed = true;
    if (!ai) {
      failDraftCopyJob(database, job.jobId, job.platformProductId, "draft_copy_ai_unavailable", now);
      continue;
    }
    try {
      await runDraftCopyJob(database, ai, collectionService, job, now);
      completeJob(database, job.jobId, now);
    } catch (error) {
      if (error instanceof DraftCopyAiError && !error.retryable) {
        failDraftCopyJob(database, job.jobId, job.platformProductId, error.code, now);
        continue;
      }
      const code = error instanceof DraftCopyAiError ? error.code : "draft_copy_ai_failed";
      const attempts = job.attempts + 1;
      if (attempts >= maxAttempts) {
        failDraftCopyJob(database, job.jobId, job.platformProductId, code, now);
        continue;
      }
      retryPersistedJob(database, { jobId: job.jobId, payload: job }, now, maxAttempts);
    }
  }
  return progressed;
}

/**
 * 服务重启或 worker 崩溃后，停在 running 的作业没有任何进程会推进它。
 * 超过租约就放回队列，草稿的文案生成不会永久卡在“生成中”。
 */
export function recoverStaleDraftCopyJobs(database: DatabaseSync, now: Date): void {
  const staleBefore = new Date(now.getTime() - runningLeaseMs).toISOString();
  database.prepare(`
    UPDATE persisted_jobs SET status = 'queued', updated_at = ?
    WHERE kind = ? AND status = 'running' AND updated_at <= ?
  `).run(now.toISOString(), DRAFT_COPY_JOB_KIND, staleBefore);
}

async function runDraftCopyJob(
  database: DatabaseSync,
  ai: DraftCopyAiBoundary,
  collectionService: CollectionServiceConnection | undefined,
  job: DraftCopyJobPayload & { jobId: string },
  now: Date,
): Promise<void> {
  const product = getPlatformProduct(database, job.platformProductId);
  if (product.platform !== "shein-us-marketplace") {
    // 非 SHEIN 平台保持既有行为，不调用这个模型。
    completeJob(database, job.jobId, now);
    return;
  }
  if (product.revisionId !== job.baseRevisionId) {
    setPlatformCopyGeneration(database, job.platformProductId, {
      status: "stale",
      baseRevisionId: job.baseRevisionId,
      reason: "draft_revision_changed",
    }, now);
    return;
  }
  const copy = await ai.generateCopy(await collectEvidence(database, collectionService, product));
  const applied = applyGeneratedPlatformCopy(
    database, job.platformProductId, copy, job.baseRevisionId, now,
  );
  recordPublishingOperation(database, applied.applied
    ? "platform_draft_copy_generated"
    : "platform_draft_copy_discarded", "platform_draft", job.platformProductId, {
    provider: copy.provider,
    model: copy.model,
    promptVersion: copy.promptVersion,
    baseRevisionId: job.baseRevisionId,
    ...(applied.reason ? { reason: applied.reason } : {}),
  }, now);
}

async function collectEvidence(
  database: DatabaseSync,
  collectionService: CollectionServiceConnection | undefined,
  product: ReturnType<typeof getPlatformProduct>,
): Promise<DraftCopyEvidence> {
  const collected = collectionService
    ? await readCollectedProduct(collectionService, product.sourceProductId)
    : undefined;
  const content = product.content as PlatformProductContent & {
    sourceTitle?: string;
    sourceCategoryName?: string;
    sourceCategoryPath?: string[];
  };
  return {
    platform: product.platform,
    sourceTitle: collected?.title.text || content.sourceTitle || content.title.value,
    standardCategoryId: collected?.standardCategoryId ?? null,
    sourceParameters: (collected?.attributes ?? [])
      .filter((attribute) => attribute.name && attribute.value)
      .map((attribute) => ({ name: attribute.name, value: attribute.value })),
    variantValues: content.variantAxes
      ?.flatMap((axis) => axis.values?.map((value) => value.sourceLabel ?? value.valueId) ?? []) ?? [],
    ...optionalEvidence("sourceCategoryName", collected?.sourceCategory?.name ?? content.sourceCategoryName),
    ...optionalEvidence("sourceCategoryPath", collected?.sourceCategory?.path ?? content.sourceCategoryPath),
  };
}

function optionalEvidence<K extends "sourceCategoryName" | "sourceCategoryPath">(
  key: K,
  value: DraftCopyEvidence[K] | undefined,
): Partial<Pick<DraftCopyEvidence, K>> {
  return value === undefined ? {} : { [key]: value } as Pick<DraftCopyEvidence, K>;
}

function claimNextDraftCopyJob(
  database: DatabaseSync,
  now: Date,
): (DraftCopyJobPayload & { jobId: string }) | undefined {
  const rows = database.prepare(`
    SELECT job_id AS jobId, payload_json AS payloadJson FROM persisted_jobs
    WHERE kind = ? AND status = 'queued' ORDER BY created_at, job_id
  `).all(DRAFT_COPY_JOB_KIND) as unknown as Array<{ jobId: string; payloadJson: string }>;
  for (const row of rows) {
    const payload = JSON.parse(row.payloadJson) as DraftCopyJobPayload;
    if (Date.parse(payload.nextAttemptAt) > now.getTime()) continue;
    if (claimPersistedJob(database, row.jobId, now)) return { jobId: row.jobId, ...payload };
  }
  return undefined;
}

function failDraftCopyJob(
  database: DatabaseSync,
  jobId: string,
  platformProductId: string,
  reason: string,
  now: Date,
): void {
  setPlatformCopyGeneration(database, platformProductId, { status: "failed", reason }, now);
  recordPublishingOperation(database, "platform_draft_copy_failed", "platform_draft", platformProductId, {
    reason,
  }, now, "failed");
  completeJob(database, jobId, now);
}

function completeJob(database: DatabaseSync, jobId: string, now: Date): void {
  completePersistedJob(database, jobId, "completed", now);
}

/** 显式重新生成：以一个全新的作业身份排队，不覆盖既有候选中的人工结果。 */
export function requestDraftCopyRegeneration(
  database: DatabaseSync,
  platformProductId: string,
  now: Date,
): { jobId: string } {
  const product = getPlatformProduct(database, platformProductId);
  const jobId = `${DRAFT_COPY_JOB_KIND}:${platformProductId}:${product.revisionId}:${randomUUID()}`;
  const payload: DraftCopyJobPayload = {
    attempts: 0,
    nextAttemptAt: now.toISOString(),
    platformProductId,
    baseRevisionId: product.revisionId,
  };
  database.prepare(`INSERT INTO persisted_jobs (
    job_id, kind, status, payload_json, created_at, updated_at
  ) VALUES (?, ?, 'queued', ?, ?, ?)`).run(
    jobId, DRAFT_COPY_JOB_KIND, JSON.stringify(payload), now.toISOString(), now.toISOString(),
  );
  setPlatformCopyGeneration(database, platformProductId, { status: "queued" }, now);
  return { jobId };
}
