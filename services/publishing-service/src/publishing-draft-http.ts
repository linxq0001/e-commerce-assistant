import { sendJson, sendProblem } from "@commerce/service-runtime";
import {
  acceptAiSuggestion,
  createAiSuggestion,
  listAiSuggestions,
  rejectAiSuggestion,
} from "./publishing-ai.js";
import {
  claimCollectedProducts,
  confirmPlacementTaskCategory,
  listPlacementTasks,
} from "./publishing-claims.js";
import {
  claimPlatformProducts,
  deletePlatformProduct,
  deletePlatformProductPlacement,
  dispatchPlatformProduct,
  getPlatformProduct,
  listPlatformProducts,
  savePlatformProductRevision,
  confirmPlatformDraftCopy,
} from "./platform-products.js";
import { requestDraftCopyRegeneration } from "./draft-copy-job.js";
import {
  preflightPlatformDraft,
  preparePlatformDraftFieldSchema,
  publishPlatformDraft,
} from "./platform-draft-publication.js";
import {
  batchPreflightPlatformDrafts,
  batchPublishPlatformDrafts,
} from "./platform-draft-batch.js";
import {
  getDraft,
  listDraftRevisions,
  listDrafts,
  saveDraftRevision,
} from "./publishing-drafts.js";
import { resolveCategoryForPlatformProduct } from "./platform-category-resolution.js";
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
  if (request.method === "GET" && ["/v1/platform-products", "/v1/platform-drafts"].includes(url.pathname)) {
    sendJson(response, 200, { items: listPlatformProducts(database, url.searchParams.get("platform")) });
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/platform-drafts/batch-preflight") {
    try {
      sendJson(response, 200, await batchPreflightPlatformDrafts(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        await readRequestJson(request),
        dependencies.now(),
        dependencies.collectionService,
      ));
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/platform-drafts/batch-publish") {
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || !idempotencyKey) {
      sendProblem(response, requestProblem("idempotency_key_required", "Provide Idempotency-Key.", 400));
      return true;
    }
    try {
      const result = await batchPublishPlatformDrafts(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        dependencies.collectionService,
        await readRequestJson(request),
        idempotencyKey,
        dependencies.now(),
      );
      sendJson(response, result.idempotent ? 200 : 202, {
        ...result.response,
        idempotent: result.idempotent,
      });
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "POST" && ["/v1/platform-products/claims", "/v1/platform-drafts/claims"].includes(url.pathname)) {
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || !idempotencyKey) {
      sendProblem(response, requestProblem("idempotency_key_required", "Provide Idempotency-Key.", 400));
      return true;
    }
    try {
      const result = await claimPlatformProducts(
        database,
        await readRequestJson(request),
        idempotencyKey,
        dependencies.now(),
        dependencies.dataDir,
        dependencies.collectionService,
      );
      const isDraftRoute = url.pathname === "/v1/platform-drafts/claims";
      recordPublishingOperation(database, isDraftRoute ? "platform_drafts_claimed" : "platform_products_claimed", isDraftRoute ? "platform_draft_batch" : "platform_product_batch", idempotencyKey, {
        itemCount: result.items.length, idempotent: result.idempotent,
      }, dependencies.now());
      sendJson(response, result.idempotent ? 200 : 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftMatch = /^\/v1\/platform-drafts\/([^/]+)$/.exec(url.pathname);
  if (request.method === "GET" && platformDraftMatch) {
    try { sendJson(response, 200, getPlatformProduct(database, decodeURIComponent(platformDraftMatch[1]!))); }
    catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftFieldSchema = /^\/v1\/platform-drafts\/([^/]+)\/field-schema$/.exec(url.pathname);
  if (request.method === "POST" && platformDraftFieldSchema) {
    const body = await readRequestJson(request) as { categoryId?: unknown; localOnly?: unknown };
    if (body.categoryId !== undefined && typeof body.categoryId !== "string") {
      sendProblem(response, requestProblem("invalid_request", "Choose one terminal category.", 400));
      return true;
    }
    try {
      const draftId = decodeURIComponent(platformDraftFieldSchema[1]!);
      sendJson(response, 200, await preparePlatformDraftFieldSchema(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        draftId,
        typeof body.categoryId === "string" ? body.categoryId : undefined,
        dependencies.now(),
        dependencies.collectionService,
        { localOnly: body.localOnly === true },
      ));
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftCategoryResolution = /^\/v1\/platform-drafts\/([^/]+)\/category-resolution$/.exec(url.pathname);
  const platformDraftCopyConfirm = /^\/v1\/platform-drafts\/([^/]+)\/copy\/confirm$/.exec(url.pathname);
  if (request.method === "POST" && platformDraftCopyConfirm) {
    try {
      const draftId = decodeURIComponent(platformDraftCopyConfirm[1]!);
      const result = confirmPlatformDraftCopy(database, draftId, dependencies.now());
      recordPublishingOperation(database, "platform_draft_copy_confirmed", "platform_draft", draftId, {}, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftCopyRegenerate = /^\/v1\/platform-drafts\/([^/]+)\/copy\/regenerate$/.exec(url.pathname);
  if (request.method === "POST" && platformDraftCopyRegenerate) {
    try {
      const draftId = decodeURIComponent(platformDraftCopyRegenerate[1]!);
      const { jobId } = requestDraftCopyRegeneration(database, draftId, dependencies.now());
      recordPublishingOperation(database, "platform_draft_copy_requested", "platform_draft", draftId, { jobId }, dependencies.now());
      sendJson(response, 202, { ...getPlatformProduct(database, draftId), jobId });
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "POST" && platformDraftCategoryResolution) {
    const body = await readRequestJson(request) as { refreshCatalog?: unknown; rerun?: unknown };
    try {
      const draftId = decodeURIComponent(platformDraftCategoryResolution[1]!);
      const result = await resolveCategoryForPlatformProduct(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        dependencies.collectionService,
        draftId,
        dependencies.now(),
        dependencies.categoryAi,
        {
          ...(body.refreshCatalog === true ? { refreshCatalog: true } : {}),
          ...(body.rerun === true ? { rerun: true } : {}),
        },
      );
      recordPublishingOperation(database, "platform_draft_category_resolved", "platform_draft", draftId, {
        confidence: result.resolution.confidence,
        selectedCategoryId: result.resolution.selectedCategoryId ?? null,
        candidateCount: result.resolution.candidates.length,
      }, dependencies.now(), result.resolution.selectedCategoryId ? "succeeded" : "failed");
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftPreflight = /^\/v1\/platform-drafts\/([^/]+)\/preflight$/.exec(url.pathname);
  if (request.method === "POST" && platformDraftPreflight) {
    try {
      const draftId = decodeURIComponent(platformDraftPreflight[1]!);
      const result = await preflightPlatformDraft(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        draftId,
        await readRequestJson(request),
        dependencies.now(),
        dependencies.collectionService,
      );
      recordPublishingOperation(database, "platform_draft_preflighted", "platform_draft", draftId, {
        storeCount: result.items.length,
        successCount: result.items.filter((item) => item.ok).length,
      }, dependencies.now(), result.items.some((item) => !item.ok) ? "failed" : "succeeded");
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftPublish = /^\/v1\/platform-drafts\/([^/]+)\/publish$/.exec(url.pathname);
  if (request.method === "POST" && platformDraftPublish) {
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || !idempotencyKey) {
      sendProblem(response, requestProblem("idempotency_key_required", "Provide Idempotency-Key.", 400));
      return true;
    }
    try {
      const draftId = decodeURIComponent(platformDraftPublish[1]!);
      const result = await publishPlatformDraft(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        dependencies.collectionService,
        draftId,
        await readRequestJson(request),
        idempotencyKey,
        dependencies.now(),
      );
      recordPublishingOperation(database, "platform_draft_published", "platform_draft", draftId, {
        storeCount: result.response.items.length,
        successCount: result.response.items.filter((item: { ok: boolean }) => item.ok).length,
        idempotent: result.idempotent,
      }, dependencies.now(), result.response.items.some((item: { ok: boolean }) => !item.ok) ? "failed" : "succeeded");
      sendJson(response, result.idempotent ? 200 : 202, result.response);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformProductDispatch = /^\/v1\/platform-products\/([^/]+)\/placements$/.exec(url.pathname);
  if (request.method === "POST" && platformProductDispatch) {
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || !idempotencyKey) {
      sendProblem(response, requestProblem("idempotency_key_required", "Provide Idempotency-Key.", 400));
      return true;
    }
    try {
      const platformProductId = decodeURIComponent(platformProductDispatch[1]!);
      const result = await dispatchPlatformProduct(database, platformProductId, await readRequestJson(request), idempotencyKey,
        dependencies.now(), dependencies.dataDir, dependencies.collectionService);
      recordPublishingOperation(database, "platform_product_dispatched", "platform_product", platformProductId, {}, dependencies.now());
      sendJson(response, result.idempotent ? 200 : 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformProductPlacementDelete = /^\/v1\/platform-products\/([^/]+)\/placements\/([^/]+)$/.exec(url.pathname);
  if (request.method === "DELETE" && platformProductPlacementDelete) {
    try {
      const platformProductId = decodeURIComponent(platformProductPlacementDelete[1]!);
      const storeId = decodeURIComponent(platformProductPlacementDelete[2]!);
      const result = deletePlatformProductPlacement(database, dependencies.dataDir, platformProductId, storeId);
      recordPublishingOperation(database, "platform_product_placement_deleted", "platform_product", platformProductId, { storeId }, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformProductRevision = /^\/v1\/(?:platform-products|platform-drafts)\/([^/]+)\/revisions$/.exec(url.pathname);
  if (request.method === "POST" && platformProductRevision) {
    try {
      const platformProductId = decodeURIComponent(platformProductRevision[1]!);
      const result = savePlatformProductRevision(database, platformProductId, await readRequestJson(request), dependencies.now());
      const isDraftRoute = url.pathname.startsWith("/v1/platform-drafts/");
      recordPublishingOperation(database, isDraftRoute ? "platform_draft_revision_saved" : "platform_product_revision_saved", isDraftRoute ? "platform_draft" : "platform_product", platformProductId, { version: (result as { version?: number }).version ?? 0 }, dependencies.now());
      sendJson(response, 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformProductMatch = /^\/v1\/platform-products\/([^/]+)$/.exec(url.pathname);
  if (request.method === "DELETE" && platformProductMatch) {
    try {
      const platformProductId = decodeURIComponent(platformProductMatch[1]!);
      const result = deletePlatformProduct(database, platformProductId, dependencies.dataDir);
      recordPublishingOperation(database, "platform_product_deleted", "platform_product", platformProductId, {}, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "GET" && platformProductMatch) {
    try { sendJson(response, 200, getPlatformProduct(database, decodeURIComponent(platformProductMatch[1]!))); }
    catch (error) { sendPublishingError(response, error); }
    return true;
  }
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
      const result = await claimCollectedProducts(
        database,
        await readRequestJson(request),
        idempotencyKey,
        dependencies.now(),
        dependencies.dataDir,
        dependencies.collectionService,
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
      const result = await confirmPlacementTaskCategory(
        database,
        decodeURIComponent(taskCategoryMatch[1]!),
        await readRequestJson(request),
        dependencies.now(),
        dependencies.dataDir,
        dependencies.collectionService,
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
