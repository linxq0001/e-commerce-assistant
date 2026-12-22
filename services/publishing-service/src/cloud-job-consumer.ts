import {
  claimNextPersistedJob,
  completePersistedJob,
  failPersistedJob,
  pausePersistedJobForAuth,
  resolveWorkerIdentity,
  type AsyncServiceDatabase,
} from "@commerce/service-runtime";
import type { CollectionServiceConnection } from "./collection-service-import.js";
import { batchPublishPlatformDrafts } from "./platform-draft-batch.js";
import type { PublishingAdapters } from "./publishing-browser.js";
import type { SelectionServiceConnection } from "./selection-service-client.js";
import { syncTargetStoreConnections } from "./store-connection-recovery.js";
import type { StoreServiceClient } from "./store-service-client.js";

export const CLOUD_PUBLISHING_BATCH_JOB_KIND = "publishing.batch_publish";

export interface CloudBatchPublishPayload {
  idempotencyKey?: string;
  body: unknown;
}

export interface ProcessCloudPublishingJobsOptions {
  dataDir: string;
  adapters: PublishingAdapters;
  now: Date;
  collectionService?: CollectionServiceConnection;
  selectionService?: SelectionServiceConnection;
  storeService?: StoreServiceClient;
  workerId?: string;
  capabilities?: string[];
  batchPublish?: typeof batchPublishPlatformDrafts;
}

export async function processCloudPublishingJobs(
  database: AsyncServiceDatabase,
  options: ProcessCloudPublishingJobsOptions,
): Promise<boolean> {
  const identity = resolveWorkerIdentity();
  const job = await claimNextPersistedJob<CloudBatchPublishPayload>(database, {
    workerId: options.workerId ?? identity.workerId,
    capabilities: options.capabilities ?? identity.capabilities,
    kinds: [CLOUD_PUBLISHING_BATCH_JOB_KIND],
    now: options.now,
  });
  if (!job) {
    return false;
  }

  const idempotencyKey = job.payload.idempotencyKey?.trim() || `cloud-job:${job.jobId}`;
  const batchPublish = options.batchPublish ?? batchPublishPlatformDrafts;

  try {
    if (options.storeService) {
      await syncTargetStoreConnections(database, options.storeService, {
        onlyDisconnected: true,
      }).catch(() => 0);
    }
    const result = await batchPublish(
      database,
      options.dataDir,
      options.adapters,
      options.collectionService,
      job.payload.body,
      idempotencyKey,
      options.now,
      options.selectionService,
      options.storeService,
    );
    await completePersistedJob(
      database,
      job.jobId,
      { ...result.response, idempotent: result.idempotent },
      options.now,
    );
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/login|auth|captcha|ziniao|store_connection/i.test(message)) {
      await pausePersistedJobForAuth(database, job.jobId, {
        checkpoint: {
          stage: "batch_publish",
          idempotencyKey,
        },
        reason: message,
        now: options.now,
      });
      return true;
    }
    await failPersistedJob(database, job.jobId, message, options.now);
    return true;
  }
}
