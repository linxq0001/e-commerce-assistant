import type { AsyncServiceDatabase } from "@commerce/service-runtime";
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

export async function enqueueMissingMediaColorJobs(
  database: AsyncServiceDatabase,
  now: Date,
): Promise<void> {
  for (const row of await currentPlatformProducts(database)) {
    const content = row.content;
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
    await enqueuePersistedJob(
      database,
      visionClassifierJobId(row.platformProductId, config),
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
): Promise<boolean> {
  const job = await nextJob<JobPayload>(database, JOB_KIND, now);
  if (!job) return false;

  try {
    const platformProduct = await getPlatformProduct(database, job.payload.platformProductId) as unknown as {
      sourceProductId: string;
      content: PlatformProductContent;
    };
    const current = platformProduct.content.mediaClassification;
    // 已经被视觉精修或等待视觉精修的商品不再被启发式结果降级。
    if (current?.status === "pending"
      || (current?.version ?? 0) >= MEDIA_COLOR_CLASSIFIER_VERSION) {
      await completeJob(database, job.jobId, "superseded", now);
      return true;
    }
    const product = await readCollectedProduct(collectionService, platformProduct.sourceProductId);
    const result = await classifyProductMediaByColor(product, now);
    const generatedSkcMedia = await generateSkcMedia(product, result, dataDir, now);
    await savePlatformProductMediaClassification(
      database, job.payload.platformProductId, product, result, generatedSkcMedia, now,
    );
    await completeJob(database, job.jobId, result.classification.status, now);
  } catch (error) {
    if (error instanceof PublishingRequestError && [
      "collection_service_unavailable",
      "collected_product_unavailable",
    ].includes(error.code)) {
      await scheduleRetry(database, job, now);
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
  return true;
}

export async function processMediaColorVisionBackfill(
  database: AsyncServiceDatabase,
  collectionService: CollectionServiceConnection | undefined,
  dataDir: string,
  now: Date,
  config: VisionClassifierConfig | undefined = readVisionClassifierConfig(),
  classify: typeof classifyProductMediaWithVision = classifyProductMediaWithVision,
): Promise<boolean> {
  if (!config) return false;
  const job = await nextJob<JobPayload>(database, VISION_CLASSIFIER_JOB_KIND, now);
  if (!job) return false;

  try {
    const platformProduct = await getPlatformProduct(database, job.payload.platformProductId) as unknown as {
      sourceProductId: string;
      content: PlatformProductContent;
    };
    if (!visionClassificationRequired(platformProduct.content.mediaClassification, config)) {
      await completeJob(database, job.jobId, "superseded", now);
      return true;
    }
    const product = await readCollectedProduct(collectionService, platformProduct.sourceProductId);
    const result = await classify(product, config);
    const generatedSkcMedia = await generateSkcMedia(product, result, dataDir, now);
    await savePlatformProductMediaClassification(
      database, job.payload.platformProductId, product, result, generatedSkcMedia, now,
    );
    await completeJob(database, job.jobId, result.classification.status, now);
  } catch (error) {
    if (error instanceof PublishingRequestError && [
      "collection_service_unavailable",
      "collected_product_unavailable",
    ].includes(error.code)) {
      await scheduleRetry(database, job, now);
    } else if (error instanceof PublishingRequestError && error.code === "not_found") {
      await completeJob(database, job.jobId, "missing_platform_product", now);
    } else if (error instanceof VisionClassifierError && error.retryable) {
      await scheduleRetry(database, job, now, config.maxAttempts);
    } else {
      // 配置错误或不可重试错误：保留当前分类内容，结束该作业。
      await completeJob(database, job.jobId, "failed", now);
    }
  }
  return true;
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
