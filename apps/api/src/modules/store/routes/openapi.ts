import { isPublicationStep, type BrowserExecutionIdentity } from "@commerce/contracts";
import { Hono } from "hono";
import { StoreRequestError, type StoreErrorStatus } from "../errors.js";
import {
  computeTaskImageHash,
  imageCacheBucketForType,
  lookupStoreImageUrls,
  saveStoreImageUrls,
} from "../image-cache.js";
import {
  collectPublicationMediaTasks,
  mediaUploadKey,
  receiptId,
} from "../openapi/media.js";
import {
  consumeStorePublishQuota,
  isSheinQuotaExceededError,
  resolveStorePublishQuota,
} from "../publish-quotas.js";
import {
  deleteStoreOpenApiCredentials,
  getStore,
  getStoreOpenApiCredentials,
  saveStoreOpenApiCredentials,
} from "../stores.js";
import {
  isoDateTime,
  nonEmptyRouteParam,
  nonEmptyString,
  parseCn46BackfillPlan,
  parseFirstListing,
  parseStringRecord,
  readJsonBody,
  requireSheinOpenApiClient,
  requireStoreApi,
  validHttpUrl,
  type StoreRouteDeps,
} from "./helpers.js";

export function createStoreOpenApiRoutes(deps: StoreRouteDeps) {
  return new Hono()
    .get("/:storeId/openapi/authorize-url", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const sheinOpenApi = requireSheinOpenApiClient(deps);
      const redirectUrl = validHttpUrl(c.req.query("redirectUrl"), "redirectUrl");
      const state = c.req.query("state")?.trim() || `store:${store.storeId}`;
      return c.json(
        {
          storeId: store.storeId,
          environment: sheinOpenApi.env,
          redirectUrl,
          state,
          authorizeUrl: sheinOpenApi.buildAuthorizeUrl({ redirectUrl, state }),
        },
        200,
      );
    })
    .post("/:storeId/openapi/exchange-token", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const sheinOpenApi = requireSheinOpenApiClient(deps);
      const body = await readJsonBody<{ tempToken?: unknown }>(c);
      const tempToken = nonEmptyString(body.tempToken, "tempToken");
      const exchanged = await sheinOpenApi.exchangeTempToken(tempToken);
      const saved = await saveStoreOpenApiCredentials(
        deps.database,
        store.storeId,
        {
          openKeyId: exchanged.openKeyId,
          secretKey: exchanged.secretKey,
          environment: sheinOpenApi.env,
        },
        deps.now(),
      );
      return c.json(
        {
          ...saved,
          ...(exchanged.supplierId ? { supplierId: exchanged.supplierId } : {}),
        },
        200,
      );
    })
    .put("/:storeId/openapi/credentials", async (c) => {
      const storeId = c.req.param("storeId");
      const body = await readJsonBody<{
        openKeyId?: unknown;
        secretKey?: unknown;
        environment?: unknown;
      }>(c);
      const openKeyId = nonEmptyString(body.openKeyId, "openKeyId");
      const secretKey = nonEmptyString(body.secretKey, "secretKey");
      let environment: "prod" | "test";
      if (body.environment === undefined) {
        environment = deps.sheinOpenApi?.env ?? "prod";
      } else if (body.environment === "prod" || body.environment === "test") {
        environment = body.environment;
      } else {
        throw new StoreRequestError("invalid_request", "environment must be prod or test.", 400);
      }
      const saved = await saveStoreOpenApiCredentials(
        deps.database,
        storeId,
        { openKeyId, secretKey, environment },
        deps.now(),
      );
      return c.json(saved, 200);
    })
    .delete("/:storeId/openapi/credentials", async (c) => {
      const storeId = c.req.param("storeId");
      return c.json(await deleteStoreOpenApiCredentials(deps.database, storeId), 200);
    })
    .post("/:storeId/openapi/store-info", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const sheinOpenApi = requireSheinOpenApiClient(deps);
      const credentials = await getStoreOpenApiCredentials(deps.database, store.storeId);
      if (!credentials) {
        throw new StoreRequestError("openapi_not_authorized", "This store has no SHEIN OpenAPI credentials.", 409);
      }
      const info = await sheinOpenApi.queryStoreInfo(credentials);
      return c.json(
        {
          storeId: store.storeId,
          environment: credentials.environment,
          openKeyId: credentials.openKeyId,
          info,
        },
        200,
      );
    })
    .post("/:storeId/category-suggestions", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const api = await requireStoreApi(deps, store.storeId);
      const body = await readJsonBody<{
        url?: unknown;
        imagePath?: unknown;
        imageBase64?: unknown;
        imageFileName?: unknown;
        productInfo?: unknown;
      }>(c);
      const items = await api.client.suggestCategories(api.credentials, {
        ...(typeof body.url === "string" ? { url: body.url } : {}),
        ...(typeof body.imagePath === "string" ? { imagePath: body.imagePath } : {}),
        ...(typeof body.imageBase64 === "string" ? { imageBase64: body.imageBase64 } : {}),
        ...(typeof body.imageFileName === "string" ? { imageFileName: body.imageFileName } : {}),
        ...(typeof body.productInfo === "string" ? { productInfo: body.productInfo } : {}),
      });
      return c.json({ items }, 200);
    })
    .post("/:storeId/rules", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const body = await readJsonBody<{
        categoryId?: unknown;
        scope?: unknown;
        categoryLabel?: unknown;
      }>(c);
      if (typeof body.categoryId !== "string" || !body.categoryId) {
        throw new StoreRequestError("invalid_request", "Category ID is required.", 400);
      }
      if (body.scope !== undefined && body.scope !== "publication" && body.scope !== "catalog") {
        throw new StoreRequestError("invalid_request", "Scope must be publication or catalog.", 400);
      }
      if (body.categoryLabel !== undefined && typeof body.categoryLabel !== "string") {
        throw new StoreRequestError("invalid_request", "Category label must be a string.", 400);
      }
      const api = await requireStoreApi(deps, store.storeId);
      const result = await api.client.readRules(api.credentials, {
        categoryId: body.categoryId,
        ...(body.scope ? { scope: body.scope } : {}),
        ...(body.categoryLabel ? { categoryLabel: body.categoryLabel } : {}),
      });
      return c.json(result, 200);
    })
    .post("/:storeId/category-catalog", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const api = await requireStoreApi(deps, store.storeId);
      return c.json(await api.client.readCategories(api.credentials), 200);
    })
    .post("/:storeId/commerce/:kind", async (c) => {
      const kind = c.req.param("kind");
      if (kind !== "orders" && kind !== "returns") {
        throw new StoreRequestError("not_found", "Unsupported commerce resource.", 404);
      }
      const store = await getStore(deps.database, c.req.param("storeId"));
      const body = await readJsonBody<{ from?: unknown; to?: unknown; cursor?: unknown }>(c);
      const from = isoDateTime(body.from, "From");
      const to = isoDateTime(body.to, "To");
      if (Date.parse(from) > Date.parse(to)) {
        throw new StoreRequestError("invalid_request", "From must not be after to.", 400);
      }
      if (body.cursor !== undefined && typeof body.cursor !== "string") {
        throw new StoreRequestError("invalid_request", "Cursor must be a string.", 400);
      }
      const api = await requireStoreApi(deps, store.storeId);
      const query = { from, to, ...(body.cursor ? { cursor: body.cursor } : {}) };
      const page =
        kind === "orders"
          ? await api.client.readOrders(api.credentials, query)
          : await api.client.readReturns(api.credentials, query);
      return c.json(page, 200);
    })
    .post("/:storeId/maintenance/online-products", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const api = await requireStoreApi(deps, store.storeId);
      return c.json(await api.client.listOnlineProducts(api.credentials), 200);
    })
    .post("/:storeId/maintenance/online-products/:spu", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const spu = nonEmptyRouteParam(c.req.param("spu"), "SPU");
      const body = await readJsonBody<{ itemCode?: unknown }>(c);
      const itemCode = nonEmptyString(body.itemCode, "Item code");
      const api = await requireStoreApi(deps, store.storeId);
      return c.json(await api.client.readOnlineProduct(api.credentials, { spu, itemCode }), 200);
    })
    .post("/:storeId/maintenance/online-products/:spu/cn46", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const spu = nonEmptyRouteParam(c.req.param("spu"), "SPU");
      const plan = parseCn46BackfillPlan(await readJsonBody(c), spu);
      const api = await requireStoreApi(deps, store.storeId);
      return c.json(await api.client.submitCn46Backfill(api.credentials, plan), 200);
    })
    .post("/:storeId/publication-steps/:step", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const step = nonEmptyRouteParam(c.req.param("step"), "Step");
      if (!isPublicationStep(step)) {
        throw new StoreRequestError("invalid_publication_step", "Choose a supported browser publication step.", 400);
      }
      const body = await readJsonBody<{
        attemptId?: unknown;
        categoryId?: unknown;
        content?: unknown;
        submissionMode?: unknown;
        revisionId?: unknown;
        productCode?: unknown;
        platformProductId?: unknown;
        submittedAt?: unknown;
        openApiTarget?: unknown;
        reviewBatch?: { id: string; spus: string[] };
        mediaReceipts?: Record<string, string>;
        mediaBatchSize?: unknown;
        inlineMedia?: unknown;
        inlineImageHashes?: unknown;
      }>(c);
      if (
        typeof body.attemptId !== "string"
        || typeof body.categoryId !== "string"
        || typeof body.revisionId !== "string"
        || typeof body.productCode !== "string"
        || (body.submissionMode !== "manual" && body.submissionMode !== "automatic")
      ) {
        throw new StoreRequestError(
          "invalid_request",
          "Publication attempt, revision, product, category and mode are required.",
          400,
        );
      }
      const inlineMedia = parseStringRecord(body.inlineMedia);
      const inlineImageHashes = parseStringRecord(body.inlineImageHashes);
      const envMediaBatch = Number(process.env.SHEIN_OPENAPI_MEDIA_BATCH_SIZE);
      const requestedMediaBatch =
        typeof body.mediaBatchSize === "number" && Number.isFinite(body.mediaBatchSize)
          ? body.mediaBatchSize
          : envMediaBatch;
      const mediaBatchSize =
        Number.isFinite(requestedMediaBatch) && requestedMediaBatch >= 1
          ? Math.min(8, Math.trunc(requestedMediaBatch))
          : 4;

      const api = await requireStoreApi(deps, store.storeId);
      if (body.openApiTarget !== undefined && body.openApiTarget !== `openapi:${api.credentials.openKeyId}`) {
        throw new StoreRequestError(
          "store_identity_mismatch",
          "本次发布的 SHEIN API 授权已变更，请重新核对店铺。",
          409,
        );
      }
      const openApiIdentity: BrowserExecutionIdentity = {
        storeId: store.storeId,
        attemptId: body.attemptId,
        step,
        externalStoreId: "openapi",
        platformStoreId: store.platformStoreId,
        targetId: `openapi:${api.credentials.openKeyId}`,
        revisionId: body.revisionId,
        productCode: body.productCode,
      };
      try {
        let effectiveReceipts = body.mediaReceipts && body.openApiTarget ? { ...body.mediaReceipts } : undefined;
        let imageHashByKey: Record<string, string> | undefined;
        let taskEntries: Array<{ key: string; receiptKey: string; imageHash: string; imageType: number }> = [];
        if (step === "media_upload") {
          const tasks = collectPublicationMediaTasks(body.content);
          const computed = await Promise.all(
            tasks.map(async (task) => {
              const imageHash = await computeTaskImageHash(task.assetRef, inlineMedia, inlineImageHashes);
              if (!imageHash) return null;
              const key = mediaUploadKey(task);
              return { key, receiptKey: receiptId(key), imageHash, imageType: task.imageType };
            }),
          );
          taskEntries = computed.filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
          if (taskEntries.length) {
            imageHashByKey = Object.fromEntries(
              taskEntries.map((entry) => [entry.key, `${imageCacheBucketForType(entry.imageType)}:${entry.imageHash}`]),
            );
            const cachedUrls = await lookupStoreImageUrls(deps.database, store.storeId, taskEntries);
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
        const hadCacheProgress =
          step === "media_upload"
          && Object.keys(effectiveReceipts ?? {}).length > Object.keys(body.mediaReceipts ?? {}).length;
        const openApiResult = await api.client.runPublicationStep(api.credentials, {
          ...(body.openApiTarget
          && typeof body.reviewBatch?.id === "string"
          && Array.isArray(body.reviewBatch.spus)
          && body.reviewBatch.spus.every((spu) => typeof spu === "string")
            ? { reviewBatch: body.reviewBatch }
            : {}),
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
          await saveStoreImageUrls(deps.database, store.storeId, toPersist, deps.now());
        }
        if (
          step === "automatic_submission"
          && (openApiResult.state === "platform_processing" || openApiResult.state === "published")
        ) {
          await consumeStorePublishQuota(deps.database, store.storeId, deps.now());
        }
        return c.json(openApiResult, 200);
      } catch (error) {
        if (step === "automatic_submission" && isSheinQuotaExceededError(error)) {
          await resolveStorePublishQuota(
            deps.database,
            store.storeId,
            () => api.client.queryPublishQuota(api.credentials),
            deps.now(),
            { forceRefresh: true },
          ).catch(() => undefined);
        }
        if (error instanceof StoreRequestError) {
          throw new StoreRequestError(
            error.code,
            error.message,
            error.status as StoreErrorStatus,
            {
              identity: openApiIdentity,
              ...error.details,
            },
          );
        }
        throw error;
      }
    })
    .post("/:storeId/publication-form", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const body = await readJsonBody<{
        attemptId?: unknown;
        categoryId?: unknown;
        content?: unknown;
        submissionMode?: unknown;
        revisionId?: unknown;
        productCode?: unknown;
      }>(c);
      if (
        typeof body.attemptId !== "string"
        || typeof body.categoryId !== "string"
        || (body.submissionMode !== "manual" && body.submissionMode !== "automatic")
      ) {
        throw new StoreRequestError(
          "invalid_request",
          "Publication attempt, category and mode are required.",
          400,
        );
      }
      const api = await requireStoreApi(deps, store.storeId);
      const result = await api.client.stagePublicationForm(api.credentials, {
        storeId: store.storeId,
        platformStoreId: store.platformStoreId,
        attemptId: body.attemptId,
        categoryId: body.categoryId,
        content: body.content,
        ...(typeof body.revisionId === "string" ? { revisionId: body.revisionId } : {}),
        ...(typeof body.productCode === "string" ? { productCode: body.productCode } : {}),
      });
      return c.json(result, 200);
    })
    .post("/:storeId/publication-submit", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const body = await readJsonBody<{ attemptId?: unknown }>(c);
      if (typeof body.attemptId !== "string") {
        throw new StoreRequestError("invalid_request", "Publication attempt ID is required.", 400);
      }
      const api = await requireStoreApi(deps, store.storeId);
      try {
        const result = await api.client.submitStagedPublication(api.credentials, {
          attemptId: body.attemptId,
        });
        if (result.state === "platform_processing" || result.state === "published") {
          await consumeStorePublishQuota(deps.database, store.storeId, deps.now());
        }
        return c.json(result, 200);
      } catch (error) {
        if (isSheinQuotaExceededError(error)) {
          await resolveStorePublishQuota(
            deps.database,
            store.storeId,
            () => api.client.queryPublishQuota(api.credentials),
            deps.now(),
            { forceRefresh: true },
          ).catch(() => undefined);
        }
        throw error;
      }
    })
    .post("/:storeId/publication-status", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      const body = await readJsonBody<{
        platformProductId?: unknown;
        storeSkus?: unknown;
        title?: unknown;
        submittedAt?: unknown;
      }>(c);
      if (!Array.isArray(body.storeSkus) || typeof body.title !== "string") {
        throw new StoreRequestError("invalid_request", "Store SKUs and title are required.", 400);
      }
      const storeSkus = body.storeSkus.filter((sku): sku is string => typeof sku === "string");
      const api = await requireStoreApi(deps, store.storeId);
      const result = await api.client.syncPublicationStatus(api.credentials, {
        ...(typeof body.platformProductId === "string" ? { platformProductId: body.platformProductId } : {}),
        storeSkus,
        title: body.title,
        ...(typeof body.submittedAt === "string" ? { submittedAt: body.submittedAt } : {}),
      });
      return c.json(result, 200);
    })
    .post("/:storeId/first-listing/warehouse", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      if (store.platform !== "shein-us-marketplace") {
        throw new StoreRequestError("first_listing_store_invalid", "The store is not a SHEIN US store.", 409);
      }
      const api = await requireStoreApi(deps, store.storeId);
      const warehouses = await api.client.listWarehouses(api.credentials);
      return c.json(
        { exists: warehouses.some((warehouse) => warehouse.warehouseName === "零界限-美东JFK") },
        200,
      );
    })
    .post("/:storeId/first-listing", async (c) => {
      const store = await getStore(deps.database, c.req.param("storeId"));
      if (store.platform !== "shein-us-marketplace") {
        throw new StoreRequestError("first_listing_store_invalid", "The store is not a SHEIN US store.", 409);
      }
      const { target, action, quoteCents } = parseFirstListing(await readJsonBody(c));
      const api = await requireStoreApi(deps, store.storeId);
      if (
        target.openApiTarget !== undefined
        && target.openApiTarget !== `openapi:${api.credentials.openKeyId}`
      ) {
        throw new StoreRequestError(
          "store_identity_mismatch",
          "首次上架的店铺授权已变更，请核对后再继续。",
          409,
        );
      }
      if (action) {
        return c.json(
          { state: await api.client.applyFirstListing(api.credentials, target, action, quoteCents) },
          200,
        );
      }
      return c.json(await api.client.observeFirstListing(api.credentials, target), 200);
    });
}
