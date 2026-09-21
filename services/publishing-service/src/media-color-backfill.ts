import type { DatabaseSync } from "node:sqlite";
import { readCollectedProduct, type CollectionServiceConnection } from "./collection-service-import.js";
import {
  classifyProductMediaByColor,
  MEDIA_COLOR_CLASSIFIER_VERSION,
} from "./media-color-classifier.js";
import {
  classifyProductMediaWithVision,
  VISION_CLASSIFIER_JOB_KIND,
  visionClassifierJobId,
  visionClassificationRequired,
  VisionClassifierError,
} from "./vision-media-color-classifier.js";
import {
  getPlatformProduct,
  savePlatformProductMediaClassification,
  savePlatformProductMediaClassificationStatus,
  type PlatformProductContent,
} from "./platform-products.js";
import { PublishingRequestError } from "./target-store.js";
import { generateSkcMedia } from "./generated-skc-media.js";
import { readVisionClassifierConfig, type VisionClassifierConfig } from "./vision-classifier-config.js";
import {
  completePersistedJob as completeJob,
  enqueuePersistedJob,
  nextPersistedJob as nextJob,
  retryPersistedJob as scheduleRetry,
} from "./persisted-job.js";

const JOB_KIND = "platform_product_media_color";

type JobPayload = {
  platformProductId: string;
  attempts: number;
  nextAttemptAt: string;
};

export function enqueueMissingMediaColorJobs(database: DatabaseSync, now: Date): void {
  for (const row of currentPlatformProducts(database)) {
    const content = row.content;
    // 云端模式待精修的商品交给视觉作业，本地启发式不再抢占。
    if (content.mediaClassification?.status === "pending") continue;
    if ((content.mediaClassification?.version ?? 0) >= MEDIA_COLOR_CLASSIFIER_VERSION) continue;
    const payload: JobPayload = {
      platformProductId: row.platformProductId,
      attempts: 0,
      nextAttemptAt: now.toISOString(),
    };
    enqueuePersistedJob(
      database,
      `${JOB_KIND}:${row.platformProductId}:v${MEDIA_COLOR_CLASSIFIER_VERSION}`,
      JOB_KIND,
      payload,
      now,
    );
  }
}

export function enqueueMissingMediaColorVisionJobs(
  database: DatabaseSync,
  now: Date,
  config: VisionClassifierConfig | undefined = readVisionClassifierConfig(),
): void {
  if (!config) return;
  for (const row of currentPlatformProducts(database)) {
    if (!visionClassificationRequired(row.content.mediaClassification, config)) continue;
    const payload: JobPayload = {
      platformProductId: row.platformProductId,
      attempts: 0,
      nextAttemptAt: now.toISOString(),
    };
    enqueuePersistedJob(
      database,
      visionClassifierJobId(row.platformProductId, config),
      VISION_CLASSIFIER_JOB_KIND,
      payload,
      now,
    );
  }
}

export async function processMediaColorBackfill(
  database: DatabaseSync,
  collectionService: CollectionServiceConnection | undefined,
  dataDir: string,
  now: Date,
): Promise<boolean> {
  const job = nextJob<JobPayload>(database, JOB_KIND, now);
  if (!job) return false;

  try {
    const platformProduct = getPlatformProduct(database, job.payload.platformProductId) as unknown as {
      sourceProductId: string;
      content: PlatformProductContent;
    };
    const current = platformProduct.content.mediaClassification;
    // 已经被视觉精修或等待视觉精修的商品不再被启发式结果降级。
    if (current?.status === "pending"
      || (current?.version ?? 0) >= MEDIA_COLOR_CLASSIFIER_VERSION) {
      completeJob(database, job.jobId, "superseded", now);
      return true;
    }
    const product = await readCollectedProduct(collectionService, platformProduct.sourceProductId);
    const result = await classifyProductMediaByColor(product, now);
    const generatedSkcMedia = await generateSkcMedia(product, result, dataDir, now);
    savePlatformProductMediaClassification(
      database, job.payload.platformProductId, product, result, generatedSkcMedia, now,
    );
    completeJob(database, job.jobId, result.classification.status, now);
  } catch (error) {
    if (error instanceof PublishingRequestError && [
      "collection_service_unavailable",
      "collected_product_unavailable",
    ].includes(error.code)) {
      scheduleRetry(database, job, now);
    } else if (!(error instanceof PublishingRequestError && error.code === "not_found")) {
      savePlatformProductMediaClassificationStatus(database, job.payload.platformProductId, {
        version: MEDIA_COLOR_CLASSIFIER_VERSION,
        status: "failed",
        completedAt: now.toISOString(),
        reason: error instanceof PublishingRequestError ? error.code : "backfill_failed",
      }, now);
      completeJob(database, job.jobId, "failed", now);
    } else {
      completeJob(database, job.jobId, "missing_platform_product", now);
    }
  }
  return true;
}

export async function processMediaColorVisionBackfill(
  database: DatabaseSync,
  collectionService: CollectionServiceConnection | undefined,
  dataDir: string,
  now: Date,
  config: VisionClassifierConfig | undefined = readVisionClassifierConfig(),
  classify: typeof classifyProductMediaWithVision = classifyProductMediaWithVision,
): Promise<boolean> {
  if (!config) return false;
  const job = nextJob<JobPayload>(database, VISION_CLASSIFIER_JOB_KIND, now);
  if (!job) return false;

  try {
    const platformProduct = getPlatformProduct(database, job.payload.platformProductId) as unknown as {
      sourceProductId: string;
      content: PlatformProductContent;
    };
    if (!visionClassificationRequired(platformProduct.content.mediaClassification, config)) {
      completeJob(database, job.jobId, "superseded", now);
      return true;
    }
    const product = await readCollectedProduct(collectionService, platformProduct.sourceProductId);
    const result = await classify(product, config);
    const generatedSkcMedia = await generateSkcMedia(product, result, dataDir, now);
    savePlatformProductMediaClassification(
      database, job.payload.platformProductId, product, result, generatedSkcMedia, now,
    );
    completeJob(database, job.jobId, result.classification.status, now);
  } catch (error) {
    if (error instanceof PublishingRequestError && [
      "collection_service_unavailable",
      "collected_product_unavailable",
    ].includes(error.code)) {
      scheduleRetry(database, job, now);
    } else if (error instanceof PublishingRequestError && error.code === "not_found") {
      completeJob(database, job.jobId, "missing_platform_product", now);
    } else if (error instanceof VisionClassifierError && error.retryable) {
      scheduleRetry(database, job, now, config.maxAttempts);
    } else {
      // 配置错误或不可重试错误：保留当前分类内容，结束该作业。
      completeJob(database, job.jobId, "failed", now);
    }
  }
  return true;
}

function currentPlatformProducts(database: DatabaseSync): Array<{ platformProductId: string; content: PlatformProductContent }> {
  const rows = database.prepare(`
    SELECT p.platform_product_id AS platformProductId, r.content_json AS contentJson
    FROM platform_products p
    JOIN platform_product_revisions r ON r.revision_id = p.current_revision_id
  `).all() as Array<{ platformProductId: string; contentJson: string }>;
  return rows.map((row) => ({ platformProductId: row.platformProductId, content: JSON.parse(row.contentJson) as PlatformProductContent }));
}
