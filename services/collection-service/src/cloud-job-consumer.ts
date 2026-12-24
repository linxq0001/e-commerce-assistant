import type { ServerResponse } from "node:http";
import {
  claimNextPersistedJob,
  completePersistedJob,
  failPersistedJob,
  pausePersistedJobForAuth,
  resolveWorkerIdentity,
  type AsyncServiceDatabase,
} from "@commerce/service-runtime";
import {
  SourceLoginRequiredError,
  sourcePlatforms,
  type BrowserSessionBoundary,
  type CollectionSourceAdapter,
  type SourcePlatform,
} from "./browser-session.js";
import { connectCollectionSource } from "./collection-connections.js";
import { createCollectionBatch } from "./collection-store.js";

export const CLOUD_COLLECTION_JOB_KIND = "collection.create_batch";
export const CLOUD_COLLECTION_CONNECT_JOB_KIND = "collection.connect_source";

export interface CloudCollectionBatchPayload {
  urls?: string[];
  listUrl?: string;
  idempotencyKey?: string;
}

export interface CloudCollectionConnectPayload {
  platform: SourcePlatform;
  forceVisible?: boolean;
  recoveryUrl?: string;
}

export interface ProcessCloudCollectionJobsOptions {
  now: Date;
  workerId?: string;
  capabilities?: string[];
  createBatch?: typeof createCollectionBatch;
  dataDir?: string;
  browserSessions?: BrowserSessionBoundary;
  adapters?: Record<SourcePlatform, CollectionSourceAdapter>;
}

export async function processCloudCollectionJobs(
  database: AsyncServiceDatabase,
  options: ProcessCloudCollectionJobsOptions,
): Promise<boolean> {
  const identity = resolveWorkerIdentity();
  const job = await claimNextPersistedJob<
    CloudCollectionBatchPayload | CloudCollectionConnectPayload
  >(database, {
    workerId: options.workerId ?? identity.workerId,
    capabilities: options.capabilities ?? identity.capabilities,
    kinds: [CLOUD_COLLECTION_JOB_KIND, CLOUD_COLLECTION_CONNECT_JOB_KIND],
    now: options.now,
  });
  if (!job) {
    return false;
  }

  if (job.kind === CLOUD_COLLECTION_CONNECT_JOB_KIND) {
    const payload = job.payload as CloudCollectionConnectPayload;
    if (!sourcePlatforms.includes(payload.platform)) {
      await failPersistedJob(database, job.jobId, `Unsupported platform: ${String(payload.platform)}`, options.now);
      return true;
    }
    if (!options.dataDir || !options.browserSessions || !options.adapters) {
      await failPersistedJob(database, job.jobId, "Collection worker missing browser dependencies.", options.now);
      return true;
    }
    try {
      const captured = await runConnectSourceInProcess(database, payload, {
        dataDir: options.dataDir,
        browserSessions: options.browserSessions,
        adapters: options.adapters,
        now: () => options.now,
      });
      if (captured.status >= 400) {
        const detail = extractDetail(captured.body) ?? `Connect source failed with status ${captured.status}`;
        await pausePersistedJobForAuth(database, job.jobId, {
          checkpoint: { stage: "connect_source", platform: payload.platform, httpStatus: captured.status },
          reason: detail,
          now: options.now,
        });
        return true;
      }
      await completePersistedJob(database, job.jobId, captured.body as Record<string, unknown>, options.now);
      return true;
    } catch (error) {
      await failPersistedJob(
        database,
        job.jobId,
        error instanceof Error ? error.message : String(error),
        options.now,
      );
      return true;
    }
  }

  const batchPayload = job.payload as CloudCollectionBatchPayload;
  const createBatch = options.createBatch ?? createCollectionBatch;
  const idempotencyKey = batchPayload.idempotencyKey?.trim() || `cloud-job:${job.jobId}`;
  const body = batchPayload.listUrl
    ? { listUrl: batchPayload.listUrl }
    : { urls: batchPayload.urls ?? [] };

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
          ...(batchPayload.listUrl ? { listUrl: batchPayload.listUrl } : {}),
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

async function runConnectSourceInProcess(
  database: AsyncServiceDatabase,
  payload: CloudCollectionConnectPayload,
  dependencies: {
    dataDir: string;
    browserSessions: BrowserSessionBoundary;
    adapters: Record<SourcePlatform, CollectionSourceAdapter>;
    now: () => Date;
  },
): Promise<{ status: number; body: unknown }> {
  let status = 200;
  const chunks: Buffer[] = [];
  const fakeResponseObj = {
    statusCode: 200,
    writeHead(code: number) {
      status = code;
      fakeResponseObj.statusCode = code;
      return fakeResponseObj;
    },
    end(chunk?: unknown) {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8"));
      }
      return fakeResponseObj;
    },
  };
  const fakeResponse = fakeResponseObj as unknown as ServerResponse;

  await connectCollectionSource(database, fakeResponse, payload.platform, dependencies, {
    ...(payload.forceVisible ? { forceVisible: true } : {}),
    ...(payload.recoveryUrl ? { recoveryUrl: payload.recoveryUrl } : {}),
  });

  const text = Buffer.concat(chunks).toString("utf8").trim();
  let body: unknown = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text };
    }
  }
  return { status, body };
}

function extractDetail(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const rec = body as Record<string, unknown>;
  return typeof rec.detail === "string" && rec.detail.trim() ? rec.detail.trim() : undefined;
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
