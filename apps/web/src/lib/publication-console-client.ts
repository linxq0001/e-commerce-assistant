import "server-only";
import { publishingServiceFetch, type PublishingStoreOption } from "./publishing-service-client";
import { collectionServiceFetch } from "./collection-service-client";

/** 发布任务的对外投影：字段与发布服务 /v1/publication-tasks 一致。 */
export interface PublicationTaskSummary {
  attemptId: string;
  draftId: string;
  revisionId: string;
  storeId: string;
  productCode: string | null;
  title: string | null;
  platform: string;
  storeName: string;
  status: string;
  controlState: string;
  executionState: string | null;
  group: "running" | "queued" | "paused";
  currentStep: string | null;
  nextStep: string | null;
  platformReason: string | null;
  createdAt: string;
  updatedAt: string;
  actions: Array<"pause" | "resume" | "cancel">;
  authorizationChallenge: {
    challengeId: string;
    message: string | null;
    expiresAt: string | null;
    hasScreenshot: boolean;
  } | null;
  steps: Array<{ step: string; status: "completed" | "current" | "upcoming"; completedAt: string | null }>;
  events: Array<{
    action: string;
    result: string;
    occurredAt: string;
    step: string | null;
    reason: string | null;
  }>;
}

export interface PublicationHistoryRecord {
  historyId: string;
  sourceProductId: string;
  imageResourceRef: string | null;
  sourcePlatform: string | null;
  sourceUrl: string | null;
  productCode: string;
  title: string | null;
  platform: string;
  storeId: string;
  storeName: string;
  result: string;
  failureReason: string | null;
  platformProductId: string | null;
  startedAt: string;
  finishedAt: string | null;
  submittedAt: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
  deletable: boolean;
}

export interface StorePublicationEligibility {
  storeId: string;
  storeName: string;
  state: "available" | "publishing" | "already_published" | "sync_required";
  code: string;
  reason: string;
  historyId: string | null;
}

export interface PublicationConsoleData {
  available: boolean;
  tasks: PublicationTaskSummary[];
}

export interface PublicationHistoryFilters {
  platform?: string;
  storeId?: string;
  productCode?: string;
  result?: string;
  page?: string;
}

export interface PublicationHistoryData {
  available: boolean;
  records: PublicationHistoryRecord[];
  stores: PublishingStoreOption[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  eligibility: {
    productCode: string;
    platform: string;
    items: StorePublicationEligibility[];
  } | null;
}

export async function loadPublicationConsole(): Promise<PublicationConsoleData> {
  try {
    const response = await publishingServiceFetch("/v1/publication-tasks?limit=200");
    if (!response.ok) return { available: false, tasks: [] };
    const body = await response.json() as { items?: unknown };
    return {
      available: true,
      tasks: Array.isArray(body.items) ? body.items as PublicationTaskSummary[] : [],
    };
  } catch {
    return { available: false, tasks: [] };
  }
}

export async function loadPublicationHistory(
  filters: PublicationHistoryFilters = {},
): Promise<PublicationHistoryData> {
  const empty: PublicationHistoryData = {
    available: false, records: [], stores: [], page: 1, pageSize: 20, total: 0, hasMore: false,
    eligibility: null,
  };
  try {
    const query = new URLSearchParams({ page: filters.page ?? "1", pageSize: "20" });
    for (const key of ["platform", "storeId", "productCode", "result"] as const) {
      const value = filters[key];
      if (value) query.set(key, value);
    }
    const [history, stores] = await Promise.all([
      publishingServiceFetch(`/v1/publication-history?${query}`),
      publishingServiceFetch("/v1/target-stores"),
    ]);
    if (!history.ok) return empty;
    const body = await history.json() as {
      items?: PublicationHistoryRecord[];
      page?: number;
      pageSize?: number;
      total?: number;
      hasMore?: boolean;
    };
    const storeBody = stores.ok
      ? await stores.json() as { items?: PublishingStoreOption[] }
      : { items: [] };
    const allStores = Array.isArray(storeBody.items) ? storeBody.items : [];
    const platform = filters.platform ?? "";
    return {
      available: true,
      records: await enrichHistorySources(Array.isArray(body.items) ? body.items : []),
      // 选平台后只列出该平台的店铺，避免出现无效组合。
      stores: storesForPlatform(allStores, platform),
      page: body.page ?? 1,
      pageSize: body.pageSize ?? 20,
      total: body.total ?? 0,
      hasMore: body.hasMore === true,
      eligibility: await loadEligibility(filters, allStores),
    };
  } catch {
    return empty;
  }
}

async function enrichHistorySources(
  records: PublicationHistoryRecord[],
): Promise<PublicationHistoryRecord[]> {
  const summaries = new Map<string, { platform: string; canonicalUrl: string | null }>();
  await Promise.all([...new Set(records.map((record) => record.sourceProductId).filter(Boolean))]
    .map(async (sourceProductId) => {
      try {
        const response = await collectionServiceFetch(
          `/v1/shared-products/${encodeURIComponent(sourceProductId)}`,
        );
        if (!response.ok) return;
        const product = await response.json() as {
          source?: { platform?: unknown; canonicalUrl?: unknown };
        };
        if (typeof product.source?.platform !== "string") return;
        summaries.set(sourceProductId, {
          platform: product.source.platform,
          canonicalUrl: typeof product.source.canonicalUrl === "string"
            ? product.source.canonicalUrl
            : null,
        });
      } catch {
        // 发布历史仍可独立使用；采集服务不可用时只隐藏来源跳转。
      }
    }));
  return records.map((record) => {
    const source = summaries.get(record.sourceProductId);
    return {
      ...record,
      sourcePlatform: source?.platform ?? null,
      sourceUrl: source?.canonicalUrl ?? null,
    };
  });
}

/**
 * 搜索一个货号时同时给出该平台下各目标店铺的发布资格；资格完全由发布服务计算，
 * Web 只负责展示，不自行拼接本地状态。
 */
async function loadEligibility(
  filters: PublicationHistoryFilters,
  stores: PublishingStoreOption[],
): Promise<PublicationHistoryData["eligibility"]> {
  const productCode = filters.productCode?.trim();
  if (!productCode || !filters.platform) return null;
  const storeIds = storesForPlatform(stores, filters.platform).map((store) => store.storeId);
  if (!storeIds.length) return null;
  const query = new URLSearchParams({ productCode, platform: filters.platform });
  for (const storeId of storeIds) query.append("storeId", storeId);
  try {
    const response = await publishingServiceFetch(`/v1/publication-history/eligibility?${query}`);
    if (!response.ok) return null;
    const body = await response.json() as {
      productCode?: string;
      items?: StorePublicationEligibility[];
    };
    return {
      productCode: body.productCode ?? productCode,
      platform: filters.platform,
      items: Array.isArray(body.items) ? body.items : [],
    };
  } catch {
    return null;
  }
}

/** 选了平台就只列出该平台的店铺；没有选平台时保持全部。 */
function storesForPlatform(stores: PublishingStoreOption[], platform: string) {
  return platform ? stores.filter((store) => store.platform === platform) : stores;
}
