import { timingSafeEqual } from "node:crypto";
import { validPadGroups } from "@commerce/publishing-contracts";
import { isPublicationStep, type BrowserExecutionIdentity, type FirstListingAction, type FirstListingTarget } from "@commerce/publishing-contracts";
import { enqueuePersistedJob, sendJson, sendProblem, type AsyncLocalServiceExtension, type AsyncServiceDatabase } from "@commerce/service-runtime";
import type {
  BrowserActionResult,
  BrowserProvider,
  Cn46BackfillPlan,
  StoreAdapter,
  StoreAdapters,
} from "./store-browser.js";
import { requireBrowserAction, runStorePublicationStep } from "./store-browser-actions.js";
import { createStoreLaneQueue } from "./store-lanes.js";
import {
  collectPublicationMediaTasks,
  mediaUploadKey,
  receiptId,
  type SheinOpenApiClient,
} from "./shein-openapi.js";
import {
  buildInlineMediaPayload,
  computeTaskImageHash,
  imageCacheBucketForType,
  lookupStoreImageUrls,
  migrateStoreImageCache,
  saveStoreImageUrls,
} from "./store-image-cache.js";
import {
  consumeStorePublishQuota,
  isSheinQuotaExceededError,
  migrateStorePublishQuotas,
  resolveStorePublishQuota,
  syncStaleStorePublishQuotas,
} from "./store-publish-quotas.js";
import {
  createStore, deleteStore, deleteStoreOpenApiCredentials, findCachedZiniaoStore, getActiveBrowserProvider,
  getBrowserSettings, getStore, getStoreBrowserBinding, getStoreOpenApiCredentials,
  invalidateConnectedStores, listCachedZiniaoStores, listStores, migrateStores, saveStoreOpenApiCredentials,
  setActiveBrowserProvider, setStoreBrowserBinding, setStoreConnectionStatus, setStoreProxyUrl,
  storeProfileDirectory, StoreRequestError,
} from "./stores.js";
import {
  cancelStoreConnectionRecovery,
  createStoreConnectionRecoveryRunner,
  getStoreConnectionRecovery,
  listActiveStoreConnectionRecoveries,
  listDisplayableStoreConnectionRecoveries,
  migrateStoreRecoveries,
  nudgeActiveStoreConnectionRecovery,
  startStoreConnectionRecovery,
  stopStoreConnectionRecovery,
  type StoreConnectionRecoveryOptions,
} from "./store-recovery.js";

export type StoreServiceMode = "cloud" | "local" | "all";

export function parseStoreServiceMode(raw?: string): StoreServiceMode {
  const normalized = raw?.trim().toLowerCase();
  if (!normalized) return "all";
  if (normalized === "cloud" || normalized === "local" || normalized === "all") {
    return normalized;
  }
  throw new Error(
    `Invalid STORE_SERVICE_MODE "${raw}". Expected "cloud", "local", or "all".`,
  );
}

interface Dependencies {
  mode: StoreServiceMode;
  dataDir: string;
  adapters?: Partial<StoreAdapters>;
  providerAdapters: Partial<Record<BrowserProvider, Partial<StoreAdapters>>>;
  now: () => Date;
  sheinOpenApi?: SheinOpenApiClient;
  serviceToken?: string;
  internalApiToken?: string;
  cloudStoreServiceUrl?: string;
  recovery?: StoreConnectionRecoveryOptions;
  /** 发起恢复后是否立刻跑一次检查；测试关掉它以便手动驱动调度。 */
  kickRecoveryOnStart?: boolean;
}

export interface StoreServiceExtension extends AsyncLocalServiceExtension {
  /** 后台连接恢复调度；服务进程按固定间隔调用它，测试可以直接驱动。 */
  tickRecoveries: () => Promise<boolean>;
  /** 后台发布额度静默巡检；每 15 分钟同步一次失效或未缓存的店铺额度。 */
  tickPublishQuotas: () => Promise<number>;
}

const PUBLIC_INTERNAL_AUTH_EXEMPT_PATHS = new Set([
  "/v1/openapi/shein/callback",
]);

function hasValidInternalToken(
  headerValue: string | string[] | undefined,
  expected: string,
): boolean {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (typeof raw !== "string" || !raw) return false;
  const provided = Buffer.from(raw);
  const target = Buffer.from(expected);
  return provided.length === target.length && timingSafeEqual(provided, target);
}

function localExecutionRequired(pathname: string): StoreRequestError {
  return new StoreRequestError(
    "local_execution_required",
    `Route ${pathname} requires the local execution plane (STORE_SERVICE_MODE=local or all).`,
    501,
  );
}

function cloudExecutionRequired(pathname: string): StoreRequestError {
  return new StoreRequestError(
    "cloud_execution_required",
    `Route ${pathname} requires the cloud OpenAPI service (configure CLOUD_STORE_SERVICE_URL or run with STORE_SERVICE_MODE=cloud/all).`,
    501,
  );
}

export const CLOUD_STORE_CONNECT_JOB_KIND = "store.connect";
export const CLOUD_STORE_CONFIRM_AUTH_JOB_KIND = "store.confirm_authorization";
export const CLOUD_STORE_MARKET_ANALYSIS_JOB_KIND = "store.market_analysis";

function isPureLocalRoute(method: string | undefined, pathname: string): boolean {
  if (method === "POST" && /^\/v1\/stores\/[^/]+\/publishing-page$/.test(pathname)) return true;
  return false;
}

function isPureCloudRoute(method: string | undefined, pathname: string): boolean {
  if (method === "GET" && pathname === "/v1/stores/publish-quotas") return true;
  if (method === "POST" && /^\/v1\/stores\/[^/]+\/publish-quota\/(consume|refresh)$/.test(pathname)) return true;
  if (method === "GET" && /^\/v1\/stores\/[^/]+\/openapi\/authorize-url$/.test(pathname)) return true;
  if (method === "POST" && /^\/v1\/stores\/[^/]+\/openapi\/exchange-token$/.test(pathname)) return true;
  if ((method === "PUT" || method === "DELETE") && /^\/v1\/stores\/[^/]+\/openapi\/credentials$/.test(pathname)) return true;
  if (method === "POST" && /^\/v1\/stores\/[^/]+\/openapi\/store-info$/.test(pathname)) return true;
  if (method === "POST" && /^\/v1\/stores\/[^/]+\/category-suggestions$/.test(pathname)) return true;
  return false;
}

async function forwardToCloudStoreService(
  dependencies: Dependencies,
  request: { method?: string | undefined; headers: Record<string, string | string[] | undefined> } & AsyncIterable<Buffer | string>,
  response: Parameters<typeof sendJson>[0],
  url: URL,
  preReadBody?: unknown,
): Promise<boolean> {
  const cloudBase = dependencies.cloudStoreServiceUrl?.trim().replace(/\/$/, "");
  if (!cloudBase) {
    throw cloudExecutionRequired(url.pathname);
  }
  const method = (request.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = {};
  const authHeader = request.headers.authorization;
  if (typeof authHeader === "string" && authHeader) {
    headers.authorization = authHeader;
  } else if (dependencies.serviceToken) {
    headers.authorization = `Bearer ${dependencies.serviceToken}`;
  }
  if (dependencies.internalApiToken) {
    headers["x-internal-token"] = dependencies.internalApiToken;
  }
  const contentType = request.headers["content-type"];
  if (typeof contentType === "string" && contentType) {
    headers["content-type"] = contentType;
  }
  let body: string | undefined;
  if (method !== "GET" && method !== "HEAD") {
    if (preReadBody !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(preReadBody);
    } else {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString("utf8");
      if (raw.length > 0) body = raw;
    }
  }
  const upstream = await fetch(`${cloudBase}${url.pathname}${url.search}`, {
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });
  const text = await upstream.text();
  const upstreamContentType = upstream.headers.get("content-type") ?? "application/json; charset=utf-8";
  response.writeHead(upstream.status, { "content-type": upstreamContentType });
  response.end(text);
  return true;
}

export function createStoreServiceExtension(dependencies: Dependencies): StoreServiceExtension {
  const lanes = createStoreLaneQueue();
  // 数据库由 createAsyncLocalService 内部创建后回传，迁移阶段把它固定下来供后台调度使用。
  let recoveryDatabase: AsyncServiceDatabase | undefined;
  const availableProviders = (): BrowserProvider[] =>
    dependencies.mode === "cloud"
      ? ["cloak", "ziniao"]
      : [
          ...(dependencies.providerAdapters.cloak ? ["cloak" as const] : []),
          ...(dependencies.providerAdapters.ziniao ? ["ziniao" as const] : []),
        ];
  const recoveries = dependencies.mode === "cloud"
    ? undefined
    : createStoreConnectionRecoveryRunner({
      database: () => recoveryDatabase,
      lanes,
      now: dependencies.now,
      resolveBrowser: async (storeId) => {
        if (!recoveryDatabase) throw new StoreRequestError("not_found", "The store does not exist.", 404);
        const store = await getStore(recoveryDatabase, storeId);
        const provider = await getActiveBrowserProvider(recoveryDatabase);
        const adapter = providerAdapter(dependencies, provider, store.platform);
        const binding = provider === "ziniao"
          ? await requireBinding(recoveryDatabase, store.storeId, provider)
          : undefined;
        return {
          adapter,
          input: {
            storeId: store.storeId,
            platformStoreId: store.platformStoreId,
            profileDirectory: storeProfileDirectory(dependencies.dataDir, store.platform, store.platformStoreId),
            visible: true,
            ...(store.proxyUrl ? { proxyUrl: store.proxyUrl } : {}),
            ...(binding ? {
              externalStoreId: binding.externalStoreId,
              externalStoreName: binding.externalStoreName,
            } : {}),
          },
        };
      },
      ...dependencies.recovery,
    });
  return {
    tickRecoveries: recoveries ? recoveries.tick : async () => false,
    tickPublishQuotas: dependencies.mode === "local"
      ? async () => 0
      : async () => {
        if (!recoveryDatabase || !dependencies.sheinOpenApi) return 0;
        const db = recoveryDatabase;
        return syncStaleStorePublishQuotas(db, async (storeId) => {
          const api = await storeApi(dependencies, db, storeId);
          if (!api) return null;
          return api.client.queryPublishQuota(api.credentials);
        }, dependencies.now());
      },
    migrateDatabase: async (database) => {
      await migrateStores(database);
      await migrateStoreRecoveries(database);
      await migrateStorePublishQuotas(database);
      await migrateStoreImageCache(database);
      recoveryDatabase = database;
    },
    extendOpenApi: (document) => {
      const paths = document.paths as Record<string, unknown>;
      const includeCloud = dependencies.mode !== "local";
      const includeLocal = dependencies.mode !== "cloud";
      paths["/v1/stores"] = { get: { operationId: "listStores", responses: { "200": { description: "Stores" } } }, post: { operationId: "createStore", responses: { "201": { description: "Created" } } } };
      paths["/v1/stores/{storeId}/connection-status"] = { put: { operationId: "recordStoreConnectionStatus", responses: { "200": { description: "Connection status recorded" } } } };
      if (includeCloud) {
        paths["/v1/stores/publish-quotas"] = { get: { operationId: "listStorePublishQuotas", responses: { "200": { description: "Store publish quotas" } } } };
        paths["/v1/stores/{storeId}/publish-quota/consume"] = { post: { operationId: "consumeStorePublishQuota", responses: { "200": { description: "Consumed store publish quota" } } } };
        paths["/v1/stores/{storeId}/publish-quota/refresh"] = { post: { operationId: "refreshStorePublishQuota", responses: { "200": { description: "Refreshed store publish quota" } } } };
        paths["/v1/stores/{storeId}/category-suggestions"] = { post: { operationId: "suggestStoreCategories", responses: { "200": { description: "Platform category suggestions" } } } };
        paths["/v1/stores/{storeId}/openapi/authorize-url"] = { get: { operationId: "getStoreOpenApiAuthorizeUrl", responses: { "200": { description: "SHEIN OpenAPI authorize URL" } } } };
        paths["/v1/stores/{storeId}/openapi/exchange-token"] = { post: { operationId: "exchangeStoreOpenApiTempToken", responses: { "200": { description: "SHEIN OpenAPI credentials saved" } } } };
        paths["/v1/stores/{storeId}/openapi/credentials"] = {
          put: { operationId: "saveStoreOpenApiCredentials", responses: { "200": { description: "SHEIN OpenAPI credentials saved" } } },
          delete: { operationId: "deleteStoreOpenApiCredentials", responses: { "200": { description: "SHEIN OpenAPI credentials deleted" } } },
        };
        paths["/v1/stores/{storeId}/openapi/store-info"] = { post: { operationId: "queryStoreOpenApiInfo", responses: { "200": { description: "SHEIN OpenAPI store info" } } } };
      }
      if (includeLocal) {
        paths["/v1/stores/{storeId}/publishing-page"] = { post: { operationId: "openStorePublishingPage", responses: { "200": { description: "Publishing page opened" } } } };
      }
      paths["/v1/stores/{storeId}/connect"] = { post: { operationId: "connectStore", responses: { "200": { description: "Connected" }, "202": { description: "Connect queued" } } } };
      paths["/v1/stores/{storeId}/connection-recoveries"] = { post: { operationId: "startStoreConnectionRecovery", responses: { "202": { description: "Connection recovery started or reused" } } } };
      paths["/v1/stores/{storeId}/connection-recovery"] = {
        get: { operationId: "getStoreConnectionRecovery", responses: { "200": { description: "Current connection recovery" } } },
        delete: { operationId: "cancelStoreConnectionRecovery", responses: { "200": { description: "Connection recovery cancelled" } } },
      };
      paths["/v1/stores/{storeId}/proxy"] = { put: { operationId: "setStoreProxy", responses: { "200": { description: "Store proxy saved" } } } };
      paths["/v1/browser-settings"] = {
        get: { operationId: "getBrowserSettings", responses: { "200": { description: "Browser settings" } } },
        put: { operationId: "setBrowserSettings", responses: { "200": { description: "Browser settings updated" } } },
      };
      paths["/v1/browser-providers/ziniao/stores"] = { get: { operationId: "listZiniaoStores", responses: { "200": { description: "Bindable Ziniao stores" } } } };
      paths["/v1/stores/{storeId}/browser-bindings/ziniao"] = { put: { operationId: "bindZiniaoStore", responses: { "200": { description: "Ziniao binding saved" } } } };
      paths["/v1/stores/{storeId}/market-analysis/keywords"] = { post: { operationId: "fetchSheinMarketKeywords", responses: { "200": { description: "SHEIN market analysis keywords" }, "202": { description: "Queued" } } } };
      paths["/v1/stores/{storeId}/market-analysis/trending-products"] = { post: { operationId: "fetchSheinTrendingProducts", responses: { "200": { description: "SHEIN market analysis trending products" }, "202": { description: "Queued" } } } };
      paths["/v1/stores/{storeId}/browser-authorizations/{challengeId}/confirm"] = { post: { operationId: "confirmStoreBrowserAuthorization", responses: { "200": { description: "Browser authorization result" }, "202": { description: "Queued" } } } };
      paths["/v1/stores/{storeId}/rules"] = { post: { operationId: "readStoreRules", responses: { "200": { description: "Platform rules" } } } };
      paths["/v1/stores/{storeId}/category-catalog"] = { post: { operationId: "readStoreCategoryCatalog", responses: { "200": { description: "Platform category catalog" } } } };
      paths["/v1/stores/{storeId}/maintenance/online-products"] = { post: { operationId: "listOnlineProducts", responses: { "200": { description: "Online products" } } } };
      paths["/v1/stores/{storeId}/maintenance/online-products/{spu}"] = { post: { operationId: "readOnlineProduct", responses: { "200": { description: "Online product state" } } } };
      paths["/v1/stores/{storeId}/maintenance/online-products/{spu}/cn46"] = { post: { operationId: "submitCn46Backfill", responses: { "200": { description: "CN46 maintenance result" } } } };
      paths["/v1/stores/{storeId}/commerce/orders"] = { post: { operationId: "readStoreOrders", responses: { "200": { description: "Store order page" } } } };
      paths["/v1/stores/{storeId}/commerce/returns"] = { post: { operationId: "readStoreReturns", responses: { "200": { description: "Store return page" } } } };
      paths["/v1/stores/{storeId}/publication-form"] = { post: { operationId: "fillStorePublicationForm", responses: { "200": { description: "Form result" } } } };
      paths["/v1/stores/{storeId}/publication-steps/{step}"] = { post: { operationId: "runStorePublicationStep", responses: { "200": { description: "Publication step result" } } } };
      paths["/v1/stores/{storeId}/publication-submit"] = { post: { operationId: "submitStorePublication", responses: { "200": { description: "Submission result" } } } };
      paths["/v1/stores/{storeId}/publication-status"] = { post: { operationId: "syncStorePublicationStatus", responses: { "200": { description: "Publication status" } } } };
      paths["/v1/stores/{storeId}/first-listing"] = { post: { operationId: "runStoreFirstListing", responses: { "200": { description: "First listing observation or action outcome" } } } };
      paths["/v1/stores/{storeId}/first-listing/warehouse"] = { post: { operationId: "verifyFirstListingWarehouse", responses: { "200": { description: "Warehouse availability" } } } };
    },
    handleRequest: async (request, response, database) => {
      const url = new URL(request.url ?? "/", "http://store-service.local");
      try {
        if (
          dependencies.internalApiToken
          && !PUBLIC_INTERNAL_AUTH_EXEMPT_PATHS.has(url.pathname)
          && !hasValidInternalToken(request.headers["x-internal-token"], dependencies.internalApiToken)
        ) {
          throw new StoreRequestError(
            "internal_token_required",
            "Provide a valid X-Internal-Token header.",
            401,
          );
        }
        if (dependencies.mode === "cloud" && isPureLocalRoute(request.method, url.pathname)) {
          throw localExecutionRequired(url.pathname);
        }
        if (dependencies.mode === "local" && isPureCloudRoute(request.method, url.pathname)) {
          return await forwardToCloudStoreService(dependencies, request, response, url);
        }
        if (request.method === "GET" && url.pathname === "/v1/stores") {
          const recoveries = new Map(
            (await listDisplayableStoreConnectionRecoveries(database)).map((recovery) => [recovery.storeId, recovery]),
          );
          const stores = await listStores(database);
          sendJson(response, 200, {
            items: stores.map((store) => ({
              ...store,
              openApiReady: dependencies.sheinOpenApi
                ? Boolean(store.openApi && store.openApi.environment === dependencies.sheinOpenApi.env)
                : Boolean(store.openApi),
              connectionRecovery: store.connectionStatus === "connected"
                ? null
                : (recoveries.get(store.storeId) ?? null),
            })),
          });
          return true;
        }
        if (request.method === "GET" && url.pathname === "/v1/stores/publish-quotas") {
          const requestedIds = [...new Set(url.searchParams.getAll("storeId").map((id) => id.trim()).filter(Boolean))];
          const forceRefresh = url.searchParams.get("refresh") === "1" || url.searchParams.get("forceRefresh") === "1";
          const allStores = await listStores(database);
          const storesById = new Map(allStores.map((store) => [store.storeId, store]));
          const targetStores = requestedIds.length > 0
            ? requestedIds.map((id) => storesById.get(id)).filter((store): store is NonNullable<typeof store> => Boolean(store))
            : allStores;
          const now = dependencies.now();
          const items = await Promise.all(targetStores.map(async (store) => {
            try {
              const api = await storeApi(dependencies, database, store.storeId);
              if (!api) return { storeId: store.storeId, status: "unsupported" as const };
              const quota = await resolveStorePublishQuota(
                database,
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
          }));
          sendJson(response, 200, { items });
          return true;
        }
        const consumeQuota = /^\/v1\/stores\/([^/]+)\/publish-quota\/consume$/.exec(url.pathname);
        if (request.method === "POST" && consumeQuota) {
          const store = await getStore(database, decodeURIComponent(consumeQuota[1]!));
          const quota = await consumeStorePublishQuota(database, store.storeId, dependencies.now());
          sendJson(response, 200, { storeId: store.storeId, quota });
          return true;
        }
        const refreshQuota = /^\/v1\/stores\/([^/]+)\/publish-quota\/refresh$/.exec(url.pathname);
        if (request.method === "POST" && refreshQuota) {
          const store = await getStore(database, decodeURIComponent(refreshQuota[1]!));
          const api = await storeApi(dependencies, database, store.storeId);
          if (!api) {
            sendJson(response, 200, { storeId: store.storeId, status: "unsupported" as const });
            return true;
          }
          const quota = await resolveStorePublishQuota(
            database,
            store.storeId,
            () => api.client.queryPublishQuota(api.credentials),
            dependencies.now(),
            { forceRefresh: true },
          );
          sendJson(response, 200, { status: "ok" as const, ...quota });
          return true;
        }
        if (request.method === "GET" && url.pathname === "/v1/browser-settings") {
          sendJson(response, 200, await getBrowserSettings(database, availableProviders()));
          return true;
        }
        if (request.method === "PUT" && url.pathname === "/v1/browser-settings") {
          const body = await readJson(request) as { activeProvider?: unknown };
          if (dependencies.mode === "cloud") {
            const previousProvider = await getActiveBrowserProvider(database);
            const settings = await setActiveBrowserProvider(
              database, body.activeProvider, availableProviders(), dependencies.now(),
            );
            if (previousProvider !== settings.activeProvider) {
              const activeRecoveries = await listActiveStoreConnectionRecoveries(database);
              for (const recovery of activeRecoveries) {
                await stopStoreConnectionRecovery(
                  database,
                  recovery.storeId,
                  dependencies.now(),
                  "browser_provider_switched",
                );
              }
              await invalidateConnectedStores(database);
            }
            sendJson(response, 200, settings);
            return true;
          }
          // 探测目标 provider 的可用性属于机器级动作，先做，避免占用准入屏障。
          if (body.activeProvider === "ziniao") {
            const adapter = dependencies.providerAdapters.ziniao?.["shein-us-marketplace"];
            if (!adapter?.listExternalStores) {
              throw new StoreRequestError(
                "browser_provider_unavailable", "Ziniao CLI or Bridge is unavailable.", 409,
              );
            }
            await adapter.listExternalStores();
          }
          // 先抬起准入屏障：屏障之后到达的浏览器动作立即得到 provider-busy，
          // 而不是排进旧 provider 的通道；已接纳的动作（含排队中的）会被等到结束。
          lanes.beginProviderSwitch();
          try {
            await lanes.waitForAdmitted();
            const previousProvider = await getActiveBrowserProvider(database);
            const settings = await setActiveBrowserProvider(
              database, body.activeProvider, availableProviders(), dependencies.now(),
            );
            if (previousProvider !== settings.activeProvider) {
              const activeRecoveries = await listActiveStoreConnectionRecoveries(database);
              for (const recovery of activeRecoveries) {
                await stopStoreConnectionRecovery(
                  database,
                  recovery.storeId,
                  dependencies.now(),
                  "browser_provider_switched",
                );
              }
              await invalidateConnectedStores(database);
              await dependencies.providerAdapters[previousProvider]?.["shein-us-marketplace"]?.closeAll?.();
            }
            sendJson(response, 200, settings);
          } finally {
            lanes.endProviderSwitch();
          }
          return true;
        }
        if (request.method === "GET" && url.pathname === "/v1/browser-providers/ziniao/stores") {
          if (dependencies.mode === "cloud") {
            const cached = await listCachedZiniaoStores(database);
            sendJson(response, 200, {
              items: cached.map(({ externalStoreId, name }) => ({ externalStoreId, name })),
            });
            return true;
          }
          const adapter = dependencies.providerAdapters.ziniao?.["shein-us-marketplace"];
          if (!adapter?.listExternalStores) {
            throw new StoreRequestError("browser_provider_unavailable", "Ziniao is unavailable.", 409);
          }
          sendJson(response, 200, { items: await adapter.listExternalStores() });
          return true;
        }
        if (request.method === "POST" && url.pathname === "/v1/stores") {
          const key = request.headers["idempotency-key"];
          if (typeof key !== "string" || !key) throw new StoreRequestError("idempotency_key_required", "Provide Idempotency-Key.", 400);
          const result = await createStore(database, await readJson(request), key, dependencies.now());
          sendJson(response, result.idempotent ? 200 : 201, result);
          return true;
        }
        const connect = /^\/v1\/stores\/([^/]+)\/connect$/.exec(url.pathname);
        if (request.method === "POST" && connect) {
          const store = await getStore(database, decodeURIComponent(connect[1]!));
          const provider = await getActiveBrowserProvider(database);
          const binding = provider === "ziniao"
            ? await requireBinding(database, store.storeId, provider)
            : undefined;
          if (dependencies.mode === "cloud") {
            const job = await enqueuePersistedJob(database, {
              kind: CLOUD_STORE_CONNECT_JOB_KIND,
              payload: { storeId: store.storeId },
              requiredCapabilities: [provider === "ziniao" ? "ziniao" : "cloak"],
              now: dependencies.now(),
            });
            sendJson(response, 202, {
              queued: true,
              jobId: job.jobId,
              storeId: store.storeId,
              status: job.status,
              requiredCapabilities: job.requiredCapabilities,
            });
            return true;
          }
          const adapter = providerAdapter(dependencies, provider, store.platform);
          const status = await lanes.run(store.storeId, () => adapter.connect({
            storeId: store.storeId,
            platformStoreId: store.platformStoreId,
            profileDirectory: storeProfileDirectory(dependencies.dataDir, store.platform, store.platformStoreId),
            visible: true,
            ...(store.proxyUrl ? { proxyUrl: store.proxyUrl } : {}),
            ...(binding ? {
              externalStoreId: binding.externalStoreId,
              externalStoreName: binding.externalStoreName,
            } : {}),
          }));
          await setStoreConnectionStatus(database, store.storeId, status === "store_mismatch" ? "needs_login" : status);
          if (status === "store_mismatch") {
            // 身份不一致同样要留下可查询的恢复记录，界面才能说清是「打开了别的店铺」。
            await startStoreConnectionRecovery(database, store.storeId, dependencies.now());
            // 打开的是别的店铺属于身份问题，不是登录问题：不能提示用户重新登录后重试。
            sendProblem(response, problem(
              "store_identity_mismatch",
              "The logged-in SHEIN store does not match this store.",
              409,
              false,
            ));
          } else if (status !== "connected") {
            // 同步等待用完了登录预算并不代表恢复结束：由店铺服务继续按周期检查。
            await startStoreConnectionRecovery(database, store.storeId, dependencies.now());
            sendProblem(response, problem("store_connection_needs_login", "Complete login in the visible browser.", 409, true));
          } else sendJson(response, 200, { storeId: store.storeId, status });
          return true;
        }
        const recoveryStart = /^\/v1\/stores\/([^/]+)\/connection-recoveries$/.exec(url.pathname);
        if (request.method === "POST" && recoveryStart) {
          const storeId = decodeURIComponent(recoveryStart[1]!);
          const store = await getStore(database, storeId);
          const provider = await getActiveBrowserProvider(database);
          if (provider === "ziniao") {
            await requireBinding(database, store.storeId, provider);
          }
          // 恢复流程由店铺服务拥有：这里只创建或复用记录并立即返回，
          // 人工登录要花多久都不影响响应，也不依赖这个请求是否还开着。
          const { recovery, reused } = await startStoreConnectionRecovery(database, storeId, dependencies.now());
          // 立刻检查一次：可见店铺窗口马上打开，而响应仍然不等人工登录。
          if (recoveries && dependencies.kickRecoveryOnStart !== false) {
            void recoveries.tick().catch(() => undefined);
          }
          sendJson(response, 202, { ...recovery, reused });
          return true;
        }
        const recoveryRead = /^\/v1\/stores\/([^/]+)\/connection-recovery$/.exec(url.pathname);
        if (recoveryRead && (request.method === "GET" || request.method === "DELETE")) {
          const storeId = decodeURIComponent(recoveryRead[1]!);
          // 不存在的店铺要明确 404，而不是给出 null 让调用方误判成“没有恢复”。
          const store = await getStore(database, storeId);
          if (request.method === "DELETE") {
            const recovery = await cancelStoreConnectionRecovery(database, storeId, dependencies.now());
            sendJson(response, 200, { storeId, cancelled: Boolean(recovery), recovery: recovery ?? null });
            return true;
          }
          sendJson(response, 200, {
            storeId,
            connectionStatus: store.connectionStatus,
            ...(dependencies.sheinOpenApi ? {
              openApiReady: (await getStoreOpenApiCredentials(database, storeId))?.environment === dependencies.sheinOpenApi.env,
            } : {}),
            recovery: (await getStoreConnectionRecovery(database, storeId)) ?? null,
          });
          return true;
        }
        // 兼容入口：旧的同步连接接口在未连接时也启动同一条恢复流程，
        // 这样调用方不会以为“连接失败”就等于“没有恢复在进行”。
        const connectionStatus = /^\/v1\/stores\/([^/]+)\/connection-status$/.exec(url.pathname);
        if (request.method === "PUT" && connectionStatus) {
          const storeId = decodeURIComponent(connectionStatus[1]!);
          const body = await readJson(request) as { status?: unknown };
          if (body?.status !== "connected" && body?.status !== "needs_login") {
            throw new StoreRequestError(
              "invalid_connection_status",
              "Provide a supported connection status.",
              422,
            );
          }
          sendJson(response, 200, await setStoreConnectionStatus(database, storeId, body.status));
          return true;
        }
        const storeProxy = /^\/v1\/stores\/([^/]+)\/proxy$/.exec(url.pathname);
        if (request.method === "PUT" && storeProxy) {
          const storeId = decodeURIComponent(storeProxy[1]!);
          const previous = await getStore(database, storeId);
          const saved = await setStoreProxyUrl(database, storeId, await readJson(request));
          if (previous.proxyUrl !== saved.proxyUrl) {
            const activeProvider = await getActiveBrowserProvider(database);
            if (activeProvider === "cloak" && previous.connectionStatus === "connected") {
              await setStoreConnectionStatus(database, storeId, "needs_login");
            }
            if (recoveries && await nudgeActiveStoreConnectionRecovery(database, storeId, dependencies.now())
              && dependencies.kickRecoveryOnStart !== false) {
              void recoveries.tick().catch(() => undefined);
            }
          }
          sendJson(response, 200, saved);
          return true;
        }
        const binding = /^\/v1\/stores\/([^/]+)\/browser-bindings\/ziniao$/.exec(url.pathname);
        if (request.method === "PUT" && binding) {
          const storeId = decodeURIComponent(binding[1]!);
          const body = await readJson(request) as { externalStoreId?: unknown };
          if (typeof body.externalStoreId !== "string" || !body.externalStoreId.trim()) {
            throw new StoreRequestError("invalid_request", "Choose a Ziniao store.", 400);
          }
          let external: { externalStoreId: string; name: string } | undefined;
          if (dependencies.mode === "cloud") {
            external = await findCachedZiniaoStore(database, body.externalStoreId.trim());
          } else {
            const adapter = dependencies.providerAdapters.ziniao?.["shein-us-marketplace"];
            if (!adapter?.listExternalStores) {
              throw new StoreRequestError("browser_provider_unavailable", "Ziniao is unavailable.", 409);
            }
            external = (await adapter.listExternalStores()).find(
              (item) => item.externalStoreId === body.externalStoreId,
            );
          }
          if (!external) {
            throw new StoreRequestError("browser_store_not_found", "The Ziniao store does not exist.", 404);
          }
          const currentStore = await getStore(database, storeId);
          const previousBinding = await getStoreBrowserBinding(database, storeId, "ziniao");
          // 换绑之后旧窗口不再代表这家店铺，旧恢复必须停下来重新发起。
          await stopStoreConnectionRecovery(database, storeId, dependencies.now(), "browser_binding_replaced");
          if (previousBinding && previousBinding.externalStoreId !== external.externalStoreId
            && currentStore.connectionStatus === "connected") {
            await setStoreConnectionStatus(database, storeId, "needs_login");
          }
          sendJson(response, 200, await setStoreBrowserBinding(
            database, storeId, "ziniao", external.externalStoreId, external.name, dependencies.now(),
          ));
          return true;
        }
        const publishing = /^\/v1\/stores\/([^/]+)\/publishing-page$/.exec(url.pathname);
        if (request.method === "POST" && publishing) {
          const store = await getStore(database, decodeURIComponent(publishing[1]!));
          const body = await readJson(request) as { title?: unknown };
          if (typeof body.title !== "string" || !body.title.trim()) throw new StoreRequestError("invalid_request", "A product title is required.", 400);
          const title = body.title.trim();
          const provider = await getActiveBrowserProvider(database);
          const adapter = providerAdapter(dependencies, provider, store.platform);
          const browserBinding = provider === "ziniao"
            ? await requireBinding(database, store.storeId, provider)
            : undefined;
          const result = await lanes.run(store.storeId, () => adapter.openPublishingPage({
            storeId: store.storeId,
            platformStoreId: store.platformStoreId,
            profileDirectory: storeProfileDirectory(dependencies.dataDir, store.platform, store.platformStoreId),
            visible: true,
            title,
            ...(store.proxyUrl ? { proxyUrl: store.proxyUrl } : {}),
            ...(browserBinding ? {
              externalStoreId: browserBinding.externalStoreId,
              externalStoreName: browserBinding.externalStoreName,
            } : {}),
          }));
          sendJson(response, result.verified ? 200 : 409, result);
          return true;
        }
        const rules = /^\/v1\/stores\/([^/]+)\/rules$/.exec(url.pathname);
        if (request.method === "POST" && rules) {
          const store = await getStore(database, decodeURIComponent(rules[1]!));
          const body = await readJson(request) as {
            categoryId?: unknown; scope?: unknown; categoryLabel?: unknown; apiOnly?: unknown;
          };
          if (typeof body.categoryId !== "string" || !body.categoryId) {
            throw new StoreRequestError("invalid_request", "Category ID is required.", 400);
          }
          if (body.scope !== undefined && body.scope !== "publication" && body.scope !== "catalog") {
            throw new StoreRequestError("invalid_request", "Scope must be publication or catalog.", 400);
          }
          if (body.categoryLabel !== undefined && typeof body.categoryLabel !== "string") {
            throw new StoreRequestError("invalid_request", "Category label must be a string.", 400);
          }
          if (dependencies.mode === "local") {
            const creds = await getStoreOpenApiCredentials(database, store.storeId);
            if (creds) return await forwardToCloudStoreService(dependencies, request, response, url, body);
          }
          const api = await storeApi(dependencies, database, store.storeId);
          if (api) {
            const { client, credentials } = api;
            sendJson(response, 200, await client.readRules(credentials, {
              categoryId: body.categoryId as string,
              ...(body.scope ? { scope: body.scope as "publication" | "catalog" } : {}),
              ...(body.categoryLabel ? { categoryLabel: body.categoryLabel as string } : {}),
            }));
            return true;
          }
          if (body.apiOnly === true) {
            throw new StoreRequestError("shein_openapi_authorization_required", "请先在店铺管理中完成 SHEIN API 授权。", 409);
          }
          if (dependencies.mode === "cloud") throw localExecutionRequired(url.pathname);
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          requireBrowserAction(adapter, "readRules");
          sendJson(response, 200, await lanes.run(store.storeId, () => adapter.readRules({
            ...input, categoryId: body.categoryId as string,
            ...(body.scope ? { scope: body.scope as "publication" | "catalog" } : {}),
            ...(body.categoryLabel ? { categoryLabel: body.categoryLabel as string } : {}),
          })));
          return true;
        }
        const categoryCatalog = /^\/v1\/stores\/([^/]+)\/category-catalog$/.exec(url.pathname);
        if (request.method === "POST" && categoryCatalog) {
          const store = await getStore(database, decodeURIComponent(categoryCatalog[1]!));
          if (dependencies.mode === "local") {
            const creds = await getStoreOpenApiCredentials(database, store.storeId);
            if (creds) return await forwardToCloudStoreService(dependencies, request, response, url);
          }
          const api = await storeApi(dependencies, database, store.storeId);
          if (api) {
            const { client, credentials } = api;
            sendJson(response, 200, await client.readCategories(credentials));
            return true;
          }
          if (dependencies.mode === "cloud") throw localExecutionRequired(url.pathname);
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          requireBrowserAction(adapter, "readCategories");
          sendJson(response, 200, await lanes.run(store.storeId, () => adapter.readCategories(input)));
          return true;
        }
        const categorySuggestions = /^\/v1\/stores\/([^/]+)\/category-suggestions$/.exec(url.pathname);
        if (request.method === "POST" && categorySuggestions) {
          const store = await getStore(database, decodeURIComponent(categorySuggestions[1]!));
          const api = await storeApi(dependencies, database, store.storeId);
          if (!api) {
            throw new StoreRequestError("openapi_not_authorized", "This store has no SHEIN OpenAPI credentials.", 409);
          }
          const body = await readJson(request) as {
            url?: unknown; imagePath?: unknown; imageBase64?: unknown; imageFileName?: unknown; productInfo?: unknown;
          };
          const items = await api.client.suggestCategories(api.credentials, {
            ...(typeof body.url === "string" ? { url: body.url } : {}),
            ...(typeof body.imagePath === "string" ? { imagePath: body.imagePath } : {}),
            ...(typeof body.imageBase64 === "string" ? { imageBase64: body.imageBase64 } : {}),
            ...(typeof body.imageFileName === "string" ? { imageFileName: body.imageFileName } : {}),
            ...(typeof body.productInfo === "string" ? { productInfo: body.productInfo } : {}),
          });
          sendJson(response, 200, { items });
          return true;
        }
        const onlineProducts = /^\/v1\/stores\/([^/]+)\/maintenance\/online-products$/.exec(url.pathname);
        if (request.method === "POST" && onlineProducts) {
          const store = await getStore(database, decodeURIComponent(onlineProducts[1]!));
          if (dependencies.mode === "local") {
            const creds = await getStoreOpenApiCredentials(database, store.storeId);
            if (creds) return await forwardToCloudStoreService(dependencies, request, response, url);
          }
          const api = await storeApi(dependencies, database, store.storeId);
          if (api) {
            const { client, credentials } = api;
            sendJson(response, 200, await client.listOnlineProducts(credentials));
            return true;
          }
          if (dependencies.mode === "cloud") throw localExecutionRequired(url.pathname);
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, true);
          requireBrowserAction(adapter, "listOnlineProducts");
          sendJson(response, 200, await lanes.run(
            store.storeId,
            () => adapter.listOnlineProducts(input),
          ));
          return true;
        }
        const openApiAuthUrl = /^\/v1\/stores\/([^/]+)\/openapi\/authorize-url$/.exec(url.pathname);
        if (request.method === "GET" && openApiAuthUrl) {
          const store = await getStore(database, decodeURIComponent(openApiAuthUrl[1]!));
          const sheinOpenApi = requireSheinOpenApiClient(dependencies);
          const redirectUrl = validHttpUrl(url.searchParams.get("redirectUrl"), "redirectUrl");
          const state = url.searchParams.get("state")?.trim() || `store:${store.storeId}`;
          sendJson(response, 200, {
            storeId: store.storeId,
            environment: sheinOpenApi.env,
            redirectUrl,
            state,
            authorizeUrl: sheinOpenApi.buildAuthorizeUrl({ redirectUrl, state }),
          });
          return true;
        }
        const openApiExchange = /^\/v1\/stores\/([^/]+)\/openapi\/exchange-token$/.exec(url.pathname);
        if (request.method === "POST" && openApiExchange) {
          const store = await getStore(database, decodeURIComponent(openApiExchange[1]!));
          const sheinOpenApi = requireSheinOpenApiClient(dependencies);
          const body = await readJson(request) as { tempToken?: unknown };
          const tempToken = nonEmptyString(body.tempToken, "tempToken");
          const exchanged = await sheinOpenApi.exchangeTempToken(tempToken);
          const saved = await saveStoreOpenApiCredentials(database, store.storeId, {
            openKeyId: exchanged.openKeyId,
            secretKey: exchanged.secretKey,
            environment: sheinOpenApi.env,
          }, dependencies.now());
          sendJson(response, 200, {
            ...saved,
            ...(exchanged.supplierId ? { supplierId: exchanged.supplierId } : {}),
          });
          return true;
        }
        const openApiCredentials = /^\/v1\/stores\/([^/]+)\/openapi\/credentials$/.exec(url.pathname);
        if (openApiCredentials && (request.method === "PUT" || request.method === "DELETE")) {
          const storeId = decodeURIComponent(openApiCredentials[1]!);
          if (request.method === "DELETE") {
            sendJson(response, 200, await deleteStoreOpenApiCredentials(database, storeId));
            return true;
          }
          const body = await readJson(request) as {
            openKeyId?: unknown; secretKey?: unknown; environment?: unknown;
          };
          const openKeyId = nonEmptyString(body.openKeyId, "openKeyId");
          const secretKey = nonEmptyString(body.secretKey, "secretKey");
          const environment = body.environment === undefined
            ? (dependencies.sheinOpenApi?.env ?? "prod")
            : body.environment === "prod" || body.environment === "test"
              ? body.environment
              : (() => { throw new StoreRequestError("invalid_request", "environment must be prod or test.", 400); })();
          sendJson(response, 200, await saveStoreOpenApiCredentials(database, storeId, {
            openKeyId,
            secretKey,
            environment,
          }, dependencies.now()));
          return true;
        }
        const openApiStoreInfo = /^\/v1\/stores\/([^/]+)\/openapi\/store-info$/.exec(url.pathname);
        if (request.method === "POST" && openApiStoreInfo) {
          const store = await getStore(database, decodeURIComponent(openApiStoreInfo[1]!));
          const sheinOpenApi = requireSheinOpenApiClient(dependencies);
          const credentials = await getStoreOpenApiCredentials(database, store.storeId);
          if (!credentials) {
            throw new StoreRequestError("openapi_not_authorized", "This store has no SHEIN OpenAPI credentials.", 409);
          }
          const info = await sheinOpenApi.queryStoreInfo(credentials);
          sendJson(response, 200, {
            storeId: store.storeId,
            environment: credentials.environment,
            openKeyId: credentials.openKeyId,
            info,
          });
          return true;
        }
        const commerce = /^\/v1\/stores\/([^/]+)\/commerce\/(orders|returns)$/.exec(url.pathname);
        if (request.method === "POST" && commerce) {
          const store = await getStore(database, decodeURIComponent(commerce[1]!));
          const body = await readJson(request) as { from?: unknown; to?: unknown; cursor?: unknown };
          const from = isoDateTime(body.from, "From");
          const to = isoDateTime(body.to, "To");
          if (Date.parse(from) > Date.parse(to)) {
            throw new StoreRequestError("invalid_request", "From must not be after to.", 400);
          }
          if (body.cursor !== undefined && typeof body.cursor !== "string") {
            throw new StoreRequestError("invalid_request", "Cursor must be a string.", 400);
          }
          if (dependencies.mode === "local") {
            const creds = await getStoreOpenApiCredentials(database, store.storeId);
            if (creds) return await forwardToCloudStoreService(dependencies, request, response, url, body);
          }
          const api = await storeApi(dependencies, database, store.storeId);
          if (api) {
            const { client, credentials } = api;
            const query = {
              from,
              to,
              ...(body.cursor ? { cursor: body.cursor } : {}),
            };
            sendJson(
              response,
              200,
              commerce[2] === "orders"
                ? await client.readOrders(credentials, query)
                : await client.readReturns(credentials, query),
            );
            return true;
          }
          if (dependencies.mode === "cloud") throw localExecutionRequired(url.pathname);
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          const query = { ...input, from, to, ...(body.cursor ? { cursor: body.cursor } : {}) };
          try {
            if (commerce[2] === "orders") {
              requireBrowserAction(adapter, "readOrders");
              sendJson(response, 200, await lanes.run(store.storeId, () => adapter.readOrders(query)));
            } else {
              requireBrowserAction(adapter, "readReturns");
              sendJson(response, 200, await lanes.run(store.storeId, () => adapter.readReturns(query)));
            }
          } catch (error) {
            if (error instanceof StoreRequestError && error.code === "store_connection_required") {
              await setStoreConnectionStatus(database, store.storeId, "needs_login");
            }
            throw error;
          }
          return true;
        }
        const marketKeywords = /^\/v1\/stores\/([^/]+)\/market-analysis\/keywords$/.exec(url.pathname);
        if (request.method === "POST" && marketKeywords) {
          const store = await getStore(database, decodeURIComponent(marketKeywords[1]!));
          const query = parseMarketAnalysisQuery(await readJson(request));
          if (dependencies.mode === "cloud") {
            const job = await enqueuePersistedJob(database, {
              kind: CLOUD_STORE_MARKET_ANALYSIS_JOB_KIND,
              payload: { storeId: store.storeId, analysisKind: "keywords", query },
              requiredCapabilities: ["ziniao"],
              now: dependencies.now(),
            });
            sendJson(response, 202, {
              queued: true,
              jobId: job.jobId,
              storeId: store.storeId,
              status: job.status,
              requiredCapabilities: job.requiredCapabilities,
            });
            return true;
          }
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          requireBrowserAction(adapter, "fetchSheinMarketKeywords");
          try {
            sendJson(response, 200, await lanes.run(store.storeId, () => adapter.fetchSheinMarketKeywords({
              ...input,
              ...query,
            })));
          } catch (error) {
            if (error instanceof StoreRequestError && error.code === "store_connection_required") {
              await setStoreConnectionStatus(database, store.storeId, "needs_login");
            }
            throw error;
          }
          return true;
        }
        const marketTrending = /^\/v1\/stores\/([^/]+)\/market-analysis\/trending-products$/.exec(url.pathname);
        if (request.method === "POST" && marketTrending) {
          const store = await getStore(database, decodeURIComponent(marketTrending[1]!));
          const query = parseMarketAnalysisQuery(await readJson(request));
          if (dependencies.mode === "cloud") {
            const job = await enqueuePersistedJob(database, {
              kind: CLOUD_STORE_MARKET_ANALYSIS_JOB_KIND,
              payload: { storeId: store.storeId, analysisKind: "trending_products", query },
              requiredCapabilities: ["ziniao"],
              now: dependencies.now(),
            });
            sendJson(response, 202, {
              queued: true,
              jobId: job.jobId,
              storeId: store.storeId,
              status: job.status,
              requiredCapabilities: job.requiredCapabilities,
            });
            return true;
          }
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          requireBrowserAction(adapter, "fetchSheinTrendingProducts");
          try {
            sendJson(response, 200, await lanes.run(store.storeId, () => adapter.fetchSheinTrendingProducts({
              ...input,
              ...query,
            })));
          } catch (error) {
            if (error instanceof StoreRequestError && error.code === "store_connection_required") {
              await setStoreConnectionStatus(database, store.storeId, "needs_login");
            }
            throw error;
          }
          return true;
        }
        const onlineProduct = /^\/v1\/stores\/([^/]+)\/maintenance\/online-products\/([^/]+)$/.exec(url.pathname);
        if (request.method === "POST" && onlineProduct) {
          const store = await getStore(database, decodeURIComponent(onlineProduct[1]!));
          const spu = nonEmptyRouteValue(onlineProduct[2], "SPU");
          const body = await readJson(request) as { itemCode?: unknown };
          const itemCode = nonEmptyString(body.itemCode, "Item code");
          if (dependencies.mode === "local") {
            const creds = await getStoreOpenApiCredentials(database, store.storeId);
            if (creds) return await forwardToCloudStoreService(dependencies, request, response, url, body);
          }
          const api = await storeApi(dependencies, database, store.storeId);
          if (api) {
            const { client, credentials } = api;
            sendJson(response, 200, await client.readOnlineProduct(credentials, { spu, itemCode }));
            return true;
          }
          if (dependencies.mode === "cloud") throw localExecutionRequired(url.pathname);
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, true);
          requireBrowserAction(adapter, "readOnlineProduct");
          sendJson(response, 200, await lanes.run(
            store.storeId,
            () => adapter.readOnlineProduct({ ...input, spu, itemCode }),
          ));
          return true;
        }
        const cn46Backfill = /^\/v1\/stores\/([^/]+)\/maintenance\/online-products\/([^/]+)\/cn46$/.exec(url.pathname);
        if (request.method === "POST" && cn46Backfill) {
          const store = await getStore(database, decodeURIComponent(cn46Backfill[1]!));
          const spu = nonEmptyRouteValue(cn46Backfill[2], "SPU");
          const rawBody = await readJson(request);
          const plan = parseCn46BackfillPlan(rawBody, spu);
          if (dependencies.mode === "local") {
            const creds = await getStoreOpenApiCredentials(database, store.storeId);
            if (creds) return await forwardToCloudStoreService(dependencies, request, response, url, rawBody);
          }
          const api = await storeApi(dependencies, database, store.storeId);
          if (api) {
            const { client, credentials } = api;
            sendJson(response, 200, await lanes.run(store.storeId, () => client.submitCn46Backfill(credentials, plan)));
            return true;
          }
          if (dependencies.mode === "cloud") throw localExecutionRequired(url.pathname);
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, true);
          requireBrowserAction(adapter, "submitCn46Backfill");
          sendJson(response, 200, await lanes.run(
            store.storeId,
            () => adapter.submitCn46Backfill({ ...input, plan }),
          ));
          return true;
        }
        const publicationStep = /^\/v1\/stores\/([^/]+)\/publication-steps\/([^/]+)$/.exec(url.pathname);
        if (request.method === "POST" && publicationStep) {
          const store = await getStore(database, decodeURIComponent(publicationStep[1]!));
          const step = decodeURIComponent(publicationStep[2]!);
          if (!isPublicationStep(step)) {
            throw new StoreRequestError("invalid_publication_step", "Choose a supported browser publication step.", 400);
          }
          const body = await readJson(request) as {
            attemptId?: unknown; categoryId?: unknown; content?: unknown; submissionMode?: unknown;
            revisionId?: unknown; productCode?: unknown; platformProductId?: unknown; submittedAt?: unknown; openApiTarget?: unknown;
            reviewBatch?: { id: string; spus: string[] }; mediaReceipts?: Record<string, string>; mediaBatchSize?: unknown;
            inlineMedia?: unknown; inlineImageHashes?: unknown;
          };
          if (typeof body.attemptId !== "string" || typeof body.categoryId !== "string" ||
            typeof body.revisionId !== "string" || typeof body.productCode !== "string" ||
            (body.submissionMode !== "manual" && body.submissionMode !== "automatic")) {
            throw new StoreRequestError(
              "invalid_request",
              "Publication attempt, revision, product, category and mode are required.",
              400,
            );
          }
          const inlineMedia = parseStringRecord(body.inlineMedia);
          const inlineImageHashes = parseStringRecord(body.inlineImageHashes);
          const envMediaBatch = Number(process.env.SHEIN_OPENAPI_MEDIA_BATCH_SIZE);
          const requestedMediaBatch = typeof body.mediaBatchSize === "number" && Number.isFinite(body.mediaBatchSize)
            ? body.mediaBatchSize
            : envMediaBatch;
          const mediaBatchSize = Number.isFinite(requestedMediaBatch) && requestedMediaBatch >= 1
            ? Math.min(8, Math.trunc(requestedMediaBatch))
            : 4;
          if (dependencies.mode === "local") {
            const creds = await getStoreOpenApiCredentials(database, store.storeId);
            if (creds) {
              let forwardedBody: Record<string, unknown> = body as Record<string, unknown>;
              if (step === "media_upload" && inlineMedia === undefined) {
                const tasks = collectPublicationMediaTasks(body.content).map((task) => ({
                  assetRef: task.assetRef,
                  receiptKey: receiptId(mediaUploadKey(task)),
                }));
                const inlinePayload = await buildInlineMediaPayload(tasks, body.mediaReceipts, mediaBatchSize);
                forwardedBody = {
                  ...forwardedBody,
                  inlineMedia: inlinePayload.inlineMedia,
                  inlineImageHashes: inlineImageHashes ?? inlinePayload.inlineImageHashes,
                };
              }
              return await forwardToCloudStoreService(dependencies, request, response, url, forwardedBody);
            }
          }
          const api = await storeApi(dependencies, database, store.storeId);
          if (body.openApiTarget !== undefined && (!api || body.openApiTarget !== `openapi:${api.credentials.openKeyId}`)) {
            throw new StoreRequestError("store_identity_mismatch", "本次发布的 SHEIN API 授权已变更，请重新核对店铺。", 409);
          }
          if (api) {
            const { client, credentials } = api;
            const openApiIdentity: BrowserExecutionIdentity = {
              storeId: store.storeId,
              attemptId: body.attemptId,
              step,
              externalStoreId: "openapi",
              platformStoreId: store.platformStoreId,
              targetId: `openapi:${credentials.openKeyId}`,
              revisionId: body.revisionId,
              productCode: body.productCode,
            };
            try {
              let effectiveReceipts = body.mediaReceipts && body.openApiTarget ? { ...body.mediaReceipts } : undefined;
              let imageHashByKey: Record<string, string> | undefined;
              let taskEntries: Array<{ key: string; receiptKey: string; imageHash: string; imageType: number }> = [];
              if (step === "media_upload") {
                const tasks = collectPublicationMediaTasks(body.content);
                const computed = await Promise.all(tasks.map(async (task) => {
                  const imageHash = await computeTaskImageHash(task.assetRef, inlineMedia, inlineImageHashes);
                  if (!imageHash) return null;
                  const key = mediaUploadKey(task);
                  return { key, receiptKey: receiptId(key), imageHash, imageType: task.imageType };
                }));
                taskEntries = computed.filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
                if (taskEntries.length) {
                  imageHashByKey = Object.fromEntries(
                    taskEntries.map((entry) => [entry.key, `${imageCacheBucketForType(entry.imageType)}:${entry.imageHash}`]),
                  );
                  const cachedUrls = await lookupStoreImageUrls(database, store.storeId, taskEntries);
                  if (cachedUrls.size > 0) {
                    const merged = { ...(effectiveReceipts ?? {}) };
                    for (const entry of taskEntries) {
                      if (merged[entry.receiptKey]) continue;
                      const url = cachedUrls.get(`${imageCacheBucketForType(entry.imageType)}:${entry.imageHash}`);
                      if (url) merged[entry.receiptKey] = url;
                    }
                    effectiveReceipts = merged;
                  }
                }
              }
              const hadCacheProgress = step === "media_upload"
                && Object.keys(effectiveReceipts ?? {}).length > Object.keys(body.mediaReceipts ?? {}).length;
              const openApiResult = await client.runPublicationStep(credentials, {
                ...(body.openApiTarget && typeof body.reviewBatch?.id === "string" && Array.isArray(body.reviewBatch.spus)
                  && body.reviewBatch.spus.every(spu => typeof spu === "string") ? { reviewBatch: body.reviewBatch } : {}),
                ...(effectiveReceipts ? { mediaReceipts: effectiveReceipts } : {}),
                ...(step === "media_upload" ? { mediaBatchSize } : {}),
                ...(imageHashByKey ? { imageHashByKey } : {}),
                ...(step === "media_upload" && inlineMedia !== undefined ? { inlineMedia } : {}),
                ...(hadCacheProgress ? { hadCacheProgress: true } : {}),
                storeId: store.storeId,
                platformStoreId: store.platformStoreId,
                attemptId: body.attemptId,
                step,
                categoryId: body.categoryId,
                content: body.content,
                submissionMode: body.submissionMode,
                revisionId: body.revisionId,
                productCode: body.productCode,
                ...(typeof body.platformProductId === "string" ? { platformProductId: body.platformProductId } : {}),
                ...(typeof body.submittedAt === "string" ? { submittedAt: body.submittedAt } : {}),
              });
              if (step === "media_upload" && openApiResult.mediaUpload?.receipts && taskEntries.length) {
                const receipts = openApiResult.mediaUpload.receipts;
                const toPersist = taskEntries
                  .filter((entry) => typeof receipts[entry.receiptKey] === "string" && receipts[entry.receiptKey]!.length > 0)
                  .map((entry) => ({
                    imageHash: entry.imageHash,
                    imageType: entry.imageType,
                    imageUrl: receipts[entry.receiptKey]!,
                  }));
                await saveStoreImageUrls(database, store.storeId, toPersist, dependencies.now());
              }
              if (step === "automatic_submission" && (openApiResult.state === "platform_processing" || openApiResult.state === "published")) {
                await consumeStorePublishQuota(database, store.storeId, dependencies.now());
              }
              sendJson(response, 200, openApiResult);
              return true;
            } catch (error) {
              if (step === "automatic_submission" && isSheinQuotaExceededError(error)) {
                await resolveStorePublishQuota(
                  database,
                  store.storeId,
                  () => api.client.queryPublishQuota(api.credentials),
                  dependencies.now(),
                  { forceRefresh: true },
                ).catch(() => undefined);
              }
              if (!(error instanceof StoreRequestError)) throw error;
              sendProblem(response, problem(
                error.code,
                error.message,
                error.status,
                error.status === 409 && error.code !== "store_identity_mismatch",
                { identity: openApiIdentity, ...error.details },
              ));
              return true;
            }
          }
          if (dependencies.mode === "cloud") throw localExecutionRequired(url.pathname);
          const { adapter, input } = await resolveBrowserAction(
            dependencies, database, store, step === "manual_review",
          );
          const identity: BrowserExecutionIdentity = {
            storeId: store.storeId,
            attemptId: body.attemptId as string,
            step,
            externalStoreId: input.externalStoreId ?? store.storeId,
            platformStoreId: store.platformStoreId,
            revisionId: body.revisionId as string,
            productCode: body.productCode as string,
          };
          let result: BrowserActionResult;
          try {
            result = await runStorePublicationStep(
              lanes, adapter, input, step, body as {
                attemptId: string; categoryId: string; content: unknown;
                submissionMode: "manual" | "automatic"; revisionId: string; productCode: string;
              }, identity,
            );
          } catch (error) {
            if (!(error instanceof StoreRequestError)) throw error;
            if (error.code === "store_connection_required") {
              await setStoreConnectionStatus(database, store.storeId, "needs_login");
            }
            const expectedTargetId = (error.details.expectedIdentity as { targetId?: unknown } | undefined)?.targetId;
            const observedTargetId = (error.details.observedIdentity as { targetId?: unknown } | undefined)?.targetId;
            const knownTargetId = typeof expectedTargetId === "string" && expectedTargetId
              ? expectedTargetId
              : typeof observedTargetId === "string" && observedTargetId ? observedTargetId : undefined;
            sendProblem(response, problem(
              error.code,
              error.message,
              error.status,
              error.status === 409 && error.code !== "store_identity_mismatch",
              { identity: { ...identity, ...(knownTargetId ? { targetId: knownTargetId } : {}) }, ...error.details },
            ));
            return true;
          }
          if (result.state === "connection_required") {
            await setStoreConnectionStatus(database, store.storeId, "needs_login");
          }
          sendJson(response, 200, result);
          return true;
        }
        const form = /^\/v1\/stores\/([^/]+)\/publication-form$/.exec(url.pathname);
        if (request.method === "POST" && form) {
          const store = await getStore(database, decodeURIComponent(form[1]!));
          const body = await readJson(request) as {
            attemptId?: unknown; categoryId?: unknown; content?: unknown; submissionMode?: unknown;
            revisionId?: unknown; productCode?: unknown;
          };
          if (typeof body.attemptId !== "string" || typeof body.categoryId !== "string" ||
            (body.submissionMode !== "manual" && body.submissionMode !== "automatic")) {
            throw new StoreRequestError("invalid_request", "Publication attempt, category and mode are required.", 400);
          }
          if (dependencies.mode === "local") {
            const creds = await getStoreOpenApiCredentials(database, store.storeId);
            if (creds) return await forwardToCloudStoreService(dependencies, request, response, url, body);
          }
          const api = await storeApi(dependencies, database, store.storeId);
          if (api) {
            const { client, credentials } = api;
            sendJson(response, 200, await client.stagePublicationForm(credentials, {
              storeId: store.storeId,
              platformStoreId: store.platformStoreId,
              attemptId: body.attemptId,
              categoryId: body.categoryId,
              content: body.content,
              ...(typeof body.revisionId === "string" ? { revisionId: body.revisionId } : {}),
              ...(typeof body.productCode === "string" ? { productCode: body.productCode } : {}),
            }));
            return true;
          }
          if (dependencies.mode === "cloud") throw localExecutionRequired(url.pathname);
          const { adapter, input } = await resolveBrowserAction(
            dependencies, database, store, body.submissionMode === "manual",
          );
          requireBrowserAction(adapter, "fillAndVerify");
          sendJson(response, 200, await lanes.run(store.storeId, () => adapter.fillAndVerify({
            ...input,
            attemptId: body.attemptId as string,
            categoryId: body.categoryId as string,
            content: body.content,
            submissionMode: body.submissionMode as "manual" | "automatic",
            ...(typeof body.revisionId === "string" ? { revisionId: body.revisionId } : {}),
            ...(typeof body.productCode === "string" ? { productCode: body.productCode } : {}),
          })));
          return true;
        }
        const submission = /^\/v1\/stores\/([^/]+)\/publication-submit$/.exec(url.pathname);
        if (request.method === "POST" && submission) {
          const store = await getStore(database, decodeURIComponent(submission[1]!));
          const body = await readJson(request) as { attemptId?: unknown };
          if (typeof body.attemptId !== "string") {
            throw new StoreRequestError("invalid_request", "Publication attempt ID is required.", 400);
          }
          if (dependencies.mode === "local") {
            const creds = await getStoreOpenApiCredentials(database, store.storeId);
            if (creds) return await forwardToCloudStoreService(dependencies, request, response, url, body);
          }
          const api = await storeApi(dependencies, database, store.storeId);
          if (api) {
            const { client, credentials } = api;
            try {
              const result = await client.submitStagedPublication(credentials, {
                attemptId: body.attemptId,
              });
              if (result.state === "platform_processing" || result.state === "published") {
                await consumeStorePublishQuota(database, store.storeId, dependencies.now());
              }
              sendJson(response, 200, result);
              return true;
            } catch (error) {
              if (isSheinQuotaExceededError(error)) {
                await resolveStorePublishQuota(
                  database,
                  store.storeId,
                  () => api.client.queryPublishQuota(api.credentials),
                  dependencies.now(),
                  { forceRefresh: true },
                ).catch(() => undefined);
              }
              throw error;
            }
          }
          if (dependencies.mode === "cloud") throw localExecutionRequired(url.pathname);
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          requireBrowserAction(adapter, "submit");
          sendJson(response, 200, await lanes.run(store.storeId, () => adapter.submit({
            ...input, attemptId: body.attemptId as string,
          })));
          return true;
        }
        const firstListing = /^\/v1\/stores\/([^/]+)\/first-listing(?:\/(warehouse))?$/.exec(url.pathname);
        if (request.method === "POST" && firstListing) {
          const store = await getStore(database, decodeURIComponent(firstListing[1]!));
          if (store.platform !== "shein-us-marketplace") {
            throw new StoreRequestError("first_listing_store_invalid", "The store is not a SHEIN US store.", 409);
          }
          if (firstListing[2]) {
            if (dependencies.mode === "local") {
              const creds = await getStoreOpenApiCredentials(database, store.storeId);
              if (creds) return await forwardToCloudStoreService(dependencies, request, response, url);
            }
            const api = await storeApi(dependencies, database, store.storeId);
            if (api) {
              const { client, credentials } = api;
              const warehouses = await client.listWarehouses(credentials);
              sendJson(response, 200, {
                exists: warehouses.some((warehouse) => warehouse.warehouseName === "零界限-美东JFK"),
              });
              return true;
            }
            if (dependencies.mode === "cloud") throw localExecutionRequired(url.pathname);
            const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
            requireBrowserAction(adapter, "verifyFirstListingWarehouse");
            sendJson(response, 200, { exists: await lanes.run(store.storeId, () => adapter.verifyFirstListingWarehouse(input)) });
            return true;
          }
          const rawBody = await readJson(request);
          const { target, action, quoteCents } = parseFirstListing(rawBody);
          if (dependencies.mode === "local") {
            const creds = await getStoreOpenApiCredentials(database, store.storeId);
            if (creds) return await forwardToCloudStoreService(dependencies, request, response, url, rawBody);
          }
          const api = await storeApi(dependencies, database, store.storeId);
          if (target.openApiTarget !== undefined && (!api || target.openApiTarget !== `openapi:${api.credentials.openKeyId}`)) {
            throw new StoreRequestError("store_identity_mismatch", "首次上架的店铺授权已变更，请核对后再继续。", 409);
          }
          if (api) {
            const { client, credentials } = api;
            const result = await lanes.run(store.storeId, async () => {
              if (action) return { state: await client.applyFirstListing(credentials, target, action, quoteCents) };
              return client.observeFirstListing(credentials, target);
            });
            sendJson(response, 200, result);
            return true;
          }
          if (dependencies.mode === "cloud") throw localExecutionRequired(url.pathname);
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          if (action) {
            requireBrowserAction(adapter, "applyFirstListing");
            sendJson(response, 200, { state: await lanes.run(store.storeId, () => adapter.applyFirstListing(input, target, action, quoteCents)) });
          } else {
            requireBrowserAction(adapter, "observeFirstListing");
            sendJson(response, 200, await lanes.run(store.storeId, () => adapter.observeFirstListing(input, target)));
          }
          return true;
        }
        const status = /^\/v1\/stores\/([^/]+)\/publication-status$/.exec(url.pathname);
        if (request.method === "POST" && status) {
          const store = await getStore(database, decodeURIComponent(status[1]!));
          const body = await readJson(request) as {
            platformProductId?: unknown; storeSkus?: unknown; title?: unknown; submittedAt?: unknown;
          };
          if (!Array.isArray(body.storeSkus) || typeof body.title !== "string") {
            throw new StoreRequestError("invalid_request", "Store SKUs and title are required.", 400);
          }
          const storeSkus = body.storeSkus.filter((sku): sku is string => typeof sku === "string");
          const title = body.title;
          if (dependencies.mode === "local") {
            const creds = await getStoreOpenApiCredentials(database, store.storeId);
            if (creds) return await forwardToCloudStoreService(dependencies, request, response, url, body);
          }
          const api = await storeApi(dependencies, database, store.storeId);
          if (api) {
            const { client, credentials } = api;
            sendJson(response, 200, await client.syncPublicationStatus(credentials, {
              ...(typeof body.platformProductId === "string" ? { platformProductId: body.platformProductId } : {}),
              storeSkus,
              title,
              ...(typeof body.submittedAt === "string" ? { submittedAt: body.submittedAt } : {}),
            }));
            return true;
          }
          if (dependencies.mode === "cloud") throw localExecutionRequired(url.pathname);
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          requireBrowserAction(adapter, "syncStatus");
          sendJson(response, 200, await lanes.run(store.storeId, () => adapter.syncStatus({
            ...input,
            ...(typeof body.platformProductId === "string" ? { platformProductId: body.platformProductId } : {}),
            storeSkus,
            title,
            ...(typeof body.submittedAt === "string" ? { submittedAt: body.submittedAt } : {}),
          })));
          return true;
        }
        const authorization = /^\/v1\/stores\/([^/]+)\/browser-authorizations\/([^/]+)\/confirm$/.exec(url.pathname);
        if (request.method === "POST" && authorization) {
          const store = await getStore(database, decodeURIComponent(authorization[1]!));
          const challengeId = decodeURIComponent(authorization[2]!);
          if (dependencies.mode === "cloud") {
            const job = await enqueuePersistedJob(database, {
              kind: CLOUD_STORE_CONFIRM_AUTH_JOB_KIND,
              payload: { storeId: store.storeId, challengeId },
              requiredCapabilities: ["ziniao"],
              now: dependencies.now(),
            });
            sendJson(response, 202, {
              queued: true,
              jobId: job.jobId,
              storeId: store.storeId,
              challengeId,
              status: job.status,
              requiredCapabilities: job.requiredCapabilities,
            });
            return true;
          }
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          requireBrowserAction(adapter, "confirmAuthorization");
          sendJson(response, 200, await lanes.run(store.storeId, () => adapter.confirmAuthorization({
            ...input, challengeId,
          })));
          return true;
        }
        const deletion = /^\/v1\/stores\/([^/]+)$/.exec(url.pathname);
        if (request.method === "DELETE" && deletion) {
          const storeId = decodeURIComponent(deletion[1]!);
          await stopStoreConnectionRecovery(database, storeId, dependencies.now(), "store_deleted");
          await deleteStore(database, dependencies.dataDir, storeId);
          sendJson(response, 200, { deleted: true, storeId });
          return true;
        }
        return false;
      } catch (error) {
        if (!(error instanceof StoreRequestError)) throw error;
        sendProblem(response, problem(
          error.code,
          error.message,
          error.status,
          error.status === 409 && error.code !== "store_identity_mismatch",
          error.details,
        ));
        return true;
      }
    },
  };
}

function providerAdapter(
  dependencies: Dependencies,
  provider: BrowserProvider,
  platform: keyof StoreAdapters,
): StoreAdapter {
  const adapter = dependencies.providerAdapters[provider]?.[platform];
  if (!adapter) {
    throw new StoreRequestError("browser_provider_unavailable", "The active browser provider is unavailable.", 409);
  }
  return adapter;
}

async function requireBinding(database: Parameters<typeof getStoreBrowserBinding>[0], storeId: string, provider: "ziniao") {
  const binding = await getStoreBrowserBinding(database, storeId, provider);
  if (!binding) throw new StoreRequestError("browser_binding_required", "Bind this store to Ziniao first.", 409);
  return binding;
}

async function resolveBrowserAction(
  dependencies: Dependencies,
  database: Parameters<typeof getStore>[0],
  store: Awaited<ReturnType<typeof getStore>>,
  visible: boolean,
) {
  const provider = await getActiveBrowserProvider(database);
  const adapter = providerAdapter(dependencies, provider, store.platform);
  const binding = provider === "ziniao" ? await requireBinding(database, store.storeId, provider) : undefined;
  return {
    adapter,
    input: {
      storeId: store.storeId,
      platformStoreId: store.platformStoreId,
      profileDirectory: storeProfileDirectory(dependencies.dataDir, store.platform, store.platformStoreId),
      visible,
      ...(store.proxyUrl ? { proxyUrl: store.proxyUrl } : {}),
      ...(binding ? {
        externalStoreId: binding.externalStoreId,
        externalStoreName: binding.externalStoreName,
      } : {}),
    },
  };
}

function parseFirstListing(value: unknown) {
  const { target, action, quoteCents } = (value ?? {}) as {
    target?: FirstListingTarget; action?: FirstListingAction; quoteCents?: number;
  };
  if (!target || typeof target.productCode !== "string" || !target.productCode || !Number.isFinite(Date.parse(target.submittedAt))
    || target.warehouse !== "零界限-美东JFK" || !Array.isArray(target.skus) || !target.skus.length
    || target.skus.some((sku) => typeof sku?.storeSku !== "string" || !sku.storeSku || !Number.isSafeInteger(sku.priceCents)
      || sku.priceCents <= 0 || ![0, 1, 100].includes(sku.inventory))
    || new Set(target.skus.map((sku) => sku.storeSku)).size !== target.skus.length
    || !Array.isArray(target.pads)
    || target.pads.some((pad) => typeof pad?.platformImageId !== "string" || !pad.platformImageId.startsWith("/")
      || typeof pad.color !== "string" || !pad.color || typeof pad.resourceId !== "string" || !pad.resourceId)
    || !Array.isArray(target.galleries) || target.galleries.some((gallery) => typeof gallery?.color !== "string" || !gallery.color
      || !Array.isArray(gallery.platformImageIds) || !gallery.platformImageIds.length
      || gallery.platformImageIds.some((id) => typeof id !== "string" || !id.startsWith("/")))
    || (target.pads.length > 0 && !validPadGroups(target.pads, target.galleries))
    || (target.spu !== undefined && (typeof target.spu !== "string" || !/^[A-Za-z0-9_-]+$/.test(target.spu)))
    || (action !== undefined && (!target.spu || !["accept_quote", "reject_quote", "recolor", "price", "hold_listing", "stock", "list"].includes(action)))
    || ((action === "accept_quote" || action === "reject_quote") && (!Number.isSafeInteger(quoteCents) || quoteCents! < 0))) {
    throw new StoreRequestError("invalid_request", "Provide a valid SHEIN first listing target and action.", 400);
  }
  return { target, action, quoteCents };
}

function parseStringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string" && item.length > 0) {
      result[key] = item;
    }
  }
  return result;
}

async function readJson(request: AsyncIterable<Buffer | string>): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const body = Buffer.concat(chunks).toString("utf8").trim();
  try { return body ? JSON.parse(body) : {}; }
  catch { throw new StoreRequestError("invalid_request", "Provide valid JSON.", 400); }
}

function problem(
  code: string,
  detail: string,
  status: number,
  retryable: boolean,
  details: Record<string, unknown> = {},
) {
  return {
    type: `urn:commerce-assistant:problem:${code}`,
    title: "Store request failed",
    status,
    code,
    detail,
    retryable,
    ...details,
  };
}

function isoDateTime(value: unknown, label: string): string {
  if (typeof value !== "string" || !value || !Number.isFinite(Date.parse(value))) {
    throw new StoreRequestError("invalid_request", `${label} must be an ISO date-time.`, 400);
  }
  return new Date(value).toISOString();
}

function nonEmptyRouteValue(value: string | undefined, label: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value ?? "");
  } catch {
    throw new StoreRequestError("invalid_request", `${label} is invalid.`, 400);
  }
  return nonEmptyString(decoded, label);
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new StoreRequestError("invalid_request", `${label} is required.`, 400);
  }
  return value.trim();
}

function parseCn46BackfillPlan(value: unknown, routeSpu: string): Cn46BackfillPlan {
  const plan = value as Partial<Cn46BackfillPlan> | null;
  if (!plan || typeof plan !== "object" || nonEmptyString(plan.spu, "SPU") !== routeSpu ||
    plan.sourceSize !== "CN32" || plan.targetSize !== "CN46" || !Array.isArray(plan.colors) ||
    plan.colors.length === 0) {
    throw new StoreRequestError(
      "invalid_request",
      "Provide a matching SPU and a non-empty CN32 to CN46 maintenance plan.",
      400,
    );
  }
  const itemCode = nonEmptyString(plan.itemCode, "Item code");
  const colors = plan.colors.map((candidate) => {
    const color = candidate as Cn46BackfillPlan["colors"][number];
    if (!color || typeof color !== "object" || typeof color.price !== "string" || !color.price.trim() ||
      color.package?.unit !== "cm" || !positiveNumber(color.package.weightGrams) ||
      !positiveNumber(color.package.dimensionsCm?.length) ||
      !positiveNumber(color.package.dimensionsCm?.width) ||
      !positiveNumber(color.package.dimensionsCm?.height) ||
      color.warehouse?.inventory !== 1) {
      throw new StoreRequestError(
        "invalid_request",
        "Every CN46 color needs a price, positive package measurements, and inventory 1.",
        400,
      );
    }
    return {
      color: nonEmptyString(color.color, "Color"),
      skc: nonEmptyString(color.skc, "SKC"),
      price: color.price.trim(),
      package: {
        weightGrams: color.package.weightGrams,
        dimensionsCm: {
          length: color.package.dimensionsCm.length,
          width: color.package.dimensionsCm.width,
          height: color.package.dimensionsCm.height,
        },
        unit: "cm" as const,
      },
      warehouse: {
        name: nonEmptyString(color.warehouse.name, "Warehouse"),
        inventory: 1 as const,
      },
    };
  });
  return { spu: routeSpu, itemCode, sourceSize: "CN32", targetSize: "CN46", colors };
}

function positiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

async function storeApi(dependencies: Dependencies, database: AsyncServiceDatabase, storeId: string) {
  if (dependencies.mode === "local") return;
  const credentials = await getStoreOpenApiCredentials(database, storeId);
  if (!credentials) return;
  const client = requireSheinOpenApiClient(dependencies);
  if (client.env !== credentials.environment) {
    throw new StoreRequestError("store_identity_mismatch", "SHEIN API 授权环境不一致。", 409);
  }
  return { client, credentials };
}

function requireSheinOpenApiClient(dependencies: Dependencies): SheinOpenApiClient {
  if (!dependencies.sheinOpenApi) {
    throw new StoreRequestError(
      "shein_openapi_not_configured",
      "SHEIN OpenAPI is not configured. Set SHEIN_OPENAPI_APP_ID and SHEIN_OPENAPI_APP_SECRET.",
      409,
    );
  }
  return dependencies.sheinOpenApi;
}

function validHttpUrl(value: unknown, label: string): string {
  const text = nonEmptyString(value, label);
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new StoreRequestError("invalid_request", `${label} must be a valid http(s) URL.`, 400);
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
    throw new StoreRequestError("invalid_request", `${label} must use http or https.`, 400);
  }
  return text;
}

function parseMarketAnalysisQuery(rawBody: unknown): {
  category: "women_shoes" | "women_apparel" | "women_bags";
  site: "US";
  limit: number;
} {
  const body = (rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
    ? rawBody
    : {}) as { category?: unknown; site?: unknown; limit?: unknown };
  const category = body.category === undefined ? "women_shoes" : body.category;
  if (category !== "women_shoes" && category !== "women_apparel" && category !== "women_bags") {
    throw new StoreRequestError("invalid_request", "Category must be women_shoes, women_apparel, or women_bags.", 400);
  }
  const site = body.site === undefined ? "US" : body.site;
  if (site !== "US") {
    throw new StoreRequestError("invalid_request", "Only US site is supported for market analysis.", 400);
  }
  const rawLimit = body.limit === undefined ? 200 : Number(body.limit);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) {
    throw new StoreRequestError("invalid_request", "Limit must be an integer between 1 and 200.", 400);
  }
  return { category, site, limit: rawLimit };
}
