"use client";

import { Fragment, useMemo, useState } from "react";
import {
  DEFAULT_ANALYTICS_THRESHOLDS,
  formatOrderSummaryMarkdownBrief,
  type AnalyticsThresholdState,
  type DailyTrendPoint,
  type OrderSummaryAnalyticsResponse,
  type ProductDiagnosisItem,
} from "./order-summary-brief";

interface OrderSummaryAnalyticsPanelProps {
  analytics: OrderSummaryAnalyticsResponse | null;
  loading: boolean;
  error: string;
  monthLabel: string;
  thresholds: AnalyticsThresholdState;
  onApplyThresholds: (next: AnalyticsThresholdState) => void;
  onResetThresholds: () => void;
  onDrillDown: (patch: { productCode?: string; orderNumber?: string; storeId?: string }) => void;
  fallbackImageMap: Record<string, string>;
}

const usdFmt = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const cnyFmt = new Intl.NumberFormat("zh-CN", {
  style: "currency",
  currency: "CNY",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatUsd(v: number): string {
  return usdFmt.format(Number.isFinite(v) ? v : 0);
}

function formatCny(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "缺成本";
  return cnyFmt.format(v);
}

function TinyThumb({
  url,
  fallbackUrl,
  alt,
}: {
  url: string;
  fallbackUrl?: string | undefined;
  alt: string;
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const src = [url, fallbackUrl].find((u) => u && !failed.includes(u)) ?? "";
  if (!src) {
    return (
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded border border-dashed border-stone-300 bg-stone-50 text-[10px] text-stone-400">
        无图
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- 兼容 SHEIN CDN 外链与本地鉴权资产图
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed((prev) => (prev.includes(src) ? prev : [...prev, src]))}
      className="h-10 w-10 shrink-0 rounded border border-stone-200 bg-white object-cover"
    />
  );
}

function DailyTrendChart({ points }: { points: DailyTrendPoint[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (points.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center text-xs text-[var(--text-secondary)]">
        当前范围暂无日销趋势数据
      </div>
    );
  }

  const width = 680;
  const height = 190;
  const padLeft = 46;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const maxVal = Math.max(
    1,
    ...points.map((p) => Math.max(p.totalExpectedIncomeUsd, p.validExpectedIncomeUsd)),
  );
  const stepX = points.length > 1 ? plotW / (points.length - 1) : plotW / 2;
  const barW = Math.max(4, Math.min(18, (plotW / Math.max(points.length, 1)) * 0.56));

  const xOf = (idx: number) => (points.length === 1 ? padLeft + plotW / 2 : padLeft + idx * stepX);
  const yOf = (val: number) => padTop + plotH - (val / maxVal) * plotH;

  const validPolyline = points.map((p, idx) => `${xOf(idx)},${yOf(p.validExpectedIncomeUsd)}`).join(" ");
  const hovered = hoveredIdx !== null ? points[hoveredIdx] : null;
  const labelInterval = Math.max(1, Math.ceil(points.length / 8));

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-52 w-full overflow-visible"
        role="img"
        aria-label="美西每日收入趋势图"
      >
        {[0, 0.5, 1].map((ratio) => {
          const y = padTop + plotH * (1 - ratio);
          return (
            <g key={ratio}>
              <line x1={padLeft} y1={y} x2={width - padRight} y2={y} stroke="#e7e5e4" strokeDasharray="3 3" />
              <text x={padLeft - 6} y={y + 3} textAnchor="end" className="fill-stone-400 text-[10px]">
                ${Math.round(maxVal * ratio)}
              </text>
            </g>
          );
        })}

        {points.map((p, idx) => {
          const x = xOf(idx);
          const barTop = yOf(p.totalExpectedIncomeUsd);
          const barH = Math.max(0, padTop + plotH - barTop);
          return (
            <g
              key={p.dateUs}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            >
              <rect
                x={x - barW / 2}
                y={barTop}
                width={barW}
                height={barH}
                rx={2}
                className={hoveredIdx === idx ? "fill-stone-400/70" : "fill-stone-200"}
              />
              <rect
                x={x - Math.max(barW, 14) / 2}
                y={padTop}
                width={Math.max(barW, 14)}
                height={plotH}
                fill="transparent"
              />
              {(idx % labelInterval === 0 || idx === points.length - 1) ? (
                <text x={x} y={height - 8} textAnchor="middle" className="fill-stone-500 text-[9px]">
                  {p.dateUs.slice(5)}
                </text>
              ) : null}
            </g>
          );
        })}

        <polyline fill="none" stroke="#059669" strokeWidth={2} points={validPolyline} />
        {points.map((p, idx) => (
          <circle
            key={`dot-${p.dateUs}`}
            cx={xOf(idx)}
            cy={yOf(p.validExpectedIncomeUsd)}
            r={hoveredIdx === idx ? 4 : 2.2}
            className="fill-emerald-600"
          />
        ))}
      </svg>

      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-xs bg-stone-300" />
            总预估收入
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-0.5 w-3 bg-emerald-600" />
            有效预估收入
          </span>
        </div>
        {hovered ? (
          <span className="font-mono text-[var(--text-primary)]">
            {hovered.dateUs} · {hovered.orderCount} 单 · 总 {formatUsd(hovered.totalExpectedIncomeUsd)} / 有效{" "}
            {formatUsd(hovered.validExpectedIncomeUsd)} · 售后 {hovered.afterSaleLineCount} 行
          </span>
        ) : (
          <span>悬停柱体查看当日明细</span>
        )}
      </div>
    </div>
  );
}

type AlertTab = "pseudo" | "expand" | "overdue" | "missing_cost";
type ProductSortKey = "validUsd" | "lines" | "afterSaleRate" | "profit";

const TAG_META: Record<ProductDiagnosisItem["tags"][number], { label: string; className: string }> = {
  star: { label: "主力款", className: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  pseudo_bestseller: { label: "伪爆款", className: "bg-rose-50 text-rose-700 border-rose-200" },
  negative_profit: { label: "负毛利", className: "bg-amber-50 text-amber-800 border-amber-200" },
  expandable: { label: "可扩品", className: "bg-sky-50 text-sky-700 border-sky-200" },
};

const FREIGHT_META: Record<ProductDiagnosisItem["freightReconciliation"], { label: string; className: string }> = {
  full_ledger: { label: "完整实付", className: "text-emerald-700" },
  partial_ledger: { label: "部分对账", className: "text-amber-700" },
  unreconciled: { label: "未对账头程", className: "text-stone-500" },
};

export function OrderSummaryAnalyticsPanel({
  analytics,
  loading,
  error,
  monthLabel,
  thresholds,
  onApplyThresholds,
  onResetThresholds,
  onDrillDown,
  fallbackImageMap,
}: OrderSummaryAnalyticsPanelProps) {
  const [showThresholds, setShowThresholds] = useState(false);
  const [draftThresholds, setDraftThresholds] = useState<AnalyticsThresholdState>(thresholds);
  const [copiedBrief, setCopiedBrief] = useState(false);
  const [alertTab, setAlertTab] = useState<AlertTab>("pseudo");
  const [productSort, setProductSort] = useState<ProductSortKey>("validUsd");
  const [expandedCodes, setExpandedCodes] = useState<Record<string, boolean>>({});

  const toggleThresholdPanel = () => {
    setDraftThresholds(thresholds);
    setShowThresholds((prev) => !prev);
  };

  const handleCopyBrief = async () => {
    if (!analytics) return;
    const md = formatOrderSummaryMarkdownBrief(analytics, monthLabel);
    try {
      await navigator.clipboard.writeText(md);
      setCopiedBrief(true);
      window.setTimeout(() => setCopiedBrief(false), 1500);
    } catch {
      // ignore clipboard denial
    }
  };

  const sortedProducts = useMemo(() => {
    if (!analytics) return [];
    const list = [...analytics.products];
    list.sort((a, b) => {
      if (productSort === "lines") return b.totalLineCount - a.totalLineCount;
      if (productSort === "afterSaleRate") {
        return b.afterSaleRatePct - a.afterSaleRatePct || b.afterSaleLineCount - a.afterSaleLineCount;
      }
      if (productSort === "profit") {
        const pA = a.estimatedNetProfitCny ?? Number.NEGATIVE_INFINITY;
        const pB = b.estimatedNetProfitCny ?? Number.NEGATIVE_INFINITY;
        return pB - pA;
      }
      return b.validExpectedIncomeUsd - a.validExpectedIncomeUsd;
    });
    return list;
  }, [analytics, productSort]);

  if (loading && !analytics) {
    return (
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-14 text-center text-sm text-[var(--text-secondary)]">
        正在汇总运营分析数据...
      </section>
    );
  }

  if (error) {
    return (
      <section className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-4 text-sm text-rose-800">
        {error}
      </section>
    );
  }

  if (!analytics) return null;

  const { overview, alerts, afterSales, stores, fulfillment } = analytics;
  const { profit } = overview;

  return (
    <div className="flex flex-col gap-4">
      {/* 1. 工具条：阈值微调 + 复制 Markdown 复盘简报 */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">运营分析视角</span>
            <span>
              当前阈值：伪爆款 ≥{analytics.thresholds.pseudoBestSellerMinLines}行且售后≥
              {analytics.thresholds.pseudoBestSellerAfterSaleRatePct}% · 超期&gt;
              {analytics.thresholds.overdueUnsignedDays}天 · 扩品 ≥
              {analytics.thresholds.expansionMinValidLines}有效行且售后&lt;
              {analytics.thresholds.expansionMaxAfterSaleRatePct}%
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={toggleThresholdPanel}
              className="h-8 rounded-lg border border-[var(--border-default)] bg-white px-3 text-xs font-medium text-[var(--text-primary)] transition hover:bg-stone-50"
            >
              {showThresholds ? "收起阈值设置" : "阈值设置"}
            </button>
            <button
              type="button"
              onClick={() => void handleCopyBrief()}
              className="h-8 rounded-lg bg-stone-900 px-3 text-xs font-medium text-white transition hover:bg-stone-800"
            >
              {copiedBrief ? "已复制 Markdown 简报" : "复制 Markdown 复盘简报"}
            </button>
          </div>
        </div>

        {showThresholds ? (
          <form
            className="mt-3 grid grid-cols-1 gap-3 border-t border-[var(--border-subtle)] pt-3 sm:grid-cols-2 lg:grid-cols-6"
            onSubmit={(e) => {
              e.preventDefault();
              onApplyThresholds(draftThresholds);
              setShowThresholds(false);
            }}
          >
            <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
              <span>伪爆款最少行数</span>
              <input
                type="number"
                min={1}
                max={500}
                value={draftThresholds.pseudoBestSellerMinLines}
                onChange={(e) =>
                  setDraftThresholds((p) => ({
                    ...p,
                    pseudoBestSellerMinLines: Number(e.target.value) || 1,
                  }))
                }
                className="h-8 rounded border border-[var(--border-default)] bg-white px-2 text-xs text-[var(--text-primary)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
              <span>伪爆款售后率(%)</span>
              <input
                type="number"
                min={0}
                max={100}
                step={0.5}
                value={draftThresholds.pseudoBestSellerAfterSaleRatePct}
                onChange={(e) =>
                  setDraftThresholds((p) => ({
                    ...p,
                    pseudoBestSellerAfterSaleRatePct: Number(e.target.value) || 0,
                  }))
                }
                className="h-8 rounded border border-[var(--border-default)] bg-white px-2 text-xs text-[var(--text-primary)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
              <span>超期未签收天数</span>
              <input
                type="number"
                min={1}
                max={180}
                value={draftThresholds.overdueUnsignedDays}
                onChange={(e) =>
                  setDraftThresholds((p) => ({
                    ...p,
                    overdueUnsignedDays: Number(e.target.value) || 1,
                  }))
                }
                className="h-8 rounded border border-[var(--border-default)] bg-white px-2 text-xs text-[var(--text-primary)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
              <span>扩品最少有效行</span>
              <input
                type="number"
                min={1}
                max={500}
                value={draftThresholds.expansionMinValidLines}
                onChange={(e) =>
                  setDraftThresholds((p) => ({
                    ...p,
                    expansionMinValidLines: Number(e.target.value) || 1,
                  }))
                }
                className="h-8 rounded border border-[var(--border-default)] bg-white px-2 text-xs text-[var(--text-primary)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
              <span>扩品最大售后率(%)</span>
              <input
                type="number"
                min={0}
                max={100}
                step={0.5}
                value={draftThresholds.expansionMaxAfterSaleRatePct}
                onChange={(e) =>
                  setDraftThresholds((p) => ({
                    ...p,
                    expansionMaxAfterSaleRatePct: Number(e.target.value) || 0,
                  }))
                }
                className="h-8 rounded border border-[var(--border-default)] bg-white px-2 text-xs text-[var(--text-primary)]"
              />
            </label>
            <div className="flex items-end gap-2">
              <button
                type="submit"
                className="h-8 flex-1 rounded bg-stone-900 px-2.5 text-xs font-medium text-white hover:bg-stone-800"
              >
                应用
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraftThresholds(DEFAULT_ANALYTICS_THRESHOLDS);
                  onResetThresholds();
                  setShowThresholds(false);
                }}
                className="h-8 rounded border border-[var(--border-default)] bg-white px-2.5 text-xs text-[var(--text-secondary)] hover:bg-stone-50"
              >
                默认
              </button>
            </div>
          </form>
        ) : null}
      </section>

      {/* 2. 可执行预警中心 */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">可执行预警与运营建议</h2>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: "pseudo", label: "伪爆款/负毛利", count: alerts.pseudoBestSellers.length },
                { id: "expand", label: "跨店扩品建议", count: alerts.expansionCandidates.length },
                { id: "overdue", label: "超期未签收", count: alerts.overdueTotalCount },
                { id: "missing_cost", label: "缺成本商品", count: alerts.missingCostProducts.length },
              ] as Array<{ id: AlertTab; label: string; count: number }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setAlertTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                  alertTab === tab.id
                    ? "border-stone-900 bg-stone-900 text-white"
                    : "border-[var(--border-default)] bg-white text-[var(--text-secondary)] hover:bg-stone-50"
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`rounded px-1.5 py-0.2 font-mono text-[10px] ${
                    alertTab === tab.id ? "bg-white/20 text-white" : "bg-stone-100 text-stone-700"
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="mt-3">
          {alertTab === "pseudo" ? (
            alerts.pseudoBestSellers.length === 0 ? (
              <p className="py-4 text-center text-xs text-[var(--text-secondary)]">
                当前阈值下暂无伪爆款或负毛利商品。
              </p>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {alerts.pseudoBestSellers.map((item) => (
                  <div key={item.productCode} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <TinyThumb
                        url={item.productImageUrl}
                        fallbackUrl={item.sourceProductId ? fallbackImageMap[item.sourceProductId] : undefined}
                        alt={item.productCode}
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                            {item.productCode}
                          </span>
                          <span className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">
                            售后 {item.afterSaleLineCount}/{item.totalLineCount} ({item.afterSaleRatePct}%)
                          </span>
                          <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                            净利 {formatCny(item.estimatedNetProfitCny)}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                          {item.topReason ? `主因：${item.topReason} · ` : ""}
                          建议：{item.suggestedAction}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onDrillDown({ productCode: item.productCode })}
                      className="shrink-0 rounded-lg border border-[var(--border-default)] bg-white px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-stone-50"
                    >
                      查看明细
                    </button>
                  </div>
                ))}
              </div>
            )
          ) : null}

          {alertTab === "expand" ? (
            alerts.expansionCandidates.length === 0 ? (
              <p className="py-4 text-center text-xs text-[var(--text-secondary)]">
                {analytics.totalStoresCount <= 1
                  ? "当前仅检测到 1 家店铺，暂不生成跨店扩品建议。"
                  : "当前阈值下暂无待复制的跨店扩品候选。"}
              </p>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {alerts.expansionCandidates.map((item) => (
                  <div key={item.productCode} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <TinyThumb
                        url={item.productImageUrl}
                        fallbackUrl={item.sourceProductId ? fallbackImageMap[item.sourceProductId] : undefined}
                        alt={item.productCode}
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                            {item.productCode}
                          </span>
                          <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                            有效 {item.validLineCount} 行 · 售后率 {item.afterSaleRatePct}%
                          </span>
                          <span className="font-mono text-[11px] text-[var(--text-primary)]">
                            {formatUsd(item.validExpectedIncomeUsd)}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                          已在 [{item.activeStoreNames.join("、")}] 出单 → 建议复制至 [
                          <strong className="text-sky-700">{item.missingStoreNames.join("、")}</strong>]
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onDrillDown({ productCode: item.productCode })}
                      className="shrink-0 rounded-lg border border-[var(--border-default)] bg-white px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-stone-50"
                    >
                      查看明细
                    </button>
                  </div>
                ))}
              </div>
            )
          ) : null}

          {alertTab === "overdue" ? (
            fulfillment.overdueOrders.length === 0 ? (
              <p className="py-4 text-center text-xs text-[var(--text-secondary)]">
                暂无超过 {analytics.thresholds.overdueUnsignedDays} 天未签收的异常订单。
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)]">
                      <th className="py-2 pr-3">店铺</th>
                      <th className="py-2 pr-3">订单号</th>
                      <th className="py-2 pr-3">货号</th>
                      <th className="py-2 pr-3">下单日</th>
                      <th className="py-2 pr-3">发货模式</th>
                      <th className="py-2 pr-3">州</th>
                      <th className="py-2 pr-3 text-right">已逾天数</th>
                      <th className="py-2 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {fulfillment.overdueOrders.map((row) => (
                      <tr key={row.lineId}>
                        <td className="py-2 pr-3">{row.storeName}</td>
                        <td className="py-2 pr-3 font-mono">{row.orderNumber}</td>
                        <td className="py-2 pr-3 font-mono">{row.productCode}</td>
                        <td className="py-2 pr-3 font-mono">{row.orderDateUs}</td>
                        <td className="py-2 pr-3">{row.fulfillmentMode}</td>
                        <td className="py-2 pr-3 font-mono">{row.state}</td>
                        <td className="py-2 pr-3 text-right font-mono font-semibold text-amber-700">
                          {row.daysSinceOrder} 天
                        </td>
                        <td className="py-2 text-right">
                          <button
                            type="button"
                            onClick={() => onDrillDown({ orderNumber: row.orderNumber })}
                            className="text-xs font-medium text-sky-700 hover:underline"
                          >
                            定位订单
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}

          {alertTab === "missing_cost" ? (
            alerts.missingCostProducts.length === 0 ? (
              <p className="py-4 text-center text-xs text-[var(--text-secondary)]">
                所有非未发货取消订单均已匹配选品成本。
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {alerts.missingCostProducts.map((item) => (
                  <div
                    key={item.productCode}
                    className="flex items-center justify-between gap-2 rounded-lg border border-stone-200 bg-stone-50/70 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-mono font-semibold text-[var(--text-primary)]">
                        {item.productCode}
                      </p>
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        缺成本 {item.lineCount} 行 · 有效收入 {formatUsd(item.validExpectedIncomeUsd)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onDrillDown({ productCode: item.productCode })}
                      className="shrink-0 text-xs font-medium text-sky-700 hover:underline"
                    >
                      明细
                    </button>
                  </div>
                ))}
              </div>
            )
          ) : null}
        </div>
      </section>

      {/* 3. 毛利与成本健康度 */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            毛利与成本健康度（CNY · 汇率 {profit.exchangeRateCnyPerUsd}）
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
            <span className="rounded bg-emerald-50 px-2 py-0.5 text-emerald-700">
              完整实付（含货代头程）{profit.ledgerMatchedLineCount} 行
            </span>
            <span className="rounded bg-stone-100 px-2 py-0.5 text-stone-600">
              未对账头程 {profit.unreconciledFreightLineCount} 行
            </span>
            <span className="rounded bg-amber-50 px-2 py-0.5 text-amber-800">
              缺选品成本 {profit.missingCostLineCount} 行
            </span>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-6">
          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-3 py-2.5">
            <p className="text-[11px] text-[var(--text-secondary)]">有效营收</p>
            <p className="mt-1 font-mono text-base font-semibold text-[var(--text-primary)]">
              {formatCny(profit.validRevenueCny)}
            </p>
          </div>
          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-3 py-2.5">
            <p className="text-[11px] text-[var(--text-secondary)]">货品采购+国内运费</p>
            <p className="mt-1 font-mono text-base font-semibold text-[var(--text-primary)]">
              {formatCny(profit.productCostCny)}
            </p>
          </div>
          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-3 py-2.5">
            <p className="text-[11px] text-[var(--text-secondary)]">货代头程实付</p>
            <p className="mt-1 font-mono text-base font-semibold text-[var(--text-primary)]">
              {formatCny(profit.forwarderCostCny)}
            </p>
          </div>
          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-3 py-2.5">
            <p className="text-[11px] text-[var(--text-secondary)]">订单履约/尾程费</p>
            <p className="mt-1 font-mono text-base font-semibold text-[var(--text-primary)]">
              {formatCny(profit.lastMileFreightCny)}
            </p>
          </div>
          <div className="rounded-lg border border-rose-200/70 bg-rose-50/40 px-3 py-2.5">
            <p className="text-[11px] text-rose-800">已发货售后沉没成本</p>
            <p className="mt-1 font-mono text-base font-semibold text-rose-900">
              {formatCny(profit.sunkAfterSaleCostCny)}
            </p>
          </div>
          <div
            className={`rounded-lg border px-3 py-2.5 ${
              profit.estimatedNetProfitCny < 0
                ? "border-rose-200 bg-rose-50/60"
                : "border-emerald-200 bg-emerald-50/50"
            }`}
          >
            <p className="text-[11px] text-[var(--text-secondary)]">
              预估净利{profit.profitMarginPct !== null ? ` (${profit.profitMarginPct}%)` : ""}
            </p>
            <p
              className={`mt-1 font-mono text-base font-semibold ${
                profit.estimatedNetProfitCny < 0 ? "text-rose-800" : "text-emerald-900"
              }`}
            >
              {formatCny(profit.estimatedNetProfitCny)}
            </p>
          </div>
        </div>
      </section>

      {/* 4. 美西日销趋势图 + 多店铺横向对比 */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-xs">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">美西日销趋势（USD）</h2>
            <span className="text-[11px] text-[var(--text-secondary)]">
              客单价 {formatUsd(overview.avgOrderValueUsd)} · 签收率 {overview.signRatePct}%
            </span>
          </div>
          <DailyTrendChart points={stores.dailyTrend} />
        </section>

        <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-xs">
          <h2 className="mb-2 text-sm font-semibold text-[var(--text-primary)]">多店铺横向对比</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)]">
                  <th className="py-2 pr-2">店铺</th>
                  <th className="py-2 pr-2 text-right">订单数</th>
                  <th className="py-2 pr-2 text-right">有效收入</th>
                  <th className="py-2 pr-2 text-right">客单价</th>
                  <th className="py-2 pr-2 text-right">售后率</th>
                  <th className="py-2 pr-2 text-right">取消率</th>
                  <th className="py-2 pr-2 text-right">Top3集中度</th>
                  <th className="py-2 text-right">预估净利</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {stores.byStore.map((st) => (
                  <tr key={st.storeId || st.storeName} className="hover:bg-stone-50/80">
                    <td className="py-2 pr-2">
                      <button
                        type="button"
                        onClick={() => onDrillDown({ storeId: st.storeId })}
                        className="font-medium text-sky-700 hover:underline"
                      >
                        {st.storeName}
                      </button>
                    </td>
                    <td className="py-2 pr-2 text-right font-mono">{st.orderCount}</td>
                    <td className="py-2 pr-2 text-right font-mono font-medium">
                      {formatUsd(st.validExpectedIncomeUsd)}
                    </td>
                    <td className="py-2 pr-2 text-right font-mono">{formatUsd(st.avgOrderValueUsd)}</td>
                    <td
                      className={`py-2 pr-2 text-right font-mono ${
                        st.afterSaleRatePct >= analytics.thresholds.pseudoBestSellerAfterSaleRatePct
                          ? "font-semibold text-rose-700"
                          : ""
                      }`}
                    >
                      {st.afterSaleRatePct}%
                    </td>
                    <td className="py-2 pr-2 text-right font-mono">{st.cancelRatePct}%</td>
                    <td className="py-2 pr-2 text-right font-mono">{st.top3ConcentrationPct}%</td>
                    <td className="py-2 text-right font-mono">
                      {formatCny(st.estimatedNetProfitCny)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* 5. 商品与 SKU 诊断表 */}
      <section className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            商品与 SKU 诊断（共 {sortedProducts.length} 款）
          </h2>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-[var(--text-secondary)]">排序：</span>
            {(
              [
                { id: "validUsd", label: "有效收入" },
                { id: "lines", label: "总行数" },
                { id: "afterSaleRate", label: "售后率" },
                { id: "profit", label: "预估净利" },
              ] as Array<{ id: ProductSortKey; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setProductSort(opt.id)}
                className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition ${
                  productSort === opt.id
                    ? "border-stone-900 bg-stone-900 text-white"
                    : "border-[var(--border-default)] bg-white text-[var(--text-secondary)] hover:bg-stone-50"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-stone-50/90 text-[11px] font-semibold text-[var(--text-secondary)]">
                <th className="px-3 py-2.5">商品 / 货号</th>
                <th className="px-3 py-2.5">标签</th>
                <th className="px-3 py-2.5 text-right">覆盖店数</th>
                <th className="px-3 py-2.5 text-right">有效 / 总行</th>
                <th className="px-3 py-2.5 text-right">有效收入</th>
                <th className="px-3 py-2.5 text-right">售后率</th>
                <th className="px-3 py-2.5 text-right">对账状态</th>
                <th className="px-3 py-2.5 text-right">预估净利</th>
                <th className="px-3 py-2.5 text-center">规格分布</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {sortedProducts.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-[var(--text-secondary)]">
                    暂无商品汇总数据
                  </td>
                </tr>
              ) : (
                sortedProducts.map((p) => {
                  const isOpen = Boolean(expandedCodes[p.productCode]);
                  const freightMeta = FREIGHT_META[p.freightReconciliation];
                  return (
                    <Fragment key={p.productCode}>
                      <tr className="hover:bg-stone-50/80">
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-2.5">
                            <TinyThumb
                              url={p.productImageUrl}
                              fallbackUrl={p.sourceProductId ? fallbackImageMap[p.sourceProductId] : undefined}
                              alt={p.productCode}
                            />
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => onDrillDown({ productCode: p.productCode })}
                                className="font-mono font-semibold text-sky-700 hover:underline"
                              >
                                {p.productCode}
                              </button>
                              <p className="max-w-[200px] truncate text-[11px] text-[var(--text-secondary)]">
                                {p.productName || "—"}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap gap-1">
                            {p.tags.length === 0 ? (
                              <span className="text-[11px] text-stone-400">—</span>
                            ) : (
                              p.tags.map((tag) => (
                                <span
                                  key={tag}
                                  className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${TAG_META[tag].className}`}
                                >
                                  {TAG_META[tag].label}
                                </span>
                              ))
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono" title={p.storeNames.join("、")}>
                          {p.storeCount}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono">
                          {p.validLineCount} / {p.totalLineCount}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-medium">
                          {formatUsd(p.validExpectedIncomeUsd)}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right font-mono ${
                            p.afterSaleRatePct >= analytics.thresholds.pseudoBestSellerAfterSaleRatePct
                              ? "font-semibold text-rose-700"
                              : ""
                          }`}
                        >
                          {p.afterSaleRatePct}%
                        </td>
                        <td className={`px-3 py-2.5 text-right text-[11px] font-medium ${freightMeta.className}`}>
                          {freightMeta.label}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right font-mono font-medium ${
                            p.estimatedNetProfitCny !== null && p.estimatedNetProfitCny < 0
                              ? "text-rose-700"
                              : ""
                          }`}
                        >
                          {formatCny(p.estimatedNetProfitCny)}
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedCodes((prev) => ({
                                ...prev,
                                [p.productCode]: !prev[p.productCode],
                              }))
                            }
                            className="rounded border border-[var(--border-default)] bg-white px-2 py-0.5 text-[11px] text-[var(--text-primary)] hover:bg-stone-50"
                          >
                            {isOpen ? "收起" : `展开 (${p.specs.length})`}
                          </button>
                        </td>
                      </tr>
                      {isOpen ? (
                        <tr className="bg-stone-50/75">
                          <td colSpan={9} className="px-4 py-3">
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                              {p.specs.map((spec) => (
                                <div
                                  key={spec.spec}
                                  className="rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="truncate font-medium text-[var(--text-primary)]">
                                      {spec.spec}
                                    </span>
                                    <span className="shrink-0 font-mono text-[11px] text-[var(--text-secondary)]">
                                      {spec.totalLineCount} 行
                                    </span>
                                  </div>
                                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-stone-100">
                                    <div
                                      className="h-full bg-rose-500"
                                      style={{ width: `${Math.min(100, spec.afterSaleRatePct)}%` }}
                                    />
                                  </div>
                                  <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                                    <span>有效 {formatUsd(spec.validExpectedIncomeUsd)}</span>
                                    <span className={spec.afterSaleRatePct >= 20 ? "font-medium text-rose-700" : ""}>
                                      售后 {spec.afterSaleLineCount} 行 ({spec.afterSaleRatePct}%)
                                    </span>
                                  </div>
                                </div>
                              ))}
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
      </section>

      {/* 6. 售后归因 & 履约时效双栏 */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-xs">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">售后归因与滞后分布</h2>
            <span className="text-[11px] text-[var(--text-secondary)]">
              当月 {afterSales.crossMonthLag.sameMonthCount} · 次月{" "}
              {afterSales.crossMonthLag.nextMonthCount} · 隔两月{" "}
              {afterSales.crossMonthLag.twoMonthsLaterCount}
            </span>
          </div>

          <div className="mb-3 grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-3 py-2">
              <p className="text-[11px] text-[var(--text-secondary)]">平均下单→售后</p>
              <p className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                {afterSales.crossMonthLag.avgDaysFromOrderToAfterSale !== null
                  ? `${afterSales.crossMonthLag.avgDaysFromOrderToAfterSale} 天`
                  : "—"}
              </p>
            </div>
            <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-3 py-2">
              <p className="text-[11px] text-[var(--text-secondary)]">平均签收→售后</p>
              <p className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                {afterSales.crossMonthLag.avgDaysFromSignToAfterSale !== null
                  ? `${afterSales.crossMonthLag.avgDaysFromSignToAfterSale} 天`
                  : "—"}
              </p>
            </div>
          </div>

          {afterSales.byReason.length === 0 ? (
            <p className="py-6 text-center text-xs text-[var(--text-secondary)]">暂无售后归因记录</p>
          ) : (
            <div className="space-y-3">
              {afterSales.byReason.slice(0, 8).map((item) => (
                <div key={item.reason} className="space-y-1 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-[var(--text-primary)]">{item.reason}</span>
                      <span className="rounded border border-stone-200 bg-stone-50 px-1.5 py-0.2 text-[10px] text-stone-600">
                        {item.categoryLabel}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                      {item.lineCount} 行 ({item.sharePct}%) · 损失 {formatUsd(item.lossUsd)}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-100">
                    <div
                      className="h-full bg-rose-500/80"
                      style={{ width: `${Math.min(100, item.sharePct)}%` }}
                    />
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    建议：{item.suggestedAction}
                    {item.topProductCodes.length > 0 ? ` · 涉及：${item.topProductCodes.join("、")}` : ""}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-xs">
          <h2 className="mb-3 text-sm font-semibold text-[var(--text-primary)]">履约时效与美国州分布</h2>

          <div className="mb-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)]">
                  <th className="py-1.5 pr-2">发货模式</th>
                  <th className="py-1.5 pr-2 text-right">行数</th>
                  <th className="py-1.5 pr-2 text-right">签收率</th>
                  <th className="py-1.5 pr-2 text-right">平均妥投</th>
                  <th className="py-1.5 text-right">售后率</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {fulfillment.byMode.map((m) => (
                  <tr key={m.fulfillmentMode}>
                    <td className="py-1.5 pr-2 font-medium">{m.fulfillmentMode}</td>
                    <td className="py-1.5 pr-2 text-right font-mono">{m.lineCount}</td>
                    <td className="py-1.5 pr-2 text-right font-mono">{m.signRatePct}%</td>
                    <td className="py-1.5 pr-2 text-right font-mono">
                      {m.avgDeliveryDays !== null ? `${m.avgDeliveryDays} 天` : "—"}
                    </td>
                    <td className="py-1.5 text-right font-mono">{m.afterSaleRatePct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="mb-2 text-xs font-semibold text-[var(--text-secondary)]">美国 Top 15 州分布</h3>
          {fulfillment.byState.length === 0 ? (
            <p className="py-4 text-center text-xs text-[var(--text-secondary)]">暂无州分布数据</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)]">
                    <th className="py-1.5 pr-2">州</th>
                    <th className="py-1.5 pr-2 text-right">行数</th>
                    <th className="py-1.5 pr-2 text-right">有效收入</th>
                    <th className="py-1.5 pr-2 text-right">平均妥投</th>
                    <th className="py-1.5 text-right">售后率</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {fulfillment.byState.map((s) => (
                    <tr key={s.state}>
                      <td className="py-1.5 pr-2 font-mono font-medium">{s.state}</td>
                      <td className="py-1.5 pr-2 text-right font-mono">{s.lineCount}</td>
                      <td className="py-1.5 pr-2 text-right font-mono">
                        {formatUsd(s.validExpectedIncomeUsd)}
                      </td>
                      <td className="py-1.5 pr-2 text-right font-mono">
                        {s.avgDeliveryDays !== null ? `${s.avgDeliveryDays} 天` : "—"}
                      </td>
                      <td className="py-1.5 text-right font-mono">{s.afterSaleRatePct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
