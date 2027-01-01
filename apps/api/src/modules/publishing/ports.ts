import { cloneShoeDraft } from "./shoe-content.js";
import { retryUpload } from "./publication-tasks.js";
import { verifiedShoePricing } from "../selection/shoe-publishing.js";
import { preflightPlatformDraft, confirmPlatformDraftStore, findConfirmedPlatformDraftStore } from "./platform-draft-publication.js";
import type { FirstListingAction, FirstListingTarget } from "@commerce/contracts";
import type { AppDatabase } from "../../db/pool.js";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { enqueueJob } from "../../jobs/queue.js";
import { readOrFetchCollectedResource } from "../collection/collected-product-store.js";
import {
  getSharedProduct,
  getSharedProductResource,
} from "../collection/shared-product-store.js";
import { getProductSelection, listProductSelections } from "../selection/product-selection.js";
import type { SelectionPublishingPort } from "../selection/ports.js";
import { StoreRequestError } from "../store/errors.js";
import {
  computeTaskImageHash,
  imageCacheBucketForType,
  lookupStoreImageUrls,
  saveStoreImageUrls,
} from "../store/image-cache.js";
import {
  collectPublicationMediaTasks,
  mediaUploadKey,
  receiptId,
} from "../store/openapi/media.js";
import type { SheinOpenApiClient } from "../store/openapi/types.js";
import {
  consumeStorePublishQuota,
  isSheinQuotaExceededError,
  resolveStorePublishQuota,
} from "../store/publish-quotas.js";
import {
  getStoreConnectionRecovery,
  startStoreConnectionRecovery,
} from "../store/recovery.js";
import {
  createStore,
  deleteStore,
  getStore,
  getStoreBrowserBinding,
  getStoreOpenApiCredentials,
  listStores,
  setStoreConnectionStatus,
} from "../store/stores.js";
import type {
  CollectedProduct,
  PublishingCollectionPort,
} from "./collection-service-import.js";
import { dollarsToCents, type FirstListingQuote } from "./first-listing-rules.js";
import { claimPlatformProducts } from "./platform-products.js";
import type {
  PlatformCategoryCatalog,
  PlatformPublicationObservation,
  PlatformRuleSet,
  PublishingAdapters,
  PublishingPlatformAdapter,
  TargetPlatform,
} from "./publishing-browser.js";
import type {
  PublishingSelectionPort,
  SelectionPrefill,
} from "./selection-service-client.js";
import type {
  StorePublishQuotaSnapshot,
  StoreServiceClient,
} from "./store-service-client.js";
import { PublishingRequestError } from "./target-store.js";

export function createInProcessPublishingCollectionPort(deps: {
  collectionDb: SchemaDatabase;
  mediaDir: string;
}): PublishingCollectionPort {
  return {
    async readCollectedProduct(sourceProductId) {
      const product = await getSharedProduct(deps.collectionDb, deps.mediaDir, sourceProductId);
      if (!product) return undefined;
      return product as unknown as CollectedProduct;
    },
    async readCollectedAssetBytes(sourceProductId, resourceRef) {
      const asset = await getSharedProductResource(deps.collectionDb, sourceProductId, resourceRef);
      if (!asset) return undefined;
      try {
        return await readOrFetchCollectedResource(deps.mediaDir, asset.storagePath, asset.sourceUrl);
      } catch {
        return undefined;
      }
    },
  };
}

function extractOfferId(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  return /\/offer\/(\d+)\.html/i.exec(url)?.[1];
}

export function createInProcessPublishingSelectionPort(deps: {
  selectionDb: SchemaDatabase;
}): PublishingSelectionPort {
  const unavailable = () =>
    new PublishingRequestError(
      "first_listing_selection_unavailable",
      "无法验证这份草稿的入选记录和当前定价方案。",
      409,
    );

  const extractQuote = (selected: {
    selectionId?: string;
    decision?: string;
    input?: { category?: string; productCode?: string };
    forwarder?: { forwarderId?: string };
    pricingPlans?: Array<{
      planId?: string;
      forwarderId?: string;
      name?: string;
      quoteUsd?: number;
      discountRate?: number;
      isCurrent?: boolean;
    }>;
  }): FirstListingQuote | undefined => {
    if (!selected.selectionId || selected.decision !== "selected") throw unavailable();
    if (selected.input?.category !== "women_shoes") return undefined;
    const forwarderId = selected.forwarder?.forwarderId;
    const [plan, duplicate] = (selected.pricingPlans ?? []).filter(
      (entry) => entry.isCurrent && entry.forwarderId === forwarderId,
    );
    const quoteCents = dollarsToCents(plan?.quoteUsd);
    if (!forwarderId || !plan?.planId || duplicate || quoteCents === undefined || quoteCents < 2) {
      throw new PublishingRequestError(
        "first_listing_quote_invalid",
        "入选商品实际使用的货代需要一套有效当前定价方案，美元报价须大于 0.01。",
        409,
      );
    }
    const discountRate =
      typeof plan.discountRate === "number"
      && Number.isFinite(plan.discountRate)
      && plan.discountRate > 0
      && plan.discountRate <= 1
        ? plan.discountRate
        : undefined;
    const planName = typeof plan.name === "string" && plan.name.trim() ? plan.name.trim() : undefined;
    return {
      selectionId: selected.selectionId,
      forwarderId,
      planId: plan.planId,
      quoteCents,
      ...(discountRate !== undefined ? { discountRate } : {}),
      ...(planName !== undefined ? { planName } : {}),
    };
  };

  return {
    async readFirstListingQuote(draftId, sourceProductId, productCode) {
      const scoped = await deps.selectionDb.queryOne<{id:string; quote:number; forwarder:string}>(`
        SELECT selection_id AS id, pricing_quote_usd AS quote, forwarder_id AS forwarder
        FROM product_selections WHERE publishing_result_json::jsonb->>'kind'='shoe-us-v1'
        AND publishing_result_json::jsonb->'stores' @> jsonb_build_array(jsonb_build_object('draftId',$1::text))
        AND source_product_id=$2 AND ${verifiedShoePricing}`,[draftId,sourceProductId]);
      if (scoped) {
        const selected = await getProductSelection(deps.selectionDb,scoped.id);
        const quote = selected && extractQuote(selected);
        if (!quote || quote.forwarderId!==scoped.forwarder || quote.quoteCents!==Math.round(scoped.quote*100)) throw unavailable();
        return quote;
      }
      const draftLookup = await listProductSelections(deps.selectionDb, {
        publishingDraftId: draftId,
        limit: 2,
      });
      if (draftLookup.items.length > 1 || (draftLookup.items.length === 1 && draftLookup.page.total !== 1)) {
        throw unavailable();
      }
      const linked = draftLookup.items[0];
      if (linked) {
        if (
          linked.publishing?.draftId !== draftId ||
          linked.publishing?.sourceProductId !== sourceProductId ||
          linked.publishing?.platform !== "shein-us-marketplace"
        ) {
          throw unavailable();
        }
        return extractQuote(linked);
      }
      if (!productCode) return undefined;
      const fallbackLookup = await listProductSelections(deps.selectionDb, {
        productCode,
        exactProductCode: productCode,
        decision: "selected",
        limit: 10,
      });
      const candidates = fallbackLookup.items;
      if (!candidates.length) return undefined;
      if (candidates.length === 1) {
        const item = candidates[0]!;
        if (
          item.publishing?.draftId ||
          item.publishing?.sourceProductId ||
          (item.collection?.sourceProductId && item.collection.sourceProductId !== sourceProductId) ||
          item.input?.productCode !== productCode
        ) {
          throw unavailable();
        }
        return extractQuote(item);
      }
      if (candidates.some((item) => item.input?.productCode !== productCode)) throw unavailable();
      const eligible = candidates.filter(
        (item) =>
          !item.publishing?.draftId &&
          !item.publishing?.sourceProductId &&
          (!item.collection?.sourceProductId || item.collection.sourceProductId !== sourceProductId),
      );
      if (!eligible.length) throw unavailable();
      const bySource = eligible.filter((item) => item.collection?.sourceProductId === sourceProductId);
      if (bySource.length === 1) return extractQuote(bySource[0]!);
      const quotes = eligible.map((item) => extractQuote(item));
      const womenShoesQuotes = quotes.filter((q): q is FirstListingQuote => q !== undefined);
      if (womenShoesQuotes.length === 0) return undefined;
      if (womenShoesQuotes.length !== eligible.length) throw unavailable();
      if (new Set(womenShoesQuotes.map((q) => q.quoteCents)).size !== 1) throw unavailable();
      return womenShoesQuotes[0];
    },

    async readSelectionPrefill(product): Promise<SelectionPrefill | undefined> {
      const productCode = product.source.productId?.trim();
      if (!productCode) return undefined;
      const result = await listProductSelections(deps.selectionDb, {
        productCode,
        limit: 20,
      });
      const matched = result.items.find(
        (item) =>
          item.collection?.sourceProductId === product.sourceProductId ||
          item.publishing?.sourceProductId === product.sourceProductId ||
          item.input?.productCode === productCode ||
          extractOfferId(item.input?.supplierProductUrl) === productCode,
      );
      if (!matched || typeof matched.selectionId !== "string" || !matched.selectionId) {
        return undefined;
      }
      const weightKg = typeof matched.input?.weightKg === "number" ? matched.input.weightKg : undefined;
      const weightGrams =
        weightKg !== undefined && Number.isFinite(weightKg) && weightKg > 0
          ? Math.round(weightKg * 1000)
          : undefined;
      if (weightGrams === undefined) return undefined;
      return {
        selectionId: matched.selectionId,
        weightGrams,
      };
    },
  };
}

function toPublishingStoreError(error: unknown, fallbackCode: string): never {
  if (error instanceof PublishingRequestError) throw error;
  if (error instanceof StoreRequestError) {
    const status =
      error.status === 400 || error.status === 404 || error.status === 409 || error.status === 422
        ? error.status
        : 409;
    throw new PublishingRequestError(error.code || fallbackCode, error.message, status);
  }
  throw new PublishingRequestError(
    fallbackCode,
    error instanceof Error ? error.message : "Store operation failed.",
    409,
  );
}

export function createInProcessPublishingStorePort(deps: {
  storeDb: SchemaDatabase;
  appDb: AppDatabase;
  sheinOpenApi?: SheinOpenApiClient;
  now: () => Date;
}): StoreServiceClient {
  const queryStoreQuota = async (
    storeId: string,
    forceRefresh: boolean,
  ): Promise<StorePublishQuotaSnapshot> => {
    try {
      const store = await getStore(deps.storeDb, storeId);
      const creds = await getStoreOpenApiCredentials(deps.storeDb, store.storeId);
      if (!deps.sheinOpenApi || !creds) {
        return { storeId: store.storeId, status: "unsupported" };
      }
      const quota = await resolveStorePublishQuota(
        deps.storeDb,
        store.storeId,
        () => deps.sheinOpenApi!.queryPublishQuota(creds),
        deps.now(),
        { forceRefresh },
      );
      return { status: "ok", ...quota };
    } catch (error) {
      return {
        storeId,
        status: "error",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const requireFirstListingApi = async (storeId: string, target: FirstListingTarget) => {
    try {
      const store = await getStore(deps.storeDb, storeId);
      if (store.platform !== "shein-us-marketplace") {
        throw new StoreRequestError("first_listing_store_invalid", "The store is not a SHEIN US store.", 409);
      }
      const credentials = await getStoreOpenApiCredentials(deps.storeDb, store.storeId);
      if (!deps.sheinOpenApi || !credentials) {
        throw new StoreRequestError(
          "shein_openapi_authorization_required",
          "请先在店铺管理中完成 SHEIN API 授权。",
          409,
        );
      }
      if (deps.sheinOpenApi.env !== credentials.environment) {
        throw new StoreRequestError("store_identity_mismatch", "SHEIN API 授权环境不一致。", 409);
      }
      if (
        target.openApiTarget !== undefined
        && target.openApiTarget !== `openapi:${credentials.openKeyId}`
      ) {
        throw new StoreRequestError(
          "store_identity_mismatch",
          "首次上架的店铺授权已变更，请核对后再继续。",
          409,
        );
      }
      return { client: deps.sheinOpenApi, credentials };
    } catch (error) {
      return toPublishingStoreError(error, "first_listing_browser_unavailable");
    }
  };

  return {
    ...(deps.sheinOpenApi
      ? {
          async observeFirstListing(storeId: string, target: FirstListingTarget) {
            const { client, credentials } = await requireFirstListingApi(storeId, target);
            try {
              return await client.observeFirstListing(credentials, target);
            } catch (error) {
              return toPublishingStoreError(error, "first_listing_browser_unavailable");
            }
          },
          async applyFirstListing(
            storeId: string,
            target: FirstListingTarget,
            action: FirstListingAction,
            quoteCents?: number,
          ) {
            const { client, credentials } = await requireFirstListingApi(storeId, target);
            try {
              return await client.applyFirstListing(credentials, target, action, quoteCents);
            } catch (error) {
              return toPublishingStoreError(error, "first_listing_browser_unavailable");
            }
          },
        }
      : {}),
    async readPublishQuotas(storeIds, options = {}) {
      if (!storeIds.length) return [];
      const stores = await listStores(deps.storeDb);
      const byId = new Set(stores.map((s) => s.storeId));
      const targets = storeIds.filter((id) => byId.has(id));
      return await Promise.all(
        targets.map((storeId) => queryStoreQuota(storeId, options.refresh === true)),
      );
    },

    async readPublishQuota(storeId, options = {}) {
      return await queryStoreQuota(storeId, options.refresh === true);
    },

    async refreshPublishQuota(storeId) {
      return await queryStoreQuota(storeId, true);
    },

    async consumePublishQuota(storeId) {
      await consumeStorePublishQuota(deps.storeDb, storeId, deps.now()).catch(() => undefined);
    },

    async verifyFirstListingWarehouse(storeId) {
      const creds = await getStoreOpenApiCredentials(deps.storeDb, storeId);
      if (!deps.sheinOpenApi || !creds) {
        throw new PublishingRequestError(
          "first_listing_warehouse_unverified",
          "未能验证店铺的 JFK 仓库。",
          409,
        );
      }
      const warehouses = await deps.sheinOpenApi.listWarehouses(creds);
      return warehouses.some(
        (warehouse) =>
          warehouse.warehouseCode?.toUpperCase().includes("JFK") ||
          warehouse.warehouseName?.toUpperCase().includes("JFK"),
      );
    },

    async createStore(body, idempotencyKey, storeId) {
      try {
        return await createStore(
          deps.storeDb,
          { ...(body as Record<string, unknown>), storeId },
          idempotencyKey,
          deps.now(),
        );
      } catch (error) {
        return toPublishingStoreError(error, "store_service_rejected");
      }
    },

    async deleteStore(storeId) {
      try {
        await deleteStore(deps.storeDb, storeId);
      } catch (error) {
        if (error instanceof StoreRequestError && error.status === 404) return;
        toPublishingStoreError(error, "store_service_rejected");
      }
    },

    async setConnectionStatus(storeId, status) {
      try {
        await setStoreConnectionStatus(deps.storeDb, storeId, status);
      } catch (error) {
        if (error instanceof StoreRequestError && error.status === 404) return;
        toPublishingStoreError(error, "store_service_rejected");
      }
    },

    async startConnectionRecovery(storeId) {
      try {
        const ziniaoBinding = await getStoreBrowserBinding(deps.storeDb, storeId, "ziniao");
        const result = await startStoreConnectionRecovery(deps.storeDb, storeId, deps.now());
        await enqueueJob(deps.appDb, {
          type: "store.connection.recovery",
          capability: "ziniao",
          payload: {
            storeId,
            recoveryId: result.recovery.recoveryId,
            ...(ziniaoBinding
              ? {
                  externalStoreId: ziniaoBinding.externalStoreId,
                  ...(ziniaoBinding.externalStoreName
                    ? { externalStoreName: ziniaoBinding.externalStoreName }
                    : {}),
                }
              : {}),
          },
        });
        return {
          ...result.recovery,
          reused: result.reused,
        };
      } catch (error) {
        return toPublishingStoreError(error, "store_recovery_rejected");
      }
    },

    async readConnectionRecovery(storeId) {
      try {
        const store = await getStore(deps.storeDb, storeId);
        const [creds, recovery] = await Promise.all([
          getStoreOpenApiCredentials(deps.storeDb, storeId),
          getStoreConnectionRecovery(deps.storeDb, storeId),
        ]);
        return {
          connectionStatus: store.connectionStatus,
          openApiReady: Boolean(creds),
          recovery: recovery ?? null,
        };
      } catch (error) {
        if (error instanceof StoreRequestError && error.status === 404) return undefined;
        return toPublishingStoreError(error, "store_service_rejected");
      }
    },
  };
}

export function createInProcessCloudPublishingAdapters(deps: {
  storeDb: SchemaDatabase;
  sheinOpenApi?: SheinOpenApiClient;
  appDb?: AppDatabase;
  now: () => Date;
}): PublishingAdapters {
  const unavailable = (action: string): never => {
    void deps.appDb;
    throw new PublishingRequestError(
      "local_agent_required",
      `Publishing browser action "${action}" runs on local-agent workers.`,
      409,
    );
  };

  const requireOpenApiStore = async (storeId: string) => {
    const store = await getStore(deps.storeDb, storeId).catch((error) =>
      toPublishingStoreError(error, "store_service_rejected"),
    );
    const creds = await getStoreOpenApiCredentials(deps.storeDb, store.storeId);
    if (!deps.sheinOpenApi || !creds) {
      throw new PublishingRequestError(
        "local_agent_required",
        "Store does not have SHEIN OpenAPI credentials; browser publishing runs on local-agent.",
        409,
      );
    }
    if (deps.sheinOpenApi.env !== creds.environment) {
      throw new PublishingRequestError(
        "store_identity_mismatch",
        "SHEIN API 授权环境不一致。",
        409,
      );
    }
    return { store, creds, client: deps.sheinOpenApi };
  };

  const createUnsupportedPlatform = (platform: TargetPlatform): PublishingPlatformAdapter => ({
    platform,
    connect: async () => "needs_login",
    readRules: async () => unavailable("readRules"),
    readCategoryCatalog: async () => unavailable("readCategoryCatalog"),
    suggestCategories: async () => unavailable("suggestCategories"),
    fillAndVerify: async () => unavailable("fillAndVerify"),
    runPublicationStep: async () => unavailable("runPublicationStep"),
    submit: async () => unavailable("submit"),
    confirmAuthorization: async () => unavailable("confirmAuthorization"),
    syncStatus: async () => unavailable("syncStatus"),
  });

  const sheinAdapter: PublishingPlatformAdapter = {
    platform: "shein-us-marketplace",
    connect: async (input) => {
      try {
        const store = await getStore(deps.storeDb, input.storeId);
        const creds = await getStoreOpenApiCredentials(deps.storeDb, store.storeId);
        if (deps.sheinOpenApi && creds && deps.sheinOpenApi.env === creds.environment) {
          return "connected";
        }
        return store.connectionStatus === "connected" ? "connected" : "needs_login";
      } catch {
        return "needs_login";
      }
    },
    readRules: async (input) => {
      const { creds, client } = await requireOpenApiStore(input.storeId);
      try {
        const rules = await client.readRules(creds, {
          categoryId: input.categoryId,
          ...(input.scope ? { scope: input.scope } : {}),
          ...(input.categoryLabel ? { categoryLabel: input.categoryLabel } : {}),
        });
        return rules as unknown as PlatformRuleSet;
      } catch (error) {
        return toPublishingStoreError(error, "store_service_rejected");
      }
    },
    readCategoryCatalog: async (input) => {
      const { creds, client } = await requireOpenApiStore(input.storeId);
      try {
        const catalog = await client.readCategories(creds);
        return catalog as unknown as PlatformCategoryCatalog;
      } catch (error) {
        return toPublishingStoreError(error, "store_service_rejected");
      }
    },
    suggestCategories: async (input) => {
      const { creds, client } = await requireOpenApiStore(input.storeId);
      try {
        return await client.suggestCategories(creds, {
          ...(input.url ? { url: input.url } : {}),
          ...(input.imagePath ? { imagePath: input.imagePath } : {}),
          ...(input.productInfo ? { productInfo: input.productInfo } : {}),
        });
      } catch (error) {
        return toPublishingStoreError(error, "store_service_rejected");
      }
    },
    fillAndVerify: async (input) => {
      const { store, creds, client } = await requireOpenApiStore(input.storeId);
      try {
        return await client.stagePublicationForm(creds, {
          storeId: store.storeId,
          platformStoreId: store.platformStoreId,
          attemptId: input.attemptId ?? `legacy-${store.storeId}`,
          categoryId: input.categoryId,
          content: input.content,
          ...(input.revisionId ? { revisionId: input.revisionId } : {}),
          ...(input.productCode ? { productCode: input.productCode } : {}),
        });
      } catch (error) {
        return toPublishingStoreError(error, "store_service_rejected");
      }
    },
    runPublicationStep: async (input) => {
      const { store, creds, client } = await requireOpenApiStore(input.storeId);
      const expectedTarget = `openapi:${creds.openKeyId}`;
      if (input.openApiTarget !== undefined && input.openApiTarget !== expectedTarget) {
        return {
          state: "identity_mismatch",
          verified: false,
          reason: "本次发布的 SHEIN API 授权已变更，请重新核对店铺。",
        };
      }

      const envMediaBatch = Number(process.env.SHEIN_OPENAPI_MEDIA_BATCH_SIZE);
      const requestedMediaBatch =
        typeof input.mediaBatchSize === "number" && Number.isFinite(input.mediaBatchSize)
          ? input.mediaBatchSize
          : envMediaBatch;
      const mediaBatchSize =
        Number.isFinite(requestedMediaBatch) && requestedMediaBatch >= 1
          ? Math.min(8, Math.trunc(requestedMediaBatch))
          : 4;

      let effectiveReceipts = input.mediaReceipts && input.openApiTarget ? { ...input.mediaReceipts } : undefined;
      let imageHashByKey: Record<string, string> | undefined;
      let taskEntries: Array<{ key: string; receiptKey: string; imageHash: string; imageType: number }> = [];
      if (input.step === "media_upload") {
        const tasks = collectPublicationMediaTasks(input.content);
        const computed = await Promise.all(
          tasks.map(async (task) => {
            const imageHash = await computeTaskImageHash(task.assetRef);
            if (!imageHash) return null;
            const key = mediaUploadKey(task);
            return { key, receiptKey: receiptId(key), imageHash, imageType: task.imageType };
          }),
        );
        taskEntries = computed.filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
        if (taskEntries.length > 0) {
          imageHashByKey = Object.fromEntries(
            taskEntries.map((entry) => [
              entry.key,
              `${imageCacheBucketForType(entry.imageType)}:${entry.imageHash}`,
            ]),
          );
          const cachedUrls = await lookupStoreImageUrls(deps.storeDb, store.storeId, taskEntries);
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
        input.step === "media_upload"
        && Object.keys(effectiveReceipts ?? {}).length > Object.keys(input.mediaReceipts ?? {}).length;

      try {
        const result = await client.runPublicationStep(creds, {
          ...(input.openApiTarget && input.reviewBatch ? { reviewBatch: input.reviewBatch } : {}),
          ...(effectiveReceipts ? { mediaReceipts: effectiveReceipts } : {}),
          ...(input.step === "media_upload" ? { mediaBatchSize } : {}),
          ...(imageHashByKey ? { imageHashByKey } : {}),
          ...(hadCacheProgress ? { hadCacheProgress: true } : {}),
          storeId: store.storeId,
          platformStoreId: store.platformStoreId,
          attemptId: input.attemptId,
          step: input.step,
          categoryId: input.categoryId,
          content: input.content,
          submissionMode: input.submissionMode,
          revisionId: input.revisionId,
          productCode: input.productCode,
          ...(input.platformProductId ? { platformProductId: input.platformProductId } : {}),
          ...(input.submittedAt ? { submittedAt: input.submittedAt } : {}),
        });
        if (input.step === "media_upload" && result.mediaUpload?.receipts && taskEntries.length > 0) {
          const receipts = result.mediaUpload.receipts;
          const toPersist = taskEntries
            .filter((entry) => typeof receipts[entry.receiptKey] === "string" && receipts[entry.receiptKey]!.length > 0)
            .map((entry) => ({
              imageHash: entry.imageHash,
              imageType: entry.imageType,
              imageUrl: receipts[entry.receiptKey]!,
            }));
          await saveStoreImageUrls(deps.storeDb, store.storeId, toPersist, deps.now());
        }
        if (
          input.step === "automatic_submission"
          && (result.state === "platform_processing" || result.state === "published")
        ) {
          await consumeStorePublishQuota(deps.storeDb, store.storeId, deps.now());
        }
        return result;
      } catch (error) {
        if (input.step === "automatic_submission" && isSheinQuotaExceededError(error)) {
          await resolveStorePublishQuota(
            deps.storeDb,
            store.storeId,
            () => client.queryPublishQuota(creds),
            deps.now(),
            { forceRefresh: true },
          ).catch(() => undefined);
        }
        if (error instanceof StoreRequestError) {
          if (error.code === "store_identity_mismatch") {
            return { state: "identity_mismatch", verified: false, reason: error.message };
          }
          if (error.code === "store_connection_required") {
            return { state: "connection_required", verified: false, reason: error.code };
          }
          if (input.step !== "automatic_submission" && error.code === "shein_openapi_network_error") {
            return { state: "resource_timeout", verified: false, reason: error.message };
          }
          if (input.step === "automatic_submission" && error.code === "shein_openapi_rejected") {
            return { state: "submission_rejected", verified: false, reason: error.message };
          }
          return { state: "mismatch", verified: false, mismatches: [error.message] };
        }
        throw error;
      }
    },
    submit: async (input) => {
      const { store, creds, client } = await requireOpenApiStore(input.storeId);
      try {
        const result = await client.submitStagedPublication(creds, {
          attemptId: input.attemptId ?? `legacy-${store.storeId}`,
        });
        if (result.state === "platform_processing" || result.state === "published") {
          await consumeStorePublishQuota(deps.storeDb, store.storeId, deps.now());
        }
        return result as PlatformPublicationObservation;
      } catch (error) {
        if (isSheinQuotaExceededError(error)) {
          await resolveStorePublishQuota(
            deps.storeDb,
            store.storeId,
            () => client.queryPublishQuota(creds),
            deps.now(),
            { forceRefresh: true },
          ).catch(() => undefined);
        }
        if (error instanceof StoreRequestError && error.code === "shein_openapi_rejected") {
          return { state: "rejected", reason: error.message };
        }
        return {
          state: "result_unknown",
          reason: error instanceof Error ? error.message : "The OpenAPI submission result is unknown.",
        };
      }
    },
    confirmAuthorization: async () => unavailable("confirmAuthorization"),
    syncStatus: async (input) => {
      const { creds, client } = await requireOpenApiStore(input.storeId);
      try {
        return (await client.syncPublicationStatus(creds, {
          ...(input.platformProductId ? { platformProductId: input.platformProductId } : {}),
          storeSkus: input.storeSkus,
          title: input.title,
          ...(input.submittedAt ? { submittedAt: input.submittedAt } : {}),
        })) as PlatformPublicationObservation | { state: "not_found" };
      } catch {
        return { state: "not_found" };
      }
    },
  };

  return {
    "aliexpress-global": createUnsupportedPlatform("aliexpress-global"),
    "shein-us-marketplace": sheinAdapter,
  };
}

export function createNoopCloudPublishingAdapters(deps?: { appDb?: AppDatabase }): PublishingAdapters {
  const unavailable = (action: string): never => {
    void deps?.appDb;
    throw new PublishingRequestError(
      "local_agent_required",
      `Publishing browser action "${action}" runs on local-agent workers.`,
      409,
    );
  };
  const create = (platform: TargetPlatform): PublishingPlatformAdapter => ({
    platform,
    connect: async () => "needs_login",
    readRules: async () => unavailable("readRules"),
    readCategoryCatalog: async () => unavailable("readCategoryCatalog"),
    suggestCategories: async () => unavailable("suggestCategories"),
    fillAndVerify: async () => unavailable("fillAndVerify"),
    runPublicationStep: async () => unavailable("runPublicationStep"),
    submit: async () => unavailable("submit"),
    confirmAuthorization: async () => unavailable("confirmAuthorization"),
    syncStatus: async () => unavailable("syncStatus"),
  });
  return {
    "aliexpress-global": create("aliexpress-global"),
    "shein-us-marketplace": create("shein-us-marketplace"),
  };
}

export function createInProcessSelectionPublishingPort(deps: {
  publishingDb: SchemaDatabase;
  dataDir: string;
  collectionPort: PublishingCollectionPort;
  selectionPort: PublishingSelectionPort;
  adapters?: PublishingAdapters;
  storePort?: StoreServiceClient;
  now: () => Date;
}): SelectionPublishingPort {
  return {
    async findShoeAttempt(draftId, storeId, revisionId) {
      return findConfirmedPlatformDraftStore(deps.publishingDb,draftId,storeId,`shoe-confirm:${draftId}:${revisionId}`);
    },
    async retryShoeUpload(attemptId) {
      await retryUpload(deps.publishingDb,attemptId);
    },
    async shoeAttempt(attemptId,storeId) {
      return deps.publishingDb.queryOne<{status:string;detail:string}>(
        `SELECT CASE WHEN status='failed' AND current_step='media_upload' AND submitted_at IS NULL
           AND binding_external_store_id='openapi' THEN 'upload_failed' ELSE status END AS status,
           COALESCE(platform_reason,status) AS detail FROM publication_attempts WHERE attempt_id=$1 AND store_id=$2`,
        [attemptId,storeId]);
    },
    async reviewShoeDraft(draftId,storeId,revisionId) {
      if (!deps.adapters || !deps.storePort) throw new Error("尚未配置发布服务");
      if (!revisionId) {
        const check = await preflightPlatformDraft(deps.publishingDb,deps.dataDir,deps.adapters,draftId,
          {storeIds:[storeId]},deps.now(),deps.collectionPort,{selectionService:deps.selectionPort,storeService:deps.storePort});
        const item = check.items[0]!;
        return {ok:item.ok,revisionId:check.revisionId,detail:item.ok?"预检通过，请核对版本后确认":item.issues.join("、") || item.detail || "预检失败"};
      }
      const key = `shoe-confirm:${draftId}:${revisionId}`;
      const item = await confirmPlatformDraftStore(deps.publishingDb, deps.dataDir, deps.collectionPort,
        draftId, revisionId, storeId, key, deps.now(), deps.selectionPort, deps.storePort,
        {shoeOperatorConfirmed:true}).catch(async (error:unknown) => {
          const attemptId = await findConfirmedPlatformDraftStore(deps.publishingDb,draftId,storeId,key);
          if (attemptId) return {ok:true,attemptId,issues:[],detail:"已提交"};
          if (error instanceof PublishingRequestError) return {ok:false,issues:[],detail:error.message,attemptId:undefined};
          throw error;
        });
      return {ok:item.ok,detail:item.ok?"已提交，等待回写":item.detail || item.issues.join("、") || "提交失败",
        ...(item.attemptId?{attemptId:item.attemptId}:{})};
    },
    async prepareShoeTemplate(sourceProductId,scope){
      const result=await claimPlatformProducts(deps.publishingDb,{sourceProductIds:[sourceProductId],platform:"shein-us-marketplace"},
        "shoe-template:"+scope.selectionId,deps.now(),deps.dataDir,deps.collectionPort,deps.selectionPort,{...scope,storeId:""});
      return String(result.items[0].platformProductId);
    },
    async claimPublishingDraft(sourceProductId, platform, idempotencyKey, scope) {
      if (scope) {
        const store = await deps.publishingDb.queryOne<{status:string}>(
          "SELECT connection_status AS status FROM target_stores WHERE store_id=$1 AND platform=$2",[scope.storeId,platform]);
        if (!store) throw new Error("未配置该美国站目标店铺");
        if (store.status!=="connected") throw new Error("请先登录并连接目标店铺");
        await this.prepareShoeTemplate!(sourceProductId,scope);
        return cloneShoeDraft(deps.publishingDb,scope,sourceProductId,platform,deps.now());
      }
      const result = (await claimPlatformProducts(
        deps.publishingDb,
        { sourceProductIds: [sourceProductId], platform },
        idempotencyKey,
        deps.now(),
        deps.dataDir,
        deps.collectionPort,
        deps.selectionPort,
        scope,
      )) as {
        items?: Array<Record<string, unknown>>;
      };
      const items = Array.isArray(result.items) ? result.items : [];
      return {
        items: items.map((item) => ({
          sourceProductId: String(item.sourceProductId ?? sourceProductId),
          platform: String(item.platform ?? platform),
          platformProductId: String(item.platformProductId ?? ""),
          draftId: String(item.draftId ?? item.platformProductId ?? ""),
          existing: Boolean(item.existing),
        })),
      };
    },
  };
}
