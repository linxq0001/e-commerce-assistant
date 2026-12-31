import { Hono } from "hono";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import {
  batchListFirstListingAttempts,
  getFirstListingStoreSettings,
  markAttemptAwaitingListingQuota,
  retryStoreQuotaExhaustedListings,
  scanFirstListingStore,
  updateFirstListingStoreSettings,
  type FirstListingListedEvent,
} from "../first-listing-workflow.js";
import { listingReviewer } from "../publication-lifecycle.js";
import type { PublishingAdapters } from "../publishing-browser.js";
import type { StoreServiceClient } from "../store-service-client.js";
import { PublishingRequestError } from "../target-store.js";
import { asObject, readJsonBody } from "./helpers.js";

export interface PublishingFirstListingRouteDeps {
  database: SchemaDatabase;
  dataDir: string;
  adapters: PublishingAdapters;
  storePort?: StoreServiceClient;
  onFirstListingListed?: (event: FirstListingListedEvent) => Promise<void> | void;
  now: () => Date;
}

export function createPublishingFirstListingRoutes(deps: PublishingFirstListingRouteDeps) {
  const requireBrowser = () => {
    const browser = deps.storePort;
    if (!browser?.observeFirstListing || !browser.applyFirstListing) {
      throw new PublishingRequestError(
        "first_listing_browser_unavailable",
        "店铺浏览器不支持首次上架流程。",
        409,
      );
    }
    return {
      now: deps.now,
      review: listingReviewer(deps.database, deps.dataDir, deps.adapters),
      ...(deps.onFirstListingListed ? { onListed: deps.onFirstListingListed } : {}),
      observeFirstListing: browser.observeFirstListing,
      applyFirstListing: browser.applyFirstListing,
    };
  };

  return new Hono()
    .get("/stores/:storeId/first-listing", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      return c.json(await getFirstListingStoreSettings(deps.database, storeId), 200);
    })
    .put("/stores/:storeId/first-listing", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      const body = asObject(await readJsonBody(c));
      const hasEnabled = "enabled" in body && body.enabled !== undefined;
      const hasImmediate = "immediateListing" in body && body.immediateListing !== undefined;
      if ((!hasEnabled && !hasImmediate) || (hasEnabled && typeof body.enabled !== "boolean") || (hasImmediate && typeof body.immediateListing !== "boolean")) {
        throw new PublishingRequestError("invalid_request", "请提供 enabled 或 immediateListing 布尔设置。", 400);
      }
      return c.json(
        await updateFirstListingStoreSettings(
          deps.database,
          storeId,
          {
            ...(hasEnabled ? { enabled: body.enabled as boolean } : {}),
            ...(hasImmediate ? { immediateListing: body.immediateListing as boolean } : {}),
          },
          deps.now(),
        ),
        200,
      );
    })
    .post("/stores/:storeId/first-listing/scan", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      const boundary = requireBrowser();
      return c.json(await scanFirstListingStore(deps.database, boundary, storeId, deps.now()), 200);
    })
    .post("/publication-attempts/first-listing/batch-list", async (c) => {
      const boundary = requireBrowser();
      const body = asObject(await readJsonBody(c));
      const rawIds = body.attemptIds;
      if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > 100 || rawIds.some((id) => typeof id !== "string" || !id.trim())) {
        throw new PublishingRequestError("invalid_request", "请选择 1 到 100 条要上架的发布记录。", 400);
      }
      return c.json(
        await batchListFirstListingAttempts(
          deps.database,
          boundary,
          rawIds.map((id) => (id as string).trim()),
          deps.now(),
        ),
        200,
      );
    })
    .post("/publication-attempts/:attemptId/first-listing/list", async (c) => {
      const attemptId = decodeURIComponent(c.req.param("attemptId"));
      const boundary = requireBrowser();
      const run = await deps.database.queryOne<{ storeId: string }>(
        `SELECT store_id AS "storeId" FROM first_listing_runs WHERE attempt_id = $1`,
        [attemptId],
      );
      if (!run) {
        throw new PublishingRequestError("not_found", "未找到该商品的首次上架记录。", 404);
      }
      return c.json(
        await scanFirstListingStore(deps.database, boundary, run.storeId, deps.now(), {
          listAttemptId: attemptId,
        }),
        202,
      );
    })
    .post("/publication-attempts/:attemptId/first-listing/mark-quota-wait", async (c) => {
      const attemptId = decodeURIComponent(c.req.param("attemptId"));
      const body = asObject(await readJsonBody(c).catch(() => ({})));
      const reason = typeof body.reason === "string" ? body.reason : undefined;
      return c.json(
        await markAttemptAwaitingListingQuota(deps.database, attemptId, reason, deps.now()),
        200,
      );
    })
    .post("/stores/:storeId/first-listing/retry-quota-wait", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      const boundary = requireBrowser();
      return c.json(
        await retryStoreQuotaExhaustedListings(deps.database, boundary, storeId, deps.now()),
        202,
      );
    })
    .post("/publication-attempts/:attemptId/first-listing/recheck", async (c) => {
      const attemptId = decodeURIComponent(c.req.param("attemptId"));
      const boundary = requireBrowser();
      const run = await deps.database.queryOne<{ storeId: string }>(
        `SELECT store_id AS "storeId" FROM first_listing_runs WHERE attempt_id = $1`,
        [attemptId],
      );
      if (!run) {
        throw new PublishingRequestError("not_found", "未找到该商品的首次上架记录。", 404);
      }
      return c.json(
        await scanFirstListingStore(deps.database, boundary, run.storeId, deps.now(), {
          recheckAttemptId: attemptId,
        }),
        202,
      );
    });
}
