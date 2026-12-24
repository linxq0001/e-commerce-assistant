import { readFileSync } from "node:fs";
import { libraryPad, libraryPath, uploadPadImage } from "./pad-library.js";
import { enqueuePersistedJob, sendJson, sendProblem } from "@commerce/service-runtime";
import { CLOUD_PUBLISHING_BATCH_JOB_KIND } from "./cloud-job-consumer.js";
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
  applyAiGeneratedMediaCandidate,
  batchConfirmPlatformDraftCopy,
  claimPlatformProducts,
  deletePlatformProduct,
  deletePlatformProductPlacement,
  discardAiGeneratedMediaCandidate,
  dispatchPlatformProduct,
  getPlatformProduct,
  listPlatformProductClaims,
  listPlatformProducts,
  listPlatformProductSummaries,
  savePlatformProductRevision,
  updatePlatformDraftSwatch,
  confirmPlatformDraftCopy,
} from "./platform-products.js";
import { requestDraftCopyRegeneration } from "./draft-copy-job.js";
import { draftMediaClassificationJob } from "./media-color-backfill.js";
import {
  batchRequestDraftImageGeneration,
  requestDraftImageGeneration,
} from "./image-gen-job.js";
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
import { fillMissingRequiredFieldsWithAi } from "./platform-attribute-resolution.js";
import { resolveCategoryForPlatformProduct } from "./platform-category-resolution.js";
import {
  addDraftMedia,
  addPlatformDraftDetailMedia,
  readPlatformDraftAiMediaFile,
  readPlatformDraftGeneratedMediaFile,
  readPlatformDraftMediaFile,
} from "./publishing-draft-media.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import { syncTargetStoreConnections } from "./store-connection-recovery.js";
import { PublishingRequestError } from "./target-store.js";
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
    const platform = url.searchParams.get("platform");
    const view = url.searchParams.get("view");
    const items = view === "claims"
      ? await listPlatformProductClaims(database, platform)
      : view === "summary"
        ? await listPlatformProductSummaries(database, platform)
        : await listPlatformProducts(database, platform);
    sendJson(response, 200, { items });
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/platform-drafts/batch-preflight") {
    try {
      if (dependencies.storeService) {
        await syncTargetStoreConnections(database, dependencies.storeService, { onlyDisconnected: true }).catch(() => 0);
      }
      sendJson(response, 200, await batchPreflightPlatformDrafts(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        await readRequestJson(request),
        dependencies.now(),
        dependencies.collectionService,
        dependencies.selectionService,
        dependencies.storeService,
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
    const pubMode = (process.env.PUBLISHING_SERVICE_MODE ?? process.env.DEPLOYMENT_MODE ?? "").trim().toLowerCase();
    if (pubMode === "cloud") {
      let body: unknown;
      try {
        body = await readRequestJson(request);
      } catch {
        sendProblem(response, requestProblem("invalid_json", "Request body must be valid JSON.", 400));
        return true;
      }
      const job = await enqueuePersistedJob(database, {
        kind: CLOUD_PUBLISHING_BATCH_JOB_KIND,
        payload: { idempotencyKey, body },
        requiredCapabilities: ["shein"],
        now: dependencies.now(),
      });
      sendJson(response, 202, {
        queued: true,
        jobId: job.jobId,
        idempotencyKey,
        status: job.status,
        requiredCapabilities: job.requiredCapabilities,
      });
      return true;
    }
    try {
      if (dependencies.storeService) {
        await syncTargetStoreConnections(database, dependencies.storeService, { onlyDisconnected: true }).catch(() => 0);
      }
      const result = await batchPublishPlatformDrafts(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        dependencies.collectionService,
        await readRequestJson(request),
        idempotencyKey,
        dependencies.now(),
        dependencies.selectionService,
        dependencies.storeService,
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
        dependencies.selectionService,
      );
      const isDraftRoute = url.pathname === "/v1/platform-drafts/claims";
      await recordPublishingOperation(database, isDraftRoute ? "platform_drafts_claimed" : "platform_products_claimed", isDraftRoute ? "platform_draft_batch" : "platform_product_batch", idempotencyKey, {
        itemCount: result.items.length, idempotent: result.idempotent,
      }, dependencies.now());
      sendJson(response, result.idempotent ? 200 : 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (url.pathname === "/v1/pad-library" && (request.method === "GET" || request.method === "POST")) {
    try {
      const path = request.method === "POST" ? String((await readRequestJson(request) as { path?: string }).path ?? "").trim() : undefined;
      sendJson(response, 200, { path: libraryPath(dependencies.dataDir, path) });
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (url.pathname === "/v1/pad-library/upload" && request.method === "POST") {
    try {
      const body = await readRequestJson(request) as { category?: unknown; filename?: unknown; base64?: unknown };
      if (typeof body?.category !== "string" || typeof body?.filename !== "string" || typeof body?.base64 !== "string" || !body.base64) {
        throw new PublishingRequestError("invalid_request", "请提供 category、filename 和 base64 图片内容。", 400);
      }
      const bytes = Buffer.from(body.base64, "base64");
      sendJson(response, 201, uploadPadImage(dependencies.dataDir, {
        category: body.category,
        filename: body.filename,
        bytes,
      }));
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const padRoute = /^\/v1\/platform-drafts\/([^/]+)\/pad$/.exec(url.pathname);
  if (padRoute && (request.method === "GET" || request.method === "POST")) {
    try {
      const draft = await getPlatformProduct(database, decodeURIComponent(padRoute[1]!));
      const choice = request.method === "POST" ? String((await readRequestJson(request) as { choice: string }).choice) : undefined;
      const { pad, ...status } = libraryPad(dependencies.dataDir, draft, choice, url.searchParams.get("category") || undefined);
      if (pad && url.searchParams.has("preview")) {
        const bytes = readFileSync(pad.assetRef);
        response.writeHead(200, { "content-type": pad.mimeType, "cache-control": "no-store" });
        response.end(bytes);
      } else sendJson(response, 200, { ...status, name: pad?.name });
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftMediaUpload = /^\/v1\/platform-drafts\/([^/]+)\/media$/.exec(url.pathname);
  if (request.method === "POST" && platformDraftMediaUpload) {
    try {
      const draftId = decodeURIComponent(platformDraftMediaUpload[1]!);
      const result = await addPlatformDraftDetailMedia(database, dependencies.dataDir, draftId, {
        colorValueId: url.searchParams.get("colorValueId") ?? "",
        body: await readRequestBody(request),
        declaredMimeType: typeof request.headers["content-type"] === "string"
          ? request.headers["content-type"].split(";")[0]
          : undefined,
        now: dependencies.now(),
      });
      await recordPublishingOperation(database, "platform_draft_media_uploaded", "platform_draft", draftId, {
        colorValueId: result.media.colorValueId ?? "",
        sourceResourceId: result.media.sourceResourceId,
        version: Number(result.draft.version),
      }, dependencies.now());
      sendJson(response, 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftMediaFile = /^\/v1\/platform-drafts\/([^/]+)\/media\/([^/]+)$/.exec(url.pathname);
  if (request.method === "GET" && platformDraftMediaFile) {
    try {
      const draftId = decodeURIComponent(platformDraftMediaFile[1]!);
      const resourceId = decodeURIComponent(platformDraftMediaFile[2]!);
      const file = await readPlatformDraftMediaFile(database, dependencies.dataDir, draftId, resourceId);
      response.writeHead(200, {
        "content-type": file.contentType,
        "cache-control": "private, max-age=3600",
      });
      response.end(file.bytes);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const mediaClassification = /^\/v1\/platform-drafts\/([^/]+)\/media-classification$/.exec(url.pathname);
  if (mediaClassification && (request.method === "POST" || request.method === "GET")) {
    try {
      const start = request.method === "POST";
      const job = await draftMediaClassificationJob(
        database, decodeURIComponent(mediaClassification[1]!), start ? dependencies.now() : undefined,
      );
      sendJson(response, start ? 202 : 200, job);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftGeneratedMediaSwatch = /^\/v1\/platform-drafts\/([^/]+)\/generated-media\/swatch$/.exec(url.pathname);
  if (request.method === "POST" && platformDraftGeneratedMediaSwatch) {
    try {
      const draftId = decodeURIComponent(platformDraftGeneratedMediaSwatch[1]!);
      const updated = await updatePlatformDraftSwatch(
        database,
        dependencies.dataDir,
        draftId,
        await readRequestJson(request),
        dependencies.now(),
        dependencies.collectionService,
      );
      await recordPublishingOperation(database, "platform_draft_swatch_updated", "platform_draft", draftId, {
        colorValueId: updated.colorValueId,
        color: updated.swatch.color ?? null,
      }, dependencies.now());
      sendJson(response, 200, updated);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftGeneratedMedia = /^\/v1\/platform-drafts\/([^/]+)\/generated-media$/.exec(url.pathname);
  if (request.method === "GET" && platformDraftGeneratedMedia) {
    try {
      const draftId = decodeURIComponent(platformDraftGeneratedMedia[1]!);
      const file = await readPlatformDraftGeneratedMediaFile(
        database,
        dependencies.dataDir,
        draftId,
        url.searchParams.get("colorValueId") ?? "",
        url.searchParams.get("slot") ?? "",
        dependencies.collectionService,
      );
      response.writeHead(200, {
        "content-type": file.contentType,
        "cache-control": "private, max-age=3600",
      });
      response.end(file.bytes);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/platform-drafts/batch-confirm-copy") {
    try {
      const result = await batchConfirmPlatformDraftCopy(
        database,
        await readRequestJson(request),
        dependencies.now(),
      );
      await recordPublishingOperation(database, "platform_drafts_copy_batch_confirmed", "platform_draft_batch", "batch-confirm-copy", {
        confirmed: result.summary.confirmed,
        skipped: result.summary.skipped,
      }, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "POST" && url.pathname === "/v1/platform-drafts/batch-ai-images") {
    try {
      const result = await batchRequestDraftImageGeneration(
        database,
        await readRequestJson(request),
        dependencies.now(),
      );
      sendJson(response, 202, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftAiImagesRequest = /^\/v1\/platform-drafts\/([^/]+)\/ai-images$/.exec(url.pathname);
  if (request.method === "POST" && platformDraftAiImagesRequest) {
    try {
      const draftId = decodeURIComponent(platformDraftAiImagesRequest[1]!);
      const result = await requestDraftImageGeneration(
        database,
        draftId,
        await readRequestJson(request),
        dependencies.now(),
        { requireConfigured: dependencies.imageGenConfigured !== true },
      );
      sendJson(response, 202, {
        draft: await getPlatformProduct(database, draftId),
        candidates: result.candidates,
        jobIds: result.jobIds,
      });
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftAiImageFile = /^\/v1\/platform-drafts\/([^/]+)\/ai-images\/([^/]+)$/.exec(url.pathname);
  if (request.method === "GET" && platformDraftAiImageFile) {
    try {
      const draftId = decodeURIComponent(platformDraftAiImageFile[1]!);
      const candidateId = decodeURIComponent(platformDraftAiImageFile[2]!);
      const file = await readPlatformDraftAiMediaFile(database, dependencies.dataDir, draftId, candidateId);
      response.writeHead(200, {
        "content-type": file.contentType,
        "cache-control": "private, max-age=3600",
      });
      response.end(file.bytes);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftAiImageApply = /^\/v1\/platform-drafts\/([^/]+)\/ai-images\/([^/]+)\/apply$/.exec(url.pathname);
  if (request.method === "POST" && platformDraftAiImageApply) {
    try {
      const draftId = decodeURIComponent(platformDraftAiImageApply[1]!);
      const candidateId = decodeURIComponent(platformDraftAiImageApply[2]!);
      const body = await readRequestJson(request) as { targetSlot?: unknown; position?: unknown };
      const draft = await applyAiGeneratedMediaCandidate(
        database,
        draftId,
        candidateId,
        dependencies.now(),
        {
          ...(body.targetSlot === "detail" || body.targetSlot === "square" ? { targetSlot: body.targetSlot } : {}),
          ...(body.position === "first" || body.position === "append" ? { position: body.position } : {}),
        },
      );
      await recordPublishingOperation(database, "platform_draft_ai_image_applied", "platform_draft", draftId, {
        candidateId,
        version: Number(draft.version),
      }, dependencies.now());
      sendJson(response, 200, draft);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftAiImageDiscard = /^\/v1\/platform-drafts\/([^/]+)\/ai-images\/([^/]+)\/discard$/.exec(url.pathname);
  if (request.method === "POST" && platformDraftAiImageDiscard) {
    try {
      const draftId = decodeURIComponent(platformDraftAiImageDiscard[1]!);
      const candidateId = decodeURIComponent(platformDraftAiImageDiscard[2]!);
      const draft = await discardAiGeneratedMediaCandidate(database, draftId, candidateId, dependencies.now());
      await recordPublishingOperation(database, "platform_draft_ai_image_discarded", "platform_draft", draftId, {
        candidateId,
      }, dependencies.now());
      sendJson(response, 200, draft);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftMatch = /^\/v1\/platform-drafts\/([^/]+)$/.exec(url.pathname);
  if (request.method === "GET" && platformDraftMatch) {
    try { sendJson(response, 200, await getPlatformProduct(database, decodeURIComponent(platformDraftMatch[1]!))); }
    catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftFieldSchema = /^\/v1\/platform-drafts\/([^/]+)\/field-schema$/.exec(url.pathname);
  if (request.method === "POST" && platformDraftFieldSchema) {
    const body = await readRequestJson(request) as {
      categoryId?: unknown;
      localOnly?: unknown;
      apiOnly?: unknown;
      fillWithAi?: unknown;
    };
    if (body.categoryId !== undefined && typeof body.categoryId !== "string") {
      sendProblem(response, requestProblem("invalid_request", "Choose one terminal category.", 400));
      return true;
    }
    try {
      const draftId = decodeURIComponent(platformDraftFieldSchema[1]!);
      const requestedCategoryId = typeof body.categoryId === "string" ? body.categoryId : undefined;
      const schemaOptions = {
        localOnly: body.localOnly === true,
        apiOnly: body.apiOnly === true,
        ...(dependencies.storeService ? { storeService: dependencies.storeService } : {}),
      };
      let fillResult: Awaited<ReturnType<typeof fillMissingRequiredFieldsWithAi>> | undefined;
      if (body.fillWithAi === true) {
        fillResult = await fillMissingRequiredFieldsWithAi(
          database,
          dependencies.dataDir,
          dependencies.adapters,
          dependencies.collectionService,
          draftId,
          dependencies.now(),
          dependencies.categoryAi,
          {
            ...schemaOptions,
            ...(requestedCategoryId ? { categoryId: requestedCategoryId } : {}),
          },
        );
      }
      const { schema: filledSchema, ...aiFill } = fillResult ?? {};
      const schema = filledSchema ?? await preparePlatformDraftFieldSchema(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        draftId,
        requestedCategoryId,
        dependencies.now(),
        dependencies.collectionService,
        schemaOptions,
      );
      sendJson(response, 200, fillResult ? { ...schema, aiFill } : schema);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftCategoryResolution = /^\/v1\/platform-drafts\/([^/]+)\/category-resolution$/.exec(url.pathname);
  const platformDraftCopyConfirm = /^\/v1\/platform-drafts\/([^/]+)\/copy\/(confirm|adopt-all)$/.exec(url.pathname);
  if (request.method === "POST" && platformDraftCopyConfirm) {
    try {
      const draftId = decodeURIComponent(platformDraftCopyConfirm[1]!);
      const result = await confirmPlatformDraftCopy(database, draftId, dependencies.now(), platformDraftCopyConfirm[2] === "adopt-all");
      await recordPublishingOperation(database, platformDraftCopyConfirm[2] === "adopt-all" ? "platform_draft_ai_manually_adopted" : "platform_draft_copy_confirmed", "platform_draft", draftId, {}, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformDraftCopyRegenerate = /^\/v1\/platform-drafts\/([^/]+)\/copy\/regenerate$/.exec(url.pathname);
  if (request.method === "POST" && platformDraftCopyRegenerate) {
    try {
      const draftId = decodeURIComponent(platformDraftCopyRegenerate[1]!);
      const { jobId, reused } = await requestDraftCopyRegeneration(database, draftId, dependencies.now());
      if (!reused) {
        await recordPublishingOperation(database, "platform_draft_copy_requested", "platform_draft", draftId, { jobId }, dependencies.now());
      }
      sendJson(response, 202, { ...(await getPlatformProduct(database, draftId)), jobId });
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "POST" && platformDraftCategoryResolution) {
    const body = await readRequestJson(request) as {
      refreshCatalog?: unknown;
      localOnly?: unknown;
      rerun?: unknown;
      force?: unknown;
    };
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
          ...(body.localOnly === true ? { syncCatalog: false } : {}),
          ...(body.rerun === true ? { rerun: true } : {}),
          ...(body.force === true ? { force: true } : {}),
        },
      );
      await recordPublishingOperation(database, "platform_draft_category_resolved", "platform_draft", draftId, {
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
      if (dependencies.storeService) {
        await syncTargetStoreConnections(database, dependencies.storeService, { onlyDisconnected: true }).catch(() => 0);
      }
      const draftId = decodeURIComponent(platformDraftPreflight[1]!);
      const result = await preflightPlatformDraft(
        database,
        dependencies.dataDir,
        dependencies.adapters,
        draftId,
        await readRequestJson(request),
        dependencies.now(),
        dependencies.collectionService,
        { selectionService: dependencies.selectionService, storeService: dependencies.storeService },
      );
      await recordPublishingOperation(database, "platform_draft_preflighted", "platform_draft", draftId, {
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
      if (dependencies.storeService) {
        await syncTargetStoreConnections(database, dependencies.storeService, { onlyDisconnected: true }).catch(() => 0);
      }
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
        dependencies.selectionService,
        dependencies.storeService,
      );
      await recordPublishingOperation(database, "platform_draft_published", "platform_draft", draftId, {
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
      await recordPublishingOperation(database, "platform_product_dispatched", "platform_product", platformProductId, {}, dependencies.now());
      sendJson(response, result.idempotent ? 200 : 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformProductPlacementDelete = /^\/v1\/platform-products\/([^/]+)\/placements\/([^/]+)$/.exec(url.pathname);
  if (request.method === "DELETE" && platformProductPlacementDelete) {
    try {
      const platformProductId = decodeURIComponent(platformProductPlacementDelete[1]!);
      const storeId = decodeURIComponent(platformProductPlacementDelete[2]!);
      const result = await deletePlatformProductPlacement(database, dependencies.dataDir, platformProductId, storeId);
      await recordPublishingOperation(database, "platform_product_placement_deleted", "platform_product", platformProductId, { storeId }, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformProductRevision = /^\/v1\/(?:platform-products|platform-drafts)\/([^/]+)\/revisions$/.exec(url.pathname);
  if (request.method === "POST" && platformProductRevision) {
    try {
      const platformProductId = decodeURIComponent(platformProductRevision[1]!);
      const result = await savePlatformProductRevision(database, platformProductId, await readRequestJson(request), dependencies.now());
      const isDraftRoute = url.pathname.startsWith("/v1/platform-drafts/");
      await recordPublishingOperation(database, isDraftRoute ? "platform_draft_revision_saved" : "platform_product_revision_saved", isDraftRoute ? "platform_draft" : "platform_product", platformProductId, { version: (result as { version?: number }).version ?? 0 }, dependencies.now());
      sendJson(response, 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const platformProductMatch = /^\/v1\/platform-products\/([^/]+)$/.exec(url.pathname);
  if (request.method === "DELETE" && platformProductMatch) {
    try {
      const platformProductId = decodeURIComponent(platformProductMatch[1]!);
      const result = await deletePlatformProduct(database, platformProductId, dependencies.dataDir);
      await recordPublishingOperation(database, "platform_product_deleted", "platform_product", platformProductId, {}, dependencies.now());
      sendJson(response, 200, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "GET" && platformProductMatch) {
    try { sendJson(response, 200, await getPlatformProduct(database, decodeURIComponent(platformProductMatch[1]!))); }
    catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "GET" && url.pathname === "/v1/drafts") {
    sendJson(response, 200, { items: await listDrafts(database, {
      storeId: url.searchParams.get("storeId"),
      status: url.searchParams.get("status"),
      categoryId: url.searchParams.get("categoryId"),
      issue: url.searchParams.get("issue"),
      limit: Number(url.searchParams.get("limit") ?? "100"),
    }) });
    return true;
  }
  if (request.method === "GET" && url.pathname === "/v1/placement-tasks") {
    sendJson(response, 200, { items: await listPlacementTasks(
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
      await recordPublishingOperation(database, "products_claimed", "claim_batch", idempotencyKey, {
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
      await recordPublishingOperation(database, "placement_category_confirmed", "placement_task", taskCategoryMatch[1]!, {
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
        ? await acceptAiSuggestion(database, draftId, suggestionId, dependencies.now())
        : await rejectAiSuggestion(database, draftId, suggestionId);
      await recordPublishingOperation(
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
      sendJson(response, 200, { items: await listAiSuggestions(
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
      await recordPublishingOperation(database, "ai_suggestion_created", "draft", draftId, {}, dependencies.now());
      sendJson(response, 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const revisionMatch = /^\/v1\/drafts\/([^/]+)\/revisions$/.exec(url.pathname);
  if (request.method === "GET" && revisionMatch) {
    try {
      sendJson(response, 200, { items: await listDraftRevisions(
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
      const result = await addDraftMedia(
        database,
        dependencies.dataDir,
        draftId,
        await readRequestBody(request),
        typeof request.headers["content-type"] === "string"
          ? request.headers["content-type"].split(";")[0]
          : undefined,
        dependencies.now(),
      );
      await recordPublishingOperation(database, "draft_media_uploaded", "draft", draftId, {
        version: Number(result.revision.version),
      }, dependencies.now());
      sendJson(response, 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  if (request.method === "POST" && revisionMatch) {
    try {
      const draftId = decodeURIComponent(revisionMatch[1]!);
      const result = await saveDraftRevision(database, draftId, await readRequestJson(request), dependencies.now());
      await recordPublishingOperation(database, "draft_revision_saved", "draft", draftId, {
        version: Number((result.revision as { version?: unknown }).version ?? 0),
        status: String(result.status),
      }, dependencies.now());
      sendJson(response, 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }
  const draftMatch = /^\/v1\/drafts\/([^/]+)$/.exec(url.pathname);
  if (request.method === "GET" && draftMatch) {
    try { sendJson(response, 200, await getDraft(database, decodeURIComponent(draftMatch[1]!))); }
    catch (error) { sendPublishingError(response, error); }
    return true;
  }
  return false;
};
