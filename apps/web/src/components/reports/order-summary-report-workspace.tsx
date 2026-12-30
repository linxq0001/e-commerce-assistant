"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { PaginationNav } from "@/components/ui/pagination-nav";
import { OrderSummaryFilterBar } from "./order-summary-filter-bar";
import {
  DEFAULT_ORDER_SUMMARY_FILTERS,
  buildOrderSummaryFilterParams,
  formatChinaTimeShort,
  formatMonthLabel,
  formatUsd,
  hasActiveOrderSummaryFilter,
  type OrderSummaryFilterState,
  type OrderSummaryStoreOption,
  type OrderSummarySyncMeta,
} from "./order-summary-shared";
import { useSharedProductFallbackImages } from "./use-shared-product-fallback-images";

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
  shippingSubsidyUsd: number | null;
  fulfillmentFeeUsd: number | null;
  netExpectedIncomeUsd: number;
  isSecondaryOrderLine: boolean;
  afterSales: OrderSummaryAfterSale[];
  afterSaleNumber: string;
  afterSaleAtUs: string;
  afterSaleAtChina: string;
  afterSaleReason: string;
  isUnshippedCancel?: boolean;
  isExcludedFromValidIncome: boolean;
}

interface OrderSummaryMetrics {
  totalExpectedIncomeUsd: number;
  totalShippingSubsidyUsd: number;
  totalFulfillmentFeeUsd: number;
  totalNetExpectedIncomeUsd: number;
  validExpectedIncomeUsd: number;
  validNetExpectedIncomeUsd: number;
  orderCount: number;
  lineCount: number;
  afterSaleLineCount: number;
}

interface OrderSummaryResponse {
  month: string;
  cutoffDateUs: string;
  cutoffIso: string;
  availableMonths: string[];
  stores: OrderSummaryStoreOption[];
  summary: OrderSummaryMetrics;
  items: OrderSummaryRow[];
  total: number;
  page: number;
  pageSize: number;
  syncMeta: OrderSummarySyncMeta;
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
      <span className="whitespace-nowrap tabular-nums">{value}</span>
      <span className="shrink-0 text-xs text-stone-400 opacity-0 transition group-hover:opacity-100">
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

function buildQueryParams(
  filters: OrderSummaryFilterState,
  page: number,
  pageSize: number,
): URLSearchParams {
  const params = buildOrderSummaryFilterParams(filters);
  params.set("page", String(page));
  params.set("pageSize", String(pageSize));
  return params;
}

export function OrderSummaryReportWorkspace({
  initialFilters,
}: {
  initialFilters?: Partial<OrderSummaryFilterState>;
} = {}) {
  const [draftFilters, setDraftFilters] = useState<OrderSummaryFilterState>(() => ({
    ...DEFAULT_ORDER_SUMMARY_FILTERS,
    ...initialFilters,
  }));
  const [appliedFilters, setAppliedFilters] = useState<OrderSummaryFilterState>(() => ({
    ...DEFAULT_ORDER_SUMMARY_FILTERS,
    ...initialFilters,
  }));
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState<OrderSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [syncingTrigger, setSyncingTrigger] = useState(false);
  const [syncNotice, setSyncNotice] = useState("");
  const [refreshToken, setRefreshToken] = useState(0);

  const loadReportData = useCallback(
    async (filters: OrderSummaryFilterState, targetPage: number, targetPageSize: number) => {
      const params = buildQueryParams(filters, targetPage, targetPageSize);
      const response = await fetch(`/api/settlement/reports/order-summary?${params.toString()}`, {
        cache: "no-store",
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => undefined)) as { detail?: string } | undefined;
        throw new Error(body?.detail || `加载订单明细失败（HTTP ${response.status}）`);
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
        setError(err instanceof Error ? err.message : "加载订单明细失败");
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

  const fallbackProductIds = useMemo(
    () => (data?.items ?? []).map((row) => row.sourceProductId),
    [data],
  );
  const fallbackImageMap = useSharedProductFallbackImages(fallbackProductIds);

  const handleApplyFilters = (event?: React.FormEvent) => {
    event?.preventDefault();
    setLoading(true);
    setPage(1);
    setAppliedFilters({ ...draftFilters });
  };

  const handleResetFilters = () => {
    const activeMonth = data?.month || appliedFilters.month || "";
    const reset: OrderSummaryFilterState = { ...DEFAULT_ORDER_SUMMARY_FILTERS, month: activeMonth };
    setLoading(true);
    setDraftFilters(reset);
    setAppliedFilters(reset);
    setPage(1);
  };

  const handleMonthChange = (nextMonth: string) => {
    const nextFilters: OrderSummaryFilterState = {
      ...draftFilters,
      month: nextMonth,
      orderDateFrom: "",
      orderDateTo: "",
    };
    setLoading(true);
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
    const params = buildOrderSummaryFilterParams(appliedFilters);
    return `/api/settlement/reports/order-summary/export?${params.toString()}`;
  }, [appliedFilters]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const activeMonth = data?.month || appliedFilters.month;
  const hasActiveSearch = hasActiveOrderSummaryFilter(appliedFilters);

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
        <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-4 py-3">
            <p className="text-xs font-medium text-[var(--text-secondary)]">
              预估商品收入（USD）
              {hasActiveSearch ? <span className="ml-1 text-amber-700">· 已筛选</span> : null}
            </p>
            <p className="mt-1 tabular-nums text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {formatUsd(data?.summary.totalExpectedIncomeUsd ?? 0)}
            </p>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              有效（剔除退款/售后）：
              <span className="tabular-nums font-medium text-emerald-700">
                {formatUsd(data?.summary.validExpectedIncomeUsd ?? 0)}
              </span>
            </p>
          </div>

          <div className="rounded-lg border border-sky-200/80 bg-sky-50/40 px-4 py-3">
            <p className="text-xs font-medium text-sky-800">运补费用汇总（USD）</p>
            <p className="mt-1 tabular-nums text-2xl font-semibold tracking-tight text-sky-900">
              +{formatUsd(data?.summary.totalShippingSubsidyUsd ?? 0)}
            </p>
            <p className="mt-0.5 text-xs text-sky-700/85">
              平台买家运费补贴（sellerShippingFee）
            </p>
          </div>

          <div className="rounded-lg border border-amber-200/80 bg-amber-50/40 px-4 py-3">
            <p className="text-xs font-medium text-amber-800">履约费用汇总（USD）</p>
            <p className="mt-1 tabular-nums text-2xl font-semibold tracking-tight text-amber-900">
              −{formatUsd(data?.summary.totalFulfillmentFeeUsd ?? 0)}
            </p>
            <p className="mt-0.5 text-xs text-amber-700/85">
              平台面单尾程履约服务费
            </p>
          </div>

          <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/50 px-4 py-3">
            <p className="text-xs font-medium text-emerald-800">
              有效预计净收入（商品+运补−履约）
            </p>
            <p className="mt-1 tabular-nums text-2xl font-semibold tracking-tight text-emerald-900">
              {formatUsd(data?.summary.validNetExpectedIncomeUsd ?? 0)}
            </p>
            <p className="mt-0.5 text-xs text-emerald-800/80">
              全部订单净收入：
              <span className="tabular-nums font-medium">
                {formatUsd(data?.summary.totalNetExpectedIncomeUsd ?? 0)}
              </span>
            </p>
          </div>

          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-4 py-3">
            <p className="text-xs font-medium text-[var(--text-secondary)]">订单数 / 明细与售后</p>
            <p className="mt-1 tabular-nums text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {data?.summary.orderCount ?? 0}
              <span className="ml-1.5 text-sm font-normal text-[var(--text-secondary)]">
                单 / {data?.summary.lineCount ?? 0} 行
              </span>
            </p>
            <p className="mt-0.5 text-xs text-rose-700">
              关联售后：{data?.summary.afterSaleLineCount ?? 0} 行（含跨月售后）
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
      <OrderSummaryFilterBar
        draftFilters={draftFilters}
        onChangeDraft={setDraftFilters}
        onSubmit={handleApplyFilters}
        onReset={handleResetFilters}
        stores={data?.stores ?? []}
        activeMonth={activeMonth}
      />

      {/* 订单明细数据表（严格 14 列顺序） */}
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
          <table className="w-full min-w-[1620px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-stone-50/90 text-xs font-semibold text-[var(--text-secondary)]">
                <th className="whitespace-nowrap px-3 py-2.5">商品图片</th>
                <th className="whitespace-nowrap px-3 py-2.5">店铺</th>
                <th className="whitespace-nowrap px-3 py-2.5">订单号</th>
                <th className="whitespace-nowrap px-3 py-2.5">订单状态</th>
                <th className="whitespace-nowrap px-3 py-2.5">货号</th>
                <th className="min-w-[120px] whitespace-nowrap px-3 py-2.5">规格</th>
                <th className="whitespace-nowrap px-3 py-2.5">订单创建时间</th>
                <th className="whitespace-nowrap px-3 py-2.5">发货模式</th>
                <th className="whitespace-nowrap px-3 py-2.5">订单签收时间</th>
                <th className="whitespace-nowrap px-3 py-2.5 text-right">预计商品收入</th>
                <th className="whitespace-nowrap px-3 py-2.5 text-right">预计净收入</th>
                <th className="whitespace-nowrap px-3 py-2.5">售后单号</th>
                <th className="whitespace-nowrap px-3 py-2.5">售后时间</th>
                <th className="min-w-[160px] whitespace-nowrap px-3 py-2.5">售后原因</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {loading && !data ? (
                <tr>
                  <td colSpan={14} className="px-4 py-14 text-center text-sm text-[var(--text-secondary)]">
                    正在加载月度订单明细...
                  </td>
                </tr>
              ) : !data || data.items.length === 0 ? (
                <tr>
                  <td colSpan={14} className="px-4 py-14 text-center text-sm text-[var(--text-secondary)]">
                    当前月份或筛选条件下暂无订单记录。
                  </td>
                </tr>
              ) : (
                data.items.map((row, index) => {
                  const prev = index > 0 ? data.items[index - 1] : undefined;
                  const isNewDayOrStore =
                    !prev || prev.orderDateUs !== row.orderDateUs || prev.storeName !== row.storeName;
                  const hasAfterSales = row.afterSales.length > 0;

                  return (
                    <tr
                      key={row.lineId}
                      className={`align-middle transition hover:bg-stone-50/80 ${
                        isNewDayOrStore && index > 0 ? "border-t-2 border-t-stone-300/80" : ""
                      } ${row.isUnshippedCancel ? "bg-stone-100/70" : hasAfterSales ? "bg-rose-50/20" : ""}`}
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
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <span className="font-medium text-[var(--text-primary)]">{row.storeName}</span>
                      </td>

                      {/* 3. 订单号 */}
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <CopyableValue value={row.orderNumber} className="text-[var(--text-primary)]" />
                      </td>

                      {/* 4. 订单状态 */}
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <span
                          title={
                            row.isUnshippedCancel
                              ? `原状态：${row.orderStatus}，发货前取消不计入预计商品收入`
                              : undefined
                          }
                          className={`inline-flex whitespace-nowrap rounded-md border px-2 py-0.5 font-medium ${orderStatusBadgeClass(row.isUnshippedCancel ? "已取消" : row.orderStatus)}`}
                        >
                          {row.isUnshippedCancel ? "用户取消" : row.orderStatus || "—"}
                        </span>
                      </td>

                      {/* 5. 货号 */}
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <CopyableValue value={row.productCode} className="text-[var(--text-primary)]" />
                      </td>

                      {/* 6. 规格 */}
                      <td className="px-3 py-2.5 text-[var(--text-primary)]">
                        {row.spec || <span className="text-[var(--text-muted)]">—</span>}
                      </td>

                      {/* 7. 订单创建时间（美西时间，悬停看北京时间） */}
                      <td
                        className="whitespace-nowrap px-3 py-2.5 tabular-nums text-[var(--text-primary)]"
                        title={row.orderCreatedAtChina ? `北京时间：${row.orderCreatedAtChina}` : undefined}
                      >
                        {row.orderCreatedAtUs || <span className="text-[var(--text-muted)]">—</span>}
                      </td>

                      {/* 8. 发货模式 */}
                      <td className="whitespace-nowrap px-3 py-2.5 text-[var(--text-primary)]">
                        {row.fulfillmentMode || <span className="text-[var(--text-muted)]">—</span>}
                      </td>

                      {/* 9. 订单签收时间（美西时间，支持跨月更新） */}
                      <td
                        className="whitespace-nowrap px-3 py-2.5 tabular-nums text-[var(--text-primary)]"
                        title={row.signedAtChina ? `北京时间：${row.signedAtChina}` : undefined}
                      >
                        {row.signedAtUs || <span className="text-[var(--text-muted)]">—</span>}
                      </td>

                      {/* 10. 预计商品收入 */}
                      <td
                        className={`whitespace-nowrap px-3 py-2.5 text-right font-medium tabular-nums ${
                          row.isExcludedFromValidIncome
                            ? "text-stone-400 line-through"
                            : "text-[var(--text-primary)]"
                        }`}
                        title={
                          row.isUnshippedCancel
                            ? "用户取消（发货前），不计入预计商品收入汇总"
                            : row.isExcludedFromValidIncome
                              ? "已退款/取消或存在售后，已从有效预估收入中剔除"
                              : undefined
                        }
                      >
                        {formatUsd(row.expectedIncomeUsd)}
                      </td>

                      {/* 11. 预计净收入（商品 + 运补 - 履约） */}
                      <td
                        className={`whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums ${
                          row.isExcludedFromValidIncome
                            ? "text-stone-400 line-through"
                            : "text-emerald-800"
                        }`}
                        title="预计净收入 = 预计商品收入 + 运补费用 − 履约费用"
                      >
                        {formatUsd(row.netExpectedIncomeUsd)}
                      </td>

                      {/* 12. 售后单号 */}
                      <td className="whitespace-nowrap px-3 py-2.5 align-middle">
                        {hasAfterSales ? (
                          <div className="flex flex-col gap-1">
                            {row.afterSales.map((item) => (
                              <CopyableValue
                                key={item.returnId}
                                value={item.returnNumber}
                                className="text-rose-700"
                              />
                            ))}
                          </div>
                        ) : (
                          <span className="text-[var(--text-muted)]">—</span>
                        )}
                      </td>

                      {/* 13. 售后时间（美西时间，悬停看北京时间） */}
                      <td className="whitespace-nowrap px-3 py-2.5 align-middle">
                        {hasAfterSales ? (
                          <div className="flex flex-col gap-1 tabular-nums text-[var(--text-primary)]">
                            {row.afterSales.map((item) => (
                              <span
                                key={item.returnId}
                                title={
                                  item.afterSaleAtChina
                                    ? `北京时间：${item.afterSaleAtChina}`
                                    : undefined
                                }
                              >
                                {item.afterSaleAtUs || "—"}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-[var(--text-muted)]">—</span>
                        )}
                      </td>

                      {/* 14. 售后原因 */}
                      <td className="px-3 py-2.5 align-middle">
                        {hasAfterSales ? (
                          <div className="flex flex-col gap-1 leading-snug text-rose-700">
                            {row.afterSales.map((item) => (
                              <span key={item.returnId} className="break-words">
                                {item.reason || item.status || "—"}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-[var(--text-muted)]">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* 分页器（全站统一 PaginationNav） */}
        {data && data.total > 0 ? (
          <PaginationNav
            ariaLabel="订单明细分页"
            page={data.page}
            pageCount={totalPages}
            pageSize={pageSize}
            pageSizes={[20, 50, 100, 200]}
            totalCount={data.total}
            itemUnit="行"
            onPageChange={(nextPage) => {
              setLoading(true);
              setPage(nextPage);
            }}
            onPageSizeChange={(nextSize) => {
              setLoading(true);
              setPageSize(nextSize);
              setPage(1);
            }}
          />
        ) : null}
      </section>
    </div>
  );
}
