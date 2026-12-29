"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PaginationNav } from "@/components/ui/pagination-nav";

interface OrderSummaryAfterSale {
  returnId: string;
  returnNumber: string;
  status: string;
  returnPackageStatus?: string;
  afterSaleAt: string;
  afterSaleAtUs: string;
  afterSaleAtChina: string;
  afterSaleDateUs: string;
  reason: string;
  currency?: string;
  refundAmount: number;
  carrier?: string;
  trackingNumber?: string;
}

interface OrderSummaryRow {
  lineId: string;
  productImageUrl: string;
  sourceProductId: string;
  selectionId: string;
  storeId: string;
  storeName: string;
  orderNumber: string;
  orderStatus: string;
  productCode: string;
  productName: string;
  spec: string;
  orderCreatedAt: string;
  orderCreatedAtUs: string;
  orderCreatedAtChina: string;
  orderDateUs: string;
  fulfillmentMode: string;
  signedAt: string;
  signedAtUs: string;
  signedAtChina: string;
  expectedIncomeUsd: number;
  afterSales: OrderSummaryAfterSale[];
  afterSaleNumber: string;
  afterSaleAtUs: string;
  afterSaleAtChina: string;
  afterSaleReason: string;
  isExcludedFromValidIncome: boolean;
}

interface OrderSummaryMetrics {
  totalExpectedIncomeUsd: number;
  validExpectedIncomeUsd: number;
  orderCount: number;
  lineCount: number;
  afterSaleLineCount: number;
}

interface SyncStatusItem {
  storeId: string;
  storeName: string;
  status: string;
  lastSuccessAt: string | null;
  nextSyncAt: string;
  lastError: string | null;
  updatedAt: string;
}

interface OrderSummaryResponse {
  month: string;
  cutoffDateUs: string;
  cutoffIso: string;
  availableMonths: string[];
  stores: Array<{ storeId: string; storeName: string }>;
  summary: OrderSummaryMetrics;
  items: OrderSummaryRow[];
  total: number;
  page: number;
  pageSize: number;
  syncMeta: {
    lastSuccessAt: string | null;
    nextSyncAt: string;
    syncingCount: number;
    statuses: SyncStatusItem[];
  };
}

interface FilterState {
  month: string;
  productCode: string;
  orderNumber: string;
  storeId: string;
  orderDateFrom: string;
  orderDateTo: string;
  afterSaleDateFrom: string;
  afterSaleDateTo: string;
}

const DEFAULT_FILTERS: FilterState = {
  month: "",
  productCode: "",
  orderNumber: "",
  storeId: "",
  orderDateFrom: "",
  orderDateTo: "",
  afterSaleDateFrom: "",
  afterSaleDateTo: "",
};

const usdFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatUsd(amount: number): string {
  return usdFormatter.format(Number.isFinite(amount) ? amount : 0);
}

function formatMonthLabel(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) return monthKey;
  return `${match[1]} 年 ${Number(match[2])} 月`;
}

function formatChinaTimeShort(iso: string | null): string {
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

function orderStatusBadgeClass(status: string): string {
  if (status.includes("签收")) return "bg-emerald-50 text-emerald-700 border-emerald-200";
  if (status.includes("退款") || status.includes("取消") || status.includes("拒收")) {
    return "bg-rose-50 text-rose-700 border-rose-200";
  }
  if (status.includes("已发货")) return "bg-sky-50 text-sky-700 border-sky-200";
  if (status.includes("待")) return "bg-amber-50 text-amber-700 border-amber-200";
  return "bg-stone-100 text-stone-700 border-stone-200";
}

function CopyableValue({ value, className = "" }: { value: string; className?: string }) {
  const [copied, setCopied] = useState(false);

  if (!value) return <span className="text-[var(--text-muted)]">—</span>;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      // ignore clipboard denial
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      title={`点击复制：${value}`}
      className={`group inline-flex max-w-full items-center gap-1 rounded px-1 py-0.5 text-left transition hover:bg-stone-100 ${className}`}
    >
      <span className="break-all font-mono text-xs">{value}</span>
      <span className="shrink-0 text-[10px] text-stone-400 opacity-0 transition group-hover:opacity-100">
        {copied ? "已复制" : "复制"}
      </span>
    </button>
  );
}

function ProductImageCell({
  row,
  fallbackAssetUrl,
}: {
  row: OrderSummaryRow;
  fallbackAssetUrl?: string | undefined;
}) {
  const [failedSrcs, setFailedSrcs] = useState<string[]>([]);
  const candidates = [row.productImageUrl, fallbackAssetUrl].filter(
    (url): url is string => Boolean(url && !failedSrcs.includes(url)),
  );
  const src = candidates[0] ?? "";

  if (!src) {
    return (
      <div className="flex h-[76px] w-[76px] shrink-0 items-center justify-center rounded-lg border border-dashed border-stone-300 bg-stone-50 text-[11px] text-stone-400">
        暂无图片
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element -- 兼容外部 SHEIN CDN 图与本地鉴权资产图，且支持全局 ImageLightbox 点击放大。
    <img
      src={src}
      alt={row.productName || row.productCode || row.orderNumber}
      loading="lazy"
      decoding="async"
      onError={() => setFailedSrcs((prev) => (prev.includes(src) ? prev : [...prev, src]))}
      className="h-[76px] w-[76px] max-w-none shrink-0 cursor-zoom-in rounded-lg border border-stone-200 bg-white object-cover shadow-xs transition hover:scale-[1.03]"
    />
  );
}

function buildQueryParams(filters: FilterState, page: number, pageSize: number): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.month) params.set("month", filters.month);
  if (filters.productCode.trim()) params.set("productCode", filters.productCode.trim());
  if (filters.orderNumber.trim()) params.set("orderNumber", filters.orderNumber.trim());
  if (filters.storeId) params.set("storeId", filters.storeId);
  if (filters.orderDateFrom) params.set("orderDateFrom", filters.orderDateFrom);
  if (filters.orderDateTo) params.set("orderDateTo", filters.orderDateTo);
  if (filters.afterSaleDateFrom) params.set("afterSaleDateFrom", filters.afterSaleDateFrom);
  if (filters.afterSaleDateTo) params.set("afterSaleDateTo", filters.afterSaleDateTo);
  params.set("page", String(page));
  params.set("pageSize", String(pageSize));
  return params;
}

export function OrderSummaryReportWorkspace() {
  const [draftFilters, setDraftFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState<OrderSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [syncingTrigger, setSyncingTrigger] = useState(false);
  const [syncNotice, setSyncNotice] = useState("");
  const [fallbackImageMap, setFallbackImageMap] = useState<Record<string, string>>({});
  const [expandedLineIds, setExpandedLineIds] = useState<Record<string, boolean>>({});
  const fetchedFallbackIdsRef = useRef<Set<string>>(new Set());

  const [refreshToken, setRefreshToken] = useState(0);

  const loadReportData = useCallback(
    async (filters: FilterState, targetPage: number, targetPageSize: number) => {
      const params = buildQueryParams(filters, targetPage, targetPageSize);
      const response = await fetch(`/api/settlement/reports/order-summary?${params.toString()}`, {
        cache: "no-store",
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => undefined)) as { detail?: string } | undefined;
        throw new Error(body?.detail || `加载订单汇总失败（HTTP ${response.status}）`);
      }
      return (await response.json()) as OrderSummaryResponse;
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void loadReportData(appliedFilters, page, pageSize)
      .then((json) => {
        if (cancelled) return;
        setData(json);
        setError("");
        setLoading(false);
        if (!appliedFilters.month && json.month) {
          setDraftFilters((prev) => (prev.month ? prev : { ...prev, month: json.month }));
          setAppliedFilters((prev) => (prev.month ? prev : { ...prev, month: json.month }));
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "加载订单汇总失败");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [appliedFilters, page, pageSize, refreshToken, loadReportData]);

  // 当存在同步中的店铺任务时，每 4 秒自动轮询刷新报表
  const syncingCount = data?.syncMeta.syncingCount ?? 0;
  useEffect(() => {
    if (syncingCount <= 0) return;
    const timer = window.setInterval(() => {
      setRefreshToken((token) => token + 1);
    }, 4_000);
    return () => window.clearInterval(timer);
  }, [syncingCount]);

  // 通过官方批量摘要接口按 sourceProductId 一次性获取入选/采集商品主图
  useEffect(() => {
    if (!data?.items.length) return;
    const missingIds = [
      ...new Set(
        data.items
          .map((row) => row.sourceProductId)
          .filter((id): id is string => Boolean(id && !fetchedFallbackIdsRef.current.has(id))),
      ),
    ];
    if (missingIds.length === 0) return;

    let cancelled = false;
    for (const id of missingIds) fetchedFallbackIdsRef.current.add(id);

    void fetch("/api/collection/shared-products/summaries", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceProductIds: missingIds }),
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as {
          items?: Array<{ sourceProductId: string; mainImageResourceRef?: string | null }>;
        };
      })
      .then((body) => {
        if (cancelled || !body?.items?.length) return;
        const next: Record<string, string> = {};
        for (const item of body.items) {
          if (item.sourceProductId && item.mainImageResourceRef) {
            next[item.sourceProductId] =
              `/api/collection/shared-products/${encodeURIComponent(item.sourceProductId)}/assets?ref=${encodeURIComponent(item.mainImageResourceRef)}&w=192`;
          }
        }
        if (Object.keys(next).length > 0) {
          setFallbackImageMap((prev) => ({ ...prev, ...next }));
        }
      })
      .catch(() => {
        // 允许后续重试
        for (const id of missingIds) fetchedFallbackIdsRef.current.delete(id);
      });

    return () => {
      cancelled = true;
    };
  }, [data]);

  const toggleExpandedLine = (lineId: string) => {
    setExpandedLineIds((prev) => ({
      ...prev,
      [lineId]: !prev[lineId],
    }));
  };

  const handleApplyFilters = (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setExpandedLineIds({});
    setPage(1);
    setAppliedFilters({ ...draftFilters });
  };

  const handleResetFilters = () => {
    const activeMonth = data?.month || appliedFilters.month || "";
    const reset: FilterState = { ...DEFAULT_FILTERS, month: activeMonth };
    setLoading(true);
    setExpandedLineIds({});
    setDraftFilters(reset);
    setAppliedFilters(reset);
    setPage(1);
  };

  const handleMonthChange = (nextMonth: string) => {
    const nextFilters: FilterState = {
      ...draftFilters,
      month: nextMonth,
      orderDateFrom: "",
      orderDateTo: "",
    };
    setLoading(true);
    setExpandedLineIds({});
    setDraftFilters(nextFilters);
    setAppliedFilters(nextFilters);
    setPage(1);
  };

  const handleSyncAll = async () => {
    setSyncingTrigger(true);
    setSyncNotice("");
    setError("");
    try {
      const response = await fetch("/api/settlement/order-sync-runs/all", {
        method: "POST",
        headers: { "content-type": "application/json" },
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => undefined)) as { detail?: string } | undefined;
        throw new Error(body?.detail || `触发同步失败（HTTP ${response.status}）`);
      }
      const body = (await response.json()) as {
        runs?: Array<{ storeId: string; storeName: string; runId: string; reused: boolean }>;
      };
      const count = body.runs?.length ?? 0;
      setSyncNotice(
        count > 0
          ? `已触发 ${count} 个已授权店铺同步（覆盖近 3 个月跨月签收与售后），完成后将自动刷新。`
          : "当前没有已授权连接的可同步店铺，请先在店铺管理完成授权。",
      );
      setRefreshToken((token) => token + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "触发同步失败");
    } finally {
      setSyncingTrigger(false);
    }
  };

  const exportUrl = useMemo(() => {
    const params = buildQueryParams(appliedFilters, 1, 500);
    params.delete("page");
    params.delete("pageSize");
    return `/api/settlement/reports/order-summary/export?${params.toString()}`;
  }, [appliedFilters]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const activeMonth = data?.month || appliedFilters.month;
  const hasActiveSearch = Boolean(
    appliedFilters.productCode.trim()
    || appliedFilters.orderNumber.trim()
    || appliedFilters.storeId
    || appliedFilters.orderDateFrom
    || appliedFilters.orderDateTo
    || appliedFilters.afterSaleDateFrom
    || appliedFilters.afterSaleDateTo,
  );

  return (
    <div className="flex flex-col gap-4">
      {/* 页眉：月份切换 + 操作按钮 + 预估商品收入汇总 */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
              <span>统计月份</span>
              <select
                aria-label="统计月份"
                value={activeMonth}
                onChange={(e) => handleMonthChange(e.target.value)}
                className="h-9 rounded-lg border border-[var(--border-default)] bg-white px-3 text-sm font-medium text-[var(--text-primary)] shadow-xs outline-none focus:border-stone-900"
              >
                {(data?.availableMonths ?? (activeMonth ? [activeMonth] : [])).map((month) => (
                  <option key={month} value={month}>
                    {formatMonthLabel(month)}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)]">
              <span>
                美西 T-1 截止日：
                <strong className="font-mono text-[var(--text-primary)]">
                  {data?.cutoffDateUs || "—"}
                </strong>
              </span>
              <span className="text-[var(--border-strong)]">|</span>
              <span>
                最近同步：
                <strong className="text-[var(--text-primary)]">
                  {formatChinaTimeShort(data?.syncMeta.lastSuccessAt ?? null)}
                </strong>
              </span>
              <span className="text-[var(--border-strong)]">|</span>
              <span>每日北京时间 07:00 自动更新</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSyncAll()}
              disabled={syncingTrigger || syncingCount > 0}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-white px-3.5 text-sm font-medium text-[var(--text-primary)] shadow-xs transition hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {syncingTrigger || syncingCount > 0 ? (
                <>
                  <span className="size-2 animate-pulse rounded-full bg-amber-500" />
                  <span>{syncingCount > 0 ? `同步中 (${syncingCount} 店)` : "提交同步中..."}</span>
                </>
              ) : (
                <span>立即同步</span>
              )}
            </button>
            <a
              href={exportUrl}
              download
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 text-sm font-medium text-white shadow-xs transition hover:bg-stone-800"
            >
              导出 CSV
            </a>
          </div>
        </div>

        {/* 页眉核心汇总指标卡片 */}
        <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-4 py-3">
            <p className="text-xs font-medium text-[var(--text-secondary)]">
              预估总收入（全部订单 USD）
              {hasActiveSearch ? <span className="ml-1 text-amber-700">· 已筛选</span> : null}
            </p>
            <p className="mt-1 font-mono text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {formatUsd(data?.summary.totalExpectedIncomeUsd ?? 0)}
            </p>
          </div>

          <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/50 px-4 py-3">
            <p className="text-xs font-medium text-emerald-800">
              有效预估收入（剔除退款/取消及售后 USD）
            </p>
            <p className="mt-1 font-mono text-2xl font-semibold tracking-tight text-emerald-900">
              {formatUsd(data?.summary.validExpectedIncomeUsd ?? 0)}
            </p>
          </div>

          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-4 py-3">
            <p className="text-xs font-medium text-[var(--text-secondary)]">订单数 / 商品明细行</p>
            <p className="mt-1 font-mono text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {data?.summary.orderCount ?? 0}
              <span className="ml-1.5 text-sm font-normal text-[var(--text-secondary)]">
                单 / {data?.summary.lineCount ?? 0} 行
              </span>
            </p>
          </div>

          <div className="rounded-lg border border-rose-200/70 bg-rose-50/40 px-4 py-3">
            <p className="text-xs font-medium text-rose-800">关联售后明细行（含跨月售后）</p>
            <p className="mt-1 font-mono text-2xl font-semibold tracking-tight text-rose-900">
              {data?.summary.afterSaleLineCount ?? 0}
              <span className="ml-1.5 text-sm font-normal text-rose-700/80">行</span>
            </p>
          </div>
        </div>

        {syncNotice ? (
          <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-800">
            {syncNotice}
          </div>
        ) : null}
        {error ? (
          <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {error}
          </div>
        ) : null}
      </section>

      {/* 筛选/搜索栏 */}
      <form
        onSubmit={handleApplyFilters}
        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-xs"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
          <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
            <span>货号</span>
            <input
              type="text"
              value={draftFilters.productCode}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, productCode: e.target.value }))}
              placeholder="输入货号模糊搜索"
              className="h-9 rounded-lg border border-[var(--border-default)] bg-white px-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-stone-900"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
            <span>订单号</span>
            <input
              type="text"
              value={draftFilters.orderNumber}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, orderNumber: e.target.value }))}
              placeholder="输入订单号搜索"
              className="h-9 rounded-lg border border-[var(--border-default)] bg-white px-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-stone-900"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
            <span>店铺</span>
            <select
              value={draftFilters.storeId}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, storeId: e.target.value }))}
              className="h-9 rounded-lg border border-[var(--border-default)] bg-white px-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-stone-900"
            >
              <option value="">全部店铺</option>
              {(data?.stores ?? []).map((store) => (
                <option key={store.storeId} value={store.storeId}>
                  {store.storeName}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
            <span>订单创建时间（美西）</span>
            <div className="flex items-center gap-1">
              <input
                type="date"
                aria-label="订单创建开始日期"
                value={draftFilters.orderDateFrom}
                onChange={(e) => setDraftFilters((prev) => ({ ...prev, orderDateFrom: e.target.value }))}
                className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-white px-2 text-xs text-[var(--text-primary)] outline-none focus:border-stone-900"
              />
              <span className="text-stone-400">-</span>
              <input
                type="date"
                aria-label="订单创建结束日期"
                value={draftFilters.orderDateTo}
                onChange={(e) => setDraftFilters((prev) => ({ ...prev, orderDateTo: e.target.value }))}
                className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-white px-2 text-xs text-[var(--text-primary)] outline-none focus:border-stone-900"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
            <span>售后时间（美西）</span>
            <div className="flex items-center gap-1">
              <input
                type="date"
                aria-label="售后开始日期"
                value={draftFilters.afterSaleDateFrom}
                onChange={(e) =>
                  setDraftFilters((prev) => ({ ...prev, afterSaleDateFrom: e.target.value }))
                }
                className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-white px-2 text-xs text-[var(--text-primary)] outline-none focus:border-stone-900"
              />
              <span className="text-stone-400">-</span>
              <input
                type="date"
                aria-label="售后结束日期"
                value={draftFilters.afterSaleDateTo}
                onChange={(e) =>
                  setDraftFilters((prev) => ({ ...prev, afterSaleDateTo: e.target.value }))
                }
                className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-white px-2 text-xs text-[var(--text-primary)] outline-none focus:border-stone-900"
              />
            </div>
          </div>

          <div className="flex items-end gap-2">
            <button
              type="submit"
              className="h-9 flex-1 rounded-lg bg-stone-900 px-3 text-sm font-medium text-white shadow-xs transition hover:bg-stone-800"
            >
              查询
            </button>
            <button
              type="button"
              onClick={handleResetFilters}
              className="h-9 rounded-lg border border-[var(--border-default)] bg-white px-3 text-sm font-medium text-[var(--text-secondary)] transition hover:bg-stone-50"
            >
              重置
            </button>
          </div>
        </div>
      </form>

      {/* 订单汇总数据表（严格 13 列顺序） */}
      <section className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5 text-xs text-[var(--text-secondary)]">
          <span>
            排序规则：按美西日期倒序 → 同日内按店铺正序聚合 → 同店按订单创建时间倒序（时间悬停可查看北京时间）
          </span>
          <span>
            共 <strong className="text-[var(--text-primary)]">{data?.total ?? 0}</strong> 条记录
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[1140px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-stone-50/90 text-[11px] font-semibold text-[var(--text-secondary)]">
                <th className="w-[96px] px-3 py-2.5">商品图片</th>
                <th className="w-[105px] px-3 py-2.5">店铺</th>
                <th className="w-[160px] px-3 py-2.5">订单号</th>
                <th className="w-[96px] px-3 py-2.5">订单状态</th>
                <th className="w-[130px] px-3 py-2.5">货号</th>
                <th className="w-[115px] px-3 py-2.5">规格</th>
                <th className="w-[150px] px-3 py-2.5">订单创建时间</th>
                <th className="w-[105px] px-3 py-2.5">发货模式</th>
                <th className="w-[150px] px-3 py-2.5">订单签收时间</th>
                <th className="w-[110px] px-3 py-2.5 text-right">预计商品收入</th>
                <th className="w-[120px] px-3 py-2.5 text-center">退货信息</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {loading && !data ? (
                <tr>
                  <td colSpan={11} className="px-4 py-14 text-center text-sm text-[var(--text-secondary)]">
                    正在加载月度订单汇总...
                  </td>
                </tr>
              ) : !data || data.items.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-4 py-14 text-center text-sm text-[var(--text-secondary)]">
                    当前月份或筛选条件下暂无订单记录。
                  </td>
                </tr>
              ) : (
                data.items.map((row, index) => {
                  const prev = index > 0 ? data.items[index - 1] : undefined;
                  const isNewDayOrStore =
                    !prev || prev.orderDateUs !== row.orderDateUs || prev.storeName !== row.storeName;
                  const hasAfterSales = row.afterSales.length > 0;
                  const isExpanded = Boolean(hasAfterSales && expandedLineIds[row.lineId]);

                  return (
                    <Fragment key={row.lineId}>
                      <tr
                        className={`align-middle transition hover:bg-stone-50/80 ${
                          isNewDayOrStore && index > 0 ? "border-t-2 border-t-stone-300/80" : ""
                        } ${hasAfterSales ? "bg-rose-50/20" : ""}`}
                      >
                        {/* 1. 商品图片（放大展示） */}
                        <td className="px-3 py-2.5">
                          <ProductImageCell
                            row={row}
                            fallbackAssetUrl={
                              row.sourceProductId ? fallbackImageMap[row.sourceProductId] : undefined
                            }
                          />
                        </td>

                        {/* 2. 店铺 */}
                        <td className="px-3 py-2.5">
                          <div className="flex flex-col gap-0.5">
                            <span className="font-medium text-[var(--text-primary)]">{row.storeName}</span>
                            {isNewDayOrStore && row.orderDateUs ? (
                              <span className="inline-flex w-fit rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] text-stone-600">
                                {row.orderDateUs}
                              </span>
                            ) : null}
                          </div>
                        </td>

                        {/* 3. 订单号 */}
                        <td className="px-3 py-2.5">
                          <CopyableValue value={row.orderNumber} className="text-[var(--text-primary)]" />
                        </td>

                        {/* 4. 订单状态 */}
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${orderStatusBadgeClass(row.orderStatus)}`}
                          >
                            {row.orderStatus || "—"}
                          </span>
                        </td>

                        {/* 5. 货号 */}
                        <td className="px-3 py-2.5">
                          <CopyableValue value={row.productCode} className="text-[var(--text-primary)]" />
                        </td>

                        {/* 6. 规格 */}
                        <td className="px-3 py-2.5 text-[var(--text-primary)]">
                          {row.spec || <span className="text-[var(--text-muted)]">—</span>}
                        </td>

                        {/* 7. 订单创建时间（美西时间，悬停看北京时间） */}
                        <td
                          className="px-3 py-2.5 font-mono text-[11px] text-[var(--text-primary)]"
                          title={row.orderCreatedAtChina ? `北京时间：${row.orderCreatedAtChina}` : undefined}
                        >
                          {row.orderCreatedAtUs || <span className="text-[var(--text-muted)]">—</span>}
                        </td>

                        {/* 8. 发货模式 */}
                        <td className="px-3 py-2.5 text-[var(--text-primary)]">
                          {row.fulfillmentMode || <span className="text-[var(--text-muted)]">—</span>}
                        </td>

                        {/* 9. 订单签收时间（美西时间，支持跨月更新） */}
                        <td
                          className="px-3 py-2.5 font-mono text-[11px] text-[var(--text-primary)]"
                          title={row.signedAtChina ? `北京时间：${row.signedAtChina}` : undefined}
                        >
                          {row.signedAtUs || <span className="text-[var(--text-muted)]">—</span>}
                        </td>

                        {/* 10. 预计商品收入 */}
                        <td
                          className={`px-3 py-2.5 text-right font-mono text-xs font-medium ${
                            row.isExcludedFromValidIncome
                              ? "text-stone-400 line-through"
                              : "text-[var(--text-primary)]"
                          }`}
                          title={
                            row.isExcludedFromValidIncome
                              ? "已退款/取消或存在售后，已从有效预估收入中剔除"
                              : undefined
                          }
                        >
                          {formatUsd(row.expectedIncomeUsd)}
                        </td>

                        {/* 11. 退货信息（仅在有退货单时渲染点击按钮） */}
                        <td className="px-3 py-2.5 text-center">
                          {hasAfterSales ? (
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={() => toggleExpandedLine(row.lineId)}
                              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium shadow-2xs transition ${
                                isExpanded
                                  ? "border-rose-300 bg-rose-100 text-rose-800 hover:bg-rose-200/70"
                                  : "border-rose-200 bg-white text-rose-700 hover:bg-rose-50"
                              }`}
                            >
                              <span>
                                {isExpanded
                                  ? "收起退货"
                                  : row.afterSales.length > 1
                                    ? `查看退货 (${row.afterSales.length})`
                                    : "查看退货"}
                              </span>
                              <span className="font-mono text-xs leading-none">
                                {isExpanded ? "−" : "+"}
                              </span>
                            </button>
                          ) : null}
                        </td>
                      </tr>

                      {/* 按需展开的退货详情子行 */}
                      {isExpanded ? (
                        <tr className="bg-stone-50/85">
                          <td colSpan={11} className="px-4 py-3">
                            <div className="flex flex-col gap-2 rounded-lg border border-rose-200/80 bg-white px-4 py-3 shadow-2xs">
                              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-2">
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-semibold text-rose-800">
                                    退货 / 售后详情
                                  </span>
                                  <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[11px] font-medium text-rose-700">
                                    共 {row.afterSales.length} 笔
                                  </span>
                                </div>
                                <span className="text-[11px] text-[var(--text-secondary)]">
                                  关联订单：{row.orderNumber}（{row.storeName}）
                                </span>
                              </div>

                              <div className="divide-y divide-stone-100">
                                {row.afterSales.map((item) => (
                                  <dl
                                    key={item.returnId}
                                    className="grid grid-cols-1 gap-x-6 gap-y-2.5 py-2.5 first:pt-0.5 last:pb-0.5 sm:grid-cols-2 lg:grid-cols-5"
                                  >
                                    <div className="flex flex-col gap-0.5">
                                      <dt className="text-[11px] text-[var(--text-secondary)]">
                                        售后单号
                                      </dt>
                                      <dd className="font-medium text-rose-700">
                                        <CopyableValue
                                          value={item.returnNumber}
                                          className=" -ml-1 text-rose-700"
                                        />
                                      </dd>
                                    </div>

                                    <div className="flex flex-col gap-0.5">
                                      <dt className="text-[11px] text-[var(--text-secondary)]">
                                        售后时间（美西）
                                      </dt>
                                      <dd
                                        className="font-mono text-xs text-[var(--text-primary)]"
                                        title={
                                          item.afterSaleAtChina
                                            ? `北京时间：${item.afterSaleAtChina}`
                                            : undefined
                                        }
                                      >
                                        {item.afterSaleAtUs || "—"}
                                      </dd>
                                    </div>

                                    <div className="flex flex-col gap-0.5">
                                      <dt className="text-[11px] text-[var(--text-secondary)]">
                                        售后状态
                                      </dt>
                                      <dd className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-primary)]">
                                        <span className="font-medium">{item.status || "—"}</span>
                                        {item.returnPackageStatus ? (
                                          <span className="rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10px] text-stone-600">
                                            包裹：{item.returnPackageStatus}
                                          </span>
                                        ) : null}
                                      </dd>
                                    </div>

                                    <div className="flex flex-col gap-0.5">
                                      <dt className="text-[11px] text-[var(--text-secondary)]">
                                        售后原因
                                      </dt>
                                      <dd className="text-xs font-medium text-rose-700">
                                        {item.reason || item.status || "—"}
                                      </dd>
                                    </div>

                                    <div className="flex flex-col gap-0.5">
                                      <dt className="text-[11px] text-[var(--text-secondary)]">
                                        退款金额 / 退货物流
                                      </dt>
                                      <dd className="flex flex-col gap-0.5 text-xs text-[var(--text-primary)]">
                                        <span className="font-mono">
                                          {item.refundAmount > 0
                                            ? item.currency && item.currency !== "USD"
                                              ? `${item.currency} ${item.refundAmount.toFixed(2)}`
                                              : formatUsd(item.refundAmount)
                                            : "—"}
                                        </span>
                                        {item.trackingNumber ? (
                                          <span className="inline-flex items-center gap-1 text-[11px] text-stone-600">
                                            {item.carrier ? <span>{item.carrier}</span> : null}
                                            <CopyableValue
                                              value={item.trackingNumber}
                                              className="-ml-1 text-stone-700"
                                            />
                                          </span>
                                        ) : null}
                                      </dd>
                                    </div>
                                  </dl>
                                ))}
                              </div>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* 分页器（全站统一 PaginationNav） */}
        {data && data.total > 0 ? (
          <PaginationNav
            ariaLabel="订单汇总分页"
            page={data.page}
            pageCount={totalPages}
            pageSize={pageSize}
            pageSizes={[20, 50, 100, 200]}
            totalCount={data.total}
            itemUnit="行"
            onPageChange={(nextPage) => {
              setLoading(true);
              setExpandedLineIds({});
              setPage(nextPage);
            }}
            onPageSizeChange={(nextSize) => {
              setLoading(true);
              setExpandedLineIds({});
              setPageSize(nextSize);
              setPage(1);
            }}
          />
        ) : null}
      </section>
    </div>
  );
}
