import { Readable } from "node:stream";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import {
  jobClaimRequestSchema,
  jobCompleteRequestSchema,
  jobFailRequestSchema,
  jobProgressRequestSchema,
  mediaPrecheckRequestSchema,
  workerHeartbeatRequestSchema,
} from "@commerce/contracts";
import type { DatabaseContext } from "../db/pool.js";
import {
  claimNextJob,
  completeJob,
  failJob,
  getActiveOwnedJobRecord,
  heartbeatWorker,
  reportJobProgress,
  waitForQueuedJob,
} from "../jobs/queue.js";
import type { MediaStorage } from "../media/storage.js";
import { AppError } from "../middleware/errors.js";
import { getBrowserHeadless } from "../modules/store/stores.js";
import {
  type DomainSyncSummary,
  dispatchWorkerJobCompletion,
  dispatchWorkerJobFailure,
} from "./result-handlers.js";
import type { WorkerRoutesOptions } from "./types.js";

export function createWorkerCoreRoutes(
  dbCtx: DatabaseContext,
  mediaStorage: MediaStorage,
  options: WorkerRoutesOptions = {},
) {
  const now = options.now ?? (() => new Date());

  return new Hono()
    .post("/heartbeat", zValidator("json", workerHeartbeatRequestSchema), async (c) => {
      const body = c.req.valid("json");
      const worker = await heartbeatWorker(dbCtx.db, body, now());
      const runtimeConfig = options.storeDb
        ? { headless: await getBrowserHeadless(options.storeDb) }
        : undefined;
      return c.json({ worker, ...(runtimeConfig ? { runtimeConfig } : {}) }, 200);
    })
    .post("/jobs/claim", zValidator("json", jobClaimRequestSchema), async (c) => {
      const body = c.req.valid("json");
      let job = await claimNextJob(dbCtx.pool, body, now());

      const waitMs = body.waitMs ?? 0;
      if (!job && waitMs > 0) {
        const woken = await waitForQueuedJob(body.capabilities, waitMs, c.req.raw.signal);
        if (woken && !c.req.raw.signal.aborted) {
          job = await claimNextJob(dbCtx.pool, body, now());
        }
      }

      const runtimeConfig = options.storeDb
        ? { headless: await getBrowserHeadless(options.storeDb) }
        : undefined;
      return c.json({ job, ...(runtimeConfig ? { runtimeConfig } : {}) }, 200);
    })
    .post(
      "/jobs/:jobId/progress",
      zValidator("json", jobProgressRequestSchema),
      async (c) => {
        const jobId = c.req.param("jobId");
        const body = c.req.valid("json");
        const job = await reportJobProgress(dbCtx.db, jobId, body, now());
        return c.json({ job }, 200);
      },
    )
    .post(
      "/jobs/:jobId/complete",
      zValidator("json", jobCompleteRequestSchema),
      async (c) => {
        const jobId = c.req.param("jobId");
        const body = c.req.valid("json");
        const timestamp = now();
        const ownedJob = await getActiveOwnedJobRecord(dbCtx.db, jobId, body.workerId);
        let domainSync: DomainSyncSummary;
        try {
          domainSync = await dispatchWorkerJobCompletion(
            options,
            ownedJob,
            body.result,
            timestamp,
          );
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          const failedJob = await failJob(
            dbCtx.db,
            jobId,
            {
              workerId: body.workerId,
              errorCode: "domain_sync_failed",
              errorDetail: detail,
              retryable: false,
            },
            timestamp,
          ).catch(() => null);
          if (failedJob) {
            await dispatchWorkerJobFailure(
              options,
              failedJob,
              "domain_sync_failed",
              detail,
              timestamp,
            ).catch(() => undefined);
          }
          throw error;
        }
        // A successful traffic job suppresses later scheduling; reject mismatched payloads
        // with 422 before marking the job complete without failing it so it can be retried.
        if (ownedJob.type === "store.product_analytics" && !domainSync.handled) {
          throw new AppError({
            status: 422,
            code: "invalid_product_traffic",
            title: "Invalid product traffic",
            detail: "流量结果与店铺、目标日期或采集窗口不匹配。",
          });
        }
        const job = await completeJob(dbCtx.db, jobId, body, timestamp);
        return c.json({ job, domainSync }, 200);
      },
    )
    .post("/jobs/:jobId/fail", zValidator("json", jobFailRequestSchema), async (c) => {
      const jobId = c.req.param("jobId");
      const body = c.req.valid("json");
      const timestamp = now();
      const job = await failJob(dbCtx.db, jobId, body, timestamp);
      if (job.status === "queued" && job.type.startsWith("logistics.")) {
        return c.json({ job, domainSync: { handled: false } }, 200);
      }
      const domainSync = await dispatchWorkerJobFailure(
        options,
        job,
        body.errorCode,
        body.errorDetail,
        timestamp,
      );
      return c.json({ job, domainSync }, 200);
    })
    .post("/media/check", zValidator("json", mediaPrecheckRequestSchema), async (c) => {
      const { hashes } = c.req.valid("json");
      const existing = await mediaStorage.findExistingByHashes(hashes);
      return c.json({ existing }, 200);
    })
    .post("/media/upload", async (c) => {
      const formData = await c.req.formData();
      const fileEntry = formData.get("file");
      if (!(fileEntry instanceof File)) {
        throw new AppError({
          status: 400,
          code: "missing_media_file",
          title: "Missing media file",
          detail: "Multipart field 'file' is required.",
        });
      }
      const scopeEntry = formData.get("scope");
      const scope = typeof scopeEntry === "string" ? scopeEntry : undefined;
      const arrayBuffer = await fileEntry.arrayBuffer();
      const saved = await mediaStorage.saveMedia({
        bytes: new Uint8Array(arrayBuffer),
        mimeType: fileEntry.type || "application/octet-stream",
        ...(fileEntry.name ? { filename: fileEntry.name } : {}),
        ...(scope !== undefined ? { scope } : {}),
      });
      return c.json(saved, 201);
    })
    .get("/media/:mediaId", async (c) => {
      const mediaId = c.req.param("mediaId");
      const media = await mediaStorage.openMediaStream(mediaId);
      if (!media) {
        throw new AppError({
          status: 404,
          code: "media_not_found",
          title: "Media not found",
          detail: `Media ${mediaId} does not exist.`,
        });
      }

      const etag = `"${media.sha256}"`;
      const ifNoneMatch = c.req.header("if-none-match");
      if (ifNoneMatch && (ifNoneMatch === etag || ifNoneMatch === media.sha256)) {
        media.stream.destroy();
        return new Response(null, {
          status: 304,
          headers: {
            etag,
            "cache-control": "public, max-age=31536000, immutable",
          },
        });
      }

      const webStream = Readable.toWeb(media.stream) as ReadableStream<Uint8Array>;
      return new Response(webStream, {
        status: 200,
        headers: {
          "content-type": media.mimeType,
          "content-length": String(media.sizeBytes),
          etag,
          "cache-control": "public, max-age=31536000, immutable",
        },
      });
    });
}
