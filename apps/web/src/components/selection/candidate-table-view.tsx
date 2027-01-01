"use client";
/* eslint-disable @next/next/no-img-element */

import { ShoeEvidence } from "./shoe-market";
import Link from "next/link";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { RejectionReason } from "@/lib/auto-selection-types";
import {
  EVALUATION_GATE_LABELS,
  HARD_GATE_LABELS,
  REJECTION_REASON_LABELS,
  formatDecisionBadge,
  formatMatchLevel,
  formatSourceLabel,
  formatRankSignal,
  isEstimatedCompetitorPrice,
  formatReviewStatus,
} from "./auto-selection-helpers";
import { SelectionProductImage } from "./selection-product-image";
import type { AutoSelectionWorkspaceState } from "./use-auto-selection-workspace";

export function CandidateTableView({ state }: { state: AutoSelectionWorkspaceState }) {
  const {
    actingCandidateId,
    setViewMode,
    setRapidIndex,
    selectedCandidateIds,
    setSelectedCandidateIds,
    batchActing,
    filteredCandidates,
    pendingFilteredCandidates,
    selectedPendingCandidates,
    allFilteredPendingSelected,
    cleanupPendingCandidates,
    reSourceCandidate,
    promoteCandidate,
    rejectCandidate,
    batchRejectCandidates,
    enrollWatchlist,
  } = state;

  return (
          <div className="space-y-3">
            {(selectedPendingCandidates.length > 0 || cleanupPendingCandidates.length > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  {selectedPendingCandidates.length > 0 ? (
                    <>
                      <span className="font-medium text-[var(--text-primary)]">
                        已选 {selectedPendingCandidates.length} 款待审核商品
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={batchActing}
                        onClick={() => void batchRejectCandidates(selectedPendingCandidates, "temporary")}
                      >
                        {batchActing ? "批量淘汰中..." : `批量淘汰已选 (${selectedPendingCandidates.length})`}
                      </Button>
                    </>
                  ) : (
                    <span className="text-[var(--text-secondary)]">
                      勾选待审核款式可批量淘汰，或直接一键清理红灯/无货源款
                    </span>
                  )}
                </div>
                {cleanupPendingCandidates.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={batchActing}
                    onClick={() => void batchRejectCandidates(cleanupPendingCandidates, "temporary")}
                  >
                    {batchActing
                      ? "批量清理中..."
                      : `一键淘汰红灯/无货源 (${cleanupPendingCandidates.length})`}
                  </Button>
                )}
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="py-2 pr-2 w-8">
                      <input
                        type="checkbox"
                        aria-label="全选当前列表待审核商品"
                        checked={allFilteredPendingSelected}
                        disabled={pendingFilteredCandidates.length === 0 || batchActing}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedCandidateIds(pendingFilteredCandidates.map((item) => item.candidateId));
                          } else {
                            setSelectedCandidateIds([]);
                          }
                        }}
                      />
                    </th>
                    <th className="py-2 pr-3">SHEIN 竞品</th>
                    <th className="py-2 pr-3">1688 货源</th>
                    <th className="py-2 pr-3">供货/运费/重量</th>
                    <th className="py-2 pr-3">当前方案 / 利润</th>
                    <th className="py-2 pr-3">漏斗评分 / 状态</th>
                    <th className="py-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredCandidates.map((item, idx) => {
                    const reviewBadge = formatReviewStatus(item.reviewStatus);
                    const isChecked = selectedCandidateIds.includes(item.candidateId);
                    return (
                      <tr key={item.candidateId}>
                        <td className="py-2.5 pr-2 align-top">
                          <input
                            type="checkbox"
                            aria-label={`选择 ${item.competitorTitle}`}
                            checked={isChecked}
                            disabled={!pendingFilteredCandidates.includes(item) || batchActing}
                            onChange={(e) => {
                              setSelectedCandidateIds((prev) =>
                                e.target.checked
                                  ? [...prev, item.candidateId]
                                  : prev.filter((id) => id !== item.candidateId),
                              );
                            }}
                          />
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="flex items-center gap-2">
                            <SelectionProductImage
                              src={item.competitorImageUrl}
                              alt={item.competitorTitle}
                              className="h-12 w-12 shrink-0 rounded object-cover border border-[var(--border)]"
                              emptyLabel="无图"
                            />
                            <div className="max-w-xs">
                              <a
                                href={item.competitorProductUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="font-medium hover:underline line-clamp-2"
                              >
                                {item.competitorTitle}
                              </a>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                                <span>
                                  ${item.competitorPriceUsd} · 评论 {item.competitorReviewCount}
                                  {(item.competitorSalesText || (item.competitorSalesCount !== null && item.competitorSalesCount !== undefined))
                                    ? ` · 销量 ${item.competitorSalesText || item.competitorSalesCount}`
                                    : ""}
                                  {item.competitorListedAt ? ` · 上架 ${item.competitorListedAt.slice(0, 10)}` : ""}
                                  {" "}· {formatSourceLabel(item.sourceKeyword)}
                                </span>
                                {isEstimatedCompetitorPrice(item) && (
                                  <span title="市场分析榜单未返回美区售价，且暂未查到美区实时售价，女鞋按成本加价定价">
                                    <StatusBadge tone="warning">参考价</StatusBadge>
                                  </span>
                                )}
                                {item.shoeReviewNote && <span className="text-amber-800">待复核 · {item.shoeReviewNote}</span>}
                                <ShoeEvidence signal={item.rankSignal} />
                                {item.nicheMeta && (
                                  <StatusBadge tone="info">雷达：{item.nicheMeta.displayName}</StatusBadge>
                                )}
                                {(() => {
                                  const badge = formatRankSignal(item.rankSignal);
                                  return badge ? <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge> : null;
                                })()}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 pr-3">
                          {item.supplierProductUrl ? (
                            <div className="space-y-0.5">
                              <a
                                href={item.supplierProductUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-blue-700 hover:underline"
                              >
                                1688 #{item.supplierProductId}
                              </a>
                              <div className="text-[11px] text-[var(--text-secondary)]">
                                起批 {item.moq ?? "-"} ·{" "}
                                {item.coreSizeCoverage
                                  ? (item.coreSizeCoverage.total > 0
                                      ? `核心码 ${item.coreSizeCoverage.covered}/${item.coreSizeCoverage.total}`
                                      : "非尺码类目")
                                  : "核心码 -"}
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-0.5">
                              <StatusBadge tone="danger">无货源</StatusBadge>
                              <div className="text-[11px] text-[var(--text-secondary)]">
                                {item.sourcingError ?? "未匹配到可用货源"}
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 pr-3">
                          <div>
                            ¥{item.supplierPriceCny ?? "-"} + 运 ¥{item.shippingCostCny ?? "-"} · {item.weightKg ?? "-"}kg
                          </div>
                          {(item.weightEstimated || item.shippingEstimated) && (
                            <StatusBadge tone="warning" className="mt-0.5">
                              含估算值
                            </StatusBadge>
                          )}
                        </td>
                        <td className="py-2.5 pr-3">
                          {item.currentPricingPlan ? (() => {
                            const plan = item.currentPricingPlan;
                            if (item.category === "women_shoes") return (
                              <div className="text-xs">
                                <div>报价 ${plan.quoteUsd.toFixed(2)} · 折后供货 ${plan.effectivePriceUsd.toFixed(2)}</div>
                                <div>利润 ¥{plan.profitCny.toFixed(2)} · 成本加价 {(plan.profitRate * 100).toFixed(1)}%</div>
                                <div>{item.aiScoreDetail?.deductions.join("；")}</div>
                              </div>
                            );
                            const profitColor = plan.stressedProfitRate10Pct >= 0.1
                              ? "text-emerald-700"
                              : plan.competitorProfitRate >= 0.1
                                ? "text-amber-700"
                                : "text-rose-700";
                            const statusPill = plan.stressedProfitRate10Pct >= 0.1
                              ? { label: "抗核价", tone: "success" as const }
                              : plan.competitorProfitRate >= 0.1
                                ? { label: "擦边", tone: "warning" as const }
                                : { label: "低于保底", tone: "danger" as const };
                            return (
                              <div className="space-y-0.5 whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <span className={`font-semibold ${profitColor}`}>
                                    {plan.competitorProfitCny >= 0
                                      ? `赚 ¥${plan.competitorProfitCny.toFixed(1)}`
                                      : `亏 ¥${Math.abs(plan.competitorProfitCny).toFixed(1)}`}{" "}
                                    ({(plan.competitorProfitRate * 100).toFixed(1)}%)
                                  </span>
                                  <StatusBadge tone={statusPill.tone}>{statusPill.label}</StatusBadge>
                                </div>
                                <div className="text-[11px] text-[var(--text-secondary)]">
                                  {plan.planName} · 报 ${plan.quoteUsd.toFixed(2)} ({Math.round(plan.discountRate * 100)}%折 → 实卖 ${plan.effectivePriceUsd.toFixed(2)})
                                </div>
                                <div className={`text-[11px] ${plan.priceGapUsd >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
                                  {plan.priceGapUsd >= 0
                                    ? `比竞品低 $${plan.priceGapUsd.toFixed(2)}`
                                    : `高于竞品 $${Math.abs(plan.priceGapUsd).toFixed(2)}`}{" "}
                                  · 压价10%{" "}
                                  {plan.stressedProfitCny10Pct >= 0
                                    ? `赚 ¥${plan.stressedProfitCny10Pct.toFixed(1)}`
                                    : `亏 ¥${Math.abs(plan.stressedProfitCny10Pct).toFixed(1)}`}{" "}
                                  ({(plan.stressedProfitRate10Pct * 100).toFixed(1)}%)
                                </div>
                              </div>
                            );
                          })() : item.evaluation ? (
                            <div>
                              <span className={item.recommended ? "font-semibold text-emerald-700" : "text-rose-700"}>
                                {(item.evaluation.calculations.competitorMargin * 100).toFixed(1)}%
                              </span>
                              <span className="text-[var(--text-secondary)]">
                                {" "}· 建议 ${item.evaluation.calculations.suggestedSalePriceUsd.toFixed(2)}
                              </span>
                              {item.aiScoreDetail && (
                                <div className="text-[11px] text-[var(--text-secondary)]">
                                  压价10%毛利 {(item.aiScoreDetail.stressedMargin10Pct * 100).toFixed(1)}%
                                </div>
                              )}
                            </div>
                          ) : "-"}
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="flex flex-wrap items-center gap-1">
                            {(() => {
                              const decisionBadge = formatDecisionBadge(item.aiScoreDetail);
                              return decisionBadge ? (
                                <StatusBadge tone={decisionBadge.tone}>{decisionBadge.label}</StatusBadge>
                              ) : null;
                            })()}
                            <StatusBadge tone={reviewBadge.tone}>{reviewBadge.label}</StatusBadge>
                          </div>
                          {(() => {
                            const matchBadge = item.aiScoreDetail?.vlm.status === "completed"
                              ? formatMatchLevel(item.aiScoreDetail.vlm.matchLevel)
                              : null;
                            const sandbox = item.aiScoreDetail?.profitSandbox;
                            return (matchBadge || sandbox) ? (
                              <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
                                {matchBadge && <StatusBadge tone={matchBadge.tone}>{matchBadge.label}</StatusBadge>}
                                {sandbox && (
                                  <span className="text-[var(--text-secondary)]">
                                    {sandbox.bestForwarderName} · 含退货净利 {sandbox.returnAdjustedNetMarginPct}% · 压测 {sandbox.profitableCells3x3}/{sandbox.totalCells3x3}
                                  </span>
                                )}
                              </div>
                            ) : null;
                          })()}
                          {(() => {
                            const basicFailed = item.evaluation?.recommendation.failedChecks ?? [];
                            const hardFailed = item.aiScoreDetail?.gateFailures ?? [];
                            const visibleHardFailed = basicFailed.length > 0
                              ? hardFailed.filter((code) => code !== "GATE_MARGIN")
                              : hardFailed;
                            const rejectLabel = item.reviewStatus === "rejected" && item.rejectionReason
                              ? (REJECTION_REASON_LABELS[item.rejectionReason as RejectionReason] ?? item.rejectionReason)
                              : null;
                            if (basicFailed.length === 0 && visibleHardFailed.length === 0 && !rejectLabel) return null;
                            return (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {basicFailed.map((code) => (
                                  <StatusBadge key={code} tone="danger">{EVALUATION_GATE_LABELS[code]}</StatusBadge>
                                ))}
                                {visibleHardFailed.map((code) => (
                                  <StatusBadge key={code} tone="danger">{HARD_GATE_LABELS[code] ?? code}</StatusBadge>
                                ))}
                                {rejectLabel && (
                                  <StatusBadge tone="neutral">{item.shoeBlocked ? "长期拉黑" : "淘汰"} · {rejectLabel}</StatusBadge>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td className="py-2.5 text-right space-x-1.5 whitespace-nowrap">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setRapidIndex(idx);
                              setViewMode("rapid");
                            }}
                          >
                            详情
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={actingCandidateId === item.candidateId}
                            onClick={() => void enrollWatchlist(item)}
                          >
                            加入雷达盯盘
                          </Button>
                          {item.reviewStatus === "pending" && (
                            <>
                              {!item.supplierProductUrl && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={actingCandidateId === item.candidateId}
                                  onClick={() => void reSourceCandidate(item)}
                                >
                                  重新图搜
                                </Button>
                              )}
                              {item.supplierProductUrl && (
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={actingCandidateId === item.candidateId || (item.category === "women_shoes" && (!!item.shoeReviewNote || !item.supplierMatches[item.selectedSupplierIndex]?.shoeVerification || !!item.aiScoreDetail?.gateFailures.length))}
                                  onClick={() => void promoteCandidate(item)}
                                >
                                  入选
                                </Button>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={actingCandidateId === item.candidateId}
                                onClick={() => void rejectCandidate(item, "temporary")}
                              >
                                淘汰
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={actingCandidateId === item.candidateId}
                                onClick={() => void rejectCandidate(item, "craft_unsupported")}
                                title="侵权 / 工艺不支持 / 非目标鞋型：180 天长冷却"
                              >
                                拉黑180天
                              </Button>
                            </>
                          )}
                          {item.reviewStatus === "promoted" && (
                            <Link href="/selections" className="text-emerald-700 underline">
                              查看入选记录
                            </Link>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

  );
}
