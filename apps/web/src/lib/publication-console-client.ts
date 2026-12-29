import "server-only";
import { publishingServiceFetch, type PublishingStoreOption } from "./publishing-service-client";
import { collectionServiceFetch, loadSharedProductSummaries } from "./collection-service-client";

/** 发布任务的对外投影：字段与发布服务 /v1/publication-tasks 一致。 */
export interface PublicationTaskSummary {
  history?: PublicationHistoryRecord;
  archived?: boolean;
  attention?: boolean;
  bucket?: "attention" | "active" | "done" | "ended";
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
  group: "running" | "queued" | "paused" | "failed" | "completed";
  mediaUpload?: { total: number; completed: number; current: string; resourceId?: string };
  listingSchedule?: ListingSchedule;
  listingStage?: string;
  listingImmediate?: boolean;
  listingQuoteCents?: number;
  listingPlanQuoteCents?: number;
  listingPendingAction?: string;
  listingReason?: string;
  canRetryUpload?: boolean;
  openApi?: boolean;
  openApiReview?: boolean;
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
    quoteUsd?: string;
    status?: string;
    stage?: string;
    count?: number;
    action: string;
    result: string;
    occurredAt: string;
    step: string | null;
    reason: string | null;
  }>;
}

export interface PublicationHistoryRecord {
  openApi?: boolean;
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
  firstListing?: {
    schedule?: ListingSchedule;
    stage: string; pendingAction?: string; quoteCents: number | null; planQuoteCents: number; reason: string | null; canList: boolean; spu: string | null; immediateListing?: boolean;
  };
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
  selected?: PublicationTaskSummary;
  timeline?: Array<{ id: string; created: string; status: string; stage: string | null }>;
  counts?: Record<string, number>;
  stores?: PublishingStoreOption[];
  eligibility?: PublicationEligibility | null;
  page?: number;
  pageSize?: number;
  total?: number;
  hasMore?: boolean;
}

export interface PublicationHistoryFilters {
  platform?: string;
  storeId?: string;
  productCode?: string;
  result?: string;
  page?: string;
  limit?: string;
}

interface PublicationEligibility {
  productCode: string;
  platform: string;
  items: StorePublicationEligibility[];
}

export type ManagementParams = PublicationHistoryFilters & {
  view?: string; stage?: string; range?: string; tab?: string; attemptId?: string;
  success?: string; error?: string;
};

export async function loadPublicationConsole(params: ManagementParams): Promise<PublicationConsoleData> {
  const empty = { available: false, tasks: [] };
  const query = new URLSearchParams({ view: params.view === "records" ? "records" : "products" });
  for (const key of ["platform", "storeId", "productCode", "result", "page", "limit", "stage", "range", "tab", "attemptId"] as const) {
    const value = params[key];
    if (value) query.set(key, value);
  }
  try {
    const [response, stores] = await Promise.all([
      publishingServiceFetch(`/v1/publication-tasks?${query}`),
      publishingServiceFetch("/v1/target-stores").catch(() => null),
    ]);
    if (!response.ok) return empty;
    const { items, ...data } = await response.json() as PublicationConsoleData & { items: PublicationTaskSummary[] };
    if (!Array.isArray(items) || !data.counts) return empty;
    const allStores: PublishingStoreOption[] = stores?.ok ? (await stores.json()).items ?? [] : [];
    const records = items.flatMap(task => task.history ? [task.history] : []);
    if (data.selected?.history) records.push(data.selected.history);
    const [sources, eligibility] = await Promise.all([enrichHistorySources(records), loadEligibility(params, allStores)]);
    const byId = new Map(sources.map(record => [record.historyId, record]));
    for (const task of [...items, data.selected]) {
      const record = task && byId.get(task.attemptId);
      if (task && record) task.history = record;
    }
    return { ...data, available: true, tasks: items, stores: storesForPlatform(allStores, params.platform ?? ""), eligibility };
  } catch {
    return empty;
  }
}

async function enrichHistorySources(
  records: PublicationHistoryRecord[],
): Promise<PublicationHistoryRecord[]> {
  const ids = [...new Set(records.map((record) => record.sourceProductId).filter(Boolean))];
  const summaries = new Map<string, { platform: string; canonicalUrl: string | null }>();
  const batchSummaries = ids.length ? await loadSharedProductSummaries(ids) : new Map();

  if (batchSummaries) {
    for (const [sourceProductId, item] of batchSummaries) {
      if (typeof item.source?.platform === "string") {
        summaries.set(sourceProductId, {
          platform: item.source.platform,
          canonicalUrl: typeof item.source.canonicalUrl === "string" ? item.source.canonicalUrl : null,
        });
      }
    }
  } else {
    await Promise.all(ids.map(async (sourceProductId) => {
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
  }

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
): Promise<PublicationEligibility | null> {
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

export interface ListingSchedule {
  enteredAt: string;
  waitingMinutes: number;
  manualRequired: boolean;
  paused: boolean;
  nextStep: string;
  timedOut: boolean;
  lastCheckedAt: string | null;
  nextCheckAt: string | null;
}
