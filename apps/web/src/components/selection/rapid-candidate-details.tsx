"use client";

import Link from "next/link";
import { useState } from "react";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  AutoSelectionCandidateRecord,
  CandidateScoreBreakdown,
  RejectionReason,
} from "@/lib/auto-selection-types";
import {
  type CandidateDraftEdit,
  HARD_GATE_LABELS,
  formatDiffDirection,
} from "./auto-selection-helpers";

export function RapidCandidateDetails({
  candidate,
  activeMatch,
  calc,
  scoreDetail,
  matchBadge,
  reviewBadge,
  hasEstimatedValues,
  draft,
  busy,
  onDraftChange,
  onRecalculate,
  onPromote,
  onHold,
  onReject,
  onWatchlist,
}: {
  candidate: AutoSelectionCandidateRecord;
  activeMatch: AutoSelectionCandidateRecord["supplierMatches"][number] | undefined;
  calc: NonNullable<AutoSelectionCandidateRecord["evaluation"]>["calculations"] | undefined;
  scoreDetail: CandidateScoreBreakdown | null;
  matchBadge: { label: string; tone: "success" | "danger" | "info" } | null;
  reviewBadge: { label: string; tone: "success" | "danger" | "neutral" };
  hasEstimatedValues: boolean;
  draft: CandidateDraftEdit;
  busy: boolean;
  onDraftChange: (next: CandidateDraftEdit) => void;
  onRecalculate: (draft: CandidateDraftEdit) => void;
  onPromote: () => void;
  onHold: () => void;
  onReject: (reason?: RejectionReason) => void;
  onWatchlist: () => void;
}) {
  const [detailsExpanded, setDetailsExpanded] = useState(false);

  const proof = draft.shoeVerification ?? activeMatch?.shoeVerification ?? { productId: activeMatch?.productId ?? "" };
  const confirm = (change: Partial<typeof proof>) => onDraftChange({
    ...draft, shoeVerification: { ...proof, ...change },
  });
  return (
    <>
      {candidate.category === "women_shoes" && activeMatch && (
        <fieldset className="min-w-0 space-y-2 rounded border p-3 text-xs" disabled={busy || candidate.reviewStatus !== "pending"}>
          <legend>逐货源核实 · #{activeMatch.productId} · 资质仅供参考</legend>
          <p>原始记录 {activeMatch.salesRaw ?? activeMatch.salesHint ?? "暂无"} · 前台价仅供参考</p>
          <p>近30天成交判定 · {activeMatch.shoeSales?.status === "priority" ? "至少100双，优先" :
            activeMatch.shoeSales?.status === "pass" ? "至少30双，合格" :
            activeMatch.shoeSales?.status === "reject" ? "不足30双，淘汰此货源" : "待复核"}</p>
          <label>成交原文 <input className="max-w-full border p-1" placeholder="近30天成交100双" value={proof.sales ?? ""}
            onChange={e => confirm({ sales: e.target.value })} /></label>
          <label> 目标色码 <input className="max-w-full border p-1" placeholder="黑色 35–39" value={proof.target ?? ""}
            onChange={e => confirm({ target: e.target.value, inStock: false })} /></label>
          <div className="flex flex-wrap gap-3">
            {([["exact","同款"],["onePairPerItem","已证实一件一双"],["dropship","一件代发"],["singlePair","一双起批"],
              ["dispatch48h","48小时发货"],["inStock","目标色码均有现货"],["packedWeight","包装重量"],
              ["unitPrice","单双采购价"],["freight","国内运费"]] as const).map(([key,label]) =>
              <label key={key}><input type="checkbox" checked={proof[key] === true}
                onChange={e => confirm({ [key]: e.target.checked })} /> {label}</label>)}
          </div>
          <p>核实后点击重算保存，再确认入选。相似款独立复核，不合并成交。</p>
        </fieldset>
      )}
      <div className="rounded-md border border-[var(--border)]">
        <button
          type="button"
          onClick={() => setDetailsExpanded((v) => !v)}
          className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-[var(--bg-subtle)]"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[var(--text-primary)]">评分压测与成本调价</span>
            {scoreDetail && (
              <span className="text-[var(--text-secondary)]">
                四维 {scoreDetail.totalScore} 分
                {scoreDetail.profitSandbox ? ` · 3×3 压测 ${scoreDetail.profitSandbox.profitableCells3x3}/${scoreDetail.profitSandbox.totalCells3x3}` : ""}
              </span>
            )}
            {hasEstimatedValues && (
              <StatusBadge tone="warning">含估算值建议核对</StatusBadge>
            )}
          </div>
          <span className="text-[var(--text-secondary)]">
            {detailsExpanded ? "收起详情" : "展开评分压测与调价"}
          </span>
        </button>

        {detailsExpanded && (
          <div className="space-y-3 border-t border-[var(--border)] p-3 text-xs">
            {(candidate.weightEstimated || candidate.shippingEstimated) && (
              <div className="rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-amber-900">
                注意：
                {candidate.weightEstimated
                  ? (candidate.category === "women_shoes"
                      ? `1688 详情未提供件重尺，当前重量（${candidate.weightKg}kg）按鞋型（${candidate.shoeType ?? "other"}）自动估算；`
                      : `1688 详情未提供件重尺，当前重量（${candidate.weightKg}kg）按品类策略包默认规则估算；`)
                  : ""}
                {candidate.shippingEstimated
                  ? `国内运费未明确标明，按默认 ${candidate.shippingCostCny ?? 5} 元估算；`
                  : ""}
                入选前请人工核对。
              </div>
            )}

            {scoreDetail && (
              <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[var(--text-primary)]">
                      四维量化分：市场 {scoreDetail.dimensions.market}/30 · {candidate.category === "women_shoes" ? "成本定价" : "抗核价"} {scoreDetail.dimensions.price}/25 · 供应链 {scoreDetail.dimensions.supply}/20 · 视觉 {scoreDetail.dimensions.vlm}/25
                    </span>
                    <span className="text-[var(--text-secondary)]">
                      {candidate.category === "women_shoes" ? "综合成本加价10% · 65折 · 无运补" : `压价10%毛利 ${(scoreDetail.stressedMargin10Pct * 100).toFixed(1)}%`}
                    </span>
                    {scoreDetail.largeSizesCovered.length > 0 && (
                      <StatusBadge tone="info">大码覆盖 {scoreDetail.largeSizesCovered.join("/")}</StatusBadge>
                    )}
                  </div>
                  {scoreDetail.gateFailures.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {scoreDetail.gateFailures.map((code) => (
                        <StatusBadge key={code} tone="danger">{HARD_GATE_LABELS[code] ?? code}</StatusBadge>
                      ))}
                    </div>
                  )}
                </div>
                {scoreDetail.deductions.length > 0 && (
                  <div className="text-amber-800">
                    扣分/风险提示：{scoreDetail.deductions.join("；")}
                  </div>
                )}
                {scoreDetail.profitSandbox && (
                  <div className="flex flex-wrap items-center gap-2 rounded border border-[var(--border)] bg-[var(--bg-card)] px-2.5 py-1.5">
                    <StatusBadge tone={candidate.category === "women_shoes" ? "neutral" : scoreDetail.profitSandbox.returnAdjustedNetMarginPct >= 15 ? "success" : "warning"}>
                      {candidate.category === "women_shoes" ? "任务货代" : "最优货代"}：{scoreDetail.profitSandbox.bestForwarderName}
                    </StatusBadge>
                    <span className="text-[var(--text-primary)]">
                      含 {Math.round(scoreDetail.profitSandbox.returnBufferRate * 100)}% 退货损耗净利 ${scoreDetail.profitSandbox.returnAdjustedNetProfitUsd.toFixed(2)}（{scoreDetail.profitSandbox.returnAdjustedNetMarginPct}%）
                    </span>
                    <span className="text-[var(--text-secondary)]">
                      · 3×3 售价/退货压测 {scoreDetail.profitSandbox.profitableCells3x3}/{scoreDetail.profitSandbox.totalCells3x3} 档盈利（对比 {scoreDetail.profitSandbox.forwarderCount} 家货代）
                    </span>
                  </div>
                )}
                {scoreDetail.vlm.status === "completed" && (
                  <div className="rounded border border-[var(--border)] bg-[var(--bg-card)] p-2 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {matchBadge && (
                        <StatusBadge tone={matchBadge.tone}>同款校验：{matchBadge.label}</StatusBadge>
                      )}
                      <StatusBadge
                        tone={
                          scoreDetail.vlm.diffDirection === "upgrade"
                            ? "success"
                            : scoreDetail.vlm.diffDirection === "downgrade"
                              ? "danger"
                              : "neutral"
                        }
                      >
                        VLM 对比：{formatDiffDirection(scoreDetail.vlm.diffDirection)}
                      </StatusBadge>
                      {scoreDetail.vlm.ipRisk && scoreDetail.vlm.ipRisk !== "none" && (
                        <StatusBadge tone={scoreDetail.vlm.ipRisk === "high" ? "danger" : "warning"}>
                          侵权风险：{scoreDetail.vlm.ipRiskNote || scoreDetail.vlm.ipRisk}
                        </StatusBadge>
                      )}
                      {scoreDetail.vlm.summary && (
                        <span className="text-[var(--text-primary)]">{scoreDetail.vlm.summary}</span>
                      )}
                    </div>
                    {scoreDetail.vlm.matchNote && (
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        同款判定说明：{scoreDetail.vlm.matchNote}
                      </div>
                    )}
                    {scoreDetail.vlm.diffPoints && scoreDetail.vlm.diffPoints.length > 0 && (
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        视觉差异：{scoreDetail.vlm.diffPoints.join(" | ")}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {calc && candidate.currentPricingPlan && (
              <div className="rounded border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5 flex flex-wrap items-center gap-x-6 gap-y-1">
                <span>总成本：<strong>¥{calc.totalCostCny.toFixed(2)}</strong></span>
                <span>供货利润：<strong>¥{candidate.currentPricingPlan.profitCny.toFixed(2)} (+{(candidate.currentPricingPlan.profitRate * 100).toFixed(1)}%)</strong></span>
                <span>PP 码保本价：<strong>${candidate.currentPricingPlan.ppCodePriceUsd.toFixed(2)}</strong></span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              <label className="space-y-0.5">
                <span className="text-[11px] text-[var(--text-secondary)]">对标竞品售价 ($)</span>
                <input
                  type="number"
                  step="0.5"
                  value={draft.competitorPriceUsd}
                  onChange={(e) => onDraftChange({ ...draft, competitorPriceUsd: e.target.value })}
                  disabled={candidate.reviewStatus === "promoted"}
                  className="h-8 w-full rounded border border-[var(--border)] px-2 text-xs"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[11px] text-[var(--text-secondary)]">货号</span>
                <input
                  value={draft.productCode}
                  onChange={(e) => onDraftChange({ ...draft, productCode: e.target.value })}
                  disabled={candidate.reviewStatus === "promoted"}
                  className="h-8 w-full rounded border border-[var(--border)] px-2 text-xs"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[11px] text-[var(--text-secondary)]">供货价 (CNY)</span>
                <input
                  type="number"
                  step="0.01"
                  value={draft.supplierPriceCny}
                  onChange={(e) => onDraftChange({ ...draft, supplierPriceCny: e.target.value,
                    ...(candidate.category === "women_shoes" ? { shoeVerification: { ...proof, unitPrice: false } } : {}),
                  })}
                  disabled={candidate.reviewStatus === "promoted"}
                  className="h-8 w-full rounded border border-[var(--border)] px-2 text-xs"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[11px] text-[var(--text-secondary)]">
                  国内运费 (CNY){candidate.shippingEstimated ? " · 估算" : ""}
                </span>
                <input
                  type="number"
                  step="0.5"
                  value={draft.shippingCostCny}
                  onChange={(e) => onDraftChange({ ...draft, shippingCostCny: e.target.value,
                    ...(candidate.category === "women_shoes" ? { shoeVerification: { ...proof, freight: false } } : {}),
                  })}
                  disabled={candidate.reviewStatus === "promoted"}
                  className="h-8 w-full rounded border border-[var(--border)] px-2 text-xs"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[11px] text-[var(--text-secondary)]">
                  {candidate.category === "women_bags" ? "计费重量 (kg)" : "重量 (kg)"}
                  {candidate.weightEstimated ? " · 估算" : ""}
                </span>
                <input
                  type="number"
                  step="0.01"
                  value={draft.weightKg}
                  onChange={(e) => onDraftChange({ ...draft, weightKg: e.target.value,
                    ...(candidate.category === "women_shoes" ? { shoeVerification: { ...proof, packedWeight: false } } : {}),
                  })}
                  disabled={candidate.reviewStatus === "promoted"}
                  className="h-8 w-full rounded border border-[var(--border)] px-2 text-xs"
                />
              </label>
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-3">
        <div className="text-xs text-[var(--text-secondary)]">
          当前状态：
          <strong className="text-[var(--text-primary)]">{reviewBadge.label}</strong>
          {candidate.supplierMatches.length > 1 && ` · 将自动携带其余 ${Math.min(10, candidate.supplierMatches.length - 1)} 个备用 1688 链接`}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {candidate.reviewStatus === "promoted" ? (
            <Link
              href="/selections"
              className="inline-flex h-9 items-center rounded-md bg-emerald-700 px-4 text-sm font-medium text-white hover:bg-emerald-800"
            >
              已入选并触发采集 · 查看已入选商品
            </Link>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onWatchlist}
              >
                加入雷达盯盘
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy || !activeMatch || (candidate.category === "women_shoes" && candidate.reviewStatus !== "pending")}
                onClick={() => onRecalculate(draft)}
              >
                保存核验并重算
              </Button>
              {candidate.category === "women_shoes" && candidate.reviewStatus === "pending" &&
                <Button type="button" variant="outline" disabled={busy} onClick={onHold}>
                  {candidate.shoeReviewNote ? "解除待复核" : "待复核"}
                </Button>}
              <Button
                type="button"
                variant="outline"
                disabled={busy || candidate.reviewStatus === "rejected"}
                onClick={() => onReject("temporary")}
              >
                淘汰 30天 (D)
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy || candidate.reviewStatus === "rejected"}
                onClick={() => onReject("craft_unsupported")}
                title="侵权风险 / 工艺不支持 / 非目标鞋型"
              >
                长周期拉黑 180天
              </Button>
              <Button
                type="button"
                disabled={busy || !activeMatch || (candidate.category === "women_shoes" && (!!candidate.shoeReviewNote || candidate.reviewStatus !== "pending" || !!draft.shoeVerification || !activeMatch.shoeVerification || !!scoreDetail?.gateFailures.length))}
                onClick={onPromote}
              >
                确认入选并采集 (A)
              </Button>
            </>
          )}
        </div>
      </div>

    </>
  );
}
