import { Hono } from "hono";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import {
  isFirstListingEnabled,
  scanFirstListingStore,
  setFirstListingEnabled,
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
      observeFirstListing: browser.observeFirstListing,
      applyFirstListing: browser.applyFirstListing,
    };
  };

  return new Hono()
    .get("/stores/:storeId/first-listing", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      return c.json({ enabled: await isFirstListingEnabled(deps.database, storeId) }, 200);
    })
    .put("/stores/:storeId/first-listing", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      const body = asObject(await readJsonBody(c));
      if (typeof body.enabled !== "boolean") {
        throw new PublishingRequestError("invalid_request", "请选择是否启用首次上架流程。", 400);
      }
      return c.json(await setFirstListingEnabled(deps.database, storeId, body.enabled, deps.now()), 200);
    })
    .post("/stores/:storeId/first-listing/scan", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      const boundary = requireBrowser();
      return c.json(await scanFirstListingStore(deps.database, boundary, storeId, deps.now()), 200);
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
