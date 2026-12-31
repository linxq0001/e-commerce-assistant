export type ProductDailyView =
  | "all"
  | "pending"
  | "t14_watch"
  | "t7_rescue"
  | "t14_delist"
  | "potential"
  | "size_stockout";

export type ProductDailySopTag =
  | "pending"
  | "cold_start"
  | "t7_rescue"
  | "t14_watch"
  | "t14_delist"
  | "potential"
  | "active";

export interface ProductDailySopDiagnosis {
  tag: ProductDailySopTag;
  label: string;
  subReason: string;
  actionAdvice: string;
  triggeredRedLines: string[];
  sizeStockout: boolean;
}

export interface ProductDailyItem {
  dateUs: string;
  storeId: string;
  storeName: string;
  spu: string;
  skc: string;
  productCode: string;
  title: string;
  imageUrl: string;
  categoryId: string;
  color: string;
  shelfStatus: "online" | "offline";
  firstShelfTime: string | null;
  firstShelfDateUs: string | null;
  daysOnline: number | null;
  minCostUsd: number | null;
  orders1d: number | null;
  units1d: number | null;
  orders7d: number | null;
  units7d: number | null;
  orders14d: number | null;
  units14d: number | null;
  consecutiveSaleDays: number | null;
  netIncomeUsd14d: number | null;
  returnCount14d: number | null;
  afterSaleRatePct: number | null;
  estimatedNetProfitCny14d: number | null;
  totalInventory: number | null;
  regularSizeCount: number | null;
  inStockRegularSizeCount: number | null;
  outOfStockSizes: string[];
  impressions1d: number | null;
  clicks1d: number | null;
  ctr1dPct: number | null;
  addToCart1d: number | null;
  visitors1d: number | null;
  impressions7d: number | null;
  clicks7d: number | null;
  ctr7dPct: number | null;
  addToCart7d: number | null;
  visitors7d: number | null;
  inventorySyncedAt: string;
  restockAdvice: string | null;
  trafficSyncedAt: string | null;
  trafficDateUs: string | null;
  diagnosis: ProductDailySopDiagnosis;
}

export interface ProductDailySummary {
  totalOnlineSkcs: number;
  activeSellingSkcs: number | null;
  sellThroughRatePct: number | null;
  t7RescueCount: number;
  t14DelistCount: number;
  t14WatchCount: number;
  potentialCount: number;
  sizeStockoutCount: number;
  pendingCount: number;
  trafficCoveredSkcs: number;
}

export interface ProductDailyStoreOption {
  storeId: string;
  storeName: string;
  openApiReady: boolean;
  hasZiniaoBinding: boolean;
}

export interface ProductCatalogSyncStatus {
  storeId: string;
  storeName: string;
  status: string;
  lastSuccessAt: string | null;
  nextSyncAt: string;
  skcCount: number;
  spuCount: number;
  failedSpuCount: number;
  lastError: string | null;
  updatedAt: string;
}

export interface ProductTrafficJobStatus {
  storeId: string;
  storeName: string;
  externalStoreId: string;
  jobId: string;
  status: string;
  errorCode: string | null;
  errorDetail: string | null;
  checkpointReason: string | null;
  collectedSkcCount: number | null;
  dateUs: string | null;
  updatedAt: string;
}

export interface ProductDailyResponse {
  dateUs: string;
  availableDates: string[];
  stores: ProductDailyStoreOption[];
  summary: ProductDailySummary;
  items: ProductDailyItem[];
  total: number;
  page: number;
  pageSize: number;
  catalogSyncMeta: {
    lastSuccessAt: string | null;
    nextSyncAt: string;
    syncingCount: number;
    statuses: ProductCatalogSyncStatus[];
  };
  trafficSyncMeta: {
    atBjt: string | null;
    activeCount: number;
    statuses: ProductTrafficJobStatus[];
  };
}

export function formatCtrPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${value.toFixed(2)}%`;
}

export function formatIntMetric(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString("en-US");
}

export function formatCny(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const prefix = value < 0 ? "-¥" : "¥";
  return `${prefix}${Math.abs(value).toFixed(2)}`;
}

export function formatShortDateTime(iso: string | null): string {
  if (!iso) return "尚未同步";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(ms));
}

export function getSopBadgeClass(tag: ProductDailySopTag): string {
  switch (tag) {
    case "t14_delist":
      return "border-rose-200 bg-rose-50 text-rose-700";
    case "t7_rescue":
      return "border-amber-200 bg-amber-50 text-amber-800";
    case "t14_watch":
      return "border-orange-200 bg-orange-50 text-orange-700";
    case "potential":
      return "border-emerald-200 bg-emerald-50 text-emerald-700";
    case "active":
      return "border-sky-200 bg-sky-50 text-sky-700";
    case "cold_start":
    default:
      return "border-slate-200 bg-slate-50 text-slate-600";
  }
}

export function getTrafficStatusDisplay(status: string): { label: string; className: string } {
  switch (status) {
    case "queued":
      return { label: "排队中", className: "border-slate-200 bg-slate-50 text-slate-700" };
    case "running":
      return { label: "采集中", className: "border-sky-200 bg-sky-50 text-sky-700" };
    case "succeeded":
      return { label: "已完成", className: "border-emerald-200 bg-emerald-50 text-emerald-700" };
    case "paused_auth":
      return { label: "需登录验证", className: "border-amber-300 bg-amber-50 text-amber-800" };
    case "failed":
      return { label: "采集失败", className: "border-rose-200 bg-rose-50 text-rose-700" };
    default:
      return { label: status, className: "border-slate-200 bg-slate-50 text-slate-600" };
  }
}

export function buildProductDailyQueryString(params: {
  dateUs?: string;
  storeId?: string;
  view?: ProductDailyView;
  q?: string;
  page?: number;
  pageSize?: number;
}): string {
  const qs = new URLSearchParams();
  if (params.dateUs) qs.set("dateUs", params.dateUs);
  if (params.storeId) qs.set("storeId", params.storeId);
  if (params.view && params.view !== "all") qs.set("view", params.view);
  if (params.q?.trim()) qs.set("q", params.q.trim());
  if (params.page !== undefined && params.page > 1) qs.set("page", String(params.page));
  if (params.pageSize !== undefined) qs.set("pageSize", String(params.pageSize));
  const encoded = qs.toString();
  return encoded;
}
