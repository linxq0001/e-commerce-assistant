import { sendJson, sendProblem } from "@commerce/service-runtime";
import {
  confirmPublication,
  confirmBrowserAuthorization,
  getBrowserChallengeScreenshot,
  getPublicationAttempt,
  listPublicationAttempts,
  recordManualResult,
  syncPublicationAttempt,
} from "./publication-lifecycle.js";
import { PublishingRequestError, readTargetStoreRules } from "./target-store.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import { getDraft, saveDraftRevision } from "./publishing-drafts.js";
import { publicationManagement } from "./publication-management.js";
import { dismissTask, retryUpload, getPublicationTask, listPublicationTasks } from "./publication-tasks.js";
import {
  cancelPublicationTask,
  pausePublicationTask,
  resumePublicationTask,
} from "./publication-control.js";
import {
  evaluateStorePublicationEligibility,
  listPublicationHistory,
  listPublicationBlocks,
  removePublicationHistory,
} from "./publication-history.js";
import {
  readRequestJson,
  requestProblem,
  sendPublishingError,
  type PublishingHttpHandler,
  type PublishingRouteDependencies,
} from "./publishing-http.js";

export const handlePublications: PublishingHttpHandler = async ({
  request, response, database, url, dependencies,
}) => {
  if (request.method === "GET" && url.pathname === "/v1/publication-tasks") {
    if (["products", "records"].includes(url.searchParams.get("view") ?? "")) {
      sendJson(response, 200, await publicationManagement(database, url.searchParams, dependencies.now()));
      return true;
    }
    sendJson(response, 200, { items: await listPublicationTasks(database, {
      limit: Number(url.searchParams.get("limit") ?? "200"),
      includePublished: url.searchParams.get("includePublished") === "1",
    }) });
    return true;
  }
  const taskMatch = /^\/v1\/publication-tasks\/([^/]+)$/.exec(url.pathname);
  if (request.method === "GET" && taskMatch) {
    try {
      sendJson(response, 200, await getPublicationTask(database, decodeURIComponent(taskMatch[1]!)));
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const taskCommandMatch = /^\/v1\/publication-tasks\/([^/]+)\/(pause|resume|cancel|retry-upload|dismiss)$/.exec(url.pathname);
  if (request.method === "POST" && taskCommandMatch) {
    const attemptId = decodeURIComponent(taskCommandMatch[1]!);
    const command = taskCommandMatch[2] as "pause" | "resume" | "cancel" | "retry-upload" | "dismiss";
    try {
      const apply = {
        "retry-upload": retryUpload,
        dismiss: dismissTask,
        pause: pausePublicationTask,
        resume: resumePublicationTask,
        cancel: cancelPublicationTask,
      }[command];
      await apply(database, attemptId, dependencies.now());
      // Web 只转发命令，状态改写和投影都以服务端返回为准。
      sendJson(response, 200, await getPublicationTask(database, attemptId));
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "GET" && url.pathname === "/v1/publication-history") {
    sendJson(response, 200, await listPublicationHistory(database, {
      platform: url.searchParams.get("platform"),
      storeId: url.searchParams.get("storeId"),
      productCode: url.searchParams.get("productCode"),
      result: url.searchParams.get("result"),
      page: Number(url.searchParams.get("page") ?? "1"),
      pageSize: Number(url.searchParams.get("pageSize") ?? "20"),
    }));
    return true;
  }
  if (request.method === "GET" && url.pathname === "/v1/publication-history/blocks") {
    const ids = [...new Set(url.searchParams.getAll("draftId"))];
    if (!ids.length || ids.length > 100) {
      sendProblem(response, requestProblem("invalid_request", "Provide 1 to 100 drafts.", 400));
    } else {
      try {
        sendJson(response, 200, { items: await listPublicationBlocks(database, ids) });
      } catch (error) { sendPublishingError(response, error); }
    }
    return true;
  }
  if (request.method === "GET" && url.pathname === "/v1/publication-history/eligibility") {
    const storeIds = url.searchParams.getAll("storeId");
    const productCode = url.searchParams.get("productCode");
    const platform = url.searchParams.get("platform");
    if (!storeIds.length || storeIds.length > 100 || !productCode || !platform) {
      sendProblem(response, requestProblem(
        "invalid_request",
        "Provide a product code, a platform and between one and 100 stores.",
        400,
      ));
      return true;
    }
    try {
      sendJson(response, 200, {
        productCode,
        items: await evaluateStorePublicationEligibility(database, { productCode, platform, storeIds }),
      });
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const historyMatch = /^\/v1\/publication-history\/([^/]+)$/.exec(url.pathname);
  if (request.method === "DELETE" && historyMatch) {
    try {
      sendJson(response, 200, await removePublicationHistory(
        database, decodeURIComponent(historyMatch[1]!), dependencies.now(), url.searchParams.get("scope") ?? "record",
      ));
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "GET" && url.pathname === "/v1/publication-attempts") {
    sendJson(response, 200, { items: await listPublicationAttempts(database, {
      storeId: url.searchParams.get("storeId"),
      status: url.searchParams.get("status"),
      limit: Number(url.searchParams.get("limit") ?? "100"),
    }) });
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/publication-attempts/bulk") {
    const items = (await readRequestJson(request) as { items?: unknown }).items;
    if (!Array.isArray(items) || !items.length || items.length > 1_000) {
      sendProblem(response, requestProblem("invalid_request", "Provide publication confirmations.", 400));
      return true;
    }
    const results = [];
    for (const item of items) results.push(await confirmOne(database, item, dependencies));
    sendJson(response, 200, { items: results });
    return true;
  }
  const confirmMatch = /^\/v1\/drafts\/([^/]+)\/confirm$/.exec(url.pathname);
  if (request.method === "POST" && confirmMatch) {
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || !idempotencyKey) {
      sendProblem(response, requestProblem("idempotency_key_required", "Provide Idempotency-Key.", 400));
      return true;
    }
    try {
      const draftId = decodeURIComponent(confirmMatch[1]!);
      await refreshDraftRules(database, draftId, dependencies);
      const result = await confirmPublication(
        database,
        draftId,
        idempotencyKey,
        await readRequestJson(request),
        dependencies.now(),
      );
      await recordPublishingOperation(database, "publication_confirmed", "publication_attempt", result.attemptId, {
        draftId, idempotent: result.idempotent,
      }, dependencies.now());
      sendJson(response, result.idempotent ? 200 : 202, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const attemptMatch = /^\/v1\/publication-attempts\/([^/]+)$/.exec(url.pathname);
  if (request.method === "GET" && attemptMatch) {
    try {
      sendJson(response, 200, await getPublicationAttempt(database, decodeURIComponent(attemptMatch[1]!)));
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const manualMatch = /^\/v1\/publication-attempts\/([^/]+)\/manual-result$/.exec(url.pathname);
  if (request.method === "POST" && manualMatch) {
    try {
      const result = await recordManualResult(
        database,
        decodeURIComponent(manualMatch[1]!),
        await readRequestJson(request),
        dependencies.now(),
      );
      await recordPublishingOperation(database, "manual_result_recorded", "publication_attempt", manualMatch[1]!, {
        status: String((result as { status?: unknown }).status ?? "unknown"),
      }, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const syncMatch = /^\/v1\/publication-attempts\/([^/]+)\/sync$/.exec(url.pathname);
  if (request.method === "POST" && syncMatch) {
    try {
      const result = await syncPublicationAttempt(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        decodeURIComponent(syncMatch[1]!),
        dependencies.now(),
        dependencies.storeService?.observeFirstListing,
      );
      if (!("reconciliation" in result && result.reconciliation === "quote")) {
        await recordPublishingOperation(database, "publication_status_synced", "publication_attempt", syncMatch[1]!, {
          status: "reconciliation" in result && result.reconciliation === "not_found" ? "not_found" : String((result as { status?: unknown }).status ?? "not_found"),
        }, dependencies.now());
      }
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const authorizationMatch = /^\/v1\/publication-attempts\/([^/]+)\/browser-authorization$/.exec(url.pathname);
  if (request.method === "POST" && authorizationMatch) {
    try {
      const result = await confirmBrowserAuthorization(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        decodeURIComponent(authorizationMatch[1]!),
        await readRequestJson(request),
        dependencies.now(),
      );
      await recordPublishingOperation(
        database,
        "browser_upload_authorized",
        "publication_attempt",
        authorizationMatch[1]!,
        {},
        dependencies.now(),
      );
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const screenshotMatch = /^\/v1\/publication-attempts\/([^/]+)\/browser-authorization-screenshot$/.exec(url.pathname);
  if (request.method === "GET" && screenshotMatch) {
    const screenshot = await getBrowserChallengeScreenshot(database, decodeURIComponent(screenshotMatch[1]!));
    if (!screenshot) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return true;
    }
    response.writeHead(200, {
      "content-type": screenshot.mimeType,
      "cache-control": "no-store",
    });
    response.end(screenshot.body);
    return true;
  }
  return false;
};

async function confirmOne(
  database: Parameters<typeof confirmPublication>[0],
  item: unknown,
  dependencies: PublishingRouteDependencies,
) {
  const input = item as { draftId?: unknown; idempotencyKey?: unknown };
  if (typeof input.draftId !== "string" || typeof input.idempotencyKey !== "string") {
    return { ok: false, code: "invalid_request" };
  }
  try {
    await refreshDraftRules(database, input.draftId, dependencies);
    return { ok: true, ...(await confirmPublication(
      database,
      input.draftId,
      input.idempotencyKey,
      { confirmed: true },
      dependencies.now(),
    )) };
  } catch (error) {
    if (!(error instanceof PublishingRequestError)) throw error;
    return { ok: false, draftId: input.draftId, code: error.code, detail: error.message };
  }
}

async function refreshDraftRules(
  database: Parameters<typeof confirmPublication>[0],
  draftId: string,
  dependencies: PublishingRouteDependencies,
): Promise<void> {
  const before = (await getDraft(database, draftId)) as {
    storeId: string;
    categoryId: string;
    revision: { ruleVersionId: string; content: unknown };
  };
  const latest = await readTargetStoreRules(
    database,
    dependencies.dataDir,
    dependencies.adapters,
    before.storeId,
    before.categoryId,
    dependencies.now(),
    dependencies.storeService ? { storeService: dependencies.storeService } : {},
  );
  if (latest.ruleVersionId === before.revision.ruleVersionId) return;
  await saveDraftRevision(database, draftId, before.revision.content, dependencies.now());
}
