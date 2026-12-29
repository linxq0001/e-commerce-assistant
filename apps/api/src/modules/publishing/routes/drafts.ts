import { readFileSync } from "node:fs";
import { Hono, type Context } from "hono";
import type { AppDatabase } from "../../../db/pool.js";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import { enqueueJob } from "../../../jobs/queue.js";
import type { CollectionServiceConnection } from "../collection-service-import.js";
import { requestDraftCopyRegeneration } from "../draft-copy-job.js";
import { batchRequestDraftImageGeneration, requestDraftImageGeneration } from "../image-gen-job.js";
import { draftMediaClassificationJob } from "../media-color-backfill.js";
import { libraryPad, libraryPath, uploadPadImage } from "../pad-library.js";
import { fillMissingRequiredFieldsWithAi } from "../platform-attribute-resolution.js";
import { resolveCategoryForPlatformProduct } from "../platform-category-resolution.js";
import type { PlatformDraftAiBoundary } from "../platform-draft-ai.js";
import { batchPreflightPlatformDrafts, batchPublishPlatformDrafts } from "../platform-draft-batch.js";
import {
  preflightPlatformDraft,
  preparePlatformDraftFieldSchema,
  publishPlatformDraft,
} from "../platform-draft-publication.js";
import {
  applyAiGeneratedMediaCandidate,
  batchConfirmPlatformDraftCopy,
  claimPlatformProducts,
  confirmPlatformDraftCopy,
  deletePlatformProduct,
  deletePlatformProductPlacement,
  discardAiGeneratedMediaCandidate,
  dispatchPlatformProduct,
  getPlatformProduct,
  listPlatformProductClaims,
  listPlatformProductListItems,
  listPlatformProducts,
  listPlatformProductSummaries,
  savePlatformProductRevision,
  updatePlatformDraftSwatch,
} from "../platform-products.js";
import {
  acceptAiSuggestion,
  createAiSuggestion,
  listAiSuggestions,
  rejectAiSuggestion,
  type PublishingAiBoundary,
} from "../publishing-ai.js";
import type { PublishingAdapters } from "../publishing-browser.js";
import {
  claimCollectedProducts,
  confirmPlacementTaskCategory,
  listPlacementTasks,
} from "../publishing-claims.js";
import {
  addDraftMedia,
  addPlatformDraftDetailMedia,
  readPlatformDraftAiMediaFile,
  readPlatformDraftGeneratedMediaFile,
  readPlatformDraftMediaFile,
} from "../publishing-draft-media.js";
import { getDraft, listDraftRevisions, listDrafts, saveDraftRevision } from "../publishing-drafts.js";
import { recordPublishingOperation } from "../publishing-operation-log.js";
import type { SelectionServiceConnection } from "../selection-service-client.js";
import { syncTargetStoreConnections } from "../store-connection-recovery.js";
import type { StoreServiceClient } from "../store-service-client.js";
import { PublishingRequestError } from "../target-store.js";
import { asObject, readBinaryBody, readJsonBody, requireIdempotencyKey } from "./helpers.js";

export interface PublishingDraftRouteDeps {
  database: SchemaDatabase;
  appDb: AppDatabase;
  dataDir: string;
  adapters: PublishingAdapters;
  collectionPort?: CollectionServiceConnection;
  selectionPort?: SelectionServiceConnection;
  storePort?: StoreServiceClient;
  ai?: PublishingAiBoundary;
  categoryAi?: PlatformDraftAiBoundary;
  imageGenConfigured?: boolean;
  batchPublishExecuteInline?: boolean;
  now: () => Date;
}

export function createPublishingDraftRoutes(deps: PublishingDraftRouteDeps) {
  const handleListPlatformProducts = async (c: Context) => {
    const platform = c.req.query("platform") ?? null;
    const view = c.req.query("view") ?? null;
    const items =
      view === "claims"
        ? await listPlatformProductClaims(deps.database, platform)
        : view === "summary"
          ? await listPlatformProductSummaries(deps.database, platform)
          : view === "list"
            ? await listPlatformProductListItems(deps.database, platform)
            : await listPlatformProducts(deps.database, platform);
    return c.json({ items }, 200);
  };

  const handleClaims = async (c: Context, isDraftRoute: boolean) => {
    const idempotencyKey = requireIdempotencyKey(c);
    const result = await claimPlatformProducts(
      deps.database,
      await readJsonBody(c),
      idempotencyKey,
      deps.now(),
      deps.dataDir,
      deps.collectionPort,
      deps.selectionPort,
    );
    await recordPublishingOperation(
      deps.database,
      isDraftRoute ? "platform_drafts_claimed" : "platform_products_claimed",
      isDraftRoute ? "platform_draft_batch" : "platform_product_batch",
      idempotencyKey,
      { itemCount: result.items.length, idempotent: result.idempotent },
      deps.now(),
    );
    return c.json(result, result.idempotent ? 200 : 201);
  };

  const handlePad = async (c: Context, isPost: boolean, explicitDraftId?: string) => {
    const draftId = explicitDraftId ?? decodeURIComponent(c.req.param("draftId") ?? "");
    const draft = await getPlatformProduct(deps.database, draftId);
    const choice = isPost
      ? String((asObject(await readJsonBody(c)) as { choice?: unknown }).choice ?? "")
      : undefined;
    const { pad, ...status } = libraryPad(
      deps.dataDir,
      draft,
      choice,
      c.req.query("category") || undefined,
    );
    if (pad && c.req.query("preview") !== undefined) {
      const bytes = readFileSync(pad.assetRef);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { "content-type": pad.mimeType, "cache-control": "no-store" },
      });
    }
    return c.json({ ...status, name: pad?.name }, 200);
  };

  const handleCopyConfirm = async (c: Context, adoptAll: boolean) => {
    const draftId = decodeURIComponent(c.req.param("draftId") ?? "");
    const result = await confirmPlatformDraftCopy(deps.database, draftId, deps.now(), adoptAll);
    await recordPublishingOperation(
      deps.database,
      adoptAll ? "platform_draft_ai_manually_adopted" : "platform_draft_copy_confirmed",
      "platform_draft",
      draftId,
      {},
      deps.now(),
    );
    return c.json(result, 200);
  };

  const handleSaveProductRevision = async (c: Context, isDraftRoute: boolean) => {
    const id = decodeURIComponent(c.req.param(isDraftRoute ? "draftId" : "platformProductId") ?? "");
    const result = await savePlatformProductRevision(
      deps.database,
      id,
      await readJsonBody(c),
      deps.now(),
    );
    await recordPublishingOperation(
      deps.database,
      isDraftRoute ? "platform_draft_revision_saved" : "platform_product_revision_saved",
      isDraftRoute ? "platform_draft" : "platform_product",
      id,
      { version: (result as { version?: number }).version ?? 0 },
      deps.now(),
    );
    return c.json(result, 201);
  };

  return new Hono()
    // Platform Products & Drafts (static routes first)
    .get("/platform-products", handleListPlatformProducts)
    .get("/platform-drafts", handleListPlatformProducts)
    .post("/platform-drafts/batch-preflight", async (c) => {
      if (deps.storePort) {
        await syncTargetStoreConnections(deps.database, deps.storePort, {
          onlyDisconnected: true,
        }).catch(() => 0);
      }
      const result = await batchPreflightPlatformDrafts(
        deps.database,
        deps.dataDir,
        deps.adapters,
        await readJsonBody(c),
        deps.now(),
        deps.collectionPort,
        deps.selectionPort,
        deps.storePort,
      );
      return c.json(result, 200);
    })
    .post("/platform-drafts/batch-publish", async (c) => {
      const idempotencyKey = requireIdempotencyKey(c);
      const body = await readJsonBody(c);
      if (!deps.batchPublishExecuteInline) {
        const requiredCapabilities = ["ziniao"] as const;
        const job = await enqueueJob(deps.appDb, {
          type: "publishing.batch.publish",
          capability: "ziniao",
          payload: {
            idempotencyKey,
            body,
            requiredCapabilities: [...requiredCapabilities],
          },
        });
        return c.json(
          {
            queued: true,
            jobId: job.id,
            idempotencyKey,
            status: job.status,
            requiredCapabilities: [...requiredCapabilities],
          },
          202,
        );
      }
      if (deps.storePort) {
        await syncTargetStoreConnections(deps.database, deps.storePort, {
          onlyDisconnected: true,
        }).catch(() => 0);
      }
      const result = await batchPublishPlatformDrafts(
        deps.database,
        deps.dataDir,
        deps.adapters,
        deps.collectionPort,
        body,
        idempotencyKey,
        deps.now(),
        deps.selectionPort,
        deps.storePort,
      );
      return c.json(
        {
          ...result.response,
          idempotent: result.idempotent,
        },
        result.idempotent ? 200 : 202,
      );
    })
    .post("/platform-products/claims", (c) => handleClaims(c, false))
    .post("/platform-drafts/claims", (c) => handleClaims(c, true))
    .post("/platform-drafts/batch-confirm-copy", async (c) => {
      const result = await batchConfirmPlatformDraftCopy(
        deps.database,
        await readJsonBody(c),
        deps.now(),
      );
      await recordPublishingOperation(
        deps.database,
        "platform_drafts_copy_batch_confirmed",
        "platform_draft_batch",
        "batch-confirm-copy",
        { confirmed: result.summary.confirmed, skipped: result.summary.skipped },
        deps.now(),
      );
      return c.json(result, 200);
    })
    .post("/platform-drafts/batch-ai-images", async (c) => {
      const result = await batchRequestDraftImageGeneration(
        deps.database,
        await readJsonBody(c),
        deps.now(),
      );
      return c.json(result, 202);
    })
    // Pad library
    .get("/pad-library", (c) => {
      const draftId = c.req.query("draft")?.trim();
      if (draftId) return handlePad(c, false, draftId);
      return c.json({ path: libraryPath(deps.dataDir) }, 200);
    })
    .post("/pad-library", async (c) => {
      const draftId = c.req.query("draft")?.trim();
      if (draftId) return handlePad(c, true, draftId);
      const body = asObject(await readJsonBody(c));
      const path = String(body.path ?? "").trim();
      return c.json({ path: libraryPath(deps.dataDir, path) }, 200);
    })
    .post("/pad-library/upload", async (c) => {
      const body = asObject(await readJsonBody(c));
      if (
        typeof body.category !== "string" ||
        typeof body.filename !== "string" ||
        typeof body.base64 !== "string" ||
        !body.base64
      ) {
        throw new PublishingRequestError(
          "invalid_request",
          "请提供 category、filename 和 base64 图片内容。",
          400,
        );
      }
      const bytes = Buffer.from(body.base64, "base64");
      return c.json(
        uploadPadImage(deps.dataDir, {
          category: body.category,
          filename: body.filename,
          bytes,
        }),
        201,
      );
    })
    // Parameterized platform-drafts routes
    .get("/platform-drafts/:draftId/pad", (c) => handlePad(c, false))
    .post("/platform-drafts/:draftId/pad", (c) => handlePad(c, true))
    .post("/platform-drafts/:draftId/media", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const contentType = c.req.header("content-type")?.split(";")[0];
      const result = await addPlatformDraftDetailMedia(deps.database, deps.dataDir, draftId, {
        colorValueId: c.req.query("colorValueId") ?? "",
        body: await readBinaryBody(c),
        declaredMimeType: contentType,
        now: deps.now(),
      });
      await recordPublishingOperation(
        deps.database,
        "platform_draft_media_uploaded",
        "platform_draft",
        draftId,
        {
          colorValueId: result.media.colorValueId ?? "",
          sourceResourceId: result.media.sourceResourceId,
          version: Number(result.draft.version),
        },
        deps.now(),
      );
      return c.json(result, 201);
    })
    .get("/platform-drafts/:draftId/media/:resourceId", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const resourceId = decodeURIComponent(c.req.param("resourceId"));
      const file = await readPlatformDraftMediaFile(deps.database, deps.dataDir, draftId, resourceId);
      return new Response(new Uint8Array(file.bytes), {
        status: 200,
        headers: {
          "content-type": file.contentType,
          "cache-control": "private, max-age=3600",
        },
      });
    })
    .get("/platform-drafts/:draftId/media-classification", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      return c.json(await draftMediaClassificationJob(deps.database, draftId), 200);
    })
    .post("/platform-drafts/:draftId/media-classification", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      return c.json(await draftMediaClassificationJob(deps.database, draftId, deps.now()), 202);
    })
    .post("/platform-drafts/:draftId/generated-media/swatch", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const updated = await updatePlatformDraftSwatch(
        deps.database,
        deps.dataDir,
        draftId,
        await readJsonBody(c),
        deps.now(),
        deps.collectionPort,
      );
      await recordPublishingOperation(
        deps.database,
        "platform_draft_swatch_updated",
        "platform_draft",
        draftId,
        {
          colorValueId: updated.colorValueId,
          color: updated.swatch.color ?? null,
        },
        deps.now(),
      );
      return c.json(updated, 200);
    })
    .get("/platform-drafts/:draftId/generated-media", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const file = await readPlatformDraftGeneratedMediaFile(
        deps.database,
        deps.dataDir,
        draftId,
        c.req.query("colorValueId") ?? "",
        c.req.query("slot") ?? "",
        deps.collectionPort,
      );
      return new Response(new Uint8Array(file.bytes), {
        status: 200,
        headers: {
          "content-type": file.contentType,
          "cache-control": "private, max-age=3600",
        },
      });
    })
    .post("/platform-drafts/:draftId/ai-images", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const result = await requestDraftImageGeneration(
        deps.database,
        draftId,
        await readJsonBody(c),
        deps.now(),
        { requireConfigured: deps.imageGenConfigured !== true },
      );
      return c.json(
        {
          draft: await getPlatformProduct(deps.database, draftId),
          candidates: result.candidates,
          jobIds: result.jobIds,
        },
        202,
      );
    })
    .get("/platform-drafts/:draftId/ai-images/:candidateId", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const candidateId = decodeURIComponent(c.req.param("candidateId"));
      const file = await readPlatformDraftAiMediaFile(deps.database, deps.dataDir, draftId, candidateId);
      return new Response(new Uint8Array(file.bytes), {
        status: 200,
        headers: {
          "content-type": file.contentType,
          "cache-control": "private, max-age=3600",
        },
      });
    })
    .post("/platform-drafts/:draftId/ai-images/:candidateId/apply", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const candidateId = decodeURIComponent(c.req.param("candidateId"));
      const body = asObject(await readJsonBody(c));
      const draft = await applyAiGeneratedMediaCandidate(deps.database, draftId, candidateId, deps.now(), {
        ...(body.targetSlot === "detail" || body.targetSlot === "square"
          ? { targetSlot: body.targetSlot }
          : {}),
        ...(body.position === "first" || body.position === "append" ? { position: body.position } : {}),
      });
      await recordPublishingOperation(
        deps.database,
        "platform_draft_ai_image_applied",
        "platform_draft",
        draftId,
        { candidateId, version: Number(draft.version) },
        deps.now(),
      );
      return c.json(draft, 200);
    })
    .post("/platform-drafts/:draftId/ai-images/:candidateId/discard", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const candidateId = decodeURIComponent(c.req.param("candidateId"));
      const draft = await discardAiGeneratedMediaCandidate(deps.database, draftId, candidateId, deps.now());
      await recordPublishingOperation(
        deps.database,
        "platform_draft_ai_image_discarded",
        "platform_draft",
        draftId,
        { candidateId },
        deps.now(),
      );
      return c.json(draft, 200);
    })
    .post("/platform-drafts/:draftId/field-schema", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const body = asObject(await readJsonBody(c));
      if (body.categoryId !== undefined && typeof body.categoryId !== "string") {
        throw new PublishingRequestError("invalid_request", "Choose one terminal category.", 400);
      }
      const requestedCategoryId = typeof body.categoryId === "string" ? body.categoryId : undefined;
      const schemaOptions = {
        localOnly: body.localOnly === true,
        apiOnly: body.apiOnly === true,
        ...(deps.storePort ? { storeService: deps.storePort } : {}),
      };
      let fillResult: Awaited<ReturnType<typeof fillMissingRequiredFieldsWithAi>> | undefined;
      if (body.fillWithAi === true) {
        fillResult = await fillMissingRequiredFieldsWithAi(
          deps.database,
          deps.dataDir,
          deps.adapters,
          deps.collectionPort,
          draftId,
          deps.now(),
          deps.categoryAi,
          {
            ...schemaOptions,
            ...(requestedCategoryId ? { categoryId: requestedCategoryId } : {}),
          },
        );
      }
      const { schema: filledSchema, ...aiFill } = fillResult ?? {};
      const schema =
        filledSchema ??
        (await preparePlatformDraftFieldSchema(
          deps.database,
          deps.dataDir,
          deps.adapters,
          draftId,
          requestedCategoryId,
          deps.now(),
          deps.collectionPort,
          schemaOptions,
        ));
      return c.json(fillResult ? { ...schema, aiFill } : schema, 200);
    })
    .post("/platform-drafts/:draftId/copy/confirm", (c) => handleCopyConfirm(c, false))
    .post("/platform-drafts/:draftId/copy/adopt-all", (c) => handleCopyConfirm(c, true))
    .post("/platform-drafts/:draftId/copy/regenerate", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const { jobId, reused } = await requestDraftCopyRegeneration(deps.database, draftId, deps.now());
      if (!reused) {
        await recordPublishingOperation(
          deps.database,
          "platform_draft_copy_requested",
          "platform_draft",
          draftId,
          { jobId },
          deps.now(),
        );
      }
      return c.json({ ...(await getPlatformProduct(deps.database, draftId)), jobId }, 202);
    })
    .post("/platform-drafts/:draftId/category-resolution", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const body = asObject(await readJsonBody(c));
      const result = await resolveCategoryForPlatformProduct(
        deps.database,
        deps.dataDir,
        deps.adapters,
        deps.collectionPort,
        draftId,
        deps.now(),
        deps.categoryAi,
        {
          ...(body.refreshCatalog === true ? { refreshCatalog: true } : {}),
          ...(body.localOnly === true ? { syncCatalog: false } : {}),
          ...(body.rerun === true ? { rerun: true } : {}),
          ...(body.force === true ? { force: true } : {}),
        },
      );
      await recordPublishingOperation(
        deps.database,
        "platform_draft_category_resolved",
        "platform_draft",
        draftId,
        {
          confidence: result.resolution.confidence,
          selectedCategoryId: result.resolution.selectedCategoryId ?? null,
          candidateCount: result.resolution.candidates.length,
        },
        deps.now(),
        result.resolution.selectedCategoryId ? "succeeded" : "failed",
      );
      return c.json(result, 200);
    })
    .post("/platform-drafts/:draftId/preflight", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      if (deps.storePort) {
        await syncTargetStoreConnections(deps.database, deps.storePort, {
          onlyDisconnected: true,
        }).catch(() => 0);
      }
      const result = await preflightPlatformDraft(
        deps.database,
        deps.dataDir,
        deps.adapters,
        draftId,
        await readJsonBody(c),
        deps.now(),
        deps.collectionPort,
        { selectionService: deps.selectionPort, storeService: deps.storePort },
      );
      await recordPublishingOperation(
        deps.database,
        "platform_draft_preflighted",
        "platform_draft",
        draftId,
        {
          storeCount: result.items.length,
          successCount: result.items.filter((item) => item.ok).length,
        },
        deps.now(),
        result.items.some((item) => !item.ok) ? "failed" : "succeeded",
      );
      return c.json(result, 200);
    })
    .post("/platform-drafts/:draftId/publish", async (c) => {
      const body = await readJsonBody(c);
      const idempotencyKey = requireIdempotencyKey(c, body);
      const draftId = decodeURIComponent(c.req.param("draftId"));
      if (deps.storePort) {
        await syncTargetStoreConnections(deps.database, deps.storePort, {
          onlyDisconnected: true,
        }).catch(() => 0);
      }
      const result = await publishPlatformDraft(
        deps.database,
        deps.dataDir,
        deps.adapters,
        deps.collectionPort,
        draftId,
        body,
        idempotencyKey,
        deps.now(),
        deps.selectionPort,
        deps.storePort,
      );
      await recordPublishingOperation(
        deps.database,
        "platform_draft_published",
        "platform_draft",
        draftId,
        {
          storeCount: result.response.items.length,
          successCount: result.response.items.filter((item: { ok: boolean }) => item.ok).length,
          idempotent: result.idempotent,
        },
        deps.now(),
        result.response.items.some((item: { ok: boolean }) => !item.ok) ? "failed" : "succeeded",
      );
      return c.json(result.response, result.idempotent ? 200 : 202);
    })
    .post("/platform-drafts/:draftId/revisions", (c) => handleSaveProductRevision(c, true))
    .get("/platform-drafts/:draftId", async (c) => {
      return c.json(
        await getPlatformProduct(deps.database, decodeURIComponent(c.req.param("draftId"))),
        200,
      );
    })
    // Platform Products routes
    .post("/platform-products/:platformProductId/placements", async (c) => {
      const idempotencyKey = requireIdempotencyKey(c);
      const platformProductId = decodeURIComponent(c.req.param("platformProductId"));
      const result = await dispatchPlatformProduct(
        deps.database,
        platformProductId,
        await readJsonBody(c),
        idempotencyKey,
        deps.now(),
        deps.dataDir,
        deps.collectionPort,
      );
      await recordPublishingOperation(
        deps.database,
        "platform_product_dispatched",
        "platform_product",
        platformProductId,
        {},
        deps.now(),
      );
      return c.json(result, result.idempotent ? 200 : 201);
    })
    .delete("/platform-products/:platformProductId/placements/:storeId", async (c) => {
      const platformProductId = decodeURIComponent(c.req.param("platformProductId"));
      const storeId = decodeURIComponent(c.req.param("storeId"));
      const result = await deletePlatformProductPlacement(
        deps.database,
        deps.dataDir,
        platformProductId,
        storeId,
      );
      await recordPublishingOperation(
        deps.database,
        "platform_product_placement_deleted",
        "platform_product",
        platformProductId,
        { storeId },
        deps.now(),
      );
      return c.json(result, 200);
    })
    .post("/platform-products/:platformProductId/revisions", (c) => handleSaveProductRevision(c, false))
    .get("/platform-products/:platformProductId", async (c) => {
      return c.json(
        await getPlatformProduct(deps.database, decodeURIComponent(c.req.param("platformProductId"))),
        200,
      );
    })
    .delete("/platform-products/:platformProductId", async (c) => {
      const platformProductId = decodeURIComponent(c.req.param("platformProductId"));
      const result = await deletePlatformProduct(deps.database, platformProductId, deps.dataDir);
      await recordPublishingOperation(
        deps.database,
        "platform_product_deleted",
        "platform_product",
        platformProductId,
        {},
        deps.now(),
      );
      return c.json(result, 200);
    })
    // Legacy Drafts, Placement Tasks & AI Suggestions
    .get("/drafts", async (c) => {
      return c.json(
        {
          items: await listDrafts(deps.database, {
            storeId: c.req.query("storeId") ?? null,
            status: c.req.query("status") ?? null,
            categoryId: c.req.query("categoryId") ?? null,
            issue: c.req.query("issue") ?? null,
            limit: Number(c.req.query("limit") ?? "100"),
          }),
        },
        200,
      );
    })
    .get("/placement-tasks", async (c) => {
      return c.json(
        { items: await listPlacementTasks(deps.database, Number(c.req.query("limit") ?? "100")) },
        200,
      );
    })
    .post("/claims", async (c) => {
      const idempotencyKey = requireIdempotencyKey(c);
      const result = await claimCollectedProducts(
        deps.database,
        await readJsonBody(c),
        idempotencyKey,
        deps.now(),
        deps.dataDir,
        deps.collectionPort,
      );
      const failureCount = result.items.filter((item: { ok: boolean }) => !item.ok).length;
      await recordPublishingOperation(
        deps.database,
        "products_claimed",
        "claim_batch",
        idempotencyKey,
        {
          itemCount: result.items.length,
          successCount: result.items.length - failureCount,
          failureCount,
          idempotent: result.idempotent,
        },
        deps.now(),
        failureCount ? "failed" : "succeeded",
      );
      return c.json(result, result.idempotent ? 200 : 201);
    })
    .post("/placement-tasks/:taskId/category", async (c) => {
      const taskId = decodeURIComponent(c.req.param("taskId"));
      const result = await confirmPlacementTaskCategory(
        deps.database,
        taskId,
        await readJsonBody(c),
        deps.now(),
        deps.dataDir,
        deps.collectionPort,
      );
      await recordPublishingOperation(
        deps.database,
        "placement_category_confirmed",
        "placement_task",
        taskId,
        { draftId: result.draftId },
        deps.now(),
      );
      return c.json(result, 201);
    })
    .post("/drafts/:draftId/ai-suggestions/:suggestionId/accept", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const suggestionId = decodeURIComponent(c.req.param("suggestionId"));
      const result = await acceptAiSuggestion(deps.database, draftId, suggestionId, deps.now());
      await recordPublishingOperation(
        deps.database,
        "ai_suggestion_accepted",
        "draft",
        draftId,
        {},
        deps.now(),
      );
      return c.json(result, 201);
    })
    .post("/drafts/:draftId/ai-suggestions/:suggestionId/reject", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const suggestionId = decodeURIComponent(c.req.param("suggestionId"));
      const result = await rejectAiSuggestion(deps.database, draftId, suggestionId);
      await recordPublishingOperation(
        deps.database,
        "ai_suggestion_rejected",
        "draft",
        draftId,
        {},
        deps.now(),
      );
      return c.json(result, 200);
    })
    .get("/drafts/:draftId/ai-suggestions", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      return c.json({ items: await listAiSuggestions(deps.database, draftId) }, 200);
    })
    .post("/drafts/:draftId/ai-suggestions", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const result = await createAiSuggestion(
        deps.database,
        deps.ai,
        draftId,
        await readJsonBody(c),
        deps.now(),
      );
      await recordPublishingOperation(
        deps.database,
        "ai_suggestion_created",
        "draft",
        draftId,
        {},
        deps.now(),
      );
      return c.json(result, 201);
    })
    .get("/drafts/:draftId/revisions", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      return c.json({ items: await listDraftRevisions(deps.database, draftId) }, 200);
    })
    .post("/drafts/:draftId/revisions", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const result = await saveDraftRevision(
        deps.database,
        draftId,
        await readJsonBody(c),
        deps.now(),
      );
      await recordPublishingOperation(
        deps.database,
        "draft_revision_saved",
        "draft",
        draftId,
        {
          version: Number((result.revision as { version?: unknown }).version ?? 0),
          status: String(result.status),
        },
        deps.now(),
      );
      return c.json(result, 201);
    })
    .post("/drafts/:draftId/media", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      const contentType = c.req.header("content-type")?.split(";")[0];
      const result = await addDraftMedia(
        deps.database,
        deps.dataDir,
        draftId,
        await readBinaryBody(c),
        contentType,
        deps.now(),
      );
      await recordPublishingOperation(
        deps.database,
        "draft_media_uploaded",
        "draft",
        draftId,
        { version: Number(result.revision.version) },
        deps.now(),
      );
      return c.json(result, 201);
    })
    .get("/drafts/:draftId", async (c) => {
      const draftId = decodeURIComponent(c.req.param("draftId"));
      return c.json(await getDraft(deps.database, draftId), 200);
    });
}
