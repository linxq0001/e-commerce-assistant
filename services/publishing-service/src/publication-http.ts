import { sendJson, sendProblem } from "@commerce/service-runtime";
import {
  confirmPublication,
  getPublicationAttempt,
  listPublicationAttempts,
  recordManualResult,
  syncPublicationAttempt,
} from "./publication-lifecycle.js";
import { PublishingRequestError } from "./target-store.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import {
  readRequestJson,
  requestProblem,
  sendPublishingError,
  type PublishingHttpHandler,
} from "./publishing-http.js";

export const handlePublications: PublishingHttpHandler = async ({
  request, response, database, url, dependencies,
}) => {
  if (request.method === "GET" && url.pathname === "/v1/publication-attempts") {
    sendJson(response, 200, { items: listPublicationAttempts(database, {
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
    const results = items.map((item) => confirmOne(database, item, dependencies.now()));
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
      const result = confirmPublication(
        database,
        draftId,
        idempotencyKey,
        await readRequestJson(request),
        dependencies.now(),
      );
      recordPublishingOperation(database, "publication_confirmed", "publication_attempt", result.attemptId, {
        draftId, idempotent: result.idempotent,
      }, dependencies.now());
      sendJson(response, result.idempotent ? 200 : 202, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const attemptMatch = /^\/v1\/publication-attempts\/([^/]+)$/.exec(url.pathname);
  if (request.method === "GET" && attemptMatch) {
    try {
      sendJson(response, 200, getPublicationAttempt(database, decodeURIComponent(attemptMatch[1]!)));
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const manualMatch = /^\/v1\/publication-attempts\/([^/]+)\/manual-result$/.exec(url.pathname);
  if (request.method === "POST" && manualMatch) {
    try {
      const result = recordManualResult(
        database,
        decodeURIComponent(manualMatch[1]!),
        await readRequestJson(request),
        dependencies.now(),
      );
      recordPublishingOperation(database, "manual_result_recorded", "publication_attempt", manualMatch[1]!, {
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
      );
      recordPublishingOperation(database, "publication_status_synced", "publication_attempt", syncMatch[1]!, {
        status: String((result as { status?: unknown }).status ?? "not_found"),
      }, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  return false;
};

function confirmOne(database: Parameters<typeof confirmPublication>[0], item: unknown, now: Date) {
  const input = item as { draftId?: unknown; idempotencyKey?: unknown };
  if (typeof input.draftId !== "string" || typeof input.idempotencyKey !== "string") {
    return { ok: false, code: "invalid_request" };
  }
  try {
    return { ok: true, ...confirmPublication(
      database,
      input.draftId,
      input.idempotencyKey,
      { confirmed: true },
      now,
    ) };
  } catch (error) {
    if (!(error instanceof PublishingRequestError)) throw error;
    return { ok: false, draftId: input.draftId, code: error.code, detail: error.message };
  }
}
