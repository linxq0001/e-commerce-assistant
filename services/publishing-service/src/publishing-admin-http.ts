import { sendJson, sendProblem } from "@commerce/service-runtime";
import { randomUUID } from "node:crypto";
import {
  createPublishingBackup,
  PublishingBackupError,
  restorePublishingBackup,
} from "./publishing-backup.js";
import {
  listPublishingOperations,
  recordPublishingOperation,
} from "./publishing-operation-log.js";
import {
  connectTargetStore,
  createTargetStore,
  deleteTargetStore,
  ensureTargetStoreCanBeDeleted,
  listTargetStores,
  PublishingRequestError,
  readTargetStoreRules,
  setTargetStoreDefaults,
} from "./target-store.js";
import { setSubmissionMode } from "./publication-lifecycle.js";
import { syncTargetStoreConnections } from "./store-connection-recovery.js";
import {
  localPlatformCategoryCatalog,
  syncPlatformCategoryCatalog,
  type LocalPlatformCategoryCatalog,
} from "./platform-category-catalog.js";
import {
  cancelCategoryCollectionJobs,
  categoryCollectionProgress,
  enqueueCategoryCollectionJobs,
} from "./platform-rule-prefetch.js";
import { supportedScopeLeaves } from "./platform-category-resolver.js";
import type { TargetPlatform } from "./publishing-browser.js";
import {
  readRequestBody,
  readRequestJson,
  requestProblem,
  sendPublishingError,
  type PublishingHttpHandler,
} from "./publishing-http.js";

function catalogSummary(catalog: LocalPlatformCategoryCatalog) {
  const supportedLeaves = supportedScopeLeaves(catalog.categories);
  return {
    platform: catalog.platform,
    categoryCount: catalog.categories.length,
    leafCount: catalog.categories.filter((category) => category.leaf !== false).length,
    supportedLeafCount: supportedLeaves.length,
    ...(catalog.syncedAt ? { syncedAt: catalog.syncedAt } : {}),
    ...(catalog.sourceStoreId ? { sourceStoreId: catalog.sourceStoreId } : {}),
    ...(catalog.parserVersion ? { parserVersion: catalog.parserVersion } : {}),
    ...(catalog.truncated !== undefined ? { truncated: catalog.truncated } : {}),
    ...(catalog.nodeCount !== undefined ? { nodeCount: catalog.nodeCount } : {}),
    ...(catalog.readSource ? { readSource: catalog.readSource } : {}),
  };
}

export const handlePublishingAdmin: PublishingHttpHandler = async ({
  request, response, database, url, dependencies,
}) => {
  if (request.method === "GET" && url.pathname === "/v1/operations") {
    const limit = Number(url.searchParams.get("limit") ?? "100");
    sendJson(response, 200, { items: await listPublishingOperations(
      database,
      {
        limit: Number.isFinite(limit) ? limit : 100,
        service: url.searchParams.get("service"),
        action: url.searchParams.get("action"),
        from: url.searchParams.get("from"),
        to: url.searchParams.get("to"),
        result: url.searchParams.get("result"),
      },
    ) });
    return true;
  }
  if (request.method === "GET" && url.pathname === "/v1/target-stores") {
    if (dependencies.storeService) {
      await syncTargetStoreConnections(database, dependencies.storeService).catch(() => 0);
    }
    sendJson(response, 200, { items: await listTargetStores(database) });
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/backups") {
    const archive = await createPublishingBackup(database, dependencies.dataDir, dependencies.now());
    response.writeHead(200, {
      "content-type": "application/zip",
      "content-disposition": "attachment; filename=publishing-service-backup.zip",
    });
    response.end(archive);
    await recordPublishingOperation(database, "backup_created", "publishing_service", "local", {}, dependencies.now());
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/restores") {
    try {
      await restorePublishingBackup(database, dependencies.dataDir, await readRequestBody(request));
      await recordPublishingOperation(database, "backup_restored", "publishing_service", "local", {}, dependencies.now());
      sendJson(response, 200, { restored: true });
    } catch (error) {
      if (!(error instanceof PublishingBackupError)) throw error;
      sendProblem(response, {
        type: `urn:commerce-assistant:problem:${error.code}`,
        title: "Publishing restore failed",
        status: error.status,
        code: error.code,
        detail: error.message,
        retryable: false,
      });
    }
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/target-stores") {
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || !idempotencyKey) {
      sendProblem(response, requestProblem("idempotency_key_required", "Provide Idempotency-Key.", 400));
      return true;
    }
    try {
      const body = await readRequestJson(request);
      let storeId: string = randomUUID();
      let createdInStoreService = false;
      if (dependencies.storeService) {
        const remote = await dependencies.storeService.createStore(body, idempotencyKey, storeId);
        if (remote.idempotent && remote.storeId) storeId = remote.storeId;
        createdInStoreService = !remote.idempotent;
      }
      let result: Awaited<ReturnType<typeof createTargetStore>>;
      try {
        result = await createTargetStore(
          database,
          body,
          idempotencyKey,
          dependencies.now(),
          storeId,
        );
      } catch (error) {
        if (createdInStoreService && dependencies.storeService) {
          await dependencies.storeService.deleteStore(storeId).catch(() => undefined);
        }
        throw error;
      }
      await recordPublishingOperation(database, "target_store_created", "target_store", result.storeId, {
        idempotent: result.idempotent,
      }, dependencies.now());
      sendJson(response, result.idempotent ? 200 : 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }

  const connectMatch = /^\/v1\/target-stores\/([^/]+)\/connect$/.exec(url.pathname);
  if (request.method === "POST" && connectMatch) {
    try {
      const result = await connectTargetStore(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        decodeURIComponent(connectMatch[1]!),
        dependencies.now(),
        dependencies.storeService,
      );
      await recordPublishingOperation(database, "target_store_connection_checked", "target_store", result.storeId, {
        status: result.status,
      }, dependencies.now());
      if (result.recovery) {
        // 恢复流程已经在店铺服务里跑起来了：请求立刻返回，页面显示「等待店铺登录」，
        // 人工登录花多久、页面是否还开着都不影响它。只有确实需要人工处理的
        // 恢复状态（打开了别的店铺、代理不可用等）才按稳定错误码返回给页面。
        if (result.recovery.status === "waiting_login" || result.recovery.status === "connected") {
          sendJson(response, 202, {
            storeId: result.storeId,
            status: result.status,
            recovery: result.recovery,
          });
        } else {
          sendProblem(response, requestProblem(
            result.recovery.detailCode ?? result.recovery.status,
            "The store connection recovery needs attention.",
            409,
            true,
          ));
        }
      } else if (result.status === "needs_login") {
        sendProblem(response, requestProblem(
          "store_connection_needs_login",
          "Complete login in the visible browser.",
          409,
          true,
        ));
      } else sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const rulesMatch = /^\/v1\/target-stores\/([^/]+)\/rules$/.exec(url.pathname);
  if (request.method === "POST" && rulesMatch) {
    try {
      const body = await readRequestJson(request) as { categoryId?: unknown };
      const result = await readTargetStoreRules(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        decodeURIComponent(rulesMatch[1]!),
        body.categoryId,
        dependencies.now(),
        dependencies.storeService ? { storeService: dependencies.storeService } : {},
      );
      await recordPublishingOperation(database, "platform_rules_read", "target_store", rulesMatch[1]!, {
        categoryId: result.categoryId, ruleVersionId: result.ruleVersionId,
      }, dependencies.now());
      sendJson(response, 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const catalogSyncMatch = /^\/v1\/category-catalogs\/([^/]+)\/sync$/.exec(url.pathname);
  if (request.method === "POST" && catalogSyncMatch) {
    const platform = decodeURIComponent(catalogSyncMatch[1]!) as TargetPlatform;
    const body = await readRequestJson(request).catch(() => ({})) as { storeId?: unknown };
    try {
      const catalog = await syncPlatformCategoryCatalog(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        platform,
        dependencies.now(),
        {
          ...(typeof body.storeId === "string" ? { storeId: body.storeId } : {}),
          ...(dependencies.storeService ? { storeService: dependencies.storeService } : {}),
        },
      );
      await recordPublishingOperation(database, "platform_category_catalog_synced", "platform", platform, {
        categoryCount: catalog.categories.length,
        truncated: catalog.truncated === true,
      }, dependencies.now(), catalog.truncated === true ? "failed" : "succeeded");
      sendJson(response, 200, catalogSummary(catalog));
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const catalogMatch = /^\/v1\/category-catalogs\/([^/]+)$/.exec(url.pathname);
  if (request.method === "GET" && catalogMatch) {
    const platform = decodeURIComponent(catalogMatch[1]!);
    const catalog = await localPlatformCategoryCatalog(database, platform);
    sendJson(response, 200, {
      ...catalogSummary(catalog),
      collection: await categoryCollectionProgress(database, platform),
    });
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/category-collections") {
    try {
      const body = await readRequestJson(request) as {
        storeId?: unknown; category?: unknown; refresh?: unknown;
      };
      if (typeof body.storeId !== "string" || !body.storeId) {
        throw new PublishingRequestError("invalid_request", "Choose the store that reads the category fields.", 400);
      }
      if (body.category !== undefined && typeof body.category !== "string") {
        throw new PublishingRequestError("invalid_request", "The category must be a category ID or name.", 400);
      }
      const store = await database.queryOne<{ storeId: string; platform: TargetPlatform; name: string }>(`
        SELECT store_id AS "storeId", platform, name FROM target_stores WHERE store_id = $1
      `, [body.storeId]);
      if (!store) {
        throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
      }
      // 先刷新类目树，再按刚读到的末级类目排队读取字段方案。
      // 浏览器正被其他采集占用时同步会失败，但本地已有类目树，先排队比整体失败有用。
      const local = await localPlatformCategoryCatalog(database, store.platform);
      let catalog = local;
      let catalogSyncSkipped: string | undefined;
      try {
        catalog = await syncPlatformCategoryCatalog(
          database, dependencies.dataDir, dependencies.adapters, store.platform, dependencies.now(),
          {
            storeId: store.storeId,
            ...(dependencies.storeService ? { storeService: dependencies.storeService } : {}),
          },
        );
      } catch (error) {
        if (!local.categories.length || !(error instanceof PublishingRequestError)) throw error;
        catalogSyncSkipped = error.code;
      }
      const plan = await enqueueCategoryCollectionJobs(
        database,
        store.platform,
        {
          storeId: store.storeId,
          refresh: body.refresh === true,
          ...(typeof body.category === "string" && body.category.trim()
            ? { category: body.category.trim() }
            : {}),
        },
        dependencies.now(),
      );
      await recordPublishingOperation(database, "platform_category_collection_queued", "target_store", store.storeId, {
        catalogNodeCount: catalog.categories.length,
        truncated: catalog.truncated === true,
        ...(catalogSyncSkipped ? { catalogSyncSkipped } : {}),
        ...plan,
      }, dependencies.now(), catalog.truncated === true ? "failed" : "succeeded");
      sendJson(response, 201, { storeId: store.storeId, name: store.name, platform: store.platform, ...plan,
        ...(catalogSyncSkipped ? { catalogSyncSkipped } : {}),
        catalog: catalogSummary(catalog), collection: await categoryCollectionProgress(database, store.platform) });
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/category-collections/cancel") {
    const body = await readRequestJson(request).catch(() => ({})) as { platform?: unknown };
    const platform = typeof body.platform === "string" && body.platform
      ? body.platform
      : "shein-us-marketplace";
    const cancelled = await cancelCategoryCollectionJobs(database, platform, dependencies.now());
    await recordPublishingOperation(database, "platform_category_collection_cancelled", "platform", platform, {
      cancelled,
    }, dependencies.now());
    sendJson(response, 200, { platform, cancelled });
    return true;
  }
  const modeMatch = /^\/v1\/target-stores\/([^/]+)\/submission-mode$/.exec(url.pathname);
  if (request.method === "POST" && modeMatch) {
    try {
      const result = await setSubmissionMode(
        database,
        decodeURIComponent(modeMatch[1]!),
        await readRequestJson(request),
        dependencies.now(),
      );
      await recordPublishingOperation(database, "submission_mode_changed", "target_store", modeMatch[1]!, {
        mode: result.submissionMode, gateAttemptId: result.gateAttemptId ?? null,
      }, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const defaultsMatch = /^\/v1\/target-stores\/([^/]+)\/defaults$/.exec(url.pathname);
  if (request.method === "PUT" && defaultsMatch) {
    try {
      const result = await setTargetStoreDefaults(
        database,
        decodeURIComponent(defaultsMatch[1]!),
        await readRequestJson(request),
      );
      await recordPublishingOperation(database, "target_store_defaults_changed", "target_store", defaultsMatch[1]!, {}, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const storeMatch = /^\/v1\/target-stores\/([^/]+)$/.exec(url.pathname);
  if (request.method === "DELETE" && storeMatch) {
    try {
      const storeId = decodeURIComponent(storeMatch[1]!);
      await ensureTargetStoreCanBeDeleted(database, storeId);
      if (dependencies.storeService) await dependencies.storeService.deleteStore(storeId);
      await deleteTargetStore(database, dependencies.dataDir, storeId);
      sendJson(response, 200, { deleted: true, storeId });
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  return false;
};
