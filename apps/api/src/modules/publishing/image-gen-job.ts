import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type SchemaDatabase } from "../../db/schema-db.js";
import { inspectImage } from "../collection/media-helpers.js";
import {
  claimPersistedJob,
  completePersistedJob,
  retryPersistedJob,
} from "./persisted-job.js";
import {
  aiGeneratedMediaDirectory,
  getPlatformProduct,
  listAiGeneratedMedia,
  updateAiGeneratedMediaCandidate,
  upsertAiGeneratedMediaCandidate,
  type AiGeneratedMediaCandidate,
} from "./platform-products.js";
import {
  ImageGenAiError,
  type ImageGenAiBoundary,
  type ImageGenCategoryScope,
  type ImageGenTemplate,
} from "./image-gen-ai.js";
import { readImageGenAiConfig } from "./image-gen-ai-config.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import { PublishingRequestError } from "./target-store.js";

export const IMAGE_GEN_JOB_KIND = "platform_draft_image_gen";

const defaultMaxAttempts = 3;
const runningLeaseMs = 10 * 60_000;

export interface ImageGenJobPayload {
  candidateId: string;
  platformProductId: string;
  colorValueId: string;
  sourceResourceId: string;
  sourceImagePath: string;
  template: ImageGenTemplate;
  targetSlot: "detail" | "square";
  categoryScope: ImageGenCategoryScope;
  colorLabel?: string;
  customPrompt?: string;
  attempts: number;
  nextAttemptAt: string;
}

export interface RequestDraftImageGenInput {
  template?: unknown;
  targetSlot?: unknown;
  colorValueId?: unknown;
  sourceResourceId?: unknown;
  customPrompt?: unknown;
}

/**
 * 为单个草稿排入 AI 商品图生成任务（按颜色或指定原图）。
 * 候选记录挂在 platform_products.ai_generated_media_json，排队与失败不会递增草稿 revisionId。
 */
export async function requestDraftImageGeneration(
  database: SchemaDatabase,
  platformProductId: string,
  body: unknown,
  now: Date,
  options: { requireConfigured?: boolean } = {},
): Promise<{ candidates: AiGeneratedMediaCandidate[]; jobIds: string[] }> {
  if (options.requireConfigured && !readImageGenAiConfig()) {
    throw new PublishingRequestError(
      "image_gen_ai_unavailable",
      "Configure IMAGE_GEN_AI_API_KEY and IMAGE_GEN_AI_BASE_URL before generating AI product images.",
      409,
    );
  }
  const input = (body && typeof body === "object" ? body : {}) as RequestDraftImageGenInput;
  const template: ImageGenTemplate = input.template === "model_wear" ? "model_wear" : "studio_cleanup";
  const targetSlot: "detail" | "square" = input.targetSlot === "detail" || input.targetSlot === "square"
    ? input.targetSlot
    : template === "studio_cleanup" ? "square" : "detail";
  const customPrompt = typeof input.customPrompt === "string" && input.customPrompt.trim()
    ? input.customPrompt.trim().slice(0, 300)
    : undefined;

  const product = await getPlatformProduct(database, platformProductId);
  const targets = resolveTargetMedia(product, input);
  if (!targets.length) {
    throw new PublishingRequestError(
      "media_source_not_found",
      "No eligible source product image was found for AI image generation.",
      400,
    );
  }
  const categoryScope = detectScope(product);
  const colorLabels = buildColorLabels(product);
  const existing = await listAiGeneratedMedia(database, platformProductId);
  const candidates: AiGeneratedMediaCandidate[] = [];
  const jobIds: string[] = [];

  for (const media of targets) {
    const colorValueId = media.colorValueId ?? "default";
    const active = existing.find((item) =>
      item.colorValueId === colorValueId
      && item.sourceResourceId === media.sourceResourceId
      && item.template === template
      && item.targetSlot === targetSlot
      && (item.status === "queued" || item.status === "running"));
    if (active) {
      candidates.push(active);
      continue;
    }
    const candidateId = randomUUID();
    const nowIso = now.toISOString();
    const candidate: AiGeneratedMediaCandidate = {
      candidateId,
      colorValueId,
      sourceResourceId: media.sourceResourceId,
      template,
      targetSlot,
      status: "queued",
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const jobId = `${IMAGE_GEN_JOB_KIND}:${platformProductId}:${candidateId}`;
    const payload: ImageGenJobPayload = {
      candidateId,
      platformProductId,
      colorValueId,
      sourceResourceId: media.sourceResourceId,
      sourceImagePath: media.assetRef,
      template,
      targetSlot,
      categoryScope,
      ...(colorLabels.get(colorValueId) ? { colorLabel: colorLabels.get(colorValueId)! } : {}),
      ...(customPrompt ? { customPrompt } : {}),
      attempts: 0,
      nextAttemptAt: nowIso,
    };
    await database.execute(`INSERT INTO persisted_jobs (
      job_id, kind, status, payload_json, created_at, updated_at
    ) VALUES ($1, $2, 'queued', $3, $4, $5)`, [
      jobId, IMAGE_GEN_JOB_KIND, JSON.stringify(payload), nowIso, nowIso,
    ]);
    await upsertAiGeneratedMediaCandidate(database, platformProductId, candidate);
    candidates.push(candidate);
    jobIds.push(jobId);
  }
  await recordPublishingOperation(database, "platform_draft_image_gen_requested", "platform_draft", platformProductId, {
    template,
    targetSlot,
    count: candidates.length,
  }, now);
  return { candidates, jobIds };
}

export async function batchRequestDraftImageGeneration(
  database: SchemaDatabase,
  body: unknown,
  now: Date,
): Promise<{
  items: Array<{ draftId: string; ok: boolean; count?: number; code?: string; detail?: string }>;
}> {
  const input = (body && typeof body === "object" ? body : {}) as {
    draftIds?: unknown;
    template?: unknown;
    targetSlot?: unknown;
    customPrompt?: unknown;
  };
  if (!Array.isArray(input.draftIds) || !input.draftIds.length || input.draftIds.length > 100) {
    throw new PublishingRequestError("invalid_request", "Choose between one and 100 publishing drafts.", 400);
  }
  const draftIds = [...new Set(input.draftIds.filter((id): id is string => typeof id === "string" && Boolean(id.trim())).map((id) => id.trim()))];
  const items: Array<{ draftId: string; ok: boolean; count?: number; code?: string; detail?: string }> = [];
  for (const draftId of draftIds) {
    try {
      const result = await requestDraftImageGeneration(database, draftId, {
        template: input.template,
        targetSlot: input.targetSlot,
        customPrompt: input.customPrompt,
      }, now);
      items.push({ draftId, ok: true, count: result.candidates.length });
    } catch (error) {
      if (error instanceof PublishingRequestError) {
        items.push({ draftId, ok: false, code: error.code, detail: error.message });
      } else {
        items.push({ draftId, ok: false, code: "image_gen_request_failed", detail: "Could not queue AI image generation." });
      }
    }
  }
  return { items };
}

export async function processImageGenJobs(
  database: SchemaDatabase,
  ai: ImageGenAiBoundary | undefined,
  dataDir: string,
  now: Date,
  limit = 2,
  maxAttempts = defaultMaxAttempts,
): Promise<boolean> {
  await recoverStaleImageGenJobs(database, now);
  let progressed = false;
  for (let index = 0; index < limit; index += 1) {
    const job = await claimNextImageGenJob(database, now);
    if (!job) break;
    progressed = true;
    if (!ai) {
      await failImageGenJob(database, job, "image_gen_ai_unavailable", now);
      continue;
    }
    try {
      await updateAiGeneratedMediaCandidate(database, job.platformProductId, job.candidateId, {
        status: "running",
        updatedAt: now.toISOString(),
      });
      const generated = await ai.generateImage({
        sourceImagePath: job.sourceImagePath,
        template: job.template,
        categoryScope: job.categoryScope,
        ...(job.colorLabel ? { colorLabel: job.colorLabel } : {}),
        ...(job.customPrompt ? { customPrompt: job.customPrompt } : {}),
      });
      const inspected = inspectImage(generated.bytes, generated.mimeType);
      const ext = inspected.mimeType === "image/jpeg" ? "jpg" : inspected.mimeType === "image/webp" ? "webp" : "png";
      const directory = aiGeneratedMediaDirectory(dataDir, job.platformProductId);
      mkdirSync(directory, { recursive: true });
      const finalPath = join(directory, `${job.candidateId}.${ext}`);
      const tempPath = `${finalPath}.tmp`;
      writeFileSync(tempPath, generated.bytes);
      renameSync(tempPath, finalPath);
      await updateAiGeneratedMediaCandidate(database, job.platformProductId, job.candidateId, {
        status: "pending_review",
        assetRef: finalPath,
        width: inspected.width,
        height: inspected.height,
        provider: generated.provider,
        model: generated.model,
        updatedAt: now.toISOString(),
      });
      await completePersistedJob(database, job.jobId, "completed", now);
      await recordPublishingOperation(database, "platform_draft_image_generated", "platform_draft", job.platformProductId, {
        candidateId: job.candidateId,
        template: job.template,
        targetSlot: job.targetSlot,
        model: generated.model,
      }, now);
    } catch (error) {
      if (error instanceof ImageGenAiError && !error.retryable) {
        await failImageGenJob(database, job, error.code, now);
        continue;
      }
      const code = error instanceof ImageGenAiError ? error.code : "image_gen_ai_failed";
      const attempts = job.attempts + 1;
      if (attempts >= maxAttempts) {
        await failImageGenJob(database, job, code, now);
        continue;
      }
      await retryPersistedJob(database, { jobId: job.jobId, payload: job }, now, maxAttempts);
    }
  }
  return progressed;
}

async function recoverStaleImageGenJobs(database: SchemaDatabase, now: Date): Promise<void> {
  const staleBefore = new Date(now.getTime() - runningLeaseMs).toISOString();
  await database.execute(`
    UPDATE persisted_jobs SET status = 'queued', updated_at = $1
    WHERE kind = $2 AND status = 'running' AND updated_at <= $3
  `, [now.toISOString(), IMAGE_GEN_JOB_KIND, staleBefore]);
}

async function claimNextImageGenJob(
  database: SchemaDatabase,
  now: Date,
): Promise<(ImageGenJobPayload & { jobId: string }) | undefined> {
  const rows = await database.query<{ jobId: string; payloadJson: string }>(`
    SELECT job_id AS "jobId", payload_json AS "payloadJson" FROM persisted_jobs
    WHERE kind = $1 AND status = 'queued' ORDER BY created_at, job_id
  `, [IMAGE_GEN_JOB_KIND]);
  for (const row of rows) {
    const payload = JSON.parse(row.payloadJson) as ImageGenJobPayload;
    if (Date.parse(payload.nextAttemptAt) > now.getTime()) continue;
    if (await claimPersistedJob(database, row.jobId, now)) return { jobId: row.jobId, ...payload };
  }
  return undefined;
}

async function failImageGenJob(
  database: SchemaDatabase,
  job: ImageGenJobPayload & { jobId: string },
  reason: string,
  now: Date,
): Promise<void> {
  await updateAiGeneratedMediaCandidate(database, job.platformProductId, job.candidateId, {
    status: "failed",
    reason,
    updatedAt: now.toISOString(),
  });
  await recordPublishingOperation(database, "platform_draft_image_gen_failed", "platform_draft", job.platformProductId, {
    candidateId: job.candidateId,
    reason,
  }, now, "failed");
  await completePersistedJob(database, job.jobId, "completed", now);
}

function resolveTargetMedia(
  product: Awaited<ReturnType<typeof getPlatformProduct>>,
  input: RequestDraftImageGenInput,
) {
  const sourceMedia = product.content.media.filter((item) => item.origin !== "ai_generated");
  if (typeof input.sourceResourceId === "string" && input.sourceResourceId.trim()) {
    const found = sourceMedia.find((item) => item.sourceResourceId === input.sourceResourceId!.toString().trim());
    return found ? [found] : [];
  }
  if (typeof input.colorValueId === "string" && input.colorValueId.trim()) {
    const colorId = input.colorValueId.trim();
    const match = sourceMedia.find((item) => item.colorValueId === colorId);
    return match ? [match] : [];
  }
  const byColor = new Map<string, (typeof sourceMedia)[number]>();
  for (const item of sourceMedia) {
    const colorKey = item.colorValueId ?? "default";
    const existing = byColor.get(colorKey);
    if (!existing || (item.sourceRole === "sku" && existing.sourceRole !== "sku")
      || (item.sourceRole === "main" && existing.sourceRole !== "sku" && existing.sourceRole !== "main")) {
      byColor.set(colorKey, item);
    }
  }
  return [...byColor.values()];
}

function detectScope(product: Awaited<ReturnType<typeof getPlatformProduct>>): ImageGenCategoryScope {
  const text = `${product.content.sourceTitle} ${product.content.title.value}`;
  if (/胸针|胸花|领针|丝巾扣|防走光扣|brooch|lapel[\s-]?pin|enamel[\s-]?pin|collar[\s-]?pin|scarf[\s-]?pin|badge[\s-]?pin|breastpin|corsage/i.test(text)) {
    return "women_brooches";
  }
  if (/鞋|靴|拖|凉鞋|乐福|高跟|shoe|heel|boot|sandal|loafer|slipper|sneaker|pump|flat/i.test(text)) {
    return "women_shoes";
  }
  if (/裙|衣|裤|衫|外套|卫衣|毛衣|连体|泳|dress|top|blouse|shirt|sweater|coat|jacket|pant|jean|skirt/i.test(text)) {
    return "women_apparel";
  }
  return "general";
}

function buildColorLabels(product: Awaited<ReturnType<typeof getPlatformProduct>>): Map<string, string> {
  const labels = new Map<string, string>();
  for (const axis of product.content.variantAxes ?? []) {
    for (const value of axis.values ?? []) {
      if (!labels.has(value.valueId)) {
        labels.set(value.valueId, value.platformValueLabel || value.sourceLabel || value.valueId);
      }
    }
  }
  return labels;
}
