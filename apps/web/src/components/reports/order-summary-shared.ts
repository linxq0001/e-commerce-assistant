export interface OrderSummaryStoreOption {
  storeId: string;
  storeName: string;
}

export interface OrderSummarySyncStatusItem {
  storeId: string;
  storeName: string;
  status: string;
  lastSuccessAt: string | null;
  nextSyncAt: string;
  lastError: string | null;
  updatedAt: string;
}

export interface OrderSummarySyncMeta {
  lastSuccessAt: string | null;
  nextSyncAt: string;
  syncingCount: number;
  statuses: OrderSummarySyncStatusItem[];
}

export interface OrderSummaryFilterState {
  month: string;
  productCode: string;
  orderNumber: string;
  storeId: string;
  orderDateFrom: string;
  orderDateTo: string;
  afterSaleDateFrom: string;
  afterSaleDateTo: string;
}

export const DEFAULT_ORDER_SUMMARY_FILTERS: OrderSummaryFilterState = {
  month: "",
  productCode: "",
  orderNumber: "",
  storeId: "",
  orderDateFrom: "",
  orderDateTo: "",
  afterSaleDateFrom: "",
  afterSaleDateTo: "",
};

const FILTER_KEYS = [
  "month",
  "productCode",
  "orderNumber",
  "storeId",
  "orderDateFrom",
  "orderDateTo",
  "afterSaleDateFrom",
  "afterSaleDateTo",
] as const;

const usdFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatUsd(amount: number): string {
  return usdFormatter.format(Number.isFinite(amount) ? amount : 0);
}

export function formatMonthLabel(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) return monthKey;
  return `${match[1]} 年 ${Number(match[2])} 月`;
}

/**
 * 获取当前美西时区（America/Los_Angeles）的自然日 YYYY-MM-DD，
 * 作为所有美西日期选择器的最大可选日期上限（避免浏览器按北京时间多放出未来 1 天）。
 */
export function getUsPacificTodayDateKey(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "";
  const month = parts.find((p) => p.type === "month")?.value ?? "";
  const day = parts.find((p) => p.type === "day")?.value ?? "";
  return year && month && day ? `${year}-${month}-${day}` : "";
}

export function getMonthDateBounds(
  monthKey: string,
  usPacificMaxDate: string,
): { min: string | undefined; max: string } {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) {
    return { min: undefined, max: usPacificMaxDate };
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const min = `${match[1]}-${match[2]}-01`;
  const monthEnd = `${match[1]}-${match[2]}-${String(lastDay).padStart(2, "0")}`;
  const max = usPacificMaxDate && usPacificMaxDate < monthEnd ? usPacificMaxDate : monthEnd;
  return { min, max };
}

export function clampDateValue(value: string, min?: string, max?: string): string {
  if (!value) return "";
  if (max && value > max) return max;
  if (min && value < min) return min;
  return value;
}

export function formatChinaTimeShort(iso: string | null): string {
  if (!iso) return "尚未同步";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(parsed));
}

export function hasActiveOrderSummaryFilter(filters: OrderSummaryFilterState): boolean {
  return Boolean(
    filters.productCode.trim()
    || filters.orderNumber.trim()
    || filters.storeId
    || filters.orderDateFrom
    || filters.orderDateTo
    || filters.afterSaleDateFrom
    || filters.afterSaleDateTo,
  );
}

export function buildOrderSummaryFilterParams(filters: OrderSummaryFilterState): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.month) params.set("month", filters.month);
  if (filters.productCode.trim()) params.set("productCode", filters.productCode.trim());
  if (filters.orderNumber.trim()) params.set("orderNumber", filters.orderNumber.trim());
  if (filters.storeId) params.set("storeId", filters.storeId);
  if (filters.orderDateFrom) params.set("orderDateFrom", filters.orderDateFrom);
  if (filters.orderDateTo) params.set("orderDateTo", filters.orderDateTo);
  if (filters.afterSaleDateFrom) params.set("afterSaleDateFrom", filters.afterSaleDateFrom);
  if (filters.afterSaleDateTo) params.set("afterSaleDateTo", filters.afterSaleDateTo);
  return params;
}

export function parseOrderSummaryFilterParams(
  raw: Record<string, string | string[] | undefined> | URLSearchParams,
): OrderSummaryFilterState {
  const read = (key: (typeof FILTER_KEYS)[number]): string => {
    if (raw instanceof URLSearchParams) {
      return raw.get(key) ?? "";
    }
    const value = raw[key];
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return value[0] ?? "";
    return "";
  };

  return {
    month: read("month"),
    productCode: read("productCode"),
    orderNumber: read("orderNumber"),
    storeId: read("storeId"),
    orderDateFrom: read("orderDateFrom"),
    orderDateTo: read("orderDateTo"),
    afterSaleDateFrom: read("afterSaleDateFrom"),
    afterSaleDateTo: read("afterSaleDateTo"),
  };
}

export function buildReportsRedirectUrl(
  targetPath: string,
  raw: Record<string, string | string[] | undefined>,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    if (key === "tab") continue;
    if (typeof value === "string" && value !== "") {
      params.set(key, value);
    } else if (Array.isArray(value)) {
      const first = value[0];
      if (typeof first === "string" && first !== "") {
        params.set(key, first);
      }
    }
  }
  const qs = params.toString();
  return qs ? `${targetPath}?${qs}` : targetPath;
}
