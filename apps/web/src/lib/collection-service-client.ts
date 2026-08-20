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
  evidence: Array<{ signal: string; score?: number }>;
  decision: "pending" | "ignored" | "reviewed";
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
    const [connectionsResponse, batchesResponse, productsResponse, hintsResponse] =
      await Promise.all([
        collectionServiceFetch("/v1/collection-connections"),
        collectionServiceFetch("/v1/collection-batches?limit=12"),
        collectionServiceFetch("/v1/shared-products?limit=24"),
        collectionServiceFetch("/v1/duplicate-hints"),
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
      products: products.items as SharedProduct[],
      duplicateHints: hints.items as DuplicateHint[],
      duplicateHintCount: hints.items.length,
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
      duplicateHints: [],
      duplicateHintCount: 0,
    };
  }
}
