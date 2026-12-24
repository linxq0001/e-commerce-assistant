import "server-only";
import { readServiceConnection, serviceFetch } from "@/lib/service-client";

const collectionService = {
  urlEnv: "COLLECTION_SERVICE_URL",
  tokenEnv: "COLLECTION_SERVICE_TOKEN",
  defaultUrl: "http://127.0.0.1:4101",
} as const;

export interface CollectionConnection {
  platform: "1688" | "shein" | "aliexpress";
  status: "connected" | "needs_login" | "not_connected";
  lastVerifiedAt: string | null;
}

export interface CollectionBatch {
  batchId: string;
  kind: string;
  status: string;
  discoveredCount: number;
  capped: boolean;
  discoveryStatus?: string | null;
  discoveryErrorCode?: string | null;
  discoveryErrorDetail?: string | null;
  counts: Record<string, number>;
  items: Array<{
    itemId: string;
    platform: string;
    status: string;
    submittedUrl: string;
    errorDetail: string | null;
  }>;
}

export interface SharedProduct {
  sourceProductId: string;
  archived: boolean;
  source: {
    platform: string;
    productId: string;
    canonicalUrl?: string;
    sourceCategory?: { name: string; path: string[] };
  };
  title: { language: string; text: string };
  standardCategoryId?: string | null;
  standardCategoryLabel?: string;
  attributes?: Array<{ name: string; value: string }>;
  purchasePrice: { money: { amount: string; currency: string } } | null;
  package?: PackageParameters | null;
  skuCount: number;
  imageCount: number;
  videoCount: number;
  media: { resourceRef: string; width: number | null; height: number | null } | null;
  resources: Array<{
    resourceId: string;
    resourceRef: string;
    kind: "image" | "video";
    role: "main" | "gallery" | "sku" | "detail" | null;
    skcId: string | null;
    width?: number | null;
    height?: number | null;
  }>;
  qualityIssues: Array<{ code: string; severity?: "warning" | "error"; message: string; resourceId?: string }>;
  collectedAt: string;
}

export interface PackageParameters {
  weightGrams?: number;
  dimensionsCm?: { length: number; width: number; height: number };
  volumeCubicCm?: number;
}

export interface DuplicateHint {
  hintId: string;
  sourceProductIds: string[];
  products?: Array<{
    sourceProductId: string;
    platform: string;
    title: string;
    mediaResourceRef?: string;
  }>;
  evidence: Array<{ signal: string; score?: number }>;
  decision: "pending" | "ignored" | "reviewed";
}

export interface CollectionWorkspaceFilters {
  platform?: string;
  standardCategoryId?: string;
  selectionStatus?: string;
  hintOffset?: number;
}

export interface SharedProductDetails extends Omit<SharedProduct, "purchasePrice"> {
  source: SharedProduct["source"] & {
    canonicalUrl?: string;
    submittedUrl?: string;
    sourceCategory?: { name: string; path: string[] };
  };
  attributes: Array<{ name: string; value: string }>;
  variants: {
    axes: Array<{ code: string; name?: string; values: Array<{ valueId: string; label: string }> }>;
    skus: Array<{
      sourceSkuId: string;
      enabled: boolean;
      selections: Array<{ axisCode: string; valueId: string }>;
      imageResourceIds?: string[];
      package?: PackageParameters;
    }>;
  };
  purchasePrice: {
    money: { amount: string; currency: string };
    basis?: string;
    observedAt?: string;
  } | null;
  collectedAt: string;
  evidence: Array<{
    evidenceId: string;
    kind: "html" | "json" | "network-response" | "binary";
    sourceUrl: string;
    evidenceRef: string;
    storagePath: string;
    mimeType: string;
    sha256: string;
    byteSize: number;
  }>;
}

export function collectionServiceConnection() {
  return readServiceConnection(collectionService);
}

export async function collectionServiceFetch(path: string, init?: RequestInit) {
  return serviceFetch(collectionService, path, init);
}

export async function loadCollectionWorkspace() {
  try {
    const [connectionsResponse, batchesResponse] =
      await Promise.all([
        collectionServiceFetch("/v1/collection-connections", { signal: AbortSignal.timeout(8_000) }),
        collectionServiceFetch("/v1/collection-batches?limit=12", { signal: AbortSignal.timeout(8_000) }),
      ]);
    if (!connectionsResponse.ok || !batchesResponse.ok) {
      throw new Error("Collection service unavailable.");
    }
    const [connections, batches] = await Promise.all([
      connectionsResponse.json(),
      batchesResponse.json(),
    ]) as [
      { items: unknown[] },
      { items: unknown[] },
    ];
    return {
      available: true as const,
      connections: connections.items as CollectionConnection[],
      batches: batches.items as CollectionBatch[],
    };
  } catch {
    return {
      available: false as const,
      connections: [
        { platform: "1688", status: "not_connected", lastVerifiedAt: null },
        { platform: "shein", status: "not_connected", lastVerifiedAt: null },
        { platform: "aliexpress", status: "not_connected", lastVerifiedAt: null },
      ] satisfies CollectionConnection[],
      batches: [],
    };
  }
}

export async function loadSharedProductPool(filters: CollectionWorkspaceFilters = {}) {
  try {
    const query = new URLSearchParams({ limit: "1000", view: "pool" });
    for (const key of ["platform", "standardCategoryId"] as const) {
      const value = filters[key];
      if (value) query.set(key, value);
    }
    const products: SharedProduct[] = [];
    for (;;) {
      query.set("offset", String(products.length));
      const response = await collectionServiceFetch(`/v1/shared-products?${query}`);
      if (!response.ok) throw new Error("Collection service unavailable.");
      const { items } = await response.json() as { items: SharedProduct[] };
      products.push(...items);
      if (items.length < 1000) break;
    }
    return { available: true as const, products };
  } catch {
    return { available: false as const, products: [] };
  }
}

export async function loadCollectionProduct(sourceProductId: string) {
  const encodedId = encodeURIComponent(sourceProductId);
  const response = await collectionServiceFetch(`/v1/shared-products/${encodedId}`);
  if (!response.ok) return undefined;
  return { product: await response.json() as SharedProductDetails };
}

export interface SelectionProductImage {
  sourceProductId: string;
  resourceRef: string;
  alt: string;
}

export interface SharedProductSummary {
  sourceProductId: string;
  source: {
    platform: string;
    productId: string;
    canonicalUrl?: string;
  };
  title: {
    text: string;
  };
  purchasePrice: { money: { amount: string; currency: string } } | null;
  mainImageResourceRef: string | null;
}

export async function loadSharedProductSummaries(
  sourceProductIds: string[],
): Promise<Map<string, SharedProductSummary> | null> {
  const ids = [...new Set(sourceProductIds.map((id) => id.trim()).filter(Boolean))];
  if (!ids.length) return new Map();

  const summaries = new Map<string, SharedProductSummary>();
  try {
    for (let offset = 0; offset < ids.length; offset += 500) {
      const response = await collectionServiceFetch("/v1/shared-products/summaries", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sourceProductIds: ids.slice(offset, offset + 500) }),
      });
      if (!response.ok) return null;
      const body = await response.json() as { items?: SharedProductSummary[] };
      for (const item of body.items ?? []) {
        summaries.set(item.sourceProductId, item);
      }
    }
    return summaries;
  } catch {
    return null;
  }
}

export async function loadSelectionProductImages(sourceProductIds: Array<string | null>): Promise<SelectionProductImage[]> {
  const ids = [...new Set(sourceProductIds.filter((sourceProductId): sourceProductId is string => Boolean(sourceProductId)))];
  if (!ids.length) return [];

  const summaries = await loadSharedProductSummaries(ids);
  if (summaries) {
    const images: SelectionProductImage[] = [];
    for (const sourceProductId of ids) {
      const summary = summaries.get(sourceProductId);
      if (summary?.mainImageResourceRef) {
        images.push({
          sourceProductId,
          resourceRef: summary.mainImageResourceRef,
          alt: summary.title.text,
        });
      }
    }
    return images;
  }

  const images = await Promise.all(ids.map(async (sourceProductId) => {
    try {
      const loaded = await loadCollectionProduct(sourceProductId);
      if (!loaded) return undefined;
      const resource = loaded.product.resources.find(({ kind, role }) => kind === "image" && role === "main")
        ?? loaded.product.resources.find(({ kind }) => kind === "image");
      return resource ? { sourceProductId, resourceRef: resource.resourceRef, alt: loaded.product.title.text } : undefined;
    } catch {
      return undefined;
    }
  }));
  return images.filter((image): image is SelectionProductImage => Boolean(image));
}
