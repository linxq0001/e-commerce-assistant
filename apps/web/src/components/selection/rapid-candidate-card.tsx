"use client";

import { ShoeComparison } from "./shoe-review";
import { ShoeEvidence } from "./shoe-market";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { AutoSelectionCandidateRecord, RejectionReason } from "@/lib/auto-selection-types";
import {
  type CandidateDraftEdit,
  REJECTION_REASON_LABELS,
  buildCandidateGateChecklist,
  formatDecisionBadge,
  formatMatchLevel,
  formatSourceLabel,
  formatRankSignal,
  isEstimatedCompetitorPrice,
  formatReviewStatus,
} from "./auto-selection-helpers";
import { RapidCandidateComparison } from "./rapid-candidate-comparison";
import { RapidCandidateDetails } from "./rapid-candidate-details";

export function RapidCandidateCard({
  candidate,
  index,
  total,
  draft,
  busy,
  onPrev,
  onNext,
  onDraftChange,
  onSwitchSupplier,
  onRecalculate,
  onPromote,
  onHold,
  onReject,
  onWatchlist,
  onReSource,
  onRefreshPrice,
  onQuickSavePrice,
  onBindManualSupplier,
}: {
  candidate: AutoSelectionCandidateRecord;
  index: number;
  total: number;
  draft: CandidateDraftEdit;
  busy: boolean;
  onPrev: () => void;
  onNext: () => void;
  onDraftChange: (next: CandidateDraftEdit) => void;
  onSwitchSupplier: (supplierIndex: number) => void;
  onRecalculate: (draft: CandidateDraftEdit) => void;
  onPromote: () => void;
  onHold: () => void;
  onReject: (reason?: RejectionReason) => void;
  onWatchlist: () => void;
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
  const activeMatch = candidate.supplierMatches[candidate.selectedSupplierIndex];
  const calc = candidate.evaluation?.calculations;
  const signalBadge = formatRankSignal(candidate.rankSignal);
  const scoreDetail = candidate.aiScoreDetail ?? null;
  const decisionBadge = formatDecisionBadge(scoreDetail);
  const reviewBadge = formatReviewStatus(candidate.reviewStatus);
  const matchBadge = scoreDetail?.vlm.status === "completed"
    ? formatMatchLevel(scoreDetail.vlm.matchLevel)
    : null;
  const hasEstimatedValues =
    candidate.weightEstimated || candidate.shippingEstimated || isEstimatedCompetitorPrice(candidate);

  return (
    <div className="min-w-0 space-y-3 rounded-lg border border-[var(--border)] p-2 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
          <span className="font-semibold text-[var(--text-primary)]">
            第 {index + 1} / {total} 款
          </span>
          <span>· 来源：{formatSourceLabel(candidate.sourceKeyword)}</span>
          {candidate.nicheMeta && (
            <StatusBadge tone="info">
              雷达方向：{candidate.nicheMeta.displayName}
              {typeof candidate.nicheMeta.nicheOpportunityScore === "number"
                ? ` (${candidate.nicheMeta.nicheOpportunityScore.toFixed(0)}分)`
                : ""}
            </StatusBadge>
          )}
          {decisionBadge && <StatusBadge tone={decisionBadge.tone}>{decisionBadge.label}</StatusBadge>}
          <StatusBadge tone={reviewBadge.tone}>{reviewBadge.label}</StatusBadge>
          {signalBadge && <StatusBadge tone={signalBadge.tone}>{signalBadge.label}</StatusBadge>}
          <span>· 快捷键：A 入选 / D 淘汰 / ← → 翻页</span>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={onPrev} disabled={index <= 0}>
            上一款 (←)
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={onNext} disabled={index >= total - 1}>
            下一款 (→)
          </Button>
        </div>
      </div>

      <ShoeEvidence signal={candidate.rankSignal} />
      {candidate.category === "women_shoes" && <>
        {candidate.shoeReviewNote && <p className="rounded bg-amber-50 p-2 text-sm text-amber-900">待复核 · {candidate.shoeReviewNote}</p>}
        <ShoeComparison candidate={candidate} busy={busy} onSwitch={onSwitchSupplier}/>
      </>}
      {/* 3 个核心快速决策结论 */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs space-y-1">
          <div className="text-[11px] text-[var(--text-secondary)]">同款与风险</div>
          <div className="flex flex-wrap items-center gap-1.5">
            {!activeMatch ? (
              <StatusBadge tone="danger">未匹配 1688 货源</StatusBadge>
            ) : matchBadge ? (
              <StatusBadge tone={matchBadge.tone}>{matchBadge.label}</StatusBadge>
            ) : (
              <StatusBadge tone="neutral">VLM 未复检</StatusBadge>
            )}
            {scoreDetail?.vlm.ipRisk && scoreDetail.vlm.ipRisk !== "none" && (
              <StatusBadge tone={scoreDetail.vlm.ipRisk === "high" ? "danger" : "warning"}>
                侵权风险：{scoreDetail.vlm.ipRiskNote || scoreDetail.vlm.ipRisk}
              </StatusBadge>
            )}
            {scoreDetail && scoreDetail.gateFailures.length > 0 && (
              <StatusBadge tone="danger">
                门控未过 {scoreDetail.gateFailures.length} 项
              </StatusBadge>
            )}
          </div>
          {!activeMatch && candidate.sourcingError && (
            <div className="truncate text-[11px] text-[var(--text-secondary)]" title={candidate.sourcingError}>
              {candidate.sourcingError}
            </div>
          )}
        </div>

        <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs space-y-1">
          <div className="text-[11px] text-[var(--text-secondary)]">
            {candidate.category === "women_shoes" ? "供货利润 · 前台参考" : "按竞品价利润"} (${candidate.competitorPriceUsd.toFixed(2)})
          </div>
          {candidate.currentPricingPlan ? (() => {
            const plan = candidate.currentPricingPlan;
            if (candidate.category === "women_shoes") return (
              <div className="text-xs">
                <div>报价 ${plan.quoteUsd.toFixed(2)} · 折后供货 ${plan.effectivePriceUsd.toFixed(2)}</div>
                <div>利润 ¥{plan.profitCny.toFixed(2)} · 成本加价 {(plan.profitRate * 100).toFixed(1)}%</div>
                <div>按任务汇率折合 ¥{plan.supplyPriceCny.toFixed(2)} · 无运补</div>
              </div>
            );
            const profitColor = plan.stressedProfitRate10Pct >= 0.1
              ? "text-emerald-700"
              : plan.competitorProfitRate >= 0.1
                ? "text-amber-700"
                : "text-rose-700";
            return (
              <div>
                <div className={`text-sm font-semibold ${profitColor}`}>
                  {plan.competitorProfitCny >= 0
                    ? `赚 ¥${plan.competitorProfitCny.toFixed(1)}`
                    : `亏 ¥${Math.abs(plan.competitorProfitCny).toFixed(1)}`}{" "}
                  ({(plan.competitorProfitRate * 100).toFixed(1)}%)
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  压价10%{" "}
                  {plan.stressedProfitCny10Pct >= 0
                    ? `赚 ¥${plan.stressedProfitCny10Pct.toFixed(1)}`
                    : `亏 ¥${Math.abs(plan.stressedProfitCny10Pct).toFixed(1)}`}{" "}
                  ({(plan.stressedProfitRate10Pct * 100).toFixed(1)}%)
                </div>
              </div>
            );
          })() : calc ? (
            <div>
              <div className={`text-sm font-semibold ${candidate.recommended ? "text-emerald-700" : "text-rose-700"}`}>
                {(calc.competitorMargin * 100).toFixed(1)}%
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                建议售价 ${calc.suggestedSalePriceUsd.toFixed(2)}
              </div>
            </div>
          ) : (
            <div className="text-sm font-medium text-[var(--text-secondary)]">-</div>
          )}
        </div>

        <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs space-y-1">
          <div className="text-[11px] text-[var(--text-secondary)]">供应链门槛</div>
          {activeMatch ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-[var(--text-primary)]">
                起批 {candidate.moq ?? activeMatch.moq ?? "未知"} · 核心码 {activeMatch.coreSizeCoverage.covered}/{activeMatch.coreSizeCoverage.total}
              </span>
              {hasEstimatedValues && <StatusBadge tone="warning">含估算值</StatusBadge>}
            </div>
          ) : (
            <div className="font-medium text-[var(--text-secondary)]">无可用货源</div>
          )}
          {activeMatch && activeMatch.coreSizeCoverage.missingSizes.length > 0 && (
            <div className="text-[11px] text-rose-700">
              缺码：{activeMatch.coreSizeCoverage.missingSizes.join(", ")}
            </div>
          )}
        </div>
      </div>

      {(() => {
        const rejectionLabel = candidate.reviewStatus === "rejected" && candidate.rejectionReason
          ? (REJECTION_REASON_LABELS[candidate.rejectionReason as RejectionReason] ?? candidate.rejectionReason)
          : null;
        if (!candidate.evaluation && !scoreDetail && !rejectionLabel) return null;
        const checklist = buildCandidateGateChecklist(candidate);
        const passedCount = checklist.items.filter((item) => item.status === "pass").length;
        const failedCount = checklist.items.filter((item) => item.status === "fail").length;
        return (
          <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2.5 text-xs space-y-1.5">
            {checklist.items.length > 0 && (
              <>
                <div className={`font-medium ${failedCount === 0 ? "text-emerald-700" : "text-rose-700"}`}>
                  {failedCount === 0
                    ? `全部门控检查（${passedCount}/${checklist.items.length} 通过）`
                    : `全部门控检查（${passedCount}/${checklist.items.length} 通过 · 未过 ${failedCount} 项：${checklist.failedSummaries.join("、")}）`}
                </div>
                <div className="grid grid-cols-1 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-2 lg:grid-cols-3">
                  {checklist.items.map((item) => (
                    <div
                      key={item.key}
                      className={
                        item.status === "pass"
                          ? "text-emerald-700"
                          : item.status === "fail"
                            ? "text-rose-700 font-medium"
                            : "text-[var(--text-secondary)]"
                      }
                    >
                      {item.status === "pass" ? "✓" : item.status === "fail" ? "✗" : "–"} {item.label}
                    </div>
                  ))}
                </div>
              </>
            )}
            {scoreDetail && scoreDetail.deductions.length > 0 && (
              <div className={`text-[11px] ${scoreDetail.decision === "red" ? "text-rose-700" : "text-amber-800"}`}>
                未推荐/扣分原因：{scoreDetail.deductions.join("；")}
              </div>
            )}
            {rejectionLabel && (
              <div className="text-[11px] font-medium text-rose-700">
                {candidate.shoeBlocked ? "长期拉黑 · 七店共享" : "人工淘汰"} · {rejectionLabel}
                {candidate.category==="women_shoes" && candidate.cooldownUntil && " · 截止 "+candidate.cooldownUntil.slice(0,10)+" UTC"}
              </div>
            )}
          </div>
        );
      })()}


      <RapidCandidateComparison
        candidate={candidate}
        activeMatch={activeMatch}
        calc={calc}
        draft={draft}
        busy={busy}
        onSwitchSupplier={onSwitchSupplier}
        onReSource={onReSource}
        onRefreshPrice={onRefreshPrice}
        onQuickSavePrice={onQuickSavePrice}
        onBindManualSupplier={onBindManualSupplier}
      />

      <RapidCandidateDetails
        candidate={candidate}
        activeMatch={activeMatch}
        calc={calc}
        scoreDetail={scoreDetail}
        matchBadge={matchBadge}
        reviewBadge={reviewBadge}
        hasEstimatedValues={hasEstimatedValues}
        draft={draft}
        busy={busy}
        onDraftChange={onDraftChange}
        onRecalculate={onRecalculate}
        onPromote={onPromote}
        onHold={onHold}
        onReject={onReject}
        onWatchlist={onWatchlist}
      />
    </div>
  );
}
