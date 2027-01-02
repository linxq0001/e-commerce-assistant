import { randomUUID } from "node:crypto";
import { type SchemaQueryable, type SchemaDatabase } from "../../db/schema-db.js";
import { schedulerWakeBus } from "../../schedulers.js";
import {
  readCollectedProduct,
  type CollectionServiceConnection,
} from "./collection-service-import.js";
import {
  applyGeneratedPlatformCopy,
  canApplyGeneratedPlatformCopy,
  getPlatformProduct,
  readCopyGeneration,
  setPlatformCopyGeneration,
  type PlatformCopyGeneration,
  type PlatformProductContent,
} from "./platform-products.js";
import {
  DraftCopyAiError,
  draftCopyTitleLength,
  inspectDraftCopyNaturalness,
  maxDraftCopyTitleLength,
  maxSearchKeywordsCount,
  type DraftCopyResult,
  type DraftCopyAiBoundary,
  type DraftCopyEvidence,
} from "./draft-copy-ai.js";
import { draftCopyVisualBriefVersion, type DraftCopyVisionBoundary, type VisualStyleTagsResult } from "./draft-copy-vision.js";
import { sheinAiReviewMode } from "./publishing-draft-readiness.js";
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
const rejectedCopyReasons: Record<string, string> = {
  invalid_content: "AI 未返回完整的英文标题和描述",
  empty_title: "AI 生成的英文标题为空",
  empty_description: "AI 生成的英文描述为空",
  title_too_long: "AI 生成的英文标题超过 150 字符",
  invalid_keywords: "AI 未生成有效的英文搜索关键词",
};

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
  database: SchemaQueryable,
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
  schedulerWakeBus.notify("publishing.draft");
}

/**
 * 处理排队中的文案作业。每轮受 limit 限制，作业用条件更新领取，
 * 多个 worker 同时看到同一个作业时只有一个能真正执行它。
 */
export async function processDraftCopyJobs(
  database: SchemaDatabase,
  ai: DraftCopyAiBoundary | undefined,
  collectionService: CollectionServiceConnection | undefined,
  now: Date,
  limit = 3,
  maxAttempts = defaultDraftCopyMaxAttempts,
  vision?: DraftCopyVisionBoundary,
): Promise<boolean> {
  await recoverStaleDraftCopyJobs(database, now);
  const claimed: Array<DraftCopyJobPayload & { jobId: string }> = [];
  for (let index = 0; index < limit; index += 1) {
    const job = await claimNextDraftCopyJob(database, now);
    if (!job) break;
    claimed.push(job);
  }
  if (!claimed.length) return false;
  await Promise.all(claimed.map(async (job) => {
    if (!ai) {
      await failDraftCopyJob(database, job.jobId, job.platformProductId, "draft_copy_ai_unavailable", now);
      return;
    }
    try {
      await setPlatformCopyGeneration(database, job.platformProductId, {
        status: "running",
        baseRevisionId: job.baseRevisionId,
      }, now);
      await runDraftCopyJob(database, ai, collectionService, job, now, vision);
      await completeJob(database, job.jobId, now);
    } catch (error) {
      if (error instanceof DraftCopyAiError && !error.retryable) {
        await failDraftCopyJob(database, job.jobId, job.platformProductId, error.code, now);
        return;
      }
      const code = error instanceof DraftCopyAiError ? error.code : "draft_copy_ai_failed";
      const attempts = job.attempts + 1;
      if (attempts >= maxAttempts) {
        const reviewReason = code === "unnatural_translation_copy" && error instanceof DraftCopyAiError
          ? error.message : rejectedCopyReasons[code];
        await failDraftCopyJob(database, job.jobId, job.platformProductId, code, now, reviewReason);
        return;
      }
      await retryPersistedJob(database, { jobId: job.jobId, payload: job }, now, maxAttempts, { maxDelayMs: 60_000 });
    }
  }));
  return true;
}

/**
 * 服务重启或 worker 崩溃后，停在 running 的作业没有任何进程会推进它。
 * 超过租约就放回队列，草稿的文案生成不会永久卡在“生成中”。
 */
export async function recoverStaleDraftCopyJobs(database: SchemaDatabase, now: Date): Promise<void> {
  const staleBefore = new Date(now.getTime() - runningLeaseMs).toISOString();
  await database.execute(`
    UPDATE persisted_jobs SET status = 'queued', updated_at = $1
    WHERE kind = $2 AND status = 'running' AND updated_at <= $3
  `, [now.toISOString(), DRAFT_COPY_JOB_KIND, staleBefore]);
}

async function runDraftCopyJob(
  database: SchemaDatabase,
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
  const qualityIssues = inspectDraftCopyForAutoConfirmation(copy, enrichedEvidence);
  const applied = await applyGeneratedPlatformCopy(
    database, job.platformProductId, copy, job.baseRevisionId, now,
    { force, qualityIssues, ...(visualStyleTags ? { visualStyleTags } : {}) },
  );
  await recordPublishingOperation(database, applied.applied
    ? "platform_draft_copy_generated"
    : "platform_draft_copy_discarded", "platform_draft", job.platformProductId, {
    provider: copy.provider,
    model: copy.model,
    promptVersion: copy.promptVersion,
    baseRevisionId: job.baseRevisionId,
    ...(visualStyleTags?.tags.length ? { visualTagCount: visualStyleTags.tags.length } : {}),
    ...(applied.applied ? { confirmation: qualityIssues.length || sheinAiReviewMode() === "manual" ? "pending_confirmation" : "auto_confirmed", qualityIssues } : {}),
    ...(applied.reason ? { reason: applied.reason } : {}),
  }, now);
}

export function inspectDraftCopyForAutoConfirmation(
  copy: Pick<DraftCopyResult, "title" | "description" | "searchKeywords">,
  evidence?: DraftCopyEvidence,
): string[] {
  const issues: string[] = [];
  const title = copy.title.trim();
  const description = copy.description.trim();
  if (!/[a-z]/i.test(title)) issues.push("商品标题必须包含英文文字");
  if (draftCopyTitleLength(title) > maxDraftCopyTitleLength) {
    issues.push(`商品标题超过 ${maxDraftCopyTitleLength} 字符`);
  }
  if (!/[a-z]/i.test(description)) issues.push("商品描述必须包含英文文字");
  const keywords = copy.searchKeywords;
  if (!keywords.length || keywords.length > maxSearchKeywordsCount
    || keywords.some((keyword) => !/^[a-z0-9][a-z0-9 &'’-]*$/i.test(keyword.trim()) || !/[a-z]/i.test(keyword))) {
    issues.push("搜索关键词必须是独立的英文短语");
  }
  if ([title, description, ...keywords].some((value) => /\p{Script=Han}/u.test(value))) {
    issues.push("英文文案含有中文字符");
  }
  const terms = process.env.SHEIN_COPY_RESTRICTED_TERMS?.split(",").map((term) => term.trim()).filter(Boolean) ?? [];
  const normalized = [title, description, ...keywords].join("\n").normalize("NFKC").toLowerCase();
  for (const term of terms) {
    const escaped = term.normalize("NFKC").toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "u").test(normalized)) {
      issues.push(`文案包含受限词：${term}`);
    }
  }
  return [...issues, ...inspectDraftCopyNaturalness(copy, evidence)];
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
  const activeCategoryId = content.categoryId ?? content.categoryResolution?.selectedCategoryId;
  const resolvedCandidate = activeCategoryId
    ? content.categoryResolution?.candidates?.find((candidate) => candidate.categoryId === activeCategoryId)
    : undefined;
  const sourceCategoryName = collected?.sourceCategory?.name ?? content.sourceCategoryName ?? resolvedCandidate?.label;
  const sourceCategoryPath = collected?.sourceCategory?.path?.length
    ? collected.sourceCategory.path
    : content.sourceCategoryPath?.length
      ? content.sourceCategoryPath
      : resolvedCandidate?.path;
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
      ...optionalEvidence("sourceCategoryName", sourceCategoryName),
      ...optionalEvidence("sourceCategoryPath", sourceCategoryPath),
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
  database: SchemaDatabase,
  now: Date,
): Promise<(DraftCopyJobPayload & { jobId: string }) | undefined> {
  const rows = await database.query<{ jobId: string; payloadJson: string }>(`
    SELECT job_id AS "jobId", payload_json AS "payloadJson" FROM persisted_jobs
    WHERE kind = $1 AND status = 'queued' ORDER BY created_at, job_id
  `, [DRAFT_COPY_JOB_KIND]);
  for (const row of rows) {
    const payload = JSON.parse(row.payloadJson) as DraftCopyJobPayload;
    if (Date.parse(payload.nextAttemptAt) > now.getTime()) continue;
    if (await claimPersistedJob(database, row.jobId, now)) return { jobId: row.jobId, ...payload };
  }
  return undefined;
}

async function failDraftCopyJob(
  database: SchemaDatabase,
  jobId: string,
  platformProductId: string,
  reason: string,
  now: Date,
  reviewReason?: string,
): Promise<void> {
  await setPlatformCopyGeneration(database, platformProductId, {
    status: reviewReason ? "pending_confirmation" : "failed",
    reason: reviewReason ?? reason,
  }, now);
  await recordPublishingOperation(database, "platform_draft_copy_failed", "platform_draft", platformProductId, {
    reason,
  }, now, "failed");
  await completeJob(database, jobId, now);
}

async function completeJob(database: SchemaDatabase, jobId: string, now: Date): Promise<void> {
  await completePersistedJob(database, jobId, "completed", now);
}

/**
 * 为先前因未配置 AI 密钥而失败、或因非文案类修订被误标 stale、或从未排队过的 SHEIN 草稿补排队。
 * 只在标题仍是来源初始值且描述未被人工改写时触发，每个当前修订只补排一次。
 */
export async function enqueueMissingDraftCopyJobs(
  database: SchemaDatabase,
  ai: DraftCopyAiBoundary | undefined,
  now: Date,
): Promise<void> {
  if (!ai) return;
  const activeJobs = await database.query<{ payloadJson: string }>(`
    SELECT payload_json AS "payloadJson" FROM persisted_jobs
    WHERE kind = $1 AND status IN ('queued', 'running')
  `, [DRAFT_COPY_JOB_KIND]);
  const activeProductIds = new Set<string>();
  for (const row of activeJobs) {
    try {
      const payload = JSON.parse(String(row.payloadJson)) as Partial<DraftCopyJobPayload>;
      if (typeof payload.platformProductId === "string" && payload.platformProductId) {
        activeProductIds.add(payload.platformProductId);
      }
    } catch {
      // ignore malformed legacy payload
    }
  }
  const rows = await database.query<{
    platformProductId: string;
    revisionId: string;
    contentJson: string;
    copyGenerationJson: string | null;
  }>(`
    SELECT p.platform_product_id AS "platformProductId", p.current_revision_id AS "revisionId",
      r.content_json AS "contentJson", p.copy_generation_json AS "copyGenerationJson"
    FROM platform_products p
    JOIN platform_product_revisions r ON r.revision_id = p.current_revision_id
    WHERE p.platform = 'shein-us-marketplace' AND p.shoe_store_id=''
  `);
  for (const row of rows) {
    if (activeProductIds.has(row.platformProductId)) continue;
    let content: PlatformProductContent;
    try {
      content = JSON.parse(String(row.contentJson)) as PlatformProductContent;
    } catch {
      continue;
    }
    const titleSource = content.title?.source ?? "collected_product";
    const descriptionSource = content.description?.source ?? "collected_product";
    if (titleSource !== "collected_product" || descriptionSource === "manual") continue;
    const generation: PlatformCopyGeneration | undefined = readCopyGeneration(row.copyGenerationJson)
      ?? content.copyGeneration;
    const shouldBackfill = !generation
      || (generation.status === "failed" && generation.reason === "draft_copy_ai_unavailable")
      || (generation.status === "stale" && generation.reason === "draft_revision_changed");
    if (!shouldBackfill) continue;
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
      activeProductIds.add(row.platformProductId);
      await setPlatformCopyGeneration(database, row.platformProductId, { status: "queued" }, now);
    }
  }
}

/** 显式重新生成：以一个全新的作业身份排队，即使当前已是人工编辑值也允许生成新的 AI 候选。 */
export async function requestDraftCopyRegeneration(
  database: SchemaDatabase,
  platformProductId: string,
  now: Date,
): Promise<{ jobId: string; reused: boolean }> {
  return database.transaction(async (tx) => {
    await tx.query("SELECT platform_product_id FROM platform_products WHERE platform_product_id = $1 FOR UPDATE", [platformProductId]);
    const product = await getPlatformProduct(tx, platformProductId);
    const active = await tx.queryOne<{ jobId: string }>(`
      SELECT job_id AS "jobId" FROM persisted_jobs
      WHERE kind = $1 AND status IN ('queued', 'running')
        AND payload_json::jsonb ->> 'platformProductId' = $2
      ORDER BY created_at, job_id LIMIT 1
    `, [DRAFT_COPY_JOB_KIND, platformProductId]);
    if (active) return { jobId: active.jobId, reused: true };

    const jobId = `${DRAFT_COPY_JOB_KIND}:${platformProductId}:${product.revisionId}:${randomUUID()}`;
    const payload: DraftCopyJobPayload = {
      attempts: 0,
      nextAttemptAt: now.toISOString(),
      platformProductId,
      baseRevisionId: product.revisionId,
      force: true,
    };
    await tx.execute(`INSERT INTO persisted_jobs (
      job_id, kind, status, payload_json, created_at, updated_at
    ) VALUES ($1, $2, 'queued', $3, $4, $5)`, [
      jobId, DRAFT_COPY_JOB_KIND, JSON.stringify(payload), now.toISOString(), now.toISOString(),
    ]);
    await setPlatformCopyGeneration(tx, platformProductId, { status: "queued" }, now);
    return { jobId, reused: false };
  });
}
