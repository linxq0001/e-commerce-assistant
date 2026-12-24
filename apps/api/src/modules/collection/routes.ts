import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import type { WorkerCapability } from "@commerce/contracts";
import type { AppDatabase } from "../../db/pool.js";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { enqueueJob } from "../../jobs/queue.js";
import { readOrFetchCollectedResource } from "./collected-product-store.js";
import { listCollectionConnections } from "./connections.js";
import { listCollectionOperations } from "./operation-log.js";
import {
  archiveSharedProduct,
  decideDuplicateHint,
  deleteSharedProducts,
  listDuplicateHints,
} from "./shared-product-management.js";
import {
  getSharedProduct,
  getSharedProductResource,
  listSharedProducts,
  listSharedProductSummaries,
} from "./shared-product-store.js";
import {
  cancelCollectionItem,
  CollectionRequestError,
  createCollectionBatch,
  getCollectionBatch,
  getCollectionBatches,
  listCollectionBatches,
  retryCollectionItem,
} from "./store.js";
import { sourcePlatforms, type SourcePlatform } from "./types.js";

const batchLookupSchema = z.object({
  batchIds: z.array(z.string().min(1)).min(1).max(200),
});

const summariesSchema = z.object({
  sourceProductIds: z.array(z.string()).max(500),
});

const deleteSharedSchema = z.object({
  sourceProductIds: z.array(z.string().trim().min(1)).min(1),
});

const decideDuplicateSchema = z.object({
  decision: z.enum(["ignored", "reviewed"]),
});

const sheinSearchDiscoverySchema = z.object({
  channel: z
    .enum(["keyword", "new_arrivals", "promotions", "bestsellers"])
    .default("keyword"),
  keyword: z.string().trim().optional(),
  category: z.string().trim().min(1).default("women_shoes"),
  categoryUrl: z.string().trim().url().optional(),
  promoSlug: z.string().trim().min(1).optional(),
  categoryId: z.string().trim().min(1).optional(),
  sort: z.enum(["newest", "recommend", "bestselling"]).optional(),
  page: z.number().int().min(1).max(20).default(1),
  limit: z.number().int().min(1).max(100).default(25),
  forceCleanSession: z.boolean().optional(),
});

const imageSearchDiscoverySchema = z.object({
  imageUrl: z.string().trim().url(),
  limit: z.number().int().min(1).max(20).default(5),
  enrichDetails: z.boolean().default(true),
  maxDetailEnrich: z.number().int().min(0).max(5).optional(),
  sizeConfig: z
    .object({
      coreSizes: z.array(z.string().trim().min(1)).optional(),
      sizePattern: z.string().trim().min(1).optional(),
    })
    .optional(),
  bypassCache: z.boolean().optional(),
});

const enrichDetailsDiscoverySchema = z.object({
  candidates: z
    .array(z.record(z.string(), z.unknown()))
    .min(1)
    .max(5),
  sizeConfig: z
    .object({
      coreSizes: z.array(z.string().trim().min(1)).optional(),
      sizePattern: z.string().trim().min(1).optional(),
    })
    .optional(),
  bypassCache: z.boolean().optional(),
});

export interface CollectionRoutesOptions {
  database: SchemaDatabase;
  appDb: AppDatabase;
  mediaDir: string;
  now?: () => Date;
}

export function createCollectionRoutes(options: CollectionRoutesOptions) {
  const { database, appDb, mediaDir } = options;
  const now = options.now ?? (() => new Date());

  return new Hono()
    .get("/connections", async (c) => {
      const items = await listCollectionConnections(database);
      return c.json({ items }, 200);
    })
    .post("/connections/:platform", async (c) => {
      const platform = c.req.param("platform");
      if (!sourcePlatforms.includes(platform as SourcePlatform)) {
        throw new CollectionRequestError(
          "unsupported_source_platform",
          "Use 1688, shein, or aliexpress.",
          422,
        );
      }
      let forceVisible = false;
      let recoveryUrl: string | undefined;
      const rawBody = (await c.req.text()).trim();
      if (rawBody) {
        try {
          const parsed = JSON.parse(rawBody) as {
            forceVisible?: unknown;
            recoveryUrl?: unknown;
          };
          forceVisible = parsed.forceVisible === true;
          if (
            typeof parsed.recoveryUrl === "string"
            && /^https?:\/\//i.test(parsed.recoveryUrl.trim())
          ) {
            recoveryUrl = parsed.recoveryUrl.trim();
          }
        } catch {
          // Ignore non-JSON body on form POST.
        }
      }

      const job = await enqueueJob(appDb, {
        type: "collection.connect",
        capability: platform as WorkerCapability,
        payload: {
          platform,
          ...(forceVisible ? { forceVisible: true } : {}),
          ...(recoveryUrl ? { recoveryUrl } : {}),
        },
      });
      return c.json(
        {
          queued: true,
          jobId: job.id,
          job,
          platform,
          status: job.status,
          requiredCapabilities: [job.capability],
        },
        202,
      );
    })
    .post("/batches", async (c) => {
      const idempotencyKey = c.req.header("idempotency-key")?.trim();
      if (!idempotencyKey) {
        throw new CollectionRequestError(
          "idempotency_key_required",
          "Provide Idempotency-Key when creating a collection batch.",
          400,
        );
      }
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        throw new CollectionRequestError(
          "invalid_request",
          "Provide a JSON collection request.",
          400,
        );
      }
      const result = await createCollectionBatch(database, body, idempotencyKey, now());
      const jobs = await Promise.all(
        result.queuedPlatforms.map((platform) =>
          enqueueJob(appDb, {
            type: "collection.batch.run",
            capability: platform,
            payload: { batchId: result.batchId, platform },
          }),
        ),
      );
      return c.json(
        {
          batchId: result.batchId,
          idempotent: result.idempotent,
          jobs,
        },
        result.idempotent ? 200 : 201,
      );
    })
    .post("/batches/lookup", zValidator("json", batchLookupSchema), async (c) => {
      const { batchIds } = c.req.valid("json");
      const items = await getCollectionBatches(database, batchIds);
      return c.json({ items }, 200);
    })
    .get("/batches", async (c) => {
      const limit = parseBoundedInteger(c.req.query("limit") ?? null, 20, 100);
      const items = await listCollectionBatches(database, limit);
      return c.json({ items }, 200);
    })
    .get("/batches/:batchId", async (c) => {
      const batch = await getCollectionBatch(database, c.req.param("batchId"));
      if (!batch) {
        throw new CollectionRequestError("not_found", "The collection batch does not exist.", 404);
      }
      return c.json(batch, 200);
    })
    .post("/items/:itemId/retry", async (c) => {
      const itemId = c.req.param("itemId");
      const retried = await retryCollectionItem(database, itemId, now());
      const job = await enqueueJob(appDb, {
        type: "collection.batch.run",
        capability: retried.platform,
        payload: { batchId: retried.batchId, itemId, platform: retried.platform },
      });
      return c.json({ status: "queued", job }, 202);
    })
    .post("/items/:itemId/cancel", async (c) => {
      await cancelCollectionItem(database, c.req.param("itemId"), now());
      return c.json({ status: "cancelled" }, 200);
    })
    .get("/shared-products", async (c) => {
      const items = await listSharedProducts(database, {
        poolView: c.req.query("view") === "pool",
        platform: c.req.query("platform") ?? null,
        platformProductId: c.req.query("platformProductId") ?? null,
        standardCategoryId: c.req.query("standardCategoryId") ?? null,
        qualityIssue: c.req.query("qualityIssue") ?? null,
        archived: c.req.query("archived") ?? null,
        limit: parseBoundedInteger(c.req.query("limit") ?? null, 100, 1_000),
        offset: parseBoundedInteger(c.req.query("offset") ?? null, 0, 1_000_000),
      });
      return c.json({ items }, 200);
    })
    .post("/shared-products/summaries", zValidator("json", summariesSchema), async (c) => {
      const { sourceProductIds } = c.req.valid("json");
      const items = await listSharedProductSummaries(database, sourceProductIds);
      return c.json({ items }, 200);
    })
    .post("/shared-products/delete", zValidator("json", deleteSharedSchema), async (c) => {
      const { sourceProductIds } = c.req.valid("json");
      const result = await deleteSharedProducts(database, mediaDir, sourceProductIds, now());
      return c.json(result, 200);
    })
    .get("/shared-products/:sourceProductId/assets", async (c) => {
      const sourceProductId = c.req.param("sourceProductId");
      const assetRef = c.req.query("ref");
      const asset = assetRef
        ? await getSharedProductResource(database, sourceProductId, assetRef)
        : undefined;
      if (!asset) {
        throw new CollectionRequestError("not_found", "The collected resource does not exist.", 404);
      }
      try {
        const body = await readOrFetchCollectedResource(mediaDir, asset.storagePath, asset.sourceUrl);
        return new Response(new Uint8Array(body), {
          status: 200,
          headers: {
            "content-type": asset.mimeType,
            "cache-control": "private, max-age=3600",
          },
        });
      } catch {
        throw new CollectionRequestError(
          "not_found",
          "The collected resource file does not exist.",
          404,
        );
      }
    })
    .post("/shared-products/:sourceProductId/archive", async (c) => {
      const archived = await archiveSharedProduct(database, c.req.param("sourceProductId"));
      if (!archived) {
        throw new CollectionRequestError("not_found", "The shared product does not exist.", 404);
      }
      return c.json({ archived: true }, 200);
    })
    .get("/shared-products/:sourceProductId", async (c) => {
      const product = await getSharedProduct(
        database,
        mediaDir,
        c.req.param("sourceProductId"),
      );
      if (!product) {
        throw new CollectionRequestError("not_found", "The shared product does not exist.", 404);
      }
      return c.json(product, 200);
    })
    .get("/duplicate-hints", async (c) => {
      const items = await listDuplicateHints(database, {
        limit: parseBoundedInteger(c.req.query("limit") ?? null, 20, 100),
        offset: parseBoundedInteger(c.req.query("offset") ?? null, 0, 10_000),
      });
      return c.json({ items }, 200);
    })
    .post("/duplicate-hints/:hintId", zValidator("json", decideDuplicateSchema), async (c) => {
      const { decision } = c.req.valid("json");
      await decideDuplicateHint(database, c.req.param("hintId"), decision, now());
      return c.json({ decision }, 200);
    })
    .get("/operations", async (c) => {
      const items = await listCollectionOperations(database, {
        limit: parseBoundedInteger(c.req.query("limit") ?? null, 100, 500),
        service: c.req.query("service") ?? null,
        action: c.req.query("action") ?? null,
        from: c.req.query("from") ?? null,
        to: c.req.query("to") ?? null,
        result: c.req.query("result") ?? null,
      });
      return c.json({ items }, 200);
    })
    .post(
      "/discovery/shein/search",
      zValidator("json", sheinSearchDiscoverySchema),
      async (c) => {
        const body = c.req.valid("json");
        if (body.channel === "keyword" && !body.keyword) {
          throw new CollectionRequestError("invalid_request", "Keyword is required.", 400);
        }
        const sort =
          body.sort
          ?? (body.channel === "bestsellers" || body.channel === "promotions"
            ? "bestselling"
            : "newest");
        const job = await enqueueJob(appDb, {
          type: "collection.discovery.shein_search",
          capability: "shein",
          payload: { ...body, sort },
        });
        return c.json({ queued: true, job }, 202);
      },
    )
    .post(
      "/discovery/1688/image-search",
      zValidator("json", imageSearchDiscoverySchema),
      async (c) => {
        const body = c.req.valid("json");
        const job = await enqueueJob(appDb, {
          type: "collection.discovery.1688_image_search",
          capability: "1688",
          payload: body,
        });
        return c.json({ queued: true, job }, 202);
      },
    )
    .post(
      "/discovery/1688/enrich-details",
      zValidator("json", enrichDetailsDiscoverySchema),
      async (c) => {
        const body = c.req.valid("json");
        const job = await enqueueJob(appDb, {
          type: "collection.discovery.1688_enrich_details",
          capability: "1688",
          payload: body,
        });
        return c.json({ queued: true, job }, 202);
      },
    );
}

function parseBoundedInteger(
  raw: string | null,
  fallback: number,
  maximum: number,
): number {
  if (raw === null) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= maximum ? parsed : fallback;
}
