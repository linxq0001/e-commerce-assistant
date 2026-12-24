import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import {
  jobClaimRequestSchema,
  jobCompleteRequestSchema,
  jobFailRequestSchema,
  jobProgressRequestSchema,
  workerHeartbeatRequestSchema,
} from "@commerce/contracts";
import type { DatabaseContext } from "../db/pool.js";
import {
  claimNextJob,
  completeJob,
  failJob,
  heartbeatWorker,
  reportJobProgress,
} from "../jobs/queue.js";
import type { MediaStorage } from "../media/storage.js";
import { AppError } from "../middleware/errors.js";
import { getCollectionBatch } from "../modules/collection/store.js";
import { getInboundExport } from "../modules/logistics/store.js";
import {
  dispatchWorkerJobCompletion,
  dispatchWorkerJobFailure,
  type WorkerDomainDatabases,
} from "./result-handlers.js";

export interface WorkerRoutesOptions extends WorkerDomainDatabases {
  now?: () => Date;
}

export function createWorkerRoutes(
  dbCtx: DatabaseContext,
  mediaStorage: MediaStorage,
  options: WorkerRoutesOptions = {},
) {
  const now = options.now ?? (() => new Date());

  return new Hono()
    .post("/heartbeat", zValidator("json", workerHeartbeatRequestSchema), async (c) => {
      const body = c.req.valid("json");
      const worker = await heartbeatWorker(dbCtx.db, body, now());
      return c.json({ worker }, 200);
    })
    .post("/jobs/claim", zValidator("json", jobClaimRequestSchema), async (c) => {
      const body = c.req.valid("json");
      const job = await claimNextJob(dbCtx.pool, body, now());
      return c.json({ job }, 200);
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
        const job = await completeJob(dbCtx.db, jobId, body, timestamp);
        const domainSync = await dispatchWorkerJobCompletion(
          options,
          job,
          body.result,
          timestamp,
        );
        return c.json({ job, domainSync }, 200);
      },
    )
    .post("/jobs/:jobId/fail", zValidator("json", jobFailRequestSchema), async (c) => {
      const jobId = c.req.param("jobId");
      const body = c.req.valid("json");
      const timestamp = now();
      const job = await failJob(dbCtx.db, jobId, body, timestamp);
      const domainSync = await dispatchWorkerJobFailure(
        options,
        job,
        body.errorCode,
        body.errorDetail,
        timestamp,
      );
      return c.json({ job, domainSync }, 200);
    })
    .get("/collection/batches/:batchId", async (c) => {
      if (!options.collectionDb) {
        throw new AppError({
          status: 503,
          code: "collection_db_unavailable",
          title: "Collection database unavailable",
          detail: "Collection schema context is not attached to worker routes.",
        });
      }
      const batch = await getCollectionBatch(options.collectionDb, c.req.param("batchId"));
      if (!batch) {
        throw new AppError({
          status: 404,
          code: "batch_not_found",
          title: "Collection batch not found",
          detail: `Collection batch ${c.req.param("batchId")} does not exist.`,
        });
      }
      return c.json({ batch }, 200);
    })
    .get("/logistics/inbound-exports/:exportId", async (c) => {
      if (!options.logisticsDb) {
        throw new AppError({
          status: 503,
          code: "logistics_db_unavailable",
          title: "Logistics database unavailable",
          detail: "Logistics schema context is not attached to worker routes.",
        });
      }
      const record = await getInboundExport(options.logisticsDb, c.req.param("exportId"));
      if (!record) {
        throw new AppError({
          status: 404,
          code: "inbound_export_not_found",
          title: "Inbound export not found",
          detail: `Inbound export ${c.req.param("exportId")} does not exist.`,
        });
      }
      return c.json({ export: record }, 200);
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
      const media = await mediaStorage.readMedia(mediaId);
      if (!media) {
        throw new AppError({
          status: 404,
          code: "media_not_found",
          title: "Media not found",
          detail: `Media ${mediaId} does not exist.`,
        });
      }
      return new Response(new Uint8Array(media.bytes), {
        status: 200,
        headers: {
          "content-type": media.mimeType,
          "cache-control": "private, max-age=31536000, immutable",
        },
      });
    });
}
