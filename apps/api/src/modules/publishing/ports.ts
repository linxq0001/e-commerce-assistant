import type { AppDatabase } from "../../db/pool.js";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { enqueueJob } from "../../jobs/queue.js";
import { readOrFetchCollectedResource } from "../collection/collected-product-store.js";
import {
  getSharedProduct,
  getSharedProductResource,
} from "../collection/shared-product-store.js";
import { listProductSelections } from "../selection/product-selection.js";
import type { SelectionPublishingPort } from "../selection/ports.js";
import { StoreRequestError } from "../store/errors.js";
import type { SheinOpenApiClient } from "../store/openapi/types.js";
import {
  consumeStorePublishQuota,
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
    pricingPlans?: Array<{ planId?: string; forwarderId?: string; quoteUsd?: number; isCurrent?: boolean }>;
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
    return {
      selectionId: selected.selectionId,
      forwarderId,
      planId: plan.planId,
      quoteCents,
    };
  };

  return {
    async readFirstListingQuote(draftId, sourceProductId, productCode) {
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

  return {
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
        const result = await startStoreConnectionRecovery(deps.storeDb, storeId, deps.now());
        await enqueueJob(deps.appDb, {
          type: "store.connection.recovery",
          capability: "ziniao",
          payload: { storeId, recoveryId: result.recovery.recoveryId },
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
  now: () => Date;
}): SelectionPublishingPort {
  return {
    async claimPublishingDraft(sourceProductId, platform, idempotencyKey) {
      const result = (await claimPlatformProducts(
        deps.publishingDb,
        { sourceProductIds: [sourceProductId], platform },
        idempotencyKey,
        deps.now(),
        deps.dataDir,
        deps.collectionPort,
        deps.selectionPort,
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
