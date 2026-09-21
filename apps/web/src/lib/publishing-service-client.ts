import "server-only";
import { collectionServiceFetch } from "./collection-service-client";

export interface CollectedProductSummary {
  sourceProductId: string;
  source: { platform: string; productId: string; canonicalUrl?: string; sourceCategory?: { name: string; path: string[] } };
  purchasePrice?: { money: { amount: string; currency: string } } | null;
  title: { language: string; text: string };
  imageCount: number;
  videoCount: number;
  resources: Array<{ resourceRef: string; kind: "image" | "video"; skcId: string | null }>;
}

export interface PublishingWorkspaceData {
  available: boolean;
  products: CollectedProductSummary[];
  platformProducts: Array<{
    platformProductId: string;
    draftId?: string;
    sourceProductId: string;
    platform: string;
    revisionId: string;
    version: number;
    status?: "ready" | "needs_input";
    validationIssues?: string[];
    createdAt?: string;
    revisionCreatedAt?: string;
    content: {
      sourceTitle?: string;
      productCode?: { value?: string; source?: string };
      title?: { value?: string; source?: string };
      description?: { value?: string; source?: string };
      categoryId?: string;
      categoryResolution?: {
        resolvedAt?: string;
        confidence?: "high" | "medium" | "low" | "none";
        source?: "rules" | "ai";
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
    defaults: Record<string, string>;
  }>;
  drafts: Array<{
    draftId: string;
    storeId: string;
    sourceProductId: string;
    categoryId: string;
    status: string;
    version: number;
    content: {
      title?: { value?: string; source?: string };
      description?: { value?: string; source?: string };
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
      dynamicFields?: Record<string, { value?: unknown; source?: string; evidenceRef?: string }>;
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
        selections?: Array<{ axisCode?: string; valueId?: string }>;
      }>;
      defaults?: Record<string, unknown>;
      defaultSources?: Record<string, string>;
      media?: Array<{ assetRef?: string; width?: number; height?: number }>;
      [key: string]: unknown;
    };
    dynamicFieldRules: Record<string, {
      required: boolean;
      requirement?: "required" | "recommended" | "optional";
      label: string;
      labelEn?: string;
      control: string;
      options: string[];
      optionLabels: Record<string, string>;
      conditions?: Array<{ fieldId: string; equals: string }>;
      constraints: {
        minLength?: number; maxLength?: number;
        minimum?: number; maximum?: number; step?: number; pattern?: string;
        ratioTotal?: number; maximumSelections?: number;
      };
    }>;
    validationIssues: string[];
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
    sourceProductId: string;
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
    platformReason?: string;
    /** 调度/资源等待状态；与业务 status 分开，排队中的尝试不会被改写成终态。 */
    executionState?: string | null;
    submittedAt?: string;
    lastSyncedAt?: string;
    browserChallenge?: {
      challengeId: string;
      kind: string;
      message: string;
      screenshotFilePath?: string;
      expiresAt: string;
    };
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

export interface PublishingStoreOption {
  storeId: string;
  name: string;
  platform: string;
  connectionStatus: string;
}

export type PlatformProduct = PublishingWorkspaceData["platformProducts"][number];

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

export async function loadPublishingStoreOptions(): Promise<PublishingStoreOption[]> {
  try {
    const response = await publishingServiceFetch("/v1/target-stores");
    if (!response.ok) return [];
    const body = await response.json() as { items?: unknown };
    if (!Array.isArray(body.items)) return [];
    return body.items.filter(isPublishingStoreOption);
  } catch {
    return [];
  }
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

export async function loadPublishingWorkspace(
  filters: PublishingWorkspaceFilters = {},
): Promise<PublishingWorkspaceData> {
  try {
    const draftQuery = new URLSearchParams({ limit: "100" });
    if (filters.draftStoreId) draftQuery.set("storeId", filters.draftStoreId);
    if (filters.draftStatus) draftQuery.set("status", filters.draftStatus);
    if (filters.draftCategoryId) draftQuery.set("categoryId", filters.draftCategoryId);
    if (filters.draftIssue) draftQuery.set("issue", filters.draftIssue);
    const [products, stores, platformProducts, placementTasks, drafts, attempts, operations] = await Promise.all([
      collectionServiceFetch("/v1/shared-products?limit=100"),
      publishingServiceFetch("/v1/target-stores"),
      publishingServiceFetch("/v1/platform-drafts"),
      publishingServiceFetch("/v1/placement-tasks?limit=100"),
      publishingServiceFetch(`/v1/drafts?${draftQuery}`),
      publishingServiceFetch("/v1/publication-attempts?limit=100"),
      loadOperations(filters),
    ]);
    if (!stores.ok || !platformProducts.ok || !placementTasks.ok || !drafts.ok || !attempts.ok) {
      throw new Error("Publishing service unavailable");
    }
    const [productBody, storeBody, platformProductBody, placementTaskBody, draftBody, attemptBody] = await Promise.all([
      products.ok ? products.json() : Promise.resolve({ items: [] }),
      stores.json(), platformProducts.json(), placementTasks.json(), drafts.json(), attempts.json(),
    ]) as [
      { items?: unknown }, { items?: unknown }, { items?: unknown }, { items?: unknown }, { items?: unknown }, { items?: unknown },
    ];
    return {
      available: true,
      products: Array.isArray(productBody.items) ? productBody.items as CollectedProductSummary[] : [],
      platformProducts: Array.isArray(platformProductBody.items) ? platformProductBody.items as PublishingWorkspaceData["platformProducts"] : [],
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
      platformProducts: [],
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

function isPublishingStoreOption(value: unknown): value is PublishingStoreOption {
  if (!value || typeof value !== "object") return false;
  const store = value as Record<string, unknown>;
  return typeof store.storeId === "string" &&
    typeof store.name === "string" &&
    typeof store.platform === "string" &&
    typeof store.connectionStatus === "string";
}
