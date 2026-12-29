"use client";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  formatCategoryLabel,
  formatRunStatus,
  summarizeRunDataSource,
} from "./auto-selection-helpers";
import type { AutoSelectionWorkspaceState } from "./use-auto-selection-workspace";

export function RunHistorySidebar({ state }: { state: AutoSelectionWorkspaceState }) {
  const {
    strategyPacks,
    runs,
    runsTotal,
    runsHasMore,
    loadingMoreRuns,
    loadRunsPage,
    runCategoryFilter,
    setRunCategoryFilter,
    runStatusFilter,
    setRunStatusFilter,
    poolScope,
    setPoolScope,
    activeRun,
    setSelectedRunId,
    setRapidIndex,
    setSelectedCandidateIds,
    setProgressExpandedOverride,
    setSourceDetailsOpen,
    setReviewStatusFilter,
    loadCandidatesForScope,
    deletingRunId,
    deleteRun,
    selectedRunIds,
    toggleRunSelected,
    clearSelectedRuns,
    batchDeletingRuns,
    batchDeleteRuns,
  } = state;

  const uniqueCategories = Array.from(
    new Map(
      strategyPacks.map((pack) => [pack.categoryCode, pack.displayName]),
    ).entries(),
  );

  return (
    <aside
      aria-label="历史选品批次侧栏"
      className="w-full lg:w-72 xl:w-80 shrink-0 rounded-xl border border-[var(--border)] bg-[var(--bg-card)] flex flex-col lg:sticky lg:top-4 lg:max-h-[calc(100vh-8rem)] overflow-hidden"
    >
      {/* 顶部视图切换 */}
      <div className="p-2.5 border-b border-[var(--border)] bg-[var(--bg-subtle)] space-y-2">
        <div className="grid grid-cols-2 gap-1 rounded-md border border-[var(--border)] bg-[var(--bg-card)] p-0.5">
          <Button
            type="button"
            size="sm"
            variant={poolScope === "run" ? "default" : "ghost"}
            className="h-7 text-xs px-2"
            onClick={() => {
              if (poolScope === "run") return;
              setPoolScope("run");
              setRapidIndex(0);
              setSelectedCandidateIds([]);
              setProgressExpandedOverride(null);
              setSourceDetailsOpen(null);
              void loadCandidatesForScope("run", activeRun?.runId);
            }}
          >
            批次 ({runsTotal})
          </Button>
          <Button
            type="button"
            size="sm"
            variant={poolScope === "all_pending" ? "default" : "ghost"}
            className="h-7 text-xs px-2"
            onClick={() => {
              if (poolScope === "all_pending") return;
              setPoolScope("all_pending");
              setReviewStatusFilter("pending");
              setRapidIndex(0);
              setSelectedCandidateIds([]);
              setProgressExpandedOverride(null);
              setSourceDetailsOpen(null);
              void loadCandidatesForScope("all_pending");
            }}
          >
            全部历史待审核
          </Button>
        </div>

        {/* 筛选条 */}
        <div className="grid grid-cols-2 gap-1.5">
          <select
            aria-label="按品类筛选批次"
            value={runCategoryFilter}
            onChange={(e) => {
              const nextCat = e.target.value;
              setRunCategoryFilter(nextCat);
              void loadRunsPage({ offset: 0, append: false, category: nextCat, status: runStatusFilter });
            }}
            className="h-7 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-1.5 text-xs text-[var(--text-primary)]"
          >
            <option value="all">全部品类</option>
            {uniqueCategories.map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>

          <select
            aria-label="按状态筛选批次"
            value={runStatusFilter}
            onChange={(e) => {
              const nextStatus = e.target.value;
              setRunStatusFilter(nextStatus);
              void loadRunsPage({ offset: 0, append: false, category: runCategoryFilter, status: nextStatus });
            }}
            className="h-7 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-1.5 text-xs text-[var(--text-primary)]"
          >
            <option value="all">全部状态</option>
            <option value="queued,running">运行/排队中</option>
            <option value="paused_auth">需授权</option>
            <option value="completed">已完成</option>
            <option value="failed,cancelled">失败/已取消</option>
          </select>
        </div>
      </div>

      {/* 批次卡片列表 */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5 max-h-80 lg:max-h-none">
        {runs.length === 0 ? (
          <div className="py-8 px-3 text-center text-xs text-[var(--text-secondary)]">
            暂无符合筛选条件的历史批次。
          </div>
        ) : (
          runs.map((run) => {
            const isSelected = poolScope === "run" && activeRun?.runId === run.runId;
            const isActiveJob = run.status === "queued" || run.status === "running";
            const isChecked = selectedRunIds.includes(run.runId);
            const statusMeta = formatRunStatus(run.status);
            const timeLabel = run.createdAt.slice(5, 16).replace("T", " ");
            const categoryLabel = formatCategoryLabel(run.config.category, strategyPacks);
            const pendingCount = run.pendingCount;
            const reviewedDone = run.status === "completed" && typeof pendingCount === "number" && pendingCount === 0;

            return (
              <div
                key={run.runId}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setPoolScope("run");
                  setSelectedRunId(run.runId);
                  setRapidIndex(0);
                  setSelectedCandidateIds([]);
                  setProgressExpandedOverride(null);
                  setSourceDetailsOpen(null);
                  void loadCandidatesForScope("run", run.runId);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setPoolScope("run");
                    setSelectedRunId(run.runId);
                    setRapidIndex(0);
                    setSelectedCandidateIds([]);
                    setProgressExpandedOverride(null);
                    setSourceDetailsOpen(null);
                    void loadCandidatesForScope("run", run.runId);
                  }
                }}
                className={`group rounded-lg border p-2.5 text-left transition cursor-pointer ${
                  isSelected
                    ? "border-stone-900 bg-stone-50 shadow-xs"
                    : "border-[var(--border)] bg-[var(--bg-card)] hover:bg-[var(--bg-subtle)]"
                }`}
              >
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    aria-label={`选择批次 ${timeLabel}`}
                    checked={isChecked}
                    disabled={isActiveJob || batchDeletingRuns}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleRunSelected(run.runId)}
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-stone-900"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                        {timeLabel} · {categoryLabel}
                      </span>
                      <StatusBadge tone={statusMeta.tone}>{statusMeta.label}</StatusBadge>
                    </div>
                    <div className="truncate text-[11px] text-[var(--text-secondary)]">
                      {summarizeRunDataSource(run)}
                    </div>
                    <div className="flex items-center justify-between gap-1 pt-0.5 text-[11px]">
                      <div className="flex flex-wrap items-center gap-x-2 text-[var(--text-secondary)]">
                        <span>
                          绿灯 <strong className="text-[var(--text-primary)]">{run.progress.recommendedCount}</strong>
                        </span>
                        {reviewedDone ? (
                          <span className="text-[var(--text-muted)]">已审完</span>
                        ) : typeof pendingCount === "number" ? (
                          <span>
                            待审 <strong className="text-[var(--text-primary)]">{pendingCount}</strong>
                          </span>
                        ) : (
                          <span>
                            入池 <strong className="text-[var(--text-primary)]">{run.progress.passedCompetitors}</strong>
                          </span>
                        )}
                      </div>
                      {!isActiveJob && (
                        <button
                          type="button"
                          disabled={deletingRunId === run.runId || batchDeletingRuns}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (
                              window.confirm(
                                "确认删除该历史选品批次及其关联的候选记录吗？已入选的商品不受影响。",
                              )
                            ) {
                              void deleteRun(run.runId);
                            }
                          }}
                          className="text-[11px] text-rose-600 hover:text-rose-800 hover:underline disabled:opacity-40"
                        >
                          {deletingRunId === run.runId ? "删..." : "删"}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}

        {runsHasMore && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="w-full h-7 text-xs"
            disabled={loadingMoreRuns}
            onClick={() => void loadRunsPage({ offset: runs.length, append: true })}
          >
            {loadingMoreRuns ? "加载中..." : `加载更多（已显示 ${runs.length}/${runsTotal}）`}
          </Button>
        )}
      </div>

      {/* 底部批量操作栏 */}
      <div className="p-2 border-t border-[var(--border)] bg-[var(--bg-subtle)] space-y-1.5">
        {selectedRunIds.length > 0 ? (
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="flex-1 h-7 text-xs border-rose-200 text-rose-700 hover:bg-rose-50"
              disabled={batchDeletingRuns}
              onClick={() => {
                if (
                  window.confirm(
                    `确认批量删除选中的 ${selectedRunIds.length} 个历史批次及其关联候选记录吗？已入选商品不受影响。`,
                  )
                ) {
                  void batchDeleteRuns({ runIds: selectedRunIds });
                }
              }}
            >
              {batchDeletingRuns ? "删除中..." : `删除选中 (${selectedRunIds.length})`}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 text-xs px-2"
              disabled={batchDeletingRuns}
              onClick={clearSelectedRuns}
            >
              取消
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              disabled={batchDeletingRuns}
              onClick={() => {
                if (
                  window.confirm(
                    "确认清理所有「已完成且无待审核商品」的历史批次吗？已入选商品不受影响。",
                  )
                ) {
                  void batchDeleteRuns({ mode: "completed_reviewed" });
                }
              }}
            >
              清理已审完
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs border-rose-200 text-rose-700 hover:bg-rose-50"
              disabled={batchDeletingRuns}
              onClick={() => {
                if (
                  window.confirm(
                    "确认清理所有「失败 / 已取消」的历史批次吗？",
                  )
                ) {
                  void batchDeleteRuns({ mode: "failed_or_cancelled" });
                }
              }}
            >
              清理失败
            </Button>
          </div>
        )}
      </div>
    </aside>
  );
}
