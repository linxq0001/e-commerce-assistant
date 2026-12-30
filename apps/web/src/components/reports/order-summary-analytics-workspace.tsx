"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { OrderSummaryAnalyticsPanel } from "./order-summary-analytics-panel";
import {
  DEFAULT_ANALYTICS_THRESHOLDS,
  type AnalyticsThresholdState,
  type OrderSummaryAnalyticsResponse,
} from "./order-summary-brief";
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
} from "./order-summary-shared";
import { useSharedProductFallbackImages } from "./use-shared-product-fallback-images";

function buildAnalyticsQueryParams(
  filters: OrderSummaryFilterState,
  thresholds: AnalyticsThresholdState,
): URLSearchParams {
  const params = buildOrderSummaryFilterParams(filters);
  params.set("pseudoMinLines", String(thresholds.pseudoBestSellerMinLines));
  params.set("pseudoAfterSalePct", String(thresholds.pseudoBestSellerAfterSaleRatePct));
  params.set("overdueDays", String(thresholds.overdueUnsignedDays));
  params.set("expandMinLines", String(thresholds.expansionMinValidLines));
  params.set("expandMaxAfterSalePct", String(thresholds.expansionMaxAfterSaleRatePct));
  return params;
}

export function OrderSummaryAnalyticsWorkspace({
  initialFilters,
}: {
  initialFilters?: Partial<OrderSummaryFilterState>;
} = {}) {
  const router = useRouter();
  const [draftFilters, setDraftFilters] = useState<OrderSummaryFilterState>(() => ({
    ...DEFAULT_ORDER_SUMMARY_FILTERS,
    ...initialFilters,
  }));
  const [appliedFilters, setAppliedFilters] = useState<OrderSummaryFilterState>(() => ({
    ...DEFAULT_ORDER_SUMMARY_FILTERS,
    ...initialFilters,
  }));
  const [thresholds, setThresholds] = useState<AnalyticsThresholdState>(
    DEFAULT_ANALYTICS_THRESHOLDS,
  );
  const [analyticsData, setAnalyticsData] = useState<OrderSummaryAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [syncingTrigger, setSyncingTrigger] = useState(false);
  const [syncNotice, setSyncNotice] = useState("");
  const [syncError, setSyncError] = useState("");
  const [refreshToken, setRefreshToken] = useState(0);

  const loadAnalyticsData = useCallback(
    async (filters: OrderSummaryFilterState, currentThresholds: AnalyticsThresholdState) => {
      const params = buildAnalyticsQueryParams(filters, currentThresholds);
      const response = await fetch(
        `/api/settlement/reports/order-summary/analytics?${params.toString()}`,
        { cache: "no-store" },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => undefined)) as { detail?: string } | undefined;
        throw new Error(body?.detail || `加载运营分析失败（HTTP ${response.status}）`);
      }
      return (await response.json()) as OrderSummaryAnalyticsResponse;
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void loadAnalyticsData(appliedFilters, thresholds)
      .then((json) => {
        if (cancelled) return;
        setAnalyticsData(json);
        setError("");
        setLoading(false);
        if (!appliedFilters.month && json.month) {
          setDraftFilters((prev) => (prev.month ? prev : { ...prev, month: json.month }));
          setAppliedFilters((prev) => (prev.month ? prev : { ...prev, month: json.month }));
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "加载运营分析失败");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [appliedFilters, thresholds, refreshToken, loadAnalyticsData]);

  // 当存在同步中的店铺任务时，每 4 秒自动轮询刷新分析数据
  const syncingCount = analyticsData?.syncMeta?.syncingCount ?? 0;
  useEffect(() => {
    if (syncingCount <= 0) return;
    const timer = window.setInterval(() => {
      setRefreshToken((token) => token + 1);
    }, 4_000);
    return () => window.clearInterval(timer);
  }, [syncingCount]);

  const fallbackProductIds = useMemo(
    () => [
      ...(analyticsData?.products ?? []).map((row) => row.sourceProductId),
      ...(analyticsData?.alerts.pseudoBestSellers ?? []).map((row) => row.sourceProductId),
      ...(analyticsData?.alerts.expansionCandidates ?? []).map((row) => row.sourceProductId),
    ],
    [analyticsData],
  );
  const fallbackImageMap = useSharedProductFallbackImages(fallbackProductIds);

  const handleApplyFilters = (event?: React.FormEvent) => {
    event?.preventDefault();
    setLoading(true);
    setAppliedFilters({ ...draftFilters });
  };

  const handleResetFilters = () => {
    const activeMonth = analyticsData?.month || appliedFilters.month || "";
    const reset: OrderSummaryFilterState = { ...DEFAULT_ORDER_SUMMARY_FILTERS, month: activeMonth };
    setLoading(true);
    setDraftFilters(reset);
    setAppliedFilters(reset);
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
  };

  const handleSyncAll = async () => {
    setSyncingTrigger(true);
    setSyncNotice("");
    setSyncError("");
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
      setSyncError(err instanceof Error ? err.message : "触发同步失败");
    } finally {
      setSyncingTrigger(false);
    }
  };

  const handleDrillDown = useCallback(
    (patch: { productCode?: string; orderNumber?: string; storeId?: string }) => {
      const activeMonth = analyticsData?.month || appliedFilters.month || "";
      const params = new URLSearchParams();
      if (activeMonth) params.set("month", activeMonth);
      if (patch.productCode) params.set("productCode", patch.productCode);
      if (patch.orderNumber) params.set("orderNumber", patch.orderNumber);
      if (patch.storeId) params.set("storeId", patch.storeId);
      const qs = params.toString();
      router.push(qs ? `/reports/order-summary?${qs}` : "/reports/order-summary");
    },
    [analyticsData?.month, appliedFilters.month, router],
  );

  const activeMonth = analyticsData?.month || appliedFilters.month;
  const hasActiveSearch = hasActiveOrderSummaryFilter(appliedFilters);
  const availableMonths = analyticsData?.availableMonths ?? (activeMonth ? [activeMonth] : []);
  const availableStores = useMemo<OrderSummaryStoreOption[]>(() => {
    if (analyticsData?.availableStores && analyticsData.availableStores.length > 0) {
      return analyticsData.availableStores;
    }
    const seen = new Set<string>();
    const derived: OrderSummaryStoreOption[] = [];
    for (const store of analyticsData?.stores.byStore ?? []) {
      if (!store.storeId || seen.has(store.storeId)) continue;
      seen.add(store.storeId);
      derived.push({ storeId: store.storeId, storeName: store.storeName });
    }
    return derived;
  }, [analyticsData]);

  const detailsHref = useMemo(() => {
    const params = buildOrderSummaryFilterParams(appliedFilters);
    const qs = params.toString();
    return qs ? `/reports/order-summary?${qs}` : "/reports/order-summary";
  }, [appliedFilters]);

  const overview = analyticsData?.overview;

  return (
    <div className="flex flex-col gap-4">
      {/* 页眉：月份切换 + 操作按钮 + 核心经营概览 */}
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
                {availableMonths.map((month) => (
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
                  {analyticsData?.cutoffDateUs || "—"}
                </strong>
              </span>
              <span className="text-[var(--border-strong)]">|</span>
              <span>
                最近同步：
                <strong className="text-[var(--text-primary)]">
                  {formatChinaTimeShort(analyticsData?.syncMeta?.lastSuccessAt ?? null)}
                </strong>
              </span>
              <span className="text-[var(--border-strong)]">|</span>
              <span>每日北京时间 07:00 自动更新</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {loading && analyticsData ? (
              <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                <span className="size-2 animate-pulse rounded-full bg-stone-400" />
                <span>更新中...</span>
              </span>
            ) : null}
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
            <Link
              href={detailsHref}
              prefetch={false}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 text-sm font-medium text-white shadow-xs transition hover:bg-stone-800"
            >
              查看订单明细
            </Link>
          </div>
        </div>

        {/* 核心经营概览指标卡片 */}
        <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-4 py-3">
            <p className="text-xs font-medium text-[var(--text-secondary)]">
              预估商品收入（USD）
              {hasActiveSearch ? <span className="ml-1 text-amber-700">· 已筛选</span> : null}
            </p>
            <p className="mt-1 tabular-nums text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {formatUsd(overview?.totalExpectedIncomeUsd ?? 0)}
            </p>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              有效：
              <span className="tabular-nums font-medium text-emerald-700">
                {formatUsd(overview?.validExpectedIncomeUsd ?? 0)}
              </span>
            </p>
          </div>

          <div className="rounded-lg border border-rose-200/80 bg-rose-50/40 px-4 py-3">
            <p className="text-xs font-medium text-rose-800">售后率 / 售后损失</p>
            <p className="mt-1 tabular-nums text-2xl font-semibold tracking-tight text-rose-900">
              {overview?.afterSaleRatePct ?? 0}%
            </p>
            <p className="mt-0.5 text-xs text-rose-700/90">
              售后损失：
              <span className="tabular-nums font-medium">
                {formatUsd(overview?.afterSaleLossUsd ?? 0)}
              </span>
              （{overview?.afterSaleLineCount ?? 0} 行）
            </p>
          </div>

          <div className="rounded-lg border border-amber-200/80 bg-amber-50/40 px-4 py-3">
            <p className="text-xs font-medium text-amber-800">取消率 / 取消损失</p>
            <p className="mt-1 tabular-nums text-2xl font-semibold tracking-tight text-amber-900">
              {overview?.cancelRatePct ?? 0}%
            </p>
            <p className="mt-0.5 text-xs text-amber-700/90">
              取消损失：
              <span className="tabular-nums font-medium">
                {formatUsd(overview?.cancelledLossUsd ?? 0)}
              </span>
              （{overview?.cancelledLineCount ?? 0} 行）
            </p>
          </div>

          <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/50 px-4 py-3">
            <p className="text-xs font-medium text-emerald-800">签收率 / 客单价</p>
            <p className="mt-1 tabular-nums text-2xl font-semibold tracking-tight text-emerald-900">
              {overview?.signRatePct ?? 0}%
            </p>
            <p className="mt-0.5 text-xs text-emerald-800/85">
              客单价：
              <span className="tabular-nums font-medium">
                {formatUsd(overview?.avgOrderValueUsd ?? 0)}
              </span>
            </p>
          </div>

          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-4 py-3">
            <p className="text-xs font-medium text-[var(--text-secondary)]">订单数 / 有效明细</p>
            <p className="mt-1 tabular-nums text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {overview?.orderCount ?? 0}
              <span className="ml-1.5 text-sm font-normal text-[var(--text-secondary)]">
                单 / {overview?.lineCount ?? 0} 行
              </span>
            </p>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              有效明细：
              <span className="tabular-nums font-medium text-[var(--text-primary)]">
                {overview?.validLineCount ?? 0} 行
              </span>
            </p>
          </div>
        </div>

        {syncNotice ? (
          <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-800">
            {syncNotice}
          </div>
        ) : null}
        {syncError ? (
          <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {syncError}
          </div>
        ) : null}
      </section>

      {/* 筛选/搜索栏 */}
      <OrderSummaryFilterBar
        draftFilters={draftFilters}
        onChangeDraft={setDraftFilters}
        onSubmit={handleApplyFilters}
        onReset={handleResetFilters}
        stores={availableStores}
        activeMonth={activeMonth}
      />

      <div className="flex items-center justify-between px-0.5 text-xs text-[var(--text-secondary)]">
        <span>点击货号、店铺或超期订单号可一键跳转至「订单明细」查看对应行</span>
      </div>

      <OrderSummaryAnalyticsPanel
        analytics={analyticsData}
        loading={loading}
        error={error}
        monthLabel={formatMonthLabel(activeMonth)}
        thresholds={thresholds}
        onApplyThresholds={(next) => {
          setLoading(true);
          setThresholds(next);
        }}
        onResetThresholds={() => {
          setLoading(true);
          setThresholds(DEFAULT_ANALYTICS_THRESHOLDS);
        }}
        onDrillDown={handleDrillDown}
        fallbackImageMap={fallbackImageMap}
      />
    </div>
  );
}
