import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import {
  jobResumeRequestSchema,
  jobStatusSchema,
  workerCapabilitySchema,
} from "@commerce/contracts";
import type { DatabaseContext } from "../db/pool.js";
import { enqueueJob, getJob, listJobs, listWorkers, resumePausedJob } from "../jobs/queue.js";

const jobIdParamSchema = z.string().uuid();

const enqueueJobBodySchema = z.object({
  type: z.string().min(1).max(128),
  capability: workerCapabilitySchema,
  payload: z.record(z.string(), z.unknown()).default({}),
  maxAttempts: z.number().int().min(1).max(10).optional(),
});

const listJobsQuerySchema = z.object({
  status: jobStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export function createControlPlaneRoutes(dbCtx: DatabaseContext) {
  return new Hono()
    .get("/health", async (c) => {
      const [workers, pausedJobs, queuedJobs] = await Promise.all([
        listWorkers(dbCtx.db),
        listJobs(dbCtx.db, { status: "paused_auth", limit: 20 }),
        listJobs(dbCtx.db, { status: "queued", limit: 20 }),
      ]);
      return c.json(
        {
          status: "ok",
          workers,
          counts: {
            pausedAuth: pausedJobs.length,
            queued: queuedJobs.length,
          },
        },
        200,
      );
    })
    .get("/jobs", zValidator("query", listJobsQuerySchema), async (c) => {
      const query = c.req.valid("query");
      const jobs = await listJobs(dbCtx.db, {
        ...(query.status !== undefined ? { status: query.status } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
      });
      return c.json({ jobs }, 200);
    })
    .get("/jobs/:jobId", async (c) => {
      const parsedId = jobIdParamSchema.safeParse(c.req.param("jobId"));
      if (!parsedId.success) {
        return c.json({ detail: "Job not found." }, 404);
      }
      const job = await getJob(dbCtx.db, parsedId.data);
      if (!job) {
        return c.json({ detail: "Job not found." }, 404);
      }
      return c.json({ job }, 200);
    })
    .post("/jobs", zValidator("json", enqueueJobBodySchema), async (c) => {
      const body = c.req.valid("json");
      const job = await enqueueJob(dbCtx.db, {
        type: body.type,
        capability: body.capability,
        payload: body.payload,
        ...(body.maxAttempts !== undefined ? { maxAttempts: body.maxAttempts } : {}),
      });
      return c.json({ job }, 201);
    })
    .post(
      "/jobs/:jobId/resume",
      zValidator("json", jobResumeRequestSchema),
      async (c) => {
        const jobId = c.req.param("jobId");
        const body = c.req.valid("json");
        const job = await resumePausedJob(dbCtx.db, jobId, body);
        return c.json({ job }, 200);
      },
    );
}
