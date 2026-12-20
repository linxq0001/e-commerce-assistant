import { randomUUID } from "node:crypto";
import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "@commerce/service-runtime";
import {
  readCollectedProduct,
  type CollectionServiceConnection,
} from "./collection-service-import.js";
import {
  applyGeneratedPlatformCopy,
  canApplyGeneratedPlatformCopy,
  getPlatformProduct,
  setPlatformCopyGeneration,
  type PlatformProductContent,
} from "./platform-products.js";
import {
  DraftCopyAiError,
  type DraftCopyAiBoundary,
  type DraftCopyEvidence,
} from "./draft-copy-ai.js";
import { draftCopyVisualBriefVersion, type DraftCopyVisionBoundary, type VisualStyleTagsResult } from "./draft-copy-vision.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import {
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
  force?: boolean;
}

export function draftCopyJobId(platformProductId: string, baseRevisionId: string): string {
  return `${DRAFT_COPY_JOB_KIND}:${platformProductId}:${baseRevisionId}`;
}

/**
 * 认领草稿时只排队，不等模型：外部接口变慢不能把领取动作一起拖住。
 * 没有配置文案 AI 时也照常排队，由 worker 记录一条可见的失败原因。
 */
export async function enqueueDraftCopyJob(
  database: AsyncDatabaseQueryable,
  platformProductId: string,
  baseRevisionId: string,
  now: Date,
): Promise<void> {
  const jobId = draftCopyJobId(platformProductId, baseRevisionId);
  const payload: DraftCopyJobPayload = {
    attempts: 0,
    nextAttemptAt: now.toISOString(),
    platformProductId,
    baseRevisionId,
  };
  await database.execute(`INSERT INTO persisted_jobs (
    job_id, kind, status, payload_json, created_at, updated_at
  ) VALUES ($1, $2, 'queued', $3, $4, $5) ON CONFLICT(job_id) DO NOTHING`, [
    jobId, DRAFT_COPY_JOB_KIND, JSON.stringify(payload), now.toISOString(), now.toISOString(),
  ]);
  await setPlatformCopyGeneration(database, platformProductId, { status: "queued" }, now);
}

/** 单个并发槽位执行完当前作业后立即补领下一条。 */
export async function processDraftCopyJobs(
  database: AsyncServiceDatabase,
  ai: DraftCopyAiBoundary | undefined,
  collectionService: CollectionServiceConnection | undefined,
  now: () => Date,
  maxAttempts = defaultDraftCopyMaxAttempts,
  vision?: DraftCopyVisionBoundary,
  canClaim = () => true,
): Promise<boolean> {
  let progressed = false;
  while (canClaim()) {
    const job = await claimNextDraftCopyJob(database, now());
    if (!job) break;
    progressed = true;
    if (!ai) {
      await failDraftCopyJob(database, job.jobId, job.platformProductId, "draft_copy_ai_unavailable", now());
      continue;
    }
    try {
      await setPlatformCopyGeneration(database, job.platformProductId, {
        status: "running",
        baseRevisionId: job.baseRevisionId,
      }, now());
      await runDraftCopyJob(database, ai, collectionService, job, now(), vision);
      await completeJob(database, job.jobId, now());
    } catch (error) {
      const code = error instanceof DraftCopyAiError ? error.code : "draft_copy_ai_failed";
      if ((error instanceof DraftCopyAiError && !error.retryable) || job.attempts + 1 >= maxAttempts) {
        await failDraftCopyJob(database, job.jobId, job.platformProductId, code, now());
        continue;
      }
      const failedAt = now();
      await retryPersistedJob(database, { jobId: job.jobId, payload: job }, failedAt, maxAttempts,
        { baseDelayMs: code === "provider_rate_limited" ? 30_000 : 4_000 });
      await setPlatformCopyGeneration(database, job.platformProductId, {
        status: "queued",
        baseRevisionId: job.baseRevisionId,
      }, failedAt);
    }
  }
  return progressed;
}

/**
 * 服务重启或 worker 崩溃后，停在 running 的作业没有任何进程会推进它。
 * 超过租约就放回队列，草稿的文案生成不会永久卡在“生成中”。
 */
export async function recoverStaleDraftCopyJobs(database: AsyncServiceDatabase, now: Date): Promise<boolean> {
  const staleBefore = new Date(now.getTime() - runningLeaseMs).toISOString();
  const recovered = await database.execute(`
    UPDATE persisted_jobs SET status = 'queued', updated_at = $1
    WHERE kind = $2 AND status = 'running' AND updated_at <= $3
  `, [now.toISOString(), DRAFT_COPY_JOB_KIND, staleBefore]);
  return recovered.rowCount > 0;
}

async function runDraftCopyJob(
  database: AsyncServiceDatabase,
  ai: DraftCopyAiBoundary,
  collectionService: CollectionServiceConnection | undefined,
  job: DraftCopyJobPayload & { jobId: string },
  now: Date,
  vision?: DraftCopyVisionBoundary,
): Promise<void> {
  const product = await getPlatformProduct(database, job.platformProductId);
  if (product.platform !== "shein-us-marketplace") {
    // 非 SHEIN 平台保持既有行为，不调用这个模型。
    await completeJob(database, job.jobId, now);
    return;
  }
  const force = job.force === true;
  const eligibility = await canApplyGeneratedPlatformCopy(database, product, job.baseRevisionId, { force });
  if (!eligibility.ok) {
    await setPlatformCopyGeneration(database, job.platformProductId, {
      status: "stale",
      baseRevisionId: job.baseRevisionId,
      reason: eligibility.reason,
    }, now);
    return;
  }
  const { evidence, collected } = await collectEvidence(collectionService, product);
  let visualStyleTags: VisualStyleTagsResult | undefined = product.content.visualStyleTags;
  if ((!visualStyleTags?.tags.length || visualStyleTags.briefVersion !== draftCopyVisualBriefVersion) && vision && collected) {
    visualStyleTags = await vision.extractStyleTags(collected, now).catch(() => undefined) ?? visualStyleTags;
  }
  const hasStructuredBrief = Boolean(
    visualStyleTags?.productPositioning
    || visualStyleTags?.silhouetteAndDetails?.length
    || visualStyleTags?.wearingOccasions?.length
    || visualStyleTags?.occasionSuggestion
    || visualStyleTags?.misleadingSourceTerms?.length,
  );
  const enrichedEvidence: DraftCopyEvidence = {
    ...evidence,
    ...(visualStyleTags?.tags.length ? { visualTags: visualStyleTags.tags } : {}),
    ...(hasStructuredBrief && visualStyleTags ? {
      visualBrief: {
        ...(visualStyleTags.productPositioning ? { productPositioning: visualStyleTags.productPositioning } : {}),
        ...(visualStyleTags.silhouetteAndDetails?.length
          ? { silhouetteAndDetails: visualStyleTags.silhouetteAndDetails }
          : {}),
        ...(visualStyleTags.wearingOccasions?.length
          ? { wearingOccasions: visualStyleTags.wearingOccasions }
          : {}),
        ...(visualStyleTags.occasionSuggestion ? { occasionSuggestion: visualStyleTags.occasionSuggestion } : {}),
        ...(visualStyleTags.misleadingSourceTerms?.length
          ? { misleadingSourceTerms: visualStyleTags.misleadingSourceTerms }
          : {}),
      },
    } : {}),
  };
  const copy = await ai.generateCopy(enrichedEvidence);
  const applied = await applyGeneratedPlatformCopy(
    database, job.platformProductId, copy, job.baseRevisionId, now,
    { force, ...(visualStyleTags ? { visualStyleTags } : {}) },
  );
  await recordPublishingOperation(database, applied.applied
    ? "platform_draft_copy_generated"
    : "platform_draft_copy_discarded", "platform_draft", job.platformProductId, {
    provider: copy.provider,
    model: copy.model,
    promptVersion: copy.promptVersion,
    baseRevisionId: job.baseRevisionId,
    ...(visualStyleTags?.tags.length ? { visualTagCount: visualStyleTags.tags.length } : {}),
    ...(applied.reason ? { reason: applied.reason } : {}),
  }, now);
}

const excludedCopyParamNames = /^(?:货源类别|库存类型|是否外贸|是否跨境.*|最快出货时间|最晚发货时间|发货时间|发货地|产地|货号|毛重|净重|包装体积|体积|上市年份.*|适用人群类型|是否带USB|包装|条码|起批量)$/i;

async function collectEvidence(
  collectionService: CollectionServiceConnection | undefined,
  product: Awaited<ReturnType<typeof getPlatformProduct>>,
): Promise<{
  evidence: DraftCopyEvidence;
  collected: Awaited<ReturnType<typeof readCollectedProduct>> | undefined;
}> {
  const collected = collectionService
    ? await readCollectedProduct(collectionService, product.sourceProductId)
    : undefined;
  const content = product.content as PlatformProductContent & {
    sourceTitle?: string;
    sourceCategoryName?: string;
    sourceCategoryPath?: string[];
  };
  return {
    collected,
    evidence: {
      platform: product.platform,
      sourceTitle: collected?.title.text || content.sourceTitle || content.title.value,
      standardCategoryId: collected?.standardCategoryId ?? null,
      sourceParameters: (collected?.attributes ?? [])
        .filter((attribute) =>
          attribute.name
          && attribute.value
          && attribute.value.trim() !== "其他"
          && !excludedCopyParamNames.test(attribute.name.trim()))
        .map((attribute) => ({ name: attribute.name, value: attribute.value })),
      variantValues: content.variantAxes
        ?.flatMap((axis) => axis.values?.map((value) => value.sourceLabel ?? value.valueId) ?? []) ?? [],
      ...optionalEvidence("sourceCategoryName", collected?.sourceCategory?.name ?? content.sourceCategoryName),
      ...optionalEvidence("sourceCategoryPath", collected?.sourceCategory?.path ?? content.sourceCategoryPath),
    },
  };
}

function optionalEvidence<K extends "sourceCategoryName" | "sourceCategoryPath">(
  key: K,
  value: DraftCopyEvidence[K] | undefined,
): Partial<Pick<DraftCopyEvidence, K>> {
  return value === undefined ? {} : { [key]: value } as Pick<DraftCopyEvidence, K>;
}

async function claimNextDraftCopyJob(
  database: AsyncServiceDatabase,
  now: Date,
): Promise<(DraftCopyJobPayload & { jobId: string }) | undefined> {
  const timestamp = now.toISOString();
  const row = await database.queryOne<{ jobId: string; payloadJson: string }>(`
    WITH next_job AS (
      SELECT job_id FROM persisted_jobs
      WHERE kind = $1 AND status = 'queued' AND (payload_json::jsonb ->> 'nextAttemptAt') <= $2
      ORDER BY created_at, job_id
      FOR UPDATE SKIP LOCKED LIMIT 1
    )
    UPDATE persisted_jobs AS job SET status = 'running', updated_at = $2
    FROM next_job WHERE job.job_id = next_job.job_id
    RETURNING job.job_id AS "jobId", job.payload_json AS "payloadJson"
  `, [DRAFT_COPY_JOB_KIND, timestamp]);
  return row ? { ...JSON.parse(row.payloadJson) as DraftCopyJobPayload, jobId: row.jobId } : undefined;
}

async function failDraftCopyJob(
  database: AsyncServiceDatabase,
  jobId: string,
  platformProductId: string,
  reason: string,
  now: Date,
): Promise<void> {
  await setPlatformCopyGeneration(database, platformProductId, { status: "failed", reason }, now);
  await recordPublishingOperation(database, "platform_draft_copy_failed", "platform_draft", platformProductId, {
    reason,
  }, now, "failed");
  await completeJob(database, jobId, now);
}

async function completeJob(database: AsyncServiceDatabase, jobId: string, now: Date): Promise<void> {
  await completePersistedJob(database, jobId, "completed", now);
}

/**
 * 为先前因未配置 AI 密钥而失败、或因非文案类修订被误标 stale、或从未排队过的 SHEIN 草稿补排队。
 * 只在标题仍是来源初始值且描述未被人工改写时触发，每个当前修订只补排一次。
 */
export async function enqueueMissingDraftCopyJobs(
  database: AsyncServiceDatabase,
  ai: DraftCopyAiBoundary | undefined,
  now: Date,
): Promise<boolean> {
  if (!ai) return false;
  let enqueued = false;
  const rows = await database.query<{ platformProductId: string; revisionId: string }>(`
    SELECT p.platform_product_id AS "platformProductId", p.current_revision_id AS "revisionId"
    FROM platform_products p
    JOIN platform_product_revisions r ON r.revision_id = p.current_revision_id
    CROSS JOIN LATERAL (
      SELECT CASE WHEN pg_input_is_valid(p.copy_generation_json, 'jsonb')
        THEN NULLIF(p.copy_generation_json::jsonb, 'null'::jsonb) END AS state
    ) AS generation
    WHERE p.platform = 'shein-us-marketplace'
      AND (generation.state IS NULL
        OR generation.state @> '{"status":"failed","reason":"draft_copy_ai_unavailable"}'
        OR generation.state @> '{"status":"stale","reason":"draft_revision_changed"}')
      AND COALESCE(r.content_json::jsonb #>> '{title,source}', 'collected_product') = 'collected_product'
      AND (r.content_json::jsonb #>> '{description,source}') IS DISTINCT FROM 'manual'
      AND (generation.state IS NOT NULL OR COALESCE(
        NULLIF(r.content_json::jsonb -> 'copyGeneration', 'null'::jsonb) IS NULL
        OR (r.content_json::jsonb -> 'copyGeneration') @> '{"status":"failed","reason":"draft_copy_ai_unavailable"}'
        OR (r.content_json::jsonb -> 'copyGeneration') @> '{"status":"stale","reason":"draft_revision_changed"}', false
      ))
      AND NOT EXISTS (
        SELECT 1 FROM persisted_jobs job
        WHERE job.kind = $1 AND job.status IN ('queued', 'running')
          AND (CASE WHEN pg_input_is_valid(job.payload_json, 'jsonb')
            THEN job.payload_json::jsonb ->> 'platformProductId' END) = p.platform_product_id
      )
  `, [DRAFT_COPY_JOB_KIND]);
  for (const row of rows) {
    const jobId = `${DRAFT_COPY_JOB_KIND}:backfill:${row.platformProductId}:${row.revisionId}`;
    const payload: DraftCopyJobPayload = {
      attempts: 0,
      nextAttemptAt: now.toISOString(),
      platformProductId: row.platformProductId,
      baseRevisionId: row.revisionId,
    };
    const inserted = await database.execute(`INSERT INTO persisted_jobs (
      job_id, kind, status, payload_json, created_at, updated_at
    ) VALUES ($1, $2, 'queued', $3, $4, $5) ON CONFLICT(job_id) DO NOTHING`, [
      jobId, DRAFT_COPY_JOB_KIND, JSON.stringify(payload), now.toISOString(), now.toISOString(),
    ]);
    if (inserted.rowCount > 0) {
      await setPlatformCopyGeneration(database, row.platformProductId, { status: "queued" }, now);
      enqueued = true;
    }
  }
  return enqueued;
}

/** 显式重新生成：以一个全新的作业身份排队，即使当前已是人工编辑值也允许生成新的 AI 候选。 */
export async function requestDraftCopyRegeneration(
  database: AsyncServiceDatabase,
  platformProductId: string,
  now: Date,
): Promise<{ jobId: string }> {
  const product = await getPlatformProduct(database, platformProductId);
  const jobId = `${DRAFT_COPY_JOB_KIND}:${platformProductId}:${product.revisionId}:${randomUUID()}`;
  const payload: DraftCopyJobPayload = {
    attempts: 0,
    nextAttemptAt: now.toISOString(),
    platformProductId,
    baseRevisionId: product.revisionId,
    force: true,
  };
  await database.execute(`INSERT INTO persisted_jobs (
    job_id, kind, status, payload_json, created_at, updated_at
  ) VALUES ($1, $2, 'queued', $3, $4, $5)`, [
    jobId, DRAFT_COPY_JOB_KIND, JSON.stringify(payload), now.toISOString(), now.toISOString(),
  ]);
  await setPlatformCopyGeneration(database, platformProductId, { status: "queued" }, now);
  return { jobId };
}
