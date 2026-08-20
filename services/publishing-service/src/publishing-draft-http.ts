import { sendJson, sendProblem } from "@commerce/service-runtime";
import {
  acceptAiSuggestion,
  createAiSuggestion,
  listAiSuggestions,
  rejectAiSuggestion,
} from "./publishing-ai.js";
import {
  claimImportedProducts,
  confirmPlacementTaskCategory,
  listPlacementTasks,
} from "./publishing-claims.js";
import {
  continueWithReplacedSource,
  getDraft,
  listDraftRevisions,
  listDrafts,
  saveDraftRevision,
} from "./publishing-drafts.js";
import { addDraftMedia } from "./publishing-draft-media.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import {
  readRequestJson,
  readRequestBody,
  requestProblem,
  sendPublishingError,
  type PublishingHttpHandler,
} from "./publishing-http.js";

export const handlePublishingDrafts: PublishingHttpHandler = async ({
  request, response, database, url, dependencies,
}) => {
  if (request.method === "GET" && url.pathname === "/v1/drafts") {
    sendJson(response, 200, { items: listDrafts(database, {
      storeId: url.searchParams.get("storeId"),
      status: url.searchParams.get("status"),
      categoryId: url.searchParams.get("categoryId"),
      issue: url.searchParams.get("issue"),
      limit: Number(url.searchParams.get("limit") ?? "100"),
    }) });
    return true;
  }
  if (request.method === "GET" && url.pathname === "/v1/placement-tasks") {
    sendJson(response, 200, { items: listPlacementTasks(
      database,
      Number(url.searchParams.get("limit") ?? "100"),
    ) });
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/claims") {
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || !idempotencyKey) {
      sendProblem(response, requestProblem("idempotency_key_required", "Provide Idempotency-Key.", 400));
      return true;
    }
    try {
      const result = claimImportedProducts(
        database,
        await readRequestJson(request),
        idempotencyKey,
        dependencies.now(),
        dependencies.randomInventory,
        dependencies.dataDir,
      );
      const failureCount = result.items.filter((item: { ok: boolean }) => !item.ok).length;
      recordPublishingOperation(database, "products_claimed", "claim_batch", idempotencyKey, {
        itemCount: result.items.length,
        successCount: result.items.length - failureCount,
        failureCount,
        idempotent: result.idempotent,
      }, dependencies.now(), failureCount ? "failed" : "succeeded");
      sendJson(response, result.idempotent ? 200 : 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const taskCategoryMatch = /^\/v1\/placement-tasks\/([^/]+)\/category$/.exec(url.pathname);
  if (request.method === "POST" && taskCategoryMatch) {
    try {
      const result = confirmPlacementTaskCategory(
        database,
        decodeURIComponent(taskCategoryMatch[1]!),
        await readRequestJson(request),
        dependencies.now(),
        dependencies.randomInventory,
        dependencies.dataDir,
      );
      recordPublishingOperation(database, "placement_category_confirmed", "placement_task", taskCategoryMatch[1]!, {
        draftId: result.draftId,
      }, dependencies.now());
      sendJson(response, 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const aiDecision = /^\/v1\/drafts\/([^/]+)\/ai-suggestions\/([^/]+)\/(accept|reject)$/.exec(url.pathname);
  if (request.method === "POST" && aiDecision) {
    try {
      const draftId = decodeURIComponent(aiDecision[1]!);
      const suggestionId = decodeURIComponent(aiDecision[2]!);
      const accepted = aiDecision[3] === "accept";
      const result = accepted
        ? acceptAiSuggestion(database, draftId, suggestionId, dependencies.now())
        : rejectAiSuggestion(database, draftId, suggestionId);
      recordPublishingOperation(
        database,
        accepted ? "ai_suggestion_accepted" : "ai_suggestion_rejected",
        "draft",
        draftId,
        {},
        dependencies.now(),
      );
      sendJson(response, accepted ? 201 : 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const aiMatch = /^\/v1\/drafts\/([^/]+)\/ai-suggestions$/.exec(url.pathname);
  if (request.method === "GET" && aiMatch) {
    try {
      sendJson(response, 200, { items: listAiSuggestions(
        database,
        decodeURIComponent(aiMatch[1]!),
      ) });
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "POST" && aiMatch) {
    try {
      const draftId = decodeURIComponent(aiMatch[1]!);
      const result = await createAiSuggestion(
        database,
        dependencies.ai,
        draftId,
        await readRequestJson(request),
        dependencies.now(),
      );
      recordPublishingOperation(database, "ai_suggestion_created", "draft", draftId, {}, dependencies.now());
      sendJson(response, 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const continueMatch = /^\/v1\/drafts\/([^/]+)\/continue-old-snapshot$/.exec(url.pathname);
  if (request.method === "POST" && continueMatch) {
    try {
      const draftId = decodeURIComponent(continueMatch[1]!);
      const result = continueWithReplacedSource(database, draftId);
      recordPublishingOperation(database, "old_snapshot_continued", "draft", draftId, {}, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const revisionMatch = /^\/v1\/drafts\/([^/]+)\/revisions$/.exec(url.pathname);
  if (request.method === "GET" && revisionMatch) {
    try {
      sendJson(response, 200, { items: listDraftRevisions(
        database,
        decodeURIComponent(revisionMatch[1]!),
      ) });
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const mediaMatch = /^\/v1\/drafts\/([^/]+)\/media$/.exec(url.pathname);
  if (request.method === "POST" && mediaMatch) {
    try {
      const draftId = decodeURIComponent(mediaMatch[1]!);
      const result = addDraftMedia(
        database,
        dependencies.dataDir,
        draftId,
        await readRequestBody(request),
        typeof request.headers["content-type"] === "string"
          ? request.headers["content-type"].split(";")[0]
          : undefined,
        dependencies.now(),
      );
      recordPublishingOperation(database, "draft_media_uploaded", "draft", draftId, {
        version: Number(result.revision.version),
      }, dependencies.now());
      sendJson(response, 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "POST" && revisionMatch) {
    try {
      const draftId = decodeURIComponent(revisionMatch[1]!);
      const result = saveDraftRevision(database, draftId, await readRequestJson(request), dependencies.now());
      recordPublishingOperation(database, "draft_revision_saved", "draft", draftId, {
        version: Number((result.revision as { version?: unknown }).version ?? 0),
        status: String(result.status),
      }, dependencies.now());
      sendJson(response, 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const draftMatch = /^\/v1\/drafts\/([^/]+)$/.exec(url.pathname);
  if (request.method === "GET" && draftMatch) {
    try { sendJson(response, 200, getDraft(database, decodeURIComponent(draftMatch[1]!))); }
    catch (error) { sendPublishingError(response, error); }
    return true;
  }
  return false;
};
