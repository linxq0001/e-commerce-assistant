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

export function createWorkerRoutes(dbCtx: DatabaseContext, mediaStorage: MediaStorage) {
  return new Hono()
    .post("/heartbeat", zValidator("json", workerHeartbeatRequestSchema), async (c) => {
      const body = c.req.valid("json");
      const worker = await heartbeatWorker(dbCtx.db, body);
      return c.json({ worker }, 200);
    })
    .post("/jobs/claim", zValidator("json", jobClaimRequestSchema), async (c) => {
      const body = c.req.valid("json");
      const job = await claimNextJob(dbCtx.pool, body);
      return c.json({ job }, 200);
    })
    .post(
      "/jobs/:jobId/progress",
      zValidator("json", jobProgressRequestSchema),
      async (c) => {
        const jobId = c.req.param("jobId");
        const body = c.req.valid("json");
        const job = await reportJobProgress(dbCtx.db, jobId, body);
        return c.json({ job }, 200);
      },
    )
    .post(
      "/jobs/:jobId/complete",
      zValidator("json", jobCompleteRequestSchema),
      async (c) => {
        const jobId = c.req.param("jobId");
        const body = c.req.valid("json");
        const job = await completeJob(dbCtx.db, jobId, body);
        return c.json({ job }, 200);
      },
    )
    .post("/jobs/:jobId/fail", zValidator("json", jobFailRequestSchema), async (c) => {
      const jobId = c.req.param("jobId");
      const body = c.req.valid("json");
      const job = await failJob(dbCtx.db, jobId, body);
      return c.json({ job }, 200);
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
