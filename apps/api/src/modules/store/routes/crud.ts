import { Hono } from "hono";
import { enqueueJob } from "../../../jobs/queue.js";
import { StoreRequestError } from "../errors.js";
import {
  consumeStorePublishQuota,
  resolveStorePublishQuota,
} from "../publish-quotas.js";
import {
  cancelStoreConnectionRecovery,
  getStoreConnectionRecovery,
  listDisplayableStoreConnectionRecoveries,
  startStoreConnectionRecovery,
  stopStoreConnectionRecovery,
} from "../recovery.js";
import {
  createStore,
  deleteStore,
  findCachedZiniaoStore,
  getActiveBrowserProvider,
  getStore,
  getStoreBrowserBinding,
  getStoreOpenApiCredentials,
  listStores,
  setStoreBrowserBinding,
  setStoreConnectionStatus,
  setStoreProxyUrl,
} from "../stores.js";
import {
  readJsonBody,
  resolveOptionalStoreApi,
  resolveStoreBrowserCapability,
  type StoreRouteDeps,
} from "./helpers.js";

export function createStoreCrudRoutes(deps: StoreRouteDeps) {
  return new Hono()
    .get("/", async (c) => {
      const recoveries = new Map(
        (await listDisplayableStoreConnectionRecoveries(deps.database)).map((recovery) => [
          recovery.storeId,
          recovery,
        ]),
      );
      const stores = await listStores(deps.database);
      return c.json(
        {
          items: stores.map((store) => ({
            ...store,
            openApiReady: deps.sheinOpenApi
              ? Boolean(store.openApi && store.openApi.environment === deps.sheinOpenApi.env)
              : Boolean(store.openApi),
            connectionRecovery:
              store.connectionStatus === "connected" ? null : (recoveries.get(store.storeId) ?? null),
          })),
        },
        200,
      );
    })
    .get("/publish-quotas", async (c) => {
      const requestedIds = [
        ...new Set(c.req.queries("storeId")?.map((id) => id.trim()).filter(Boolean) ?? []),
      ];
      const forceRefresh = c.req.query("refresh") === "1" || c.req.query("forceRefresh") === "1";
      const allStores = await listStores(deps.database);
      const storesById = new Map(allStores.map((store) => [store.storeId, store]));
      const targetStores =
        requestedIds.length > 0
          ? requestedIds
              .map((id) => storesById.get(id))
              .filter((store): store is NonNullable<typeof store> => Boolean(store))
          : allStores;
      const now = deps.now();
      const items = await Promise.all(
        targetStores.map(async (store) => {
          try {
            const api = await resolveOptionalStoreApi(deps, store.storeId);
            if (!api) return { storeId: store.storeId, status: "unsupported" as const };
            const quota = await resolveStorePublishQuota(
              deps.database,
              store.storeId,
              () => api.client.queryPublishQuota(api.credentials),
              now,
              { forceRefresh },
            );
            return { status: "ok" as const, ...quota };
          } catch (error) {
            return {
              storeId: store.storeId,
              status: "error" as const,
              detail: error instanceof Error ? error.message : String(error),
            };
          }
        }),
      );
      return c.json({ items }, 200);
    })
    .post("/", async (c) => {
      const key = c.req.header("idempotency-key")?.trim();
      if (!key) {
        throw new StoreRequestError("idempotency_key_required", "Provide Idempotency-Key.", 400);
      }
      const body = await readJsonBody(c);
      const result = await createStore(deps.database, body, key, deps.now());
      return c.json(result, result.idempotent ? 200 : 201);
    })
    .post("/:storeId/publish-quota/consume", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const quota = await consumeStorePublishQuota(deps.database, store.storeId, deps.now());
      return c.json({ storeId: store.storeId, quota }, 200);
    })
    .post("/:storeId/publish-quota/refresh", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const api = await resolveOptionalStoreApi(deps, store.storeId);
      if (!api) {
        return c.json({ storeId: store.storeId, status: "unsupported" as const }, 200);
      }
      const quota = await resolveStorePublishQuota(
        deps.database,
        store.storeId,
        () => api.client.queryPublishQuota(api.credentials),
        deps.now(),
        { forceRefresh: true },
      );
      return c.json({ status: "ok" as const, ...quota }, 200);
    })
    .put("/:storeId/connection-status", async (c) => {
      const storeId = c.req.param("storeId");
      const body = await readJsonBody<{ status?: unknown }>(c);
      if (body?.status !== "connected" && body?.status !== "needs_login") {
        throw new StoreRequestError("invalid_connection_status", "Provide a supported connection status.", 422);
      }
      return c.json(await setStoreConnectionStatus(deps.database, storeId, body.status), 200);
    })
    .put("/:storeId/proxy", async (c) => {
      const storeId = c.req.param("storeId");
      const previous = await getStore(deps.database, storeId);
      const saved = await setStoreProxyUrl(deps.database, storeId, await readJsonBody(c));
      if (previous.proxyUrl !== saved.proxyUrl) {
        const activeProvider = await getActiveBrowserProvider(deps.database);
        if (activeProvider === "cloak" && previous.connectionStatus === "connected") {
          await setStoreConnectionStatus(deps.database, storeId, "needs_login");
        }
      }
      return c.json(saved, 200);
    })
    .put("/:storeId/browser-bindings/ziniao", async (c) => {
      const storeId = c.req.param("storeId");
      const body = await readJsonBody<{ externalStoreId?: unknown }>(c);
      if (typeof body.externalStoreId !== "string" || !body.externalStoreId.trim()) {
        throw new StoreRequestError("invalid_request", "Choose a Ziniao store.", 400);
      }
      const external = await findCachedZiniaoStore(deps.database, body.externalStoreId.trim());
      if (!external) {
        throw new StoreRequestError("browser_store_not_found", "The Ziniao store does not exist.", 404);
      }
      const currentStore = await getStore(deps.database, storeId);
      const previousBinding = await getStoreBrowserBinding(deps.database, storeId, "ziniao");
      await stopStoreConnectionRecovery(deps.database, storeId, deps.now(), "browser_binding_replaced");
      if (
        previousBinding
        && previousBinding.externalStoreId !== external.externalStoreId
        && currentStore.connectionStatus === "connected"
      ) {
        await setStoreConnectionStatus(deps.database, storeId, "needs_login");
      }
      const saved = await setStoreBrowserBinding(
        deps.database,
        storeId,
        "ziniao",
        external.externalStoreId,
        external.name,
        deps.now(),
      );
      return c.json(saved, 200);
    })
    .post("/:storeId/connection-recoveries", async (c) => {
      const storeId = c.req.param("storeId");
      const store = await getStore(deps.database, storeId);
      const resolved = await resolveStoreBrowserCapability(deps.database, store.storeId);
      const { recovery, reused } = await startStoreConnectionRecovery(deps.database, storeId, deps.now());
      const job = await enqueueJob(deps.appDb, {
        type: "store.connect",
        capability: resolved.capability,
        payload: {
          storeId: store.storeId,
          platform: store.platform,
          platformStoreId: store.platformStoreId,
          recoveryId: recovery.recoveryId,
          ...(store.proxyUrl ? { proxyUrl: store.proxyUrl } : {}),
          ...(resolved.binding
            ? {
                externalStoreId: resolved.binding.externalStoreId,
                externalStoreName: resolved.binding.externalStoreName,
              }
            : {}),
        },
      });
      return c.json({ ...recovery, reused, jobId: job.id }, 202);
    })
    .get("/:storeId/connection-recovery", async (c) => {
      const storeId = c.req.param("storeId");
      const store = await getStore(deps.database, storeId);
      const openApi = await getStoreOpenApiCredentials(deps.database, storeId);
      return c.json(
        {
          storeId,
          connectionStatus: store.connectionStatus,
          ...(deps.sheinOpenApi
            ? { openApiReady: openApi?.environment === deps.sheinOpenApi.env }
            : {}),
          recovery: (await getStoreConnectionRecovery(deps.database, storeId)) ?? null,
        },
        200,
      );
    })
    .delete("/:storeId/connection-recovery", async (c) => {
      const storeId = c.req.param("storeId");
      await getStore(deps.database, storeId);
      const recovery = await cancelStoreConnectionRecovery(deps.database, storeId, deps.now());
      return c.json(
        { storeId, cancelled: Boolean(recovery), recovery: recovery ?? null },
        200,
      );
    })
    .delete("/:storeId", async (c) => {
      const storeId = c.req.param("storeId");
      await stopStoreConnectionRecovery(deps.database, storeId, deps.now(), "store_deleted");
      await deleteStore(deps.database, storeId);
      return c.json({ deleted: true, storeId }, 200);
    });
}
