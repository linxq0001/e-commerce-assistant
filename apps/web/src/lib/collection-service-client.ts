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
  activeSnapshotId: string;
  archived: boolean;
  source: { platform: string; productId: string };
  title: { language: string; text: string };
  standardCategoryId: string;
  purchasePrice: { money: { amount: string; currency: string } } | null;
  skuCount: number;
  media: { assetRef: string; width: number; height: number };
  qualityIssues: Array<{ code: string; message: string }>;
}

export interface DuplicateHint {
  hintId: string;
  sourceProductIds: string[];
  products?: Array<{
    sourceProductId: string;
    platform: string;
    title: string;
    mediaAssetRef?: string;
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

export interface SnapshotHistoryEntry {
  snapshotId: string;
  supersedesSnapshotId: string | null;
  correctionReason: string | null;
  capturedAt: string;
}

export interface SharedProductDetails extends SharedProduct {
  snapshot: Record<string, unknown>;
}

export interface SnapshotComparison {
  fromSnapshotId: string;
  toSnapshotId: string;
  changedSections: string[];
  from: unknown;
  to: unknown;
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

export async function loadCollectionWorkspace(filters: CollectionWorkspaceFilters = {}) {
  try {
    const productQuery = new URLSearchParams({
      limit: "25",
      offset: String(filters.offset ?? 0),
    });
    const hintQuery = new URLSearchParams({
      limit: "9",
      offset: String(filters.hintOffset ?? 0),
    });
    for (const key of ["platform", "standardCategoryId", "qualityIssue", "archived"] as const) {
      const value = filters[key];
      if (value) productQuery.set(key, value);
    }
    const [connectionsResponse, batchesResponse, productsResponse, hintsResponse] =
      await Promise.all([
        collectionServiceFetch("/v1/collection-connections"),
        collectionServiceFetch("/v1/collection-batches?limit=12"),
        collectionServiceFetch(`/v1/shared-products?${productQuery}`),
        collectionServiceFetch(`/v1/duplicate-hints?${hintQuery}`),
      ]);
    if (
      !connectionsResponse.ok ||
      !batchesResponse.ok ||
      !productsResponse.ok ||
      !hintsResponse.ok
    ) {
      throw new Error("Collection service unavailable.");
    }
    const [connections, batches, products, hints] = await Promise.all([
      connectionsResponse.json(),
      batchesResponse.json(),
      productsResponse.json(),
      hintsResponse.json(),
    ]) as [
      { items: unknown[] },
      { items: unknown[] },
      { items: unknown[] },
      { items: unknown[] },
    ];
    return {
      available: true as const,
      connections: connections.items as CollectionConnection[],
      batches: batches.items as CollectionBatch[],
      products: (products.items as SharedProduct[]).slice(0, 24),
      hasNextPage: products.items.length > 24,
      duplicateHints: (hints.items as DuplicateHint[]).slice(0, 8),
      duplicateHintCount: Math.min(hints.items.length, 8),
      hasNextHintPage: hints.items.length > 8,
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
      products: [],
      hasNextPage: false,
      duplicateHints: [],
      duplicateHintCount: 0,
      hasNextHintPage: false,
    };
  }
}

export async function loadCollectionProduct(sourceProductId: string) {
  const encodedId = encodeURIComponent(sourceProductId);
  const [productResponse, historyResponse] = await Promise.all([
    collectionServiceFetch(`/v1/shared-products/${encodedId}`),
    collectionServiceFetch(`/v1/shared-products/${encodedId}/snapshots`),
  ]);
  if (!productResponse.ok || !historyResponse.ok) return undefined;
  const product = await productResponse.json() as SharedProductDetails;
  const historyBody = await historyResponse.json() as { items: SnapshotHistoryEntry[] };
  const history = historyBody.items;
  let comparison: SnapshotComparison | undefined;
  if (history.length >= 2) {
    const comparisonResponse = await collectionServiceFetch(
      `/v1/shared-products/${encodedId}/snapshot-comparison?from=${encodeURIComponent(history[1]!.snapshotId)}&to=${encodeURIComponent(history[0]!.snapshotId)}`,
    );
    if (comparisonResponse.ok) comparison = await comparisonResponse.json() as SnapshotComparison;
  }
  return { product, history, comparison };
}
