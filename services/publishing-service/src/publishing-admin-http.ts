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
  readTargetStoreRules,
  setTargetStoreDefaults,
} from "./target-store.js";
import { setSubmissionMode } from "./publication-lifecycle.js";
import {
  readRequestBody,
  readRequestJson,
  requestProblem,
  sendPublishingError,
  type PublishingHttpHandler,
} from "./publishing-http.js";

export const handlePublishingAdmin: PublishingHttpHandler = async ({
  request, response, database, url, dependencies,
}) => {
  if (request.method === "GET" && url.pathname === "/v1/operations") {
    const limit = Number(url.searchParams.get("limit") ?? "100");
    sendJson(response, 200, { items: listPublishingOperations(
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
    sendJson(response, 200, { items: listTargetStores(database) });
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/backups") {
    const archive = await createPublishingBackup(database, dependencies.dataDir, dependencies.now());
    response.writeHead(200, {
      "content-type": "application/zip",
      "content-disposition": "attachment; filename=publishing-service-backup.zip",
    });
    response.end(archive);
    recordPublishingOperation(database, "backup_created", "publishing_service", "local", {}, dependencies.now());
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/restores") {
    try {
      restorePublishingBackup(database, dependencies.dataDir, await readRequestBody(request));
      recordPublishingOperation(database, "backup_restored", "publishing_service", "local", {}, dependencies.now());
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
      const storeId = randomUUID();
      if (dependencies.storeService) {
        await dependencies.storeService.createStore(body, idempotencyKey, storeId);
      }
      const result = createTargetStore(
        database,
        body,
        idempotencyKey,
        dependencies.now(),
        storeId,
      );
      recordPublishingOperation(database, "target_store_created", "target_store", result.storeId, {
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
      recordPublishingOperation(database, "target_store_connection_checked", "target_store", result.storeId, {
        status: result.status,
      }, dependencies.now());
      if (result.recovery) {
        // SHEIN 店铺的连接由店铺服务拥有：这里只启动或复用它的恢复流程并立刻返回，
        // 人工登录花多久、页面是否还开着都不影响它。需要人工处理的状态（打开了别的
        // 店铺、代理不可用等）按稳定错误码返回给页面。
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
      );
      recordPublishingOperation(database, "platform_rules_read", "target_store", rulesMatch[1]!, {
        categoryId: result.categoryId, ruleVersionId: result.ruleVersionId,
      }, dependencies.now());
      sendJson(response, 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const modeMatch = /^\/v1\/target-stores\/([^/]+)\/submission-mode$/.exec(url.pathname);
  if (request.method === "POST" && modeMatch) {
    try {
      const result = setSubmissionMode(
        database,
        decodeURIComponent(modeMatch[1]!),
        await readRequestJson(request),
        dependencies.now(),
      );
      recordPublishingOperation(database, "submission_mode_changed", "target_store", modeMatch[1]!, {
        mode: result.submissionMode, gateAttemptId: result.gateAttemptId ?? null,
      }, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const defaultsMatch = /^\/v1\/target-stores\/([^/]+)\/defaults$/.exec(url.pathname);
  if (request.method === "PUT" && defaultsMatch) {
    try {
      const result = setTargetStoreDefaults(
        database,
        decodeURIComponent(defaultsMatch[1]!),
        await readRequestJson(request),
      );
      recordPublishingOperation(database, "target_store_defaults_changed", "target_store", defaultsMatch[1]!, {}, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const storeMatch = /^\/v1\/target-stores\/([^/]+)$/.exec(url.pathname);
  if (request.method === "DELETE" && storeMatch) {
    try {
      const storeId = decodeURIComponent(storeMatch[1]!);
      ensureTargetStoreCanBeDeleted(database, storeId);
      if (dependencies.storeService) await dependencies.storeService.deleteStore(storeId);
      deleteTargetStore(database, dependencies.dataDir, storeId);
      sendJson(response, 200, { deleted: true, storeId });
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  return false;
};
