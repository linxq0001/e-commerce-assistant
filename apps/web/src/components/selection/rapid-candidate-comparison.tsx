"use client";
/* eslint-disable @next/next/no-img-element */

import { useState } from "react";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { AutoSelectionCandidateRecord } from "@/lib/auto-selection-types";
import type { CandidateDraftEdit } from "./auto-selection-helpers";
import {
  isEstimatedCompetitorPrice,
} from "./auto-selection-helpers";
import { SelectionProductImage } from "./selection-product-image";

export function RapidCandidateComparison({
  candidate,
  activeMatch,
  calc,
  draft,
  busy,
  onSwitchSupplier,
  onReSource,
  onRefreshPrice,
  onQuickSavePrice,
  onBindManualSupplier,
}: {
  candidate: AutoSelectionCandidateRecord;
  activeMatch: AutoSelectionCandidateRecord["supplierMatches"][number] | undefined;
  calc: NonNullable<AutoSelectionCandidateRecord["evaluation"]>["calculations"] | undefined;
  draft: CandidateDraftEdit;
  busy: boolean;
  onSwitchSupplier: (supplierIndex: number) => void;
  onReSource: () => void;
  onRefreshPrice: () => void;
  onQuickSavePrice: (priceUsd: number) => void;
  onBindManualSupplier: (payload: {
    supplierProductUrl: string;
    supplierPriceCny: number;
    shippingCostCny?: number;
    weightKg?: number;
  }) => void;
}) {
  const [editingPrice, setEditingPrice] = useState(false);
  const [quickPriceInput, setQuickPriceInput] = useState(String(candidate.competitorPriceUsd));
  const [manual1688Url, setManual1688Url] = useState("");
  const [manualPriceCny, setManualPriceCny] = useState("");
  const [manualShippingCny, setManualShippingCny] = useState(candidate.category === "women_shoes" ? "" : "5");
  const [manualWeightKg, setManualWeightKg] = useState("");

  return (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* 左侧：SHEIN 对标竞品 */}
        <div className="min-w-0 rounded-md border border-[var(--border)] p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-secondary)]">SHEIN US 对标竞品</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {candidate.aiScoreDetail?.gateFailures?.includes("GATE_PRICE_ANOMALY_REVIEW_REQUIRED") && (
                <span title="抓回的售价远高于同鞋型主流价格带或存在页面风控波动迹象，建议点击重新抓价或手动修正实际美区售价">
                  <StatusBadge tone="danger">疑似异常价</StatusBadge>
                </span>
              )}
              {isEstimatedCompetitorPrice(candidate) && (
                <span title="市场分析榜单未返回美区售价，且暂未查到美区实时售价，女鞋按成本加价定价">
                  <StatusBadge tone="warning">参考价</StatusBadge>
                </span>
              )}
              <StatusBadge tone="neutral">
                ${candidate.competitorPriceUsd.toFixed(2)} · 评论 {candidate.competitorReviewCount}
                {(candidate.competitorSalesText || (candidate.competitorSalesCount !== null && candidate.competitorSalesCount !== undefined))
                  ? ` · 销量 ${candidate.competitorSalesText || candidate.competitorSalesCount}`
                  : ""}
                {candidate.competitorListedAt ? ` · 上架 ${candidate.competitorListedAt.slice(0, 10)}` : ""}
              </StatusBadge>
            </div>
          </div>
          <div className="flex gap-3">
            {candidate.category !== "women_shoes" && <SelectionProductImage
              src={candidate.competitorImageUrl}
              alt={candidate.competitorTitle}
              className="h-52 w-44 shrink-0 rounded-md object-cover border border-[var(--border)]"
            />}
            <div className="min-w-0 flex-1 space-y-2 text-xs">
              <a
                href={candidate.competitorProductUrl}
                target="_blank"
                rel="noreferrer"
                className="block font-medium text-sm text-[var(--text-primary)] hover:underline line-clamp-3"
              >
                {candidate.competitorTitle}
              </a>
              <div className="text-[var(--text-secondary)]">SHEIN 商品 ID：{candidate.competitorProductId}</div>
              {candidate.reviewStatus !== "promoted" && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {editingPrice ? (
                    <>
                      <span className="text-[var(--text-secondary)]">$</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        value={quickPriceInput}
                        onChange={(e) => setQuickPriceInput(e.target.value)}
                        disabled={busy}
                        aria-label="实际美区售价"
                        className="h-7 w-24 rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                      />
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={busy || !(Number(quickPriceInput) > 0)}
                        onClick={() => {
                          const parsed = Number(quickPriceInput);
                          if (!(parsed > 0)) return;
                          setEditingPrice(false);
                          onQuickSavePrice(parsed);
                        }}
                      >
                        保存重算
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                          setQuickPriceInput(String(candidate.competitorPriceUsd));
                          setEditingPrice(false);
                        }}
                      >
                        取消
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setQuickPriceInput(String(candidate.competitorPriceUsd));
                          setEditingPrice(true);
                        }}
                      >
                        改价
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={onRefreshPrice}
                      >
                        重新抓价
                      </Button>
                    </>
                  )}
                </div>
              )}
              {candidate.category !== "women_shoes" && calc && candidate.currentPricingPlan && (
                <div className="rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-2 text-[11px] space-y-1">
                  <div className="font-medium text-[var(--text-primary)]">
                    {candidate.currentPricingPlan.planName} · 报 ${candidate.currentPricingPlan.quoteUsd.toFixed(2)} ({Math.round(candidate.currentPricingPlan.discountRate * 100)}% → 折后供货 ${candidate.currentPricingPlan.effectivePriceUsd.toFixed(2)})
                  </div>
                  <div className={candidate.currentPricingPlan.priceGapUsd >= 0 ? "text-emerald-700" : "text-rose-700"}>
                    {candidate.currentPricingPlan.priceGapUsd >= 0
                      ? `折后低于竞品 $${candidate.currentPricingPlan.priceGapUsd.toFixed(2)}`
                      : `折后高于竞品 $${Math.abs(candidate.currentPricingPlan.priceGapUsd).toFixed(2)}`}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 右侧：1688 匹配货源 */}
        <div className="min-w-0 rounded-md border border-[var(--border)] p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-secondary)]">1688 匹配货源</span>
            {candidate.supplierMatches.length > 0 && (
              <select
                value={candidate.selectedSupplierIndex}
                onChange={(e) => onSwitchSupplier(Number(e.target.value))}
                disabled={busy || candidate.reviewStatus === "promoted"}
                className="h-7 max-w-full sm:max-w-xs rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
              >
                {candidate.supplierMatches.map((m, idx) => (
                  <option key={m.productId} value={idx}>
                    #{idx + 1} {m.shoeSales && (m.shoeSales.status === "priority" ? "百双优先" : m.shoeSales.status === "pass" ? "成交达标" : m.shoeSales.status === "reject" ? "不足30双" : "成交待核")} ¥{m.supplierPriceCny} · 起批{m.moq ?? "?"} · {m.coreSizeCoverage.total > 0 ? `核心码${m.coreSizeCoverage.covered}/${m.coreSizeCoverage.total}` : "非尺码类目"} ({m.title.slice(0, 18)})
                  </option>
                ))}
              </select>
            )}
          </div>

          {activeMatch ? (
            <div className="flex gap-3">
              {candidate.category !== "women_shoes" && <SelectionProductImage
                src={activeMatch.mainImageUrl}
                alt={activeMatch.title}
                className="h-52 w-44 shrink-0 rounded-md object-cover border border-[var(--border)]"
              />}
              <div className="min-w-0 flex-1 space-y-2 text-xs">
                <a
                  href={activeMatch.canonicalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="block font-medium text-sm text-blue-700 hover:underline line-clamp-3"
                >
                  {activeMatch.title}
                </a>
                <div className="font-medium text-[var(--text-primary)]">
                  供货 ¥{activeMatch.supplierPriceCny} + 运 ¥{candidate.shippingCostCny ?? "-"} · {candidate.weightKg ?? "-"}kg
                  {candidate.category === "women_bags" && activeMatch.packageDimensionsCm && (
                    <> · 包装 {activeMatch.packageDimensionsCm.length} × {activeMatch.packageDimensionsCm.width} × {activeMatch.packageDimensionsCm.height} cm</>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <StatusBadge tone="neutral">起批 {candidate.moq ?? activeMatch.moq ?? "未知"}</StatusBadge>
                  {activeMatch.coreSizeCoverage.total > 0 ? (
                    <StatusBadge tone="neutral">
                      核心码 {activeMatch.coreSizeCoverage.covered}/{activeMatch.coreSizeCoverage.total}
                      {activeMatch.coreSizeCoverage.missingSizes.length > 0
                        ? ` (缺 ${activeMatch.coreSizeCoverage.missingSizes.join(",")})`
                        : ""}
                    </StatusBadge>
                  ) : (
                    <StatusBadge tone="neutral">非尺码类目</StatusBadge>
                  )}
                  {activeMatch.salesHint && <StatusBadge tone="info">{activeMatch.salesHint}</StatusBadge>}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  货号：{draft.productCode || activeMatch.productId}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3 py-3 text-xs">
              <div className="text-center text-[var(--text-secondary)]">
                {candidate.sourcingError ?? "尚未匹配到 1688 货源"}
              </div>
              {candidate.reviewStatus !== "promoted" && (
                <div className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[var(--text-primary)]">异常款局部恢复</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={onReSource}
                    >
                      {busy ? "重新图搜中..." : "一键重新图搜 1688"}
                    </Button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                    <input
                      type="url"
                      placeholder="粘贴 1688 链接 (https://detail.1688.com/offer/...)"
                      value={manual1688Url}
                      onChange={(e) => setManual1688Url(e.target.value)}
                      className="h-8 rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs sm:col-span-2"
                    />
                    <input
                      type="number"
                      step="0.1"
                      placeholder="供货价 ¥"
                      value={manualPriceCny}
                      onChange={(e) => setManualPriceCny(e.target.value)}
                      className="h-8 rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                    />
                    <div className="flex gap-1">
                      <input
                        type="number"
                        step="0.01"
                        placeholder="重量 kg(可选)"
                        value={manualWeightKg}
                        onChange={(e) => setManualWeightKg(e.target.value)}
                        className="h-8 w-full rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                      />
                      <input
                        type="number"
                        step="0.5"
                        placeholder="运费 ¥"
                        value={manualShippingCny}
                        onChange={(e) => setManualShippingCny(e.target.value)}
                        className="h-8 w-20 rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || !manual1688Url.trim() || !(Number(manualPriceCny) > 0)}
                      onClick={() =>
                        onBindManualSupplier({
                          supplierProductUrl: manual1688Url.trim(),
                          supplierPriceCny: Number(manualPriceCny),
                          ...(manualShippingCny.trim() && Number.isFinite(Number(manualShippingCny)) && Number(manualShippingCny) >= 0
                            ? { shippingCostCny: Number(manualShippingCny) }
                            : {}),
                          ...(Number(manualWeightKg) > 0 ? { weightKg: Number(manualWeightKg) } : {}),
                        })
                      }
                    >
                      绑定 1688 链接并重算毛利
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

  );
}
