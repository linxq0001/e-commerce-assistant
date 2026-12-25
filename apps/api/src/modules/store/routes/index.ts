import { Hono } from "hono";
import { StoreRequestError } from "../errors.js";
import { syncStaleStorePublishQuotas } from "../publish-quotas.js";
import {
  listActiveStoreConnectionRecoveries,
  stopStoreConnectionRecovery,
} from "../recovery.js";
import {
  getActiveBrowserProvider,
  getBrowserSettings,
  invalidateConnectedStores,
  listCachedZiniaoStores,
  saveStoreOpenApiCredentials,
  setActiveBrowserProvider,
  setBrowserHeadless,
  syncZiniaoStoreCache,
} from "../stores.js";
import { createStoreBrowserJobRoutes } from "./browser-jobs.js";
import { createStoreCrudRoutes } from "./crud.js";
import {
  readJsonBody,
  requireSheinOpenApiClient,
  resolveOptionalStoreApi,
  type StoreRouteDeps,
} from "./helpers.js";
import { createStoreOpenApiRoutes } from "./openapi.js";

const AVAILABLE_PROVIDERS: Array<"cloak" | "ziniao"> = ["cloak", "ziniao"];

export function createStoreModule(deps: StoreRouteDeps) {
  const storesRouter = new Hono()
    .route("/", createStoreCrudRoutes(deps))
    .route("/", createStoreOpenApiRoutes(deps))
    .route("/", createStoreBrowserJobRoutes(deps));

  const browserSettingsRouter = new Hono()
    .get("/browser-settings", async (c) => {
      return c.json(await getBrowserSettings(deps.database, AVAILABLE_PROVIDERS), 200);
    })
    .put("/browser-settings", async (c) => {
      const body = await readJsonBody<{ activeProvider?: unknown; headless?: unknown }>(c);
      if (body.activeProvider !== undefined) {
        const previousProvider = await getActiveBrowserProvider(deps.database);
        const settings = await setActiveBrowserProvider(
          deps.database,
          body.activeProvider,
          AVAILABLE_PROVIDERS,
          deps.now(),
        );
        if (previousProvider !== settings.activeProvider) {
          const activeRecoveries = await listActiveStoreConnectionRecoveries(deps.database);
          for (const recovery of activeRecoveries) {
            await stopStoreConnectionRecovery(
              deps.database,
              recovery.storeId,
              deps.now(),
              "browser_provider_switched",
            );
          }
          await invalidateConnectedStores(deps.database);
        }
      }
      if (body.headless !== undefined) {
        await setBrowserHeadless(deps.database, body.headless, deps.now());
      }
      return c.json(await getBrowserSettings(deps.database, AVAILABLE_PROVIDERS), 200);
    })
    .get("/browser-providers/ziniao/stores", async (c) => {
      const cached = await listCachedZiniaoStores(deps.database);
      return c.json(
        { items: cached.map(({ externalStoreId, name }) => ({ externalStoreId, name })) },
        200,
      );
    })
    .put("/browser-providers/ziniao/stores", async (c) => {
      const body = await readJsonBody<{
        items?: Array<{ externalStoreId?: unknown; name?: unknown }>;
      }>(c);
      const rawItems = Array.isArray(body.items) ? body.items : [];
      const items = rawItems
        .map((item) => ({
          externalStoreId: typeof item?.externalStoreId === "string" ? item.externalStoreId.trim() : "",
          name: typeof item?.name === "string" ? item.name.trim() : "",
        }))
        .filter((item) => item.externalStoreId && item.name);
      await syncZiniaoStoreCache(deps.database, items, deps.now());
      return c.json({ synced: items.length }, 200);
    });

  const openApiCallbackRouter = new Hono().get("/openapi/shein/callback", async (c) => {
    const tempToken = c.req.query("tempToken")?.trim() ?? "";
    const state = c.req.query("state")?.trim() ?? "";
    if (!tempToken) {
      throw new StoreRequestError("invalid_request", "tempToken query parameter is required.", 400);
    }
    const storeId = state.startsWith("store:") ? state.slice("store:".length).trim() : state;
    if (!storeId) {
      throw new StoreRequestError("invalid_request", "state query parameter with storeId is required.", 400);
    }
    const client = requireSheinOpenApiClient(deps);
    const exchanged = await client.exchangeTempToken(tempToken);
    const saved = await saveStoreOpenApiCredentials(
      deps.database,
      storeId,
      {
        openKeyId: exchanged.openKeyId,
        secretKey: exchanged.secretKey,
        environment: client.env,
      },
      deps.now(),
    );
    return c.json(
      {
        ...saved,
        ...(exchanged.supplierId ? { supplierId: exchanged.supplierId } : {}),
      },
      200,
    );
  });

  const tickPublishQuotas = async (): Promise<number> => {
    if (!deps.sheinOpenApi) return 0;
    return syncStaleStorePublishQuotas(
      deps.database,
      async (storeId) => {
        const api = await resolveOptionalStoreApi(deps, storeId);
        if (!api) return null;
        return api.client.queryPublishQuota(api.credentials);
      },
      deps.now(),
    );
  };

  return {
    storesRouter,
    browserSettingsRouter,
    openApiCallbackRouter,
    tickPublishQuotas,
  };
}
