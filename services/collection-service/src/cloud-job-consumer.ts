import {
  claimNextPersistedJob,
  completePersistedJob,
  failPersistedJob,
  pausePersistedJobForAuth,
  resolveWorkerIdentity,
  type AsyncServiceDatabase,
} from "@commerce/service-runtime";
import { SourceLoginRequiredError } from "./browser-session.js";
import { createCollectionBatch } from "./collection-store.js";

export const CLOUD_COLLECTION_JOB_KIND = "collection.create_batch";

export interface CloudCollectionBatchPayload {
  urls?: string[];
  listUrl?: string;
  idempotencyKey?: string;
}

export interface ProcessCloudCollectionJobsOptions {
  now: Date;
  workerId?: string;
  capabilities?: string[];
  createBatch?: typeof createCollectionBatch;
}

export async function processCloudCollectionJobs(
  database: AsyncServiceDatabase,
  options: ProcessCloudCollectionJobsOptions,
): Promise<boolean> {
  const identity = resolveWorkerIdentity();
  const job = await claimNextPersistedJob<CloudCollectionBatchPayload>(database, {
    workerId: options.workerId ?? identity.workerId,
    capabilities: options.capabilities ?? identity.capabilities,
    kinds: [CLOUD_COLLECTION_JOB_KIND],
    now: options.now,
  });
  if (!job) {
    return false;
  }

  const createBatch = options.createBatch ?? createCollectionBatch;
  const idempotencyKey = job.payload.idempotencyKey?.trim() || `cloud-job:${job.jobId}`;
  const body = job.payload.listUrl
    ? { listUrl: job.payload.listUrl }
    : { urls: job.payload.urls ?? [] };

  try {
    const result = await createBatch(database, body, idempotencyKey, options.now);
    await completePersistedJob(database, job.jobId, result, options.now);
    return true;
  } catch (error) {
    if (isAuthOrProfileBusyError(error)) {
      await pausePersistedJobForAuth(database, job.jobId, {
        checkpoint: {
          stage: "create_batch",
          idempotencyKey,
          ...(job.payload.listUrl ? { listUrl: job.payload.listUrl } : {}),
        },
        reason: error instanceof Error ? error.message : String(error),
        now: options.now,
      });
      return true;
    }

    await failPersistedJob(
      database,
      job.jobId,
      error instanceof Error ? error.message : String(error),
      options.now,
    );
    return true;
  }
}

function isAuthOrProfileBusyError(error: unknown): boolean {
  if (error instanceof SourceLoginRequiredError) {
    return true;
  }
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  if (
    code === "profile_in_use"
    || code === "source_profile_busy"
    || code === "login_required"
    || code === "captcha_required"
  ) {
    return true;
  }
  if (error instanceof Error) {
    return (
      error.name === "CollectionProfileBusyError"
      || /captcha|profile.*busy|login_required/i.test(error.message)
    );
  }
  return false;
}
