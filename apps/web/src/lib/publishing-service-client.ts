import "server-only";
import { collectionServiceFetch } from "./collection-service-client";

export interface ImportedProductSummary {
  importedProductId: string;
  schemaVersion: string;
  source: { platform: string; productId: string };
  mediaCount: number;
  verification: "verified";
  assets: ImportedAsset[];
}

export interface ImportedAsset {
  assetRef: string;
  kind: "original-media" | "raw-evidence";
  sha256: string;
  byteSize: number;
  mimeType: string;
}

export interface PublishingWorkspaceData {
  available: boolean;
  products: ImportedProductSummary[];
  stores: Array<{
    storeId: string;
    name: string;
    platform: string;
    connectionStatus: string;
    submissionMode: string;
    defaults: Record<string, string>;
  }>;
  drafts: Array<{
    draftId: string;
    storeId: string;
    importedProductId: string;
    categoryId: string;
    status: string;
    version: number;
    content: {
      title?: { value?: string; source?: string };
      description?: { value?: string; source?: string };
      dynamicFields?: Record<string, { value?: unknown; source?: string }>;
      skus?: Array<{
        sourceSkuId?: string;
        storeSku?: string;
        storeSkuSource?: string;
        name?: string;
        nameSource?: string;
        enabled?: boolean;
        inventory?: number;
        inventorySource?: string;
        price?: { amount?: string; confirmed?: boolean } | null;
        priceSource?: string;
      }>;
      defaults?: Record<string, unknown>;
      defaultSources?: Record<string, string>;
      media?: Array<{ assetRef?: string; width?: number; height?: number }>;
      [key: string]: unknown;
    };
    dynamicFieldRules: Record<string, { required: boolean; options: string[] }>;
    ruleChanges: { latestRuleVersionId: string; addedFields: string[] } | null;
    suggestions: Array<{
      suggestionId: string;
      suggestion: { title?: string; description?: string };
    }>;
    revisions: Array<{
      version: number;
      contentHash: string;
      ruleVersionId: string;
      createdAt: string;
      content: {
        title?: { value?: string };
        description?: { value?: string };
      };
    }>;
  }>;
  placementTasks: Array<{
    taskId: string;
    importedProductId: string;
    storeId: string;
    categoryId: string | null;
    status: string;
    draftId: string | null;
    createdAt: string;
  }>;
  attempts: Array<{
    attemptId: string;
    draftId: string;
    storeId: string;
    status: string;
    submittedAt?: string;
    lastSyncedAt?: string;
  }>;
  operations: Array<{
    operationId: string;
    service: string;
    action: string;
    result: string;
    targetType: string;
    targetId: string;
    details: Record<string, unknown>;
    occurredAt: string;
  }>;
}

export interface OperationFilters {
  service?: string;
  action?: string;
  from?: string;
  to?: string;
  result?: string;
}

export interface PublishingWorkspaceFilters extends OperationFilters {
  draftStoreId?: string;
  draftStatus?: string;
  draftCategoryId?: string;
  draftIssue?: string;
}

export function publishingServiceConnection() {
  return {
    baseUrl: (process.env.PUBLISHING_SERVICE_URL ?? "http://127.0.0.1:4102").replace(/\/$/, ""),
    token: process.env.PUBLISHING_SERVICE_TOKEN ?? "",
  };
}

export async function loadImportedProducts(): Promise<ImportedProductSummary[]> {
  try {
    const response = await publishingServiceFetch("/v1/imported-products");
    if (!response.ok) {
      return [];
    }
    const body = (await response.json()) as { items?: unknown };
    return Array.isArray(body.items) ? body.items as ImportedProductSummary[] : [];
  } catch {
    return [];
  }
}

export async function loadImportedProduct(
  importedProductId: string,
): Promise<ImportedProductSummary | undefined> {
  try {
    const response = await publishingServiceFetch(
      `/v1/imported-products/${encodeURIComponent(importedProductId)}`,
    );
    if (!response.ok) {
      return undefined;
    }
    return await response.json() as ImportedProductSummary;
  } catch {
    return undefined;
  }
}

export async function loadPublishingWorkspace(
  filters: PublishingWorkspaceFilters = {},
): Promise<PublishingWorkspaceData> {
  try {
    const draftQuery = new URLSearchParams({ limit: "100" });
    if (filters.draftStoreId) draftQuery.set("storeId", filters.draftStoreId);
    if (filters.draftStatus) draftQuery.set("status", filters.draftStatus);
    if (filters.draftCategoryId) draftQuery.set("categoryId", filters.draftCategoryId);
    if (filters.draftIssue) draftQuery.set("issue", filters.draftIssue);
    const [products, stores, placementTasks, drafts, attempts, operations] = await Promise.all([
      publishingServiceFetch("/v1/imported-products"),
      publishingServiceFetch("/v1/target-stores"),
      publishingServiceFetch("/v1/placement-tasks?limit=100"),
      publishingServiceFetch(`/v1/drafts?${draftQuery}`),
      publishingServiceFetch("/v1/publication-attempts?limit=100"),
      loadOperations(filters),
    ]);
    if (!products.ok || !stores.ok || !placementTasks.ok || !drafts.ok || !attempts.ok) {
      throw new Error("Publishing service unavailable");
    }
    const [productBody, storeBody, placementTaskBody, draftBody, attemptBody] = await Promise.all([
      products.json(), stores.json(), placementTasks.json(), drafts.json(), attempts.json(),
    ]) as [
      { items?: unknown }, { items?: unknown }, { items?: unknown }, { items?: unknown }, { items?: unknown },
    ];
    return {
      available: true,
      products: Array.isArray(productBody.items) ? productBody.items as ImportedProductSummary[] : [],
      stores: Array.isArray(storeBody.items) ? storeBody.items as PublishingWorkspaceData["stores"] : [],
      placementTasks: Array.isArray(placementTaskBody.items)
        ? placementTaskBody.items as PublishingWorkspaceData["placementTasks"]
        : [],
      drafts: Array.isArray(draftBody.items) ? draftBody.items as PublishingWorkspaceData["drafts"] : [],
      attempts: Array.isArray(attemptBody.items) ? attemptBody.items as PublishingWorkspaceData["attempts"] : [],
      operations,
    };
  } catch {
    return {
      available: false,
      products: [],
      stores: [],
      placementTasks: [],
      drafts: [],
      attempts: [],
      operations: [],
    };
  }
}

async function loadOperations(filters: OperationFilters): Promise<PublishingWorkspaceData["operations"]> {
  try {
    if (filters.service === "collection") {
      const query = new URLSearchParams({ limit: "50" });
      for (const key of ["service", "action", "from", "to", "result"] as const) {
        const value = filters[key];
        if (value) query.set(key, value);
      }
      const response = await collectionServiceFetch(`/v1/operations?${query}`);
      if (!response.ok) return [];
      const body = await response.json() as { items?: unknown };
      if (!Array.isArray(body.items)) return [];
      return body.items as PublishingWorkspaceData["operations"];
    }
    const query = new URLSearchParams({ limit: "50" });
    for (const key of ["service", "action", "from", "to", "result"] as const) {
      const value = filters[key];
      if (value) query.set(key, value);
    }
    const response = await publishingServiceFetch(`/v1/operations?${query}`);
    if (!response.ok) return [];
    const body = await response.json() as { items?: unknown };
    return Array.isArray(body.items)
      ? body.items as PublishingWorkspaceData["operations"]
      : [];
  } catch {
    return [];
  }
}

export async function publishingServiceFetch(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const connection = publishingServiceConnection();
  return fetch(`${connection.baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${connection.token}`,
      ...init?.headers,
    },
    cache: "no-store",
  });
}
