"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PaginationNav } from "@/components/ui/pagination-nav";
import {
  buildProductDailyQueryString,
  formatCny,
  formatCtrPct,
  formatIntMetric,
  formatShortDateTime,
  getSopBadgeClass,
  getTrafficStatusDisplay,
  type ProductDailyResponse,
  type ProductDailyView,
} from "./product-daily-helpers";

const VIEW_TABS: Array<{ key: ProductDailyView; label: string }> = [
  { key: "all", label: "全部在架" },
  { key: "t7_rescue", label: "T+7 抢救" },
  { key: "t14_delist", label: "T+14 淘汰" },
  { key: "potential", label: "潜力放大" },
  { key: "size_stockout", label: "断码预警" },
];

export function ProductDailyWorkspace() {
  const [data, setData] = useState<ProductDailyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [dateUs, setDateUs] = useState("");
  const [storeId, setStoreId] = useState("");
  const [view, setView] = useState<ProductDailyView>("all");
  const [searchInput, setSearchInput] = useState("");
  const [queryKeyword, setQueryKeyword] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 50;

  const [syncingCatalog, setSyncingCatalog] = useState(false);
  const [triggeringTraffic, setTriggeringTraffic] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const fetchReport = useCallback(async (silent = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    if (!silent) setLoading(true);
    setError(null);
    try {
      const qs = buildProductDailyQueryString({
        ...(dateUs ? { dateUs } : {}),
        ...(storeId ? { storeId } : {}),
        view,
        ...(queryKeyword ? { q: queryKeyword } : {}),
        page,
        pageSize,
      });
      const response = await fetch(`/api/settlement/reports/product-daily?${qs}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { detail?: string } | null;
        throw new Error(body?.detail ?? `加载失败 (${response.status})`);
      }
      const json = (await response.json()) as ProductDailyResponse;
      setData(json);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "加载商品每日监控数据失败");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [dateUs, storeId, view, queryKeyword, page]);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    const qs = buildProductDailyQueryString({
      ...(dateUs ? { dateUs } : {}),
      ...(storeId ? { storeId } : {}),
      view,
      ...(queryKeyword ? { q: queryKeyword } : {}),
      page,
      pageSize,
    });
    void (async () => {
      try {
        const response = await fetch(`/api/settlement/reports/product-daily?${qs}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { detail?: string } | null;
          throw new Error(body?.detail ?? `加载失败 (${response.status})`);
        }
        const json = (await response.json()) as ProductDailyResponse;
        setData(json);
        setError(null);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "加载商品每日监控数据失败");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => {
      controller.abort();
    };
  }, [dateUs, storeId, view, queryKeyword, page]);

  const hasActiveTasks =
    (data?.catalogSyncMeta.syncingCount ?? 0) > 0
    || (data?.trafficSyncMeta.activeCount ?? 0) > 0;

  useEffect(() => {
    if (!hasActiveTasks) return;
    const timer = window.setInterval(() => {
      void fetchReport(true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [hasActiveTasks, fetchReport]);

  const handleSyncCatalog = async () => {
    setSyncingCatalog(true);
    setNotice(null);
    setError(null);
    try {
      const response = await fetch("/api/settlement/reports/product-daily/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(storeId ? { storeId } : {}),
      });
      const body = (await response.json().catch(() => null)) as {
        runs?: Array<{ storeId: string; reused?: boolean }>;
        detail?: string;
      } | null;
      if (!response.ok) {
        throw new Error(body?.detail ?? `同步触发失败 (${response.status})`);
      }
      const count = body?.runs?.length ?? 0;
      setNotice(
        count > 0
          ? `已触发 ${count} 家店铺的 OpenAPI 在架商品与销量同步，完成后将自动刷新。`
          : "当前没有可同步的 OpenAPI 授权店铺。",
      );
      await fetchReport(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "触发在架商品同步失败");
    } finally {
      setSyncingCatalog(false);
    }
  };

  const handleTrafficSync = async () => {
    setTriggeringTraffic(true);
    setNotice(null);
    setError(null);
    try {
      const response = await fetch("/api/settlement/reports/product-daily/traffic-sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(storeId ? { storeId } : {}),
      });
      const body = (await response.json().catch(() => null)) as {
        jobs?: Array<{ storeName: string; reused?: boolean }>;
        skippedStores?: Array<{ storeName: string; reason: string }>;
        detail?: string;
      } | null;
      if (!response.ok) {
        throw new Error(body?.detail ?? `流量采集任务派发失败 (${response.status})`);
      }
      const jobCount = body?.jobs?.length ?? 0;
      const skipped = body?.skippedStores?.length ?? 0;
      const skippedHint = skipped > 0 ? `（跳过 ${skipped} 家未绑定紫鸟店铺）` : "";
      setNotice(
        jobCount > 0
          ? `已派发 ${jobCount} 家店铺的紫鸟流量采集任务${skippedHint}，请保持本机 local-agent 与紫鸟店铺已登录。`
          : `没有可派发的紫鸟流量采集任务${skippedHint}。`,
      );
      await fetchReport(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "派发紫鸟流量采集任务失败");
    } finally {
      setTriggeringTraffic(false);
    }
  };

  const exportDateUs = dateUs || data?.dateUs || "";
  const exportUrl = `/api/settlement/reports/product-daily/export?${buildProductDailyQueryString({
    ...(exportDateUs ? { dateUs: exportDateUs } : {}),
    ...(storeId ? { storeId } : {}),
    view,
    ...(queryKeyword ? { q: queryKeyword } : {}),
  })}`;

  const tabCount = (tabKey: ProductDailyView): number => {
    if (!data) return 0;
    switch (tabKey) {
      case "all":
        return data.summary.totalOnlineSkcs;
      case "t7_rescue":
        return data.summary.t7RescueCount;
      case "t14_delist":
        return data.summary.t14DelistCount + data.summary.t14WatchCount;
      case "potential":
        return data.summary.potentialCount;
      case "size_stockout":
        return data.summary.sizeStockoutCount;
    }
  };

  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="flex flex-col gap-4">
      {/* Top KPI Cards */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <KpiCard
          title="在架总商品数"
          value={data ? String(data.summary.totalOnlineSkcs) : "—"}
          subtitle={
            data
              ? `流量已覆盖 ${data.summary.trafficCoveredSkcs} / ${data.summary.totalOnlineSkcs}`
              : "含 0 单在架 SKC"
          }
        />
        <KpiCard
          title="在架动销率"
          value={data ? `${data.summary.sellThroughRatePct.toFixed(1)}%` : "—"}
          subtitle={data ? `近14天有销 ${data.summary.activeSellingSkcs} 款` : "近14天动销"}
          tone="sky"
        />
        <KpiCard
          title="T+7 待抢救"
          value={data ? String(data.summary.t7RescueCount) : "—"}
          subtitle="在架7-13天且0单"
          tone="amber"
        />
        <KpiCard
          title="T+14 建议下架"
          value={data ? String(data.summary.t14DelistCount) : "—"}
          subtitle={
            data && data.summary.t14WatchCount > 0
              ? `另有延看至T+21 ${data.summary.t14WatchCount} 款`
              : "含高退货/负毛利红线"
          }
          tone="rose"
        />
        <KpiCard
          title="潜力放大"
          value={data ? String(data.summary.potentialCount) : "—"}
          subtitle="14天≥5单或连出3天"
          tone="emerald"
        />
        <KpiCard
          title="主力码断码"
          value={data ? String(data.summary.sizeStockoutCount) : "—"}
          subtitle="CN35-CN46 缺码预警"
          tone="amber"
        />
      </section>

      {/* Sync Meta & Ziniao Job Status Strip */}
      <section className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-xs text-[var(--text-secondary)]">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
          <span>
            数据日期（美西）：
            <strong className="font-semibold text-[var(--text-primary)]">{data?.dateUs ?? "—"}</strong>
          </span>
          <span>
            最近 OpenAPI 在架同步：
            <strong className="font-medium text-[var(--text-primary)]">
              {formatShortDateTime(data?.catalogSyncMeta.lastSuccessAt ?? null)}
            </strong>
          </span>
          <span>
            下次自动同步：
            <strong className="font-medium text-[var(--text-primary)]">
              {formatShortDateTime(data?.catalogSyncMeta.nextSyncAt ?? null)}
            </strong>
          </span>
          {hasActiveTasks ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 font-medium text-sky-700">
              正在同步/采集中，自动刷新中…
            </span>
          ) : null}
        </div>

        {data && data.trafficSyncMeta.statuses.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-[var(--text-muted)]">紫鸟流量任务状态：</span>
            {data.trafficSyncMeta.statuses.map((st) => {
              const display = getTrafficStatusDisplay(st.status);
              const detail = st.checkpointReason || st.errorDetail || "";
              return (
                <span
                  key={st.storeId}
                  title={detail || `更新时间：${st.updatedAt}`}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium ${display.className}`}
                >
                  <span>{st.storeName}</span>
                  <span>{display.label}</span>
                  {st.collectedSkcCount !== null && st.status === "succeeded" ? (
                    <span className="opacity-80">({st.collectedSkcCount})</span>
                  ) : null}
                  {st.status === "paused_auth" ? (
                    <span className="text-[11px] opacity-90">· 请在紫鸟登录后重试</span>
                  ) : null}
                </span>
              );
            })}
          </div>
        ) : null}
      </section>

      {/* Toolbar */}
      <section className="flex flex-col gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={syncingCatalog}
            onClick={() => void handleSyncCatalog()}
            className="inline-flex h-9 items-center justify-center rounded-lg bg-[var(--text-primary)] px-3.5 text-sm font-medium text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {syncingCatalog
              ? "触发中…"
              : storeId
                ? "同步当前店在架与销量（OpenAPI）"
                : "同步在架与销量（OpenAPI）"}
          </button>
          <button
            type="button"
            disabled={triggeringTraffic}
            onClick={() => void handleTrafficSync()}
            className="inline-flex h-9 items-center justify-center rounded-lg border border-emerald-600 bg-emerald-600 px-3.5 text-sm font-medium text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {triggeringTraffic
              ? "派发中…"
              : storeId
                ? "紫鸟采集当前店流量"
                : "紫鸟一键采集 7 店流量"}
          </button>

          <select
            aria-label="筛选店铺"
            value={storeId}
            onChange={(event) => {
              setStoreId(event.target.value);
              setPage(1);
            }}
            className="h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none"
          >
            <option value="">全部店铺</option>
            {(data?.stores ?? []).map((store) => (
              <option key={store.storeId} value={store.storeId}>
                {store.storeName}
              </option>
            ))}
          </select>

          <select
            aria-label="数据日期"
            value={dateUs || data?.dateUs || ""}
            onChange={(event) => {
              setDateUs(event.target.value);
              setPage(1);
            }}
            className="h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none"
          >
            {(data?.availableDates ?? []).map((dateKey) => (
              <option key={dateKey} value={dateKey}>
                {dateKey}
              </option>
            ))}
          </select>

          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              setQueryKeyword(searchInput.trim());
              setPage(1);
            }}
          >
            <input
              type="text"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="搜索货号 / SKC / SPU / 标题"
              className="h-9 w-56 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--text-secondary)]"
            />
            <button
              type="submit"
              className="h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
            >
              筛选
            </button>
          </form>

          <a
            href={exportUrl}
            download
            className="ml-auto inline-flex h-9 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
          >
            导出 CSV
          </a>
        </div>

        {/* Quick View Tabs */}
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
          {VIEW_TABS.map((tab) => {
            const active = view === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => {
                  setView(tab.key);
                  setPage(1);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? "border-[var(--text-primary)] bg-[var(--text-primary)] text-white"
                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[11px] ${
                    active ? "bg-white/20 text-white" : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                  }`}
                >
                  {tabCount(tab.key)}
                </span>
              </button>
            );
          })}
        </div>

        {notice ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
            {notice}
          </div>
        ) : null}
        {error ? (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {error}
          </div>
        ) : null}
      </section>

      {/* Main Monitoring Table */}
      <section className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="overflow-x-auto">
          <table className="min-w-[1280px] w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                <th className="px-3 py-2.5">店铺</th>
                <th className="px-3 py-2.5 min-w-[260px]">商品信息</th>
                <th className="px-3 py-2.5">上架日期 / T+N</th>
                <th className="px-3 py-2.5">流量漏斗（昨日 / 近7天）</th>
                <th className="px-3 py-2.5">销量（日 / 7天 / 14天）</th>
                <th className="px-3 py-2.5">售后退货率</th>
                <th className="px-3 py-2.5">预估净利（CNY）</th>
                <th className="px-3 py-2.5">主力码库存 / 断码</th>
                <th className="px-3 py-2.5 min-w-[220px]">SOP 诊断与动作建议</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {loading && !data ? (
                <tr>
                  <td colSpan={9} className="px-4 py-12 text-center text-sm text-[var(--text-muted)]">
                    正在加载商品每日监控数据…
                  </td>
                </tr>
              ) : data && data.items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-12 text-center text-sm text-[var(--text-muted)]">
                    当前筛选条件下暂无在架商品数据。可点击上方「同步在架与销量（OpenAPI）」拉取全量在架商品。
                  </td>
                </tr>
              ) : (
                (data?.items ?? []).map((item) => {
                  const hasTraffic = Boolean(item.trafficSyncedAt);
                  const isHighReturn = item.afterSaleRatePct > 25 && (item.units14d >= 3 || item.returnCount14d >= 2);
                  const isNegativeProfit = item.estimatedNetProfitCny14d !== null && item.estimatedNetProfitCny14d < 0;
                  return (
                    <tr
                      key={`${item.storeId}:${item.skc}`}
                      className="align-top transition hover:bg-[var(--bg-canvas)]/70"
                    >
                      <td className="px-3 py-3 whitespace-nowrap font-medium text-[var(--text-primary)]">
                        {item.storeName || item.storeId}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex items-start gap-2.5">
                          {item.imageUrl ? (
                            <img
                              src={item.imageUrl}
                              alt={item.title || item.skc}
                              className="h-12 w-12 shrink-0 rounded-md border border-[var(--border-subtle)] object-cover"
                            />
                          ) : (
                            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[10px] text-[var(--text-muted)]">
                              无图
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="line-clamp-2 font-medium text-[var(--text-primary)]">
                              {item.title || "未命名商品"}
                            </p>
                            <div className="mt-1 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] text-[var(--text-muted)]">
                              <span>货号: {item.productCode || "—"}</span>
                              <span>SKC: {item.skc}</span>
                              <span>SPU: {item.spu || "—"}</span>
                              {item.color ? <span>颜色: {item.color}</span> : null}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <div className="font-medium text-[var(--text-primary)]">
                          {item.daysOnline !== null ? `T+${item.daysOnline}` : "未知"}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          {item.firstShelfDateUs ?? "无上架时间"}
                        </div>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        {hasTraffic ? (
                          <div className="flex flex-col gap-1">
                            <div className="text-[11px] text-[var(--text-primary)]">
                              <span className="mr-1 text-[var(--text-muted)]">日:</span>
                              曝 {formatIntMetric(item.impressions1d)} / 点 {formatIntMetric(item.clicks1d)} /{" "}
                              {formatCtrPct(item.ctr1dPct)} / 加购 {formatIntMetric(item.addToCart1d)}
                            </div>
                            <div className="text-[11px] text-[var(--text-secondary)]">
                              <span className="mr-1 text-[var(--text-muted)]">7d:</span>
                              曝 {formatIntMetric(item.impressions7d)} / 点 {formatIntMetric(item.clicks7d)} /{" "}
                              {formatCtrPct(item.ctr7dPct)} / 加购 {formatIntMetric(item.addToCart7d)}
                            </div>
                          </div>
                        ) : (
                          <span className="inline-flex rounded border border-dashed border-[var(--border-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                            未采集
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <div className="font-medium text-[var(--text-primary)]">
                          {item.units1d} / {item.units7d} / {item.units14d}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          {item.consecutiveSaleDays > 0 ? `连出 ${item.consecutiveSaleDays} 天` : "无连续出单"}
                        </div>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <div className={isHighReturn ? "font-semibold text-rose-700" : "text-[var(--text-primary)]"}>
                          {item.afterSaleRatePct.toFixed(1)}%
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          退货 {item.returnCount14d} 单
                        </div>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <div
                          className={
                            isNegativeProfit
                              ? "font-semibold text-rose-700"
                              : item.estimatedNetProfitCny14d !== null && item.estimatedNetProfitCny14d > 0
                                ? "font-medium text-emerald-700"
                                : "text-[var(--text-secondary)]"
                          }
                        >
                          {formatCny(item.estimatedNetProfitCny14d)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          净收 ${item.netIncomeUsd14d.toFixed(2)}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-medium text-[var(--text-primary)]">
                          常规码 {item.inStockRegularSizeCount}/{item.regularSizeCount}
                          <span className="ml-1.5 text-[11px] font-normal text-[var(--text-muted)]">
                            总库 {item.totalInventory}
                          </span>
                        </div>
                        {item.outOfStockSizes.length > 0 ? (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {item.outOfStockSizes.map((size) => (
                              <span
                                key={size}
                                className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800"
                              >
                                缺 {size}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <div className="mt-0.5 text-[11px] text-emerald-700">主力码齐</div>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${getSopBadgeClass(item.diagnosis.tag)}`}
                          >
                            {item.diagnosis.label}
                          </span>
                          {item.diagnosis.sizeStockout ? (
                            <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                              断码预警
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-1 text-[11px] font-medium text-[var(--text-primary)]">
                          {item.diagnosis.subReason}
                        </div>
                        <div className="mt-0.5 text-[11px] leading-4 text-[var(--text-secondary)]">
                          {item.diagnosis.actionAdvice}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {data && data.total > 0 ? (
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-4 py-3 text-xs text-[var(--text-secondary)]">
            <span>
              共 <strong>{data.total}</strong> 条记录，第 {data.page} / {pageCount} 页
            </span>
            <PaginationNav
              ariaLabel="商品每日监控分页"
              page={data.page}
              pageCount={pageCount}
              onPageChange={(nextPage) => setPage(nextPage)}
            />
          </div>
        ) : null}
      </section>
    </div>
  );
}

function KpiCard(props: {
  title: string;
  value: string;
  subtitle: string;
  tone?: "default" | "sky" | "amber" | "rose" | "emerald";
}) {
  const toneClass =
    props.tone === "rose"
      ? "text-rose-700"
      : props.tone === "amber"
        ? "text-amber-700"
        : props.tone === "emerald"
          ? "text-emerald-700"
          : props.tone === "sky"
            ? "text-sky-700"
            : "text-[var(--text-primary)]";
  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3.5">
      <p className="text-xs font-medium text-[var(--text-secondary)]">{props.title}</p>
      <p className={`mt-1.5 text-2xl font-semibold tracking-tight ${toneClass}`}>{props.value}</p>
      <p className="mt-1 truncate text-[11px] text-[var(--text-muted)]">{props.subtitle}</p>
    </div>
  );
}
