import { Hono } from "hono";
import { getUsPacificTMinusOneCutoff } from "../../settlement/order-sync-schedule.js";
import { enqueueProductTraffic } from "../../settlement/product-traffic-sync.js";
import { enqueueJob } from "../../../jobs/queue.js";
import { StoreRequestError } from "../errors.js";
import { getStore } from "../stores.js";
import {
  nonEmptyRouteParam,
  parseMarketAnalysisQuery,
  readJsonBody,
  resolveStoreBrowserCapability,
  type StoreRouteDeps,
} from "./helpers.js";

export function createStoreBrowserJobRoutes(deps: StoreRouteDeps) {
  return new Hono()
    .post("/:storeId/connect", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const resolved = await resolveStoreBrowserCapability(deps.database, store.storeId);
      const job = await enqueueJob(deps.appDb, {
        type: "store.connect",
        capability: resolved.capability,
        payload: {
          storeId: store.storeId,
          platform: store.platform,
          platformStoreId: store.platformStoreId,
          ...(store.proxyUrl ? { proxyUrl: store.proxyUrl } : {}),
          ...(resolved.binding
            ? {
                externalStoreId: resolved.binding.externalStoreId,
                externalStoreName: resolved.binding.externalStoreName,
              }
            : {}),
        },
      });
      return c.json(
        {
          queued: true,
          jobId: job.id,
          storeId: store.storeId,
          status: job.status,
          capability: job.capability,
        },
        202,
      );
    })
    .post("/:storeId/publishing-page", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const body = await readJsonBody<{ title?: unknown }>(c);
      if (typeof body.title !== "string" || !body.title.trim()) {
        throw new StoreRequestError("invalid_request", "A product title is required.", 400);
      }
      const resolved = await resolveStoreBrowserCapability(deps.database, store.storeId);
      const job = await enqueueJob(deps.appDb, {
        type: "store.open_publishing_page",
        capability: resolved.capability,
        payload: {
          storeId: store.storeId,
          platform: store.platform,
          platformStoreId: store.platformStoreId,
          title: body.title.trim(),
          ...(store.proxyUrl ? { proxyUrl: store.proxyUrl } : {}),
          ...(resolved.binding
            ? {
                externalStoreId: resolved.binding.externalStoreId,
                externalStoreName: resolved.binding.externalStoreName,
              }
            : {}),
        },
      });
      return c.json(
        {
          queued: true,
          jobId: job.id,
          storeId: store.storeId,
          status: job.status,
          capability: job.capability,
        },
        202,
      );
    })
    .post("/:storeId/browser-authorizations/:challengeId/confirm", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const challengeId = nonEmptyRouteParam(c.req.param("challengeId"), "Challenge ID");
      const resolved = await resolveStoreBrowserCapability(deps.database, store.storeId);
      const job = await enqueueJob(deps.appDb, {
        type: "store.confirm_authorization",
        capability: resolved.capability,
        payload: {
          storeId: store.storeId,
          challengeId,
          platform: store.platform,
          platformStoreId: store.platformStoreId,
          ...(resolved.binding
            ? {
                externalStoreId: resolved.binding.externalStoreId,
                externalStoreName: resolved.binding.externalStoreName,
              }
            : {}),
        },
      });
      return c.json(
        {
          queued: true,
          jobId: job.id,
          storeId: store.storeId,
          challengeId,
          status: job.status,
          capability: job.capability,
        },
        202,
      );
    })
    .post("/:storeId/market-analysis/keywords", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const query = parseMarketAnalysisQuery(await readJsonBody(c));
      const resolved = await resolveStoreBrowserCapability(deps.database, store.storeId);
      const job = await enqueueJob(deps.appDb, {
        type: "store.market_analysis",
        capability: resolved.capability,
        payload: {
          storeId: store.storeId,
          analysisKind: "keywords",
          mode: "keywords",
          query,
          ...(resolved.binding
            ? {
                externalStoreId: resolved.binding.externalStoreId,
                externalStoreName: resolved.binding.externalStoreName,
              }
            : {}),
        },
      });
      return c.json(
        {
          queued: true,
          jobId: job.id,
          storeId: store.storeId,
          status: job.status,
          capability: job.capability,
        },
        202,
      );
    })
    .post("/:storeId/market-analysis/trending-products", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const query = parseMarketAnalysisQuery(await readJsonBody(c));
      const resolved = await resolveStoreBrowserCapability(deps.database, store.storeId);
      const job = await enqueueJob(deps.appDb, {
        type: "store.market_analysis",
        capability: resolved.capability,
        payload: {
          storeId: store.storeId,
          analysisKind: "trending_products",
          mode: "trending_products",
          query,
          ...(resolved.binding
            ? {
                externalStoreId: resolved.binding.externalStoreId,
                externalStoreName: resolved.binding.externalStoreName,
              }
            : {}),
        },
      });
      return c.json(
        {
          queued: true,
          jobId: job.id,
          storeId: store.storeId,
          status: job.status,
          capability: job.capability,
        },
        202,
      );
    })
    .post("/:storeId/product-analytics", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const resolved = await resolveStoreBrowserCapability(deps.database, store.storeId);
      if (resolved.capability !== "ziniao" || !resolved.binding?.externalStoreId) {
        throw new StoreRequestError("invalid_request", "请先绑定紫鸟店铺。", 409);
      }
      const job = await enqueueProductTraffic(deps.appDb, {
        storeId: store.storeId,
        storeName: store.name,
        ziniaoExternalStoreId: resolved.binding.externalStoreId,
      }, getUsPacificTMinusOneCutoff(deps.now()).dateKey, "manual");
      return c.json(
        {
          queued: job.status === "queued",
          jobId: job.id,
          storeId: store.storeId,
          status: job.status,
          capability: "ziniao",
          reused: job.reused,
        },
        202,
      );
    });
}
