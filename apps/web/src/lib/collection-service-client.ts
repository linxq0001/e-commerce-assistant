import "server-only";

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
  source: { platform: string; productId: string };
  title: { language: string; text: string };
  standardCategoryId?: string | null;
  purchasePrice: { money: { amount: string; currency: string } } | null;
  skuCount: number;
  imageCount: number;
  videoCount: number;
  media: { resourceRef: string; width: number | null; height: number | null } | null;
  resources: Array<{ resourceId: string; resourceRef: string; kind: "image" | "video"; skcId: string | null }>;
  qualityIssues: Array<{ code: string; message: string }>;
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
  qualityIssue?: string;
  archived?: string;
  offset?: number;
  hintOffset?: number;
}

export interface SharedProductDetails extends Omit<SharedProduct, "purchasePrice"> {
  title: { language: string; text: string };
  attributes: unknown[];
  variants: Record<string, unknown>;
  purchasePrice: unknown;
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
  return {
    baseUrl: (process.env.COLLECTION_SERVICE_URL ?? "http://127.0.0.1:4101").replace(/\/$/, ""),
    token: process.env.COLLECTION_SERVICE_TOKEN ?? "",
  };
}

export async function collectionServiceFetch(path: string, init?: RequestInit) {
  const connection = collectionServiceConnection();
  return fetch(`${connection.baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${connection.token}`,
      ...init?.headers,
    },
    cache: "no-store",
  });
}

export async function loadCollectionWorkspace() {
  try {
    const [connectionsResponse, batchesResponse] =
      await Promise.all([
        collectionServiceFetch("/v1/collection-connections"),
        collectionServiceFetch("/v1/collection-batches?limit=12"),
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
    const productQuery = new URLSearchParams({
      limit: "25",
      offset: String(filters.offset ?? 0),
    });
    for (const key of ["platform", "standardCategoryId", "qualityIssue", "archived"] as const) {
      const value = filters[key];
      if (value) productQuery.set(key, value);
    }
    const response = await collectionServiceFetch(`/v1/shared-products?${productQuery}`);
    if (!response.ok) throw new Error("Collection service unavailable.");
    const body = await response.json() as { items?: unknown };
    const items = Array.isArray(body.items) ? body.items as SharedProduct[] : [];
    return {
      available: true as const,
      products: items.slice(0, 24),
      hasNextPage: items.length > 24,
    };
  } catch {
    return { available: false as const, products: [], hasNextPage: false };
  }
}

export async function loadCollectionProduct(sourceProductId: string) {
  const encodedId = encodeURIComponent(sourceProductId);
  const response = await collectionServiceFetch(`/v1/shared-products/${encodedId}`);
  if (!response.ok) return undefined;
  return { product: await response.json() as SharedProductDetails };
}
