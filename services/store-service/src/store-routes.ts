import { isPublicationStep, type BrowserExecutionIdentity } from "@commerce/publishing-contracts";
import { sendJson, sendProblem, type LocalServiceExtension } from "@commerce/service-runtime";
import type {
  BrowserActionResult,
  BrowserProvider,
  Cn46BackfillPlan,
  StoreAdapter,
  StoreAdapters,
} from "./store-browser.js";
import { createStoreLaneQueue } from "./store-lanes.js";
import {
  createStore, deleteStore, getActiveBrowserProvider, getBrowserSettings,
  getStore, getStoreBrowserBinding, listStores, migrateStores,
  setActiveBrowserProvider, setStoreBrowserBinding, setStoreConnectionStatus, setStoreProxyUrl,
  storeProfileDirectory, StoreRequestError,
} from "./stores.js";
import {
  cancelStoreConnectionRecovery,
  createStoreConnectionRecoveryRunner,
  getStoreConnectionRecovery,
  listActiveStoreConnectionRecoveries,
  migrateStoreRecoveries,
  startStoreConnectionRecovery,
  stopStoreConnectionRecovery,
  type StoreConnectionRecoveryOptions,
} from "./store-recovery.js";
import type { DatabaseSync } from "node:sqlite";

interface Dependencies {
  dataDir: string;
  adapters: StoreAdapters;
  providerAdapters: Partial<Record<BrowserProvider, StoreAdapters>>;
  now: () => Date;
  recovery?: StoreConnectionRecoveryOptions;
  /** 发起恢复后是否立刻跑一次检查；测试关掉它以便手动驱动调度。 */
  kickRecoveryOnStart?: boolean;
}

export interface StoreServiceExtension extends LocalServiceExtension {
  /** 后台连接恢复调度；服务进程按固定间隔调用它，测试可以直接驱动。 */
  tickRecoveries: () => Promise<boolean>;
}

export function createStoreServiceExtension(dependencies: Dependencies): StoreServiceExtension {
  const lanes = createStoreLaneQueue();
  // 数据库由 createLocalService 内部创建后回传，迁移阶段把它固定下来供后台调度使用。
  let recoveryDatabase: DatabaseSync | undefined;
  const availableProviders = (): BrowserProvider[] => [
    ...(dependencies.providerAdapters.cloak ? ["cloak" as const] : []),
    ...(dependencies.providerAdapters.ziniao ? ["ziniao" as const] : []),
  ];
  const recoveries = createStoreConnectionRecoveryRunner({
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
    tickRecoveries: recoveries.tick,
    migrateDatabase: (database) => {
      migrateStores(database);
      migrateStoreRecoveries(database);
      recoveryDatabase = database;
    },
    extendOpenApi: (document) => {
      const paths = document.paths as Record<string, unknown>;
      paths["/v1/stores"] = { get: { operationId: "listStores", responses: { "200": { description: "Stores" } } }, post: { operationId: "createStore", responses: { "201": { description: "Created" } } } };
      paths["/v1/stores/{storeId}/connect"] = { post: { operationId: "connectStore", responses: { "200": { description: "Connected" } } } };
      paths["/v1/stores/{storeId}/connection-recoveries"] = { post: { operationId: "startStoreConnectionRecovery", responses: { "202": { description: "Connection recovery started or reused" } } } };
      paths["/v1/stores/{storeId}/connection-recovery"] = {
        get: { operationId: "getStoreConnectionRecovery", responses: { "200": { description: "Current connection recovery" } } },
        delete: { operationId: "cancelStoreConnectionRecovery", responses: { "200": { description: "Connection recovery cancelled" } } },
      };
      paths["/v1/stores/{storeId}/connection-status"] = { put: { operationId: "recordStoreConnectionStatus", responses: { "200": { description: "Connection status recorded" } } } };
      paths["/v1/stores/{storeId}/proxy"] = { put: { operationId: "setStoreProxy", responses: { "200": { description: "Store proxy saved" } } } };
      paths["/v1/browser-settings"] = {
        get: { operationId: "getBrowserSettings", responses: { "200": { description: "Browser settings" } } },
        put: { operationId: "setBrowserSettings", responses: { "200": { description: "Browser settings updated" } } },
      };
      paths["/v1/browser-providers/ziniao/stores"] = { get: { operationId: "listZiniaoStores", responses: { "200": { description: "Bindable Ziniao stores" } } } };
      paths["/v1/stores/{storeId}/browser-bindings/ziniao"] = { put: { operationId: "bindZiniaoStore", responses: { "200": { description: "Ziniao binding saved" } } } };
      paths["/v1/stores/{storeId}/rules"] = { post: { operationId: "readStoreRules", responses: { "200": { description: "Platform rules" } } } };
      paths["/v1/stores/{storeId}/category-catalog"] = { post: { operationId: "readStoreCategoryCatalog", responses: { "200": { description: "Platform category catalog" } } } };
      paths["/v1/stores/{storeId}/maintenance/online-products"] = { post: { operationId: "listOnlineProducts", responses: { "200": { description: "Online products" } } } };
      paths["/v1/stores/{storeId}/maintenance/online-products/{spu}"] = { post: { operationId: "readOnlineProduct", responses: { "200": { description: "Online product state" } } } };
      paths["/v1/stores/{storeId}/maintenance/online-products/{spu}/cn46"] = { post: { operationId: "submitCn46Backfill", responses: { "200": { description: "CN46 maintenance result" } } } };
      paths["/v1/stores/{storeId}/publication-form"] = { post: { operationId: "fillStorePublicationForm", responses: { "200": { description: "Form result" } } } };
      paths["/v1/stores/{storeId}/publication-steps/{step}"] = { post: { operationId: "runStorePublicationStep", responses: { "200": { description: "Publication step result" } } } };
      paths["/v1/stores/{storeId}/publication-submit"] = { post: { operationId: "submitStorePublication", responses: { "200": { description: "Submission result" } } } };
      paths["/v1/stores/{storeId}/publication-status"] = { post: { operationId: "syncStorePublicationStatus", responses: { "200": { description: "Publication status" } } } };
      paths["/v1/stores/{storeId}/browser-authorizations/{challengeId}/confirm"] = { post: { operationId: "confirmStoreBrowserAuthorization", responses: { "200": { description: "Browser authorization result" } } } };
    },
    handleRequest: async (request, response, database) => {
      const url = new URL(request.url ?? "/", "http://store-service.local");
      try {
        if (request.method === "GET" && url.pathname === "/v1/stores") {
          const recoveries = new Map(
            listActiveStoreConnectionRecoveries(database).map((recovery) => [recovery.storeId, recovery]),
          );
          const stores = (await listStores(database)) as Array<Record<string, unknown> & { storeId: string }>;
          sendJson(response, 200, {
            items: stores.map((store) => ({
              ...store,
              connectionRecovery: recoveries.get(store.storeId) ?? null,
            })),
          });
          return true;
        }
        if (request.method === "GET" && url.pathname === "/v1/browser-settings") {
          sendJson(response, 200, await getBrowserSettings(database, availableProviders()));
          return true;
        }
        if (request.method === "PUT" && url.pathname === "/v1/browser-settings") {
          const body = await readJson(request) as { activeProvider?: unknown };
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
              await dependencies.providerAdapters[previousProvider]?.["shein-us-marketplace"]?.closeAll?.();
            }
            sendJson(response, 200, settings);
          } finally {
            lanes.endProviderSwitch();
          }
          return true;
        }
        if (request.method === "GET" && url.pathname === "/v1/browser-providers/ziniao/stores") {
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
          const adapter = providerAdapter(dependencies, provider, store.platform);
          const binding = provider === "ziniao"
            ? await requireBinding(database, store.storeId, provider)
            : undefined;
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
            startStoreConnectionRecovery(database, store.storeId, dependencies.now());
            // 打开的是别的店铺属于身份问题，不是登录问题：不能提示用户重新登录后重试。
            sendProblem(response, problem(
              "store_identity_mismatch",
              "The logged-in SHEIN store does not match this store.",
              409,
              false,
            ));
          } else if (status !== "connected") {
            // 同步等待用完了登录预算并不代表恢复结束：由店铺服务继续按周期检查。
            startStoreConnectionRecovery(database, store.storeId, dependencies.now());
            sendProblem(response, problem("store_connection_needs_login", "Complete login in the visible browser.", 409, true));
          } else sendJson(response, 200, { storeId: store.storeId, status });
          return true;
        }
        const recoveryStart = /^\/v1\/stores\/([^/]+)\/connection-recoveries$/.exec(url.pathname);
        if (request.method === "POST" && recoveryStart) {
          const storeId = decodeURIComponent(recoveryStart[1]!);
          // 恢复流程由店铺服务拥有：这里只创建或复用记录并立即返回，
          // 人工登录要花多久都不影响响应，也不依赖这个请求是否还开着。
          const { recovery, reused } = startStoreConnectionRecovery(database, storeId, dependencies.now());
          // 立刻检查一次：可见店铺窗口马上打开，而响应仍然不等人工登录。
          if (dependencies.kickRecoveryOnStart !== false) {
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
            const recovery = cancelStoreConnectionRecovery(database, storeId, dependencies.now());
            sendJson(response, 200, { storeId, cancelled: Boolean(recovery), recovery: recovery ?? null });
            return true;
          }
          sendJson(response, 200, {
            storeId,
            connectionStatus: store.connectionStatus,
            recovery: getStoreConnectionRecovery(database, storeId) ?? null,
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
          sendJson(response, 200, await setStoreProxyUrl(database, storeId, await readJson(request)));
          return true;
        }
        const binding = /^\/v1\/stores\/([^/]+)\/browser-bindings\/ziniao$/.exec(url.pathname);
        if (request.method === "PUT" && binding) {
          const storeId = decodeURIComponent(binding[1]!);
          const body = await readJson(request) as { externalStoreId?: unknown };
          if (typeof body.externalStoreId !== "string" || !body.externalStoreId.trim()) {
            throw new StoreRequestError("invalid_request", "Choose a Ziniao store.", 400);
          }
          const adapter = dependencies.providerAdapters.ziniao?.["shein-us-marketplace"];
          if (!adapter?.listExternalStores) {
            throw new StoreRequestError("browser_provider_unavailable", "Ziniao is unavailable.", 409);
          }
          const external = (await adapter.listExternalStores()).find(
            (item) => item.externalStoreId === body.externalStoreId,
          );
          if (!external) {
            throw new StoreRequestError("browser_store_not_found", "The Ziniao store does not exist.", 404);
          }
          // 换绑之后旧窗口不再代表这家店铺，旧恢复必须停下来重新发起。
          stopStoreConnectionRecovery(database, storeId, dependencies.now(), "browser_binding_replaced");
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
            categoryId?: unknown; scope?: unknown; categoryLabel?: unknown;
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
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          if (!adapter.readRules) throw unsupportedBrowserAction();
          sendJson(response, 200, await lanes.run(store.storeId, () => adapter.readRules!({
            ...input, categoryId: body.categoryId as string,
            ...(body.scope ? { scope: body.scope as "publication" | "catalog" } : {}),
            ...(body.categoryLabel ? { categoryLabel: body.categoryLabel as string } : {}),
          })));
          return true;
        }
        const categoryCatalog = /^\/v1\/stores\/([^/]+)\/category-catalog$/.exec(url.pathname);
        if (request.method === "POST" && categoryCatalog) {
          const store = await getStore(database, decodeURIComponent(categoryCatalog[1]!));
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          if (!adapter.readCategories) throw unsupportedBrowserAction();
          sendJson(response, 200, await lanes.run(store.storeId, () => adapter.readCategories!(input)));
          return true;
        }
        const onlineProducts = /^\/v1\/stores\/([^/]+)\/maintenance\/online-products$/.exec(url.pathname);
        if (request.method === "POST" && onlineProducts) {
          const store = await getStore(database, decodeURIComponent(onlineProducts[1]!));
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          if (!adapter.listOnlineProducts) throw unsupportedBrowserAction();
          sendJson(response, 200, await lanes.run(
            store.storeId,
            () => adapter.listOnlineProducts!(input),
          ));
          return true;
        }
        const onlineProduct = /^\/v1\/stores\/([^/]+)\/maintenance\/online-products\/([^/]+)$/.exec(url.pathname);
        if (request.method === "POST" && onlineProduct) {
          const store = await getStore(database, decodeURIComponent(onlineProduct[1]!));
          const spu = nonEmptyRouteValue(onlineProduct[2], "SPU");
          const body = await readJson(request) as { itemCode?: unknown };
          const itemCode = nonEmptyString(body.itemCode, "Item code");
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          if (!adapter.readOnlineProduct) throw unsupportedBrowserAction();
          sendJson(response, 200, await lanes.run(
            store.storeId,
            () => adapter.readOnlineProduct!({ ...input, spu, itemCode }),
          ));
          return true;
        }
        const cn46Backfill = /^\/v1\/stores\/([^/]+)\/maintenance\/online-products\/([^/]+)\/cn46$/.exec(url.pathname);
        if (request.method === "POST" && cn46Backfill) {
          const store = await getStore(database, decodeURIComponent(cn46Backfill[1]!));
          const spu = nonEmptyRouteValue(cn46Backfill[2], "SPU");
          const plan = parseCn46BackfillPlan(await readJson(request), spu);
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          if (!adapter.submitCn46Backfill) throw unsupportedBrowserAction();
          sendJson(response, 200, await lanes.run(
            store.storeId,
            () => adapter.submitCn46Backfill!({ ...input, plan }),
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
            revisionId?: unknown; productCode?: unknown;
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
            if (step === "automatic_submission") {
              if (!adapter.submit) throw unsupportedBrowserAction();
              const observation = await lanes.run(store.storeId, () => adapter.submit!({
                ...input,
                attemptId: body.attemptId as string,
                revisionId: body.revisionId as string,
                productCode: body.productCode as string,
              }));
              result = observation.state === "result_unknown" || observation.state === "not_found"
                ? { state: "result_unknown", verified: false, reason: observation.reason ?? "The submission result is unknown." }
                : {
                  state: observation.state,
                  verified: true,
                  ...(observation.platformProductId ? { platformProductId: observation.platformProductId } : {}),
                  ...(observation.reason ? { reason: observation.reason } : {}),
                  ...(observation.identity ? { identity: observation.identity } : {}),
                };
            } else if (step === "status_sync") {
              if (!adapter.syncStatus) throw unsupportedBrowserAction();
              const content = body.content as {
                title?: { value?: unknown };
                skus?: Array<{ enabled?: unknown; storeSku?: unknown }>;
              };
              const title = typeof content?.title?.value === "string" ? content.title.value : "";
              const storeSkus = Array.isArray(content?.skus)
                ? content.skus.flatMap((sku) => sku.enabled === true && typeof sku.storeSku === "string"
                  ? [sku.storeSku]
                  : [])
                : [];
              const observation = await lanes.run(store.storeId, () => adapter.syncStatus!({
                ...input,
                attemptId: body.attemptId as string,
                revisionId: body.revisionId as string,
                productCode: body.productCode as string,
                ...(typeof (body as { platformProductId?: unknown }).platformProductId === "string"
                  ? { platformProductId: (body as { platformProductId: string }).platformProductId }
                  : {}),
                storeSkus,
                title,
                ...(typeof (body as { submittedAt?: unknown }).submittedAt === "string"
                  ? { submittedAt: (body as { submittedAt: string }).submittedAt }
                  : {}),
              }));
              result = observation.state === "result_unknown"
                ? { state: "result_unknown", verified: false, reason: observation.reason ?? "The status result is unknown." }
                : {
                  state: observation.state,
                  verified: true,
                  ...(observation.platformProductId ? { platformProductId: observation.platformProductId } : {}),
                  ...(observation.reason ? { reason: observation.reason } : {}),
                  ...(observation.identity ? { identity: observation.identity } : {}),
                };
            } else {
              if (!adapter.runPublicationStep) throw unsupportedBrowserAction();
              result = await lanes.run(store.storeId, () => adapter.runPublicationStep!({
                ...input,
                attemptId: body.attemptId as string,
                step,
                categoryId: body.categoryId as string,
                content: body.content,
                submissionMode: body.submissionMode as "manual" | "automatic",
                revisionId: body.revisionId as string,
                productCode: body.productCode as string,
              }));
            }
          } catch (error) {
            if (!(error instanceof StoreRequestError)) throw error;
            if (error.code === "store_connection_required") {
              setStoreConnectionStatus(database, store.storeId, "needs_login");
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
            setStoreConnectionStatus(database, store.storeId, "needs_login");
          }
          sendJson(response, 200, withExecutionIdentity(result, identity));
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
          const { adapter, input } = await resolveBrowserAction(
            dependencies, database, store, body.submissionMode === "manual",
          );
          if (!adapter.fillAndVerify) throw unsupportedBrowserAction();
          sendJson(response, 200, await lanes.run(store.storeId, () => adapter.fillAndVerify!({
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
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          if (!adapter.submit) throw unsupportedBrowserAction();
          sendJson(response, 200, await lanes.run(store.storeId, () => adapter.submit!({
            ...input, attemptId: body.attemptId as string,
          })));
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
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          if (!adapter.syncStatus) throw unsupportedBrowserAction();
          sendJson(response, 200, await lanes.run(store.storeId, () => adapter.syncStatus!({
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
          const { adapter, input } = await resolveBrowserAction(dependencies, database, store, false);
          if (!adapter.confirmAuthorization) throw unsupportedBrowserAction();
          sendJson(response, 200, await lanes.run(store.storeId, () => adapter.confirmAuthorization!({
            ...input, challengeId: decodeURIComponent(authorization[2]!),
          })));
          return true;
        }
        const deletion = /^\/v1\/stores\/([^/]+)$/.exec(url.pathname);
        if (request.method === "DELETE" && deletion) {
          const storeId = decodeURIComponent(deletion[1]!);
          stopStoreConnectionRecovery(database, storeId, dependencies.now(), "store_deleted");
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

function withExecutionIdentity(
  result: BrowserActionResult,
  expected: BrowserExecutionIdentity,
): BrowserActionResult {
  const observed = result.identity;
  const targetId = ("binding" in result ? result.binding?.targetId : undefined)
    ?? observed?.targetId
    ?? ("expectedIdentity" in result ? result.expectedIdentity?.targetId : undefined)
    ?? ("observedIdentity" in result ? result.observedIdentity?.targetId : undefined);
  if (observed) {
    const differs = observed.storeId !== expected.storeId ||
      observed.attemptId !== expected.attemptId ||
      observed.step !== expected.step ||
      observed.externalStoreId !== expected.externalStoreId ||
      observed.platformStoreId !== expected.platformStoreId ||
      observed.revisionId !== expected.revisionId ||
      observed.productCode !== expected.productCode;
    if (differs) {
      return {
        state: "identity_mismatch",
        verified: false,
        reason: "The browser adapter returned a different publication execution identity.",
        identity: { ...expected, ...(targetId ? { targetId } : {}) },
        expectedIdentity: { ...expected, ...(targetId ? { targetId } : {}) },
        observedIdentity: observed,
      };
    }
  }
  return {
    ...result,
    identity: {
      ...expected,
      ...(targetId ? { targetId } : {}),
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

function unsupportedBrowserAction() {
  return new StoreRequestError(
    "browser_action_unavailable",
    "The active browser provider does not support this publishing action.",
    409,
  );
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
