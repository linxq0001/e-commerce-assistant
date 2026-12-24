"use client";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  summarizeRunDataSource,
} from "./auto-selection-helpers";
import type { AutoSelectionWorkspaceState } from "./use-auto-selection-workspace";
import { RapidCandidateCard } from "./rapid-candidate-card";
import { CandidateTableView } from "./candidate-table-view";

export function CandidatePoolSection({ state }: { state: AutoSelectionWorkspaceState }) {
  const {
    loadingCandidates,
    actingCandidateId,
    poolScope,
    reviewStatusFilter,
    setReviewStatusFilter,
    gradeFilter,
    setGradeFilter,
    viewMode,
    setViewMode,
    setRapidIndex,
    setSelectedCandidateIds,
    setDraftEdits,
    activeRun,
    runCandidates,
    poolSummary,
    gradeSummary,
    filteredCandidates,
    safeRapidIndex,
    currentRapidCandidate,
    getDraftForCandidate,
    reSourceCandidate,
    refreshCandidatePrice,
    updateCandidateField,
    promoteCandidate,
    rejectCandidate,
    enrollWatchlist,
  } = state;

  return (
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">2. 候选商品审核池</h2>
            {poolScope === "all_pending" ? (
              <StatusBadge tone="info">归属：全部历史待审核</StatusBadge>
            ) : activeRun ? (
              <StatusBadge tone="neutral">
                归属：{activeRun.createdAt.slice(5, 16).replace("T", " ")} · {summarizeRunDataSource(activeRun)}
              </StatusBadge>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={viewMode === "rapid" ? "default" : "outline"}
              onClick={() => setViewMode("rapid")}
            >
              极速 5 秒审图模式 ({filteredCandidates.length})
            </Button>
            <Button
              type="button"
              size="sm"
              variant={viewMode === "table" ? "default" : "outline"}
              onClick={() => setViewMode("table")}
            >
              列表模式 ({filteredCandidates.length})
            </Button>
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2.5 space-y-2">
          <div className="text-xs text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">
              入池 {poolSummary.total} 款
            </span>{" "}
            = 绿灯 {poolSummary.green} · 黄灯 {poolSummary.yellow} · 红灯 {poolSummary.red} · 无货源 {poolSummary.unmatched}
            {poolScope === "run" && activeRun && activeRun.progress.filteredOutCompetitors > 0 && (
              <span> · 另有 {activeRun.progress.filteredOutCompetitors} 款已被规则前置淘汰（未入池）</span>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-[var(--text-secondary)] mr-1">审核状态：</span>
              {(
                [
                  ["pending", `待审核 (${poolSummary.pending})`],
                  ["promoted", `已入选 (${poolSummary.promoted})`],
                  ["rejected", `已淘汰 (${poolSummary.rejected})`],
                  ["all", `全部 (${poolSummary.total})`],
                ] as const
              ).map(([mode, label]) => (
                <Button
                  key={mode}
                  type="button"
                  size="sm"
                  variant={reviewStatusFilter === mode ? "default" : "outline"}
                  onClick={() => {
                    setReviewStatusFilter(mode);
                    setRapidIndex(0);
                    setSelectedCandidateIds([]);
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-[var(--text-secondary)] mr-1">AI 评级与货源：</span>
              {(
                [
                  ["all", `全部 (${gradeSummary.total})`],
                  ["green", `绿灯推荐 (${gradeSummary.green})`],
                  ["yellow", `黄灯复核 (${gradeSummary.yellow})`],
                  ["red", `红灯拦截 (${gradeSummary.red})`],
                  ["unmatched", `无货源 (${gradeSummary.unmatched})`],
                  ["estimated", `含估算 (${gradeSummary.estimated})`],
                ] as const
              ).map(([mode, label]) => (
                <Button
                  key={mode}
                  type="button"
                  size="sm"
                  variant={gradeFilter === mode ? "default" : "outline"}
                  onClick={() => {
                    setGradeFilter(mode);
                    setRapidIndex(0);
                    setSelectedCandidateIds([]);
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
        </div>

        {filteredCandidates.length === 0 ? (
          <div className="py-8 text-center space-y-3">
            <p className="text-sm text-[var(--text-secondary)]">
              {loadingCandidates
                ? "正在加载候选商品…"
                : runCandidates.length > 0
                  ? `当前筛选条件下暂无商品（当前范围共有 ${runCandidates.length} 条入池记录）。`
                  : "当前范围暂无入池候选商品。"}
            </p>
            {runCandidates.length > 0 && (reviewStatusFilter !== "all" || gradeFilter !== "all") && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setReviewStatusFilter("all");
                  setGradeFilter("all");
                  setRapidIndex(0);
                  setSelectedCandidateIds([]);
                }}
              >
                查看全部候选 ({runCandidates.length})
              </Button>
            )}
          </div>
        ) : viewMode === "rapid" && currentRapidCandidate ? (
          <RapidCandidateCard
            key={currentRapidCandidate.candidateId}
            candidate={currentRapidCandidate}
            index={safeRapidIndex}
            total={filteredCandidates.length}
            draft={getDraftForCandidate(currentRapidCandidate)}
            busy={actingCandidateId === currentRapidCandidate.candidateId}
            onPrev={() => setRapidIndex((i) => Math.max(0, i - 1))}
            onNext={() => setRapidIndex((i) => Math.min(filteredCandidates.length - 1, i + 1))}
            onDraftChange={(next) =>
              setDraftEdits((prev) => ({ ...prev, [currentRapidCandidate.candidateId]: next }))
            }
            onSwitchSupplier={(supplierIndex) =>
              void updateCandidateField(currentRapidCandidate, { selectedSupplierIndex: supplierIndex })
            }
            onRecalculate={(draft) =>
              void updateCandidateField(currentRapidCandidate, {
                productCode: draft.productCode.trim() || undefined,
                competitorPriceUsd: Number(draft.competitorPriceUsd) || undefined,
                supplierPriceCny: Number(draft.supplierPriceCny) || undefined,
                shippingCostCny: Number.isFinite(Number(draft.shippingCostCny))
                  ? Number(draft.shippingCostCny)
                  : undefined,
                weightKg: Number(draft.weightKg) || undefined,
              })
            }
            onPromote={() => void promoteCandidate(currentRapidCandidate)}
            onReject={(reason) => void rejectCandidate(currentRapidCandidate, reason)}
            onWatchlist={() => void enrollWatchlist(currentRapidCandidate)}
            onReSource={() => void reSourceCandidate(currentRapidCandidate)}
            onRefreshPrice={() => void refreshCandidatePrice(currentRapidCandidate)}
            onQuickSavePrice={(priceUsd) =>
              void updateCandidateField(currentRapidCandidate, { competitorPriceUsd: priceUsd })
            }
            onBindManualSupplier={(payload) => void updateCandidateField(currentRapidCandidate, payload)}
          />
        ) : (

          <CandidateTableView state={state} />
        )}
      </Card>
  );
}
