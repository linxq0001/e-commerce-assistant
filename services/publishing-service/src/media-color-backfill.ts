import type { AsyncServiceDatabase } from "@commerce/service-runtime";
import { readCollectedProduct, type CollectionServiceConnection } from "./collection-service-import.js";
import {
  classifyProductMediaByColor,
  MEDIA_COLOR_CLASSIFIER_VERSION,
} from "./media-color-classifier.js";
import {
  classifyProductMediaWithVision,
  pendingVisionClassification,
  VISION_CLASSIFIER_JOB_KIND,
  VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
  visionClassifierJobId,
  visionClassificationRequired,
  VisionClassifierError,
} from "./vision-media-color-classifier.js";
import {
  getPlatformProduct,
  refreshStalePlatformProductSwatches,
  savePlatformProductMediaClassification,
  savePlatformProductMediaClassificationStatus,
  type PlatformProductContent,
} from "./platform-products.js";
import { PublishingRequestError } from "./target-store.js";
import { GENERATED_SKC_MEDIA_VERSION, generateSkcMedia } from "./generated-skc-media.js";
import { readVisionClassifierConfig, type VisionClassifierConfig } from "./vision-classifier-config.js";
import {
  claimPersistedJob,
  completePersistedJob as completeJob,
  enqueuePersistedJob,
  nextPersistedJob as nextJob,
  retryPersistedJob as scheduleRetry,
} from "./persisted-job.js";

const JOB_KIND = "platform_product_media_color";
const SWATCH_REFRESH_JOB_KIND = "platform_product_swatch_refresh";
const MEDIA_JOB_CONCURRENCY = 4;
const RUNNING_JOB_STALE_MS = 10 * 60 * 1000;
const MAX_RETRY_DELAY_MS = 60_000;

type JobPayload = {
  platformProductId: string;
  attempts: number;
  nextAttemptAt: string;
  force?: boolean;
};

export async function draftMediaClassificationJob(
  database: AsyncServiceDatabase,
  platformProductId: string,
  requestAt?: Date,
) {
  const config = readVisionClassifierConfig();
  const kind = config ? VISION_CLASSIFIER_JOB_KIND : JOB_KIND;
  const jobId = config ? visionClassifierJobId(platformProductId, config)
    : `${JOB_KIND}:${platformProductId}:v${MEDIA_COLOR_CLASSIFIER_VERSION}`;
  if (requestAt) {
    await getPlatformProduct(database, platformProductId);
    const timestamp = requestAt.toISOString();
    const payload: JobPayload = { platformProductId, attempts: 0, nextAttemptAt: timestamp, force: true };
    await database.execute(`
      INSERT INTO persisted_jobs (job_id, kind, status, payload_json, created_at, updated_at)
      VALUES ($1, $2, 'queued', $3, $4, $4)
      ON CONFLICT (job_id) DO UPDATE SET status = 'queued', payload_json = excluded.payload_json,
        updated_at = excluded.updated_at
      WHERE persisted_jobs.status = 'completed'
    `, [jobId, kind, JSON.stringify(payload), timestamp]);
  }
  const job = await database.queryOne<{ status: string; result: string | null }>(`
    SELECT status, payload_json::jsonb->>'result' AS result FROM persisted_jobs WHERE job_id = $1
  `, [jobId]);
  if (!job) throw new PublishingRequestError("not_found", "未找到图片分色任务。", 404);
  return job;
}

export async function enqueueMissingMediaColorJobs(
  database: AsyncServiceDatabase,
  now: Date,
): Promise<void> {
  for (const row of await currentPlatformProducts(database)) {
    const content = row.content;
    if (
      content.mediaClassification?.status === "ready"
      && content.generatedSkcMedia
      && (content.generatedSkcMedia.version ?? 0) < GENERATED_SKC_MEDIA_VERSION
    ) {
      const refreshPayload: JobPayload = {
        platformProductId: row.platformProductId,
        attempts: 0,
        nextAttemptAt: now.toISOString(),
      };
      await enqueuePersistedJob(
        database,
        `${SWATCH_REFRESH_JOB_KIND}:${row.platformProductId}:v${GENERATED_SKC_MEDIA_VERSION}`,
        SWATCH_REFRESH_JOB_KIND,
        refreshPayload,
        now,
      );
    }
    // 云端模式待精修的商品交给视觉作业，本地启发式不再抢占。
    if (content.mediaClassification?.status === "pending") continue;
    if ((content.mediaClassification?.version ?? 0) >= MEDIA_COLOR_CLASSIFIER_VERSION) continue;
    const payload: JobPayload = {
      platformProductId: row.platformProductId,
      attempts: 0,
      nextAttemptAt: now.toISOString(),
    };
    await enqueuePersistedJob(
      database,
      `${JOB_KIND}:${row.platformProductId}:v${MEDIA_COLOR_CLASSIFIER_VERSION}`,
      JOB_KIND,
      payload,
      now,
    );
  }
}

export async function enqueueMissingMediaColorVisionJobs(
  database: AsyncServiceDatabase,
  now: Date,
  config: VisionClassifierConfig | undefined = readVisionClassifierConfig(),
): Promise<void> {
  if (!config) return;
  for (const row of await currentPlatformProducts(database)) {
    if (!visionClassificationRequired(row.content.mediaClassification, config)) continue;
    const payload: JobPayload = {
      platformProductId: row.platformProductId,
      attempts: 0,
      nextAttemptAt: now.toISOString(),
    };
    const jobId = visionClassifierJobId(row.platformProductId, config);
    // 旧版把失败作业标为 completed，却没有结束草稿上的 pending 状态。
    if (row.content.mediaClassification?.status === "pending") {
      await database.execute(`
        UPDATE persisted_jobs SET status = 'queued', payload_json = $1, updated_at = $2
        WHERE job_id = $3 AND status = 'completed' AND payload_json::jsonb->>'result' = 'failed'
      `, [JSON.stringify(payload), now.toISOString(), jobId]);
    }
    await enqueuePersistedJob(
      database,
      jobId,
      VISION_CLASSIFIER_JOB_KIND,
      payload,
      now,
    );
  }
}

export async function processMediaColorBackfill(
  database: AsyncServiceDatabase,
  collectionService: CollectionServiceConnection | undefined,
  dataDir: string,
  now: Date,
  limit = MEDIA_JOB_CONCURRENCY,
): Promise<boolean> {
  const jobs = await claimDueMediaJobs(database, JOB_KIND, now, limit);
  if (jobs.length === 0) return false;

  await Promise.all(jobs.map(async (job) => {
    try {
      const platformProduct = await getPlatformProduct(database, job.payload.platformProductId) as unknown as {
        sourceProductId: string;
        content: PlatformProductContent;
      };
      const current = platformProduct.content.mediaClassification;
      // 已经被视觉精修或等待视觉精修的商品不再被启发式结果降级。
      if (!job.payload.force && (current?.status === "pending"
        || (current?.version ?? 0) >= MEDIA_COLOR_CLASSIFIER_VERSION)) {
        await completeJob(database, job.jobId, "superseded", now);
        return;
      }
      const product = await readCollectedProduct(collectionService, platformProduct.sourceProductId);
      const result = await classifyProductMediaByColor(product, now);
      if (job.payload.force && result.classification.status !== "ready") {
        await completeJob(database, job.jobId, result.classification.status, now);
        return;
      }
      const generatedSkcMedia = await generateSkcMedia(product, result, dataDir, now, platformProduct.content.generatedSkcMedia);
      await savePlatformProductMediaClassification(
        database, job.payload.platformProductId, product, result, generatedSkcMedia, now,
      );
      await completeJob(database, job.jobId, result.classification.status, now);
    } catch (error) {
      if (error instanceof PublishingRequestError && [
        "collection_service_unavailable",
        "collected_product_unavailable",
      ].includes(error.code)) {
        await scheduleRetry(database, job, now, undefined, { maxDelayMs: MAX_RETRY_DELAY_MS });
      } else if (job.payload.force) {
        await completeJob(database, job.jobId, "failed", now);
      } else if (!(error instanceof PublishingRequestError && error.code === "not_found")) {
        await savePlatformProductMediaClassificationStatus(database, job.payload.platformProductId, {
          version: MEDIA_COLOR_CLASSIFIER_VERSION,
          status: "failed",
          completedAt: now.toISOString(),
          reason: error instanceof PublishingRequestError ? error.code : "backfill_failed",
        }, now);
        await completeJob(database, job.jobId, "failed", now);
      } else {
        await completeJob(database, job.jobId, "missing_platform_product", now);
      }
    }
  }));
  return true;
}

export async function processMediaColorVisionBackfill(
  database: AsyncServiceDatabase,
  collectionService: CollectionServiceConnection | undefined,
  dataDir: string,
  now: Date,
  config: VisionClassifierConfig | undefined = readVisionClassifierConfig(),
  classify: typeof classifyProductMediaWithVision = classifyProductMediaWithVision,
  limit = MEDIA_JOB_CONCURRENCY,
): Promise<boolean> {
  if (!config) return false;
  const jobs = await claimDueMediaJobs(database, VISION_CLASSIFIER_JOB_KIND, now, limit);
  if (jobs.length === 0) return false;

  await Promise.all(jobs.map(async (job) => {
    try {
      const platformProduct = await getPlatformProduct(database, job.payload.platformProductId) as unknown as {
        sourceProductId: string;
        content: PlatformProductContent;
      };
      if (!job.payload.force && !visionClassificationRequired(platformProduct.content.mediaClassification, config)) {
        await completeJob(database, job.jobId, "superseded", now);
        return;
      }
      const product = await readCollectedProduct(collectionService, platformProduct.sourceProductId);
      const result = await classify(product, config);
      if (job.payload.force && result.classification.status !== "ready") {
        await completeJob(database, job.jobId, result.classification.status, now);
        return;
      }
      const generatedSkcMedia = await generateSkcMedia(product, result, dataDir, now, platformProduct.content.generatedSkcMedia);
      await savePlatformProductMediaClassification(
        database, job.payload.platformProductId, product, result, generatedSkcMedia, now,
      );
      await completeJob(database, job.jobId, result.classification.status, now);
    } catch (error) {
      if (error instanceof PublishingRequestError && [
        "collection_service_unavailable",
        "collected_product_unavailable",
      ].includes(error.code)) {
        await scheduleRetry(database, job, now, undefined, { maxDelayMs: MAX_RETRY_DELAY_MS });
      } else if (error instanceof PublishingRequestError && error.code === "not_found") {
        await completeJob(database, job.jobId, "missing_platform_product", now);
      } else if (error instanceof VisionClassifierError && error.retryable
        && job.payload.attempts < config.maxAttempts) {
        await scheduleRetry(database, job, now, config.maxAttempts, { maxDelayMs: MAX_RETRY_DELAY_MS });
      } else if (job.payload.force) {
        await completeJob(database, job.jobId, "failed", now);
      } else {
        await savePlatformProductMediaClassificationStatus(database, job.payload.platformProductId, {
          ...pendingVisionClassification(now, config),
          version: VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
          status: "failed",
          reason: error instanceof VisionClassifierError ? error.code : "vision_backfill_failed",
        }, now);
        await completeJob(database, job.jobId, "failed", now);
      }
    }
  }));
  return true;
}

export async function processGeneratedSwatchRefresh(
  database: AsyncServiceDatabase,
  collectionService: CollectionServiceConnection | undefined,
  dataDir: string,
  now: Date,
): Promise<boolean> {
  const job = await nextJob<JobPayload>(database, SWATCH_REFRESH_JOB_KIND, now);
  if (!job) return false;
  try {
    const refreshed = await refreshStalePlatformProductSwatches(
      database, dataDir, job.payload.platformProductId, now, collectionService,
    );
    await completeJob(database, job.jobId, refreshed ? "refreshed" : "superseded", now);
  } catch (error) {
    if (error instanceof PublishingRequestError && error.code === "not_found") {
      await completeJob(database, job.jobId, "missing_platform_product", now);
    } else {
      await completeJob(database, job.jobId, "failed", now);
    }
  }
  return true;
}

async function claimDueMediaJobs(
  database: AsyncServiceDatabase,
  kind: string,
  now: Date,
  limit: number,
): Promise<Array<{ jobId: string; payload: JobPayload }>> {
  const staleBefore = new Date(now.getTime() - RUNNING_JOB_STALE_MS).toISOString();
  await database.execute(
    `
      UPDATE persisted_jobs SET status = 'queued', updated_at = $1
      WHERE kind = $2 AND status = 'running' AND updated_at < $3
    `,
    [now.toISOString(), kind, staleBefore],
  );
  const rows = await database.query<{ jobId: string; payloadJson: string }>(
    `
      SELECT job_id AS "jobId", payload_json AS "payloadJson"
      FROM persisted_jobs WHERE kind = $1 AND status = 'queued' ORDER BY created_at, job_id
    `,
    [kind],
  );
  const due = rows
    .map((row) => ({ jobId: row.jobId, payload: JSON.parse(row.payloadJson) as JobPayload }))
    .filter((row) => Date.parse(row.payload.nextAttemptAt) <= now.getTime());
  const claimed: Array<{ jobId: string; payload: JobPayload }> = [];
  for (const candidate of due) {
    if (claimed.length >= limit) break;
    if (await claimPersistedJob(database, candidate.jobId, now)) {
      claimed.push(candidate);
    }
  }
  return claimed;
}

async function currentPlatformProducts(
  database: AsyncServiceDatabase,
): Promise<Array<{ platformProductId: string; content: PlatformProductContent }>> {
  const rows = await database.query<{ platformProductId: string; contentJson: string }>(`
    SELECT p.platform_product_id AS "platformProductId", r.content_json AS "contentJson"
    FROM platform_products p
    JOIN platform_product_revisions r ON r.revision_id = p.current_revision_id
  `);
  return rows.map((row) => ({
    platformProductId: row.platformProductId,
    content: JSON.parse(row.contentJson) as PlatformProductContent,
  }));
}
