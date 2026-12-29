import "server-only";
import { collectionServiceFetch, loadCollectionProduct } from "./collection-service-client";
import { readServiceConnection, serviceFetch } from "@/lib/service-client";

const publishingService = {
  apiPrefix: "/api/publishing",
} as const;

export interface CollectedProductSummary {
  sourceProductId: string;
  source: { platform: string; productId: string; canonicalUrl?: string; sourceCategory?: { name: string; path: string[] } };
  purchasePrice?: { money: { amount: string; currency: string } } | null;
  title: { language: string; text: string };
  imageCount: number;
  videoCount: number;
  resources: Array<{ resourceRef: string; kind: "image" | "video"; skcId: string | null }>;
}

export interface PublishingDraftReferences {
  platformProducts: Array<{
    platformProductId: string;
    draftId?: string;
    sourceProductId: string;
    platform: string;
    revisionId: string;
    version: number;
    status?: "ready" | "needs_input";
    validationIssues?: string[];
    fieldLabels?: Record<string, string>;
    createdAt?: string;
    revisionCreatedAt?: string;
    copyGeneration?: {
      status: "queued" | "running" | "pending_confirmation" | "confirmed" | "auto_confirmed" | "manual_confirmed" | "failed" | "stale";
      provider?: string;
      model?: string;
      reason?: string;
    };
    content: {
      sourceTitle?: string;
      productCode?: { value?: string; source?: string };
      title?: { value?: string; source?: string };
      description?: { value?: string; source?: string };
      copyGeneration?: {
        status: "queued" | "running" | "pending_confirmation" | "confirmed" | "auto_confirmed" | "manual_confirmed" | "failed" | "stale";
        provider?: string;
        model?: string;
        reason?: string;
      };
      categoryId?: string;
      categoryResolution?: {
        resolvedAt?: string;
        confidence?: "high" | "medium" | "low" | "none";
        source?: "rules" | "ai" | "platform_api";
        selectedCategoryId?: string;
        evidence?: string[];
        candidates?: Array<{
          categoryId: string;
          label: string;
          path?: string[];
          score?: number;
          reason?: string;
        }>;
      };
      dynamicFields?: Record<string, {
        value?: unknown;
        source?: string;
        evidenceRef?: string;
        confidence?: "high" | "medium" | "low";
        reason?: string;
      }>;
      defaults?: {
        shipFrom?: string;
        warehouse?: string;
        currency?: string;
        logisticsTemplate?: string;
        serviceTemplate?: string;
      };
      variantAxes?: Array<{
        axisCode?: string;
        sourceName?: string;
        platformAttributeId?: string;
        platformAttributeLabel?: string;
        values?: Array<{
          valueId?: string;
          sourceLabel?: string;
          platformValueId?: string;
          platformValueLabel?: string;
        }>;
      }>;
      skus?: Array<{
        sourceSkuId: string;
        name?: string;
        nameSource?: string;
        enabled?: boolean;
        inventory?: number;
        price?: { amount?: string; confirmed?: boolean } | null;
      }>;
      media?: Array<{
        assetRef?: string;
        sourceAssetRef?: string;
        sourceResourceId?: string;
        sourceRole?: string | null;
        colorValueId?: string;
        width?: number;
        height?: number;
      }>;
      generatedSkcMedia?: {
        version?: number;
        generatedAt?: string;
        colors?: Array<{
          colorValueId: string;
          square?: { assetRef?: string; width?: number; height?: number };
          swatch?: { assetRef?: string; width?: number; height?: number; color?: string };
        }>;
      };
      mediaClassification?: {
        version?: number;
        status?: "ready" | "unsupported" | "failed" | "pending";
        colorAxisCode?: string;
        completedAt?: string;
        reason?: string;
        method?: "heuristic" | "vision";
        model?: string;
        provider?: string;
      };
      /** 商品级包装数据：发布时按同一组数值填进每个 SKU 的包装字段。 */
      package?: {
        weightGrams?: number;
        dimensionsCm?: { length?: number; width?: number; height?: number };
        volumeCubicCm?: number;
        weightSource?: "collected_product" | "generated" | "manual";
        dimensionsSource?: "collected_product" | "generated" | "manual";
      };
    };
  }>;
  stores: Array<{
    storeId: string;
    platformStoreId: string;
    name: string;
    platform: string;
    connectionStatus: string;
    submissionMode: string;
    firstListingEnabled?: boolean;
    firstListingImmediate?: boolean;
    defaults: Record<string, string>;
  }>;
}

export interface PublishingStoreOption {
  storeId: string;
  name: string;
  platform: string;
  connectionStatus: string;
  submissionMode?: string;
  firstListingEnabled?: boolean;
  firstListingImmediate?: boolean;
  defaults?: Record<string, string>;
}

export type PlatformProduct = PublishingDraftReferences["platformProducts"][number];
export type PublishingStore = PublishingDraftReferences["stores"][number];

export interface PublishingOperation {
  operationId: string;
  service: string;
  action: string;
  result: string;
  targetType: string;
  targetId: string;
  details: Record<string, unknown>;
  occurredAt: string;
}

export interface PublishingDraftListData {
  available: boolean;
  platforms: string[];
  selectedPlatform: string;
  stores: PublishingStore[];
  platformProducts: Array<PlatformProduct & {
    sourceSummary?: Pick<CollectedProductSummary, "source" | "purchasePrice">;
  }>;
  claimableProducts: Array<{
    sourceProductId: string;
    sourcePlatform: string;
    sourceProductCode: string;
    title: string;
    imageResourceRef?: string;
  }>;
}

export function publishingServiceConnection() {
  return readServiceConnection(publishingService);
}

export async function loadPublishingStoreState(): Promise<{
  available: boolean;
  stores: PublishingStoreOption[];
}> {
  try {
    const response = await publishingServiceFetch("/v1/target-stores");
    if (!response.ok) return { available: false, stores: [] };
    const body = await response.json() as { items?: unknown };
    if (!Array.isArray(body.items)) return { available: true, stores: [] };
    return { available: true, stores: body.items.filter(isPublishingStoreOption) };
  } catch {
    return { available: false, stores: [] };
  }
}

export async function loadPublishingStoreOptions(): Promise<PublishingStoreOption[]> {
  return (await loadPublishingStoreState()).stores;
}

export interface CategoryCollectionSummary {
  platform: string;
  categoryCount: number;
  leafCount: number;
  supportedLeafCount: number;
  syncedAt?: string;
  truncated?: boolean;
  nodeCount?: number;
  readSource?: string;
  collection: {
    leafCount: number;
    collectedCount: number;
    pendingCount: number;
    failedCount: number;
  };
}

/** 本地类目树与字段方案的采集进度；读不到只代表发布服务暂时不可用。 */
export async function loadCategoryCollectionSummary(
  platform: string,
): Promise<CategoryCollectionSummary | undefined> {
  try {
    const response = await publishingServiceFetch(`/v1/category-catalogs/${encodeURIComponent(platform)}`);
    return response.ok ? await response.json() as CategoryCollectionSummary : undefined;
  } catch {
    return undefined;
  }
}

export async function loadPlatformProduct(platformProductId: string): Promise<PlatformProduct | undefined> {
  try {
    const response = await publishingServiceFetch(`/v1/platform-drafts/${encodeURIComponent(platformProductId)}`);
    if (!response.ok) return undefined;
    return await response.json() as PlatformProduct;
  } catch {
    return undefined;
  }
}

export async function loadPublishingDraftList(preferredPlatform?: string): Promise<PublishingDraftListData> {
  const fallbackPlatform = "shein-us-marketplace";
  try {
    const [products, stores, platformProducts] = await Promise.all([
      collectionServiceFetch("/v1/shared-products?limit=100&view=pool").catch(() => undefined),
      publishingServiceFetch("/v1/target-stores"),
      publishingServiceFetch("/v1/platform-drafts?view=list"),
    ]);
    if (!stores.ok || !platformProducts.ok) {
      throw new Error("Publishing service unavailable");
    }
    const [productBody, storeBody, platformProductBody] = await Promise.all([
      products?.ok ? products.json() : Promise.resolve({ items: [] }),
      stores.json(), platformProducts.json(),
    ]) as [{ items?: unknown }, { items?: unknown }, { items?: unknown }];
    const collected = Array.isArray(productBody.items) ? productBody.items as CollectedProductSummary[] : [];
    const allStores = Array.isArray(storeBody.items) ? storeBody.items as PublishingStore[] : [];
    const allDrafts = Array.isArray(platformProductBody.items)
      ? platformProductBody.items as PlatformProduct[] : [];
    const platforms = [...new Set([
      ...allStores.map((store) => store.platform),
      ...allDrafts.map((draft) => draft.platform),
      fallbackPlatform,
    ])];
    const selectedPlatform = preferredPlatform && platforms.includes(preferredPlatform)
      ? preferredPlatform : platforms[0] ?? fallbackPlatform;
    const selectedDrafts = allDrafts.filter((draft) => draft.platform === selectedPlatform);
    const sourceById = new Map(collected.map((product) => [product.sourceProductId, product]));
    const missingSourceIds = [...new Set(selectedDrafts
      .filter((draft) => !sourceById.has(draft.sourceProductId))
      .map((draft) => draft.sourceProductId))];
    if (missingSourceIds.length > 0) {
      let batchLoaded = false;
      try {
        const batchResponse = await collectionServiceFetch("/v1/shared-products/summaries", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sourceProductIds: missingSourceIds.slice(0, 500) }),
        });
        if (batchResponse.ok) {
          const body = await batchResponse.json() as {
            items?: Array<{
              sourceProductId: string;
              source: CollectedProductSummary["source"];
              title: CollectedProductSummary["title"];
              purchasePrice?: CollectedProductSummary["purchasePrice"];
            }>;
          };
          for (const item of body.items ?? []) {
            sourceById.set(item.sourceProductId, {
              sourceProductId: item.sourceProductId,
              source: item.source,
              title: item.title,
              ...(item.purchasePrice ? { purchasePrice: item.purchasePrice } : {}),
              imageCount: 0,
              videoCount: 0,
              resources: [],
            });
          }
          batchLoaded = true;
        }
      } catch {
        // Fall back to single-product reads below.
      }
      if (!batchLoaded) {
        for (let offset = 0; offset < missingSourceIds.length; offset += 4) {
          await Promise.all(missingSourceIds.slice(offset, offset + 4).map(async (sourceProductId) => {
            try {
              const loaded = await loadCollectionProduct(sourceProductId);
              if (loaded) sourceById.set(sourceProductId, loaded.product as CollectedProductSummary);
            } catch {
              // Keep the draft visible if its source details are unavailable.
            }
          }));
        }
      }
    }
    const claimedSourceIds = new Set(selectedDrafts.map((draft) => draft.sourceProductId));
    return {
      available: true,
      platforms,
      selectedPlatform,
      stores: allStores.filter((store) => store.platform === selectedPlatform),
      platformProducts: selectedDrafts.map((draft) => {
        const source = sourceById.get(draft.sourceProductId);
        return {
          ...draft,
          ...(source ? { sourceSummary: {
            source: source.source,
            ...(source.purchasePrice ? { purchasePrice: source.purchasePrice } : {}),
          } } : {}),
        };
      }),
      claimableProducts: collected.filter((product) => !claimedSourceIds.has(product.sourceProductId))
        .map((product) => {
          const poolMedia = (product as CollectedProductSummary & { media?: { resourceRef?: string } | null }).media;
          const imageResourceRef = poolMedia?.resourceRef
            ?? product.resources?.find((resource) => resource.kind === "image")?.resourceRef;
          return {
            sourceProductId: product.sourceProductId,
            sourcePlatform: product.source.platform,
            sourceProductCode: product.source.productId,
            title: product.title.text,
            ...(imageResourceRef ? { imageResourceRef } : {}),
          };
        }),
    };
  } catch {
    return {
      available: false,
      platforms: [fallbackPlatform],
      selectedPlatform: fallbackPlatform,
      stores: [],
      platformProducts: [],
      claimableProducts: [],
    };
  }
}

export async function loadPublishingDraftSummary(
  preferredPlatform = "shein-us-marketplace",
): Promise<{
  available: boolean;
  platformProducts: PlatformProduct[];
  stores: PublishingStore[];
}> {
  try {
    const [storesResponse, draftsResponse] = await Promise.all([
      publishingServiceFetch("/v1/target-stores"),
      publishingServiceFetch(`/v1/platform-drafts?platform=${encodeURIComponent(preferredPlatform)}&view=summary`),
    ]);
    if (!storesResponse.ok || !draftsResponse.ok) {
      return { available: false, platformProducts: [], stores: [] };
    }
    const [storeBody, draftBody] = await Promise.all([
      storesResponse.json(),
      draftsResponse.json(),
    ]) as [{ items?: unknown }, { items?: unknown }];
    const allStores = Array.isArray(storeBody.items) ? storeBody.items as PublishingStore[] : [];
    const platformProducts = Array.isArray(draftBody.items) ? draftBody.items as PlatformProduct[] : [];
    return {
      available: true,
      platformProducts,
      stores: allStores.filter((store) => store.platform === preferredPlatform),
    };
  } catch {
    return { available: false, platformProducts: [], stores: [] };
  }
}

export async function publishingServiceFetch(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  return serviceFetch(publishingService, path, init);
}

function isPublishingStoreOption(value: unknown): value is PublishingStoreOption {
  if (!value || typeof value !== "object") return false;
  const store = value as Record<string, unknown>;
  return typeof store.storeId === "string" &&
    typeof store.name === "string" &&
    typeof store.platform === "string" &&
    typeof store.connectionStatus === "string";
}
