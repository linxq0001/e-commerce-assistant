import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import {
  jobResumeRequestSchema,
  jobStatusSchema,
  workerCapabilitySchema,
} from "@commerce/contracts";
import type { DatabaseContext } from "../db/pool.js";
import { createSchemaDatabase } from "../db/schema-db.js";
import {
  countJobsByStatus,
  enqueueJob,
  getJob,
  listJobs,
  listWorkers,
  resumePausedJob,
} from "../jobs/queue.js";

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
      const [workers, jobCounts] = await Promise.all([
        listWorkers(dbCtx.db),
        countJobsByStatus(dbCtx.db),
      ]);
      return c.json(
        {
          status: "ok",
          workers,
          counts: {
            pausedAuth: jobCounts.paused_auth,
            queued: jobCounts.queued,
            running: jobCounts.running,
            failed: jobCounts.failed,
          },
        },
        200,
      );
    })
    .get("/dashboard", async (c) => {
      const selectionDb = createSchemaDatabase(dbCtx.pool, "selection");
      const publishingDb = createSchemaDatabase(dbCtx.pool, "publishing");
      const storeDb = createSchemaDatabase(dbCtx.pool, "store");
      const settlementDb = createSchemaDatabase(dbCtx.pool, "settlement");
      const collectionDb = createSchemaDatabase(dbCtx.pool, "collection");
      const logisticsDb = createSchemaDatabase(dbCtx.pool, "logistics");

      const [
        selectionRes,
        publishingRes,
        storeRes,
        orderRes,
        orderSyncRes,
        collectionRes,
        logisticsRes,
      ] = await Promise.all([
        selectionDb
          .queryOne<{ total: number }>(`SELECT COUNT(*)::int AS total FROM product_selections`)
          .then(
            (row) => ({ available: true, total: Number(row?.total ?? 0) }),
            () => ({ available: false, total: 0 }),
          ),
        publishingDb
          .queryOne<{ total: number; pending: number }>(
            `SELECT
               COUNT(*)::int AS total,
               COUNT(*) FILTER (WHERE status = 'needs_input')::int AS pending
             FROM platform_products`,
          )
          .then(
            (row) => ({
              available: true,
              total: Number(row?.total ?? 0),
              pending: Number(row?.pending ?? 0),
            }),
            () => ({ available: false, total: 0, pending: 0 }),
          ),
        storeDb
          .query<{ store_id: string; name: string; status: string }>(
            `SELECT store_id, name, status FROM stores ORDER BY created_at DESC LIMIT 50`,
          )
          .then(
            (rows) => ({
              available: true,
              stores: rows.map((r) => ({
                storeId: r.store_id,
                name: r.name,
                connectionStatus: r.status,
              })),
            }),
            () => ({ available: false, stores: [] as Array<{ storeId: string; name: string; connectionStatus: string }> }),
          ),
        settlementDb
          .queryOne<{ order_count: number; line_count: number }>(
            `SELECT COUNT(DISTINCT order_number)::int AS order_count, COUNT(*)::int AS line_count FROM official_order_lines`,
          )
          .then(
            (row) => ({
              available: true,
              officialOrderCount: Number(row?.order_count ?? 0),
              officialLineCount: Number(row?.line_count ?? 0),
            }),
            () => ({ available: false, officialOrderCount: 0, officialLineCount: 0 }),
          ),
        settlementDb
          .query<{
            run_id: string;
            store_id: string;
            store_name: string;
            status: string;
            order_count: number;
            return_count: number;
            created_at: string;
            completed_at: string | null;
          }>(
            `SELECT run_id, store_id, store_name, status, order_count, return_count, created_at, completed_at
             FROM order_sync_runs ORDER BY created_at DESC LIMIT 1`,
          )
          .then(
            (rows) => ({
              available: true,
              runs: rows.map((r) => ({
                runId: r.run_id,
                storeId: r.store_id,
                storeName: r.store_name,
                status: r.status,
                orderCount: Number(r.order_count ?? 0),
                returnCount: Number(r.return_count ?? 0),
                createdAt: r.created_at,
                completedAt: r.completed_at,
              })),
            }),
            () => ({ available: false, runs: [] }),
          ),
        Promise.all([
          collectionDb.query<{ platform: string; status: string }>(
            `SELECT platform, status FROM collection_connections`,
          ),
          collectionDb.query<{
            batch_id: string;
            status: string;
            discovered_count: number;
          }>(
            `SELECT batch_id, status, discovered_count FROM collection_batches ORDER BY created_at DESC LIMIT 1`,
          ),
        ]).then(
          ([conns, batches]) => ({
            available: true,
            connections: conns.map((c) => ({ platform: c.platform, status: c.status })),
            latestBatch: batches[0]
              ? {
                  batchId: batches[0].batch_id,
                  status: batches[0].status,
                  discoveredCount: Number(batches[0].discovered_count ?? 0),
                }
              : null,
          }),
          () => ({ available: false, connections: [], latestBatch: null }),
        ),
        Promise.all([
          logisticsDb.query<{ system: string; status: string }>(
            `SELECT system, status FROM logistics_connections`,
          ),
          logisticsDb.query<{
            run_id: string;
            status: string;
            source_count: number;
            created_at: string;
            updated_at: string;
            completed_at: string | null;
          }>(
            `SELECT run_id, status, source_count, created_at, updated_at, completed_at
             FROM logistics_sync_runs ORDER BY created_at DESC LIMIT 1`,
          ),
        ]).then(
          ([conns, runs]) => ({
            available: true,
            connections: conns.map((c) => ({ system: c.system, status: c.status })),
            latestRun: runs[0]
              ? {
                  runId: runs[0].run_id,
                  status: runs[0].status,
                  sourceCount: Number(runs[0].source_count ?? 0),
                  createdAt: runs[0].created_at,
                  updatedAt: runs[0].updated_at,
                  completedAt: runs[0].completed_at,
                }
              : null,
          }),
          () => ({ available: false, connections: [], latestRun: null }),
        ),
      ]);

      return c.json(
        {
          selection: selectionRes,
          publishing: publishingRes,
          stores: storeRes,
          orders: orderRes,
          orderSync: orderSyncRes,
          collection: collectionRes,
          logistics: logisticsRes,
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
