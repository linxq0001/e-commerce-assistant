"use client";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  formatCategoryLabel,
  formatRunStatus,
  formatStageStatus,
  summarizeRunDataSource,
  formatRunDuration,
  formatRunOptionLabel,
} from "./auto-selection-helpers";
import type { AutoSelectionWorkspaceState } from "./use-auto-selection-workspace";
import { RunSourceLogsPanel } from "./run-source-logs-panel";

export function RunProgressPanel({ state }: { state: AutoSelectionWorkspaceState }) {
  const {
    strategyPacks,
    runs,
    setSelectedRunId,
    poolScope,
    setPoolScope,
    setProgressExpandedOverride,
    setSourceDetailsOpen,
    setReviewStatusFilter,
    setRapidIndex,
    setSelectedCandidateIds,
    activeRun,
    loadCandidatesForScope,
    refreshRunsAndCandidates,
    activeStages,
    activeWarnings,
    hasSourceIssues,
    effectiveProgressExpanded,
    cancelRun,
  } = state;

  return (
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">1. 批次上下文与执行进度</h2>
            <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
              <Button
                type="button"
                size="sm"
                variant={poolScope === "run" ? "default" : "ghost"}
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
                当前批次
              </Button>
              <Button
                type="button"
                size="sm"
                variant={poolScope === "all_pending" ? "default" : "ghost"}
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
            {poolScope === "run" && runs.length > 0 && (
              <select
                aria-label="选择历史选品批次"
                value={activeRun?.runId ?? ""}
                onChange={(e) => {
                  setSelectedRunId(e.target.value);
                  setRapidIndex(0);
                  setSelectedCandidateIds([]);
                  setProgressExpandedOverride(null);
                  setSourceDetailsOpen(null);
                  void loadCandidatesForScope("run", e.target.value);
                }}
                className="h-8 max-w-2xl rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
              >
                {runs.map((r) => (
                  <option key={r.runId} value={r.runId}>
                    {formatRunOptionLabel(r)}
                  </option>
                ))}
              </select>
            )}
          </div>
          {poolScope === "run" && activeRun ? (
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={formatRunStatus(activeRun.status).tone}>
                {formatRunStatus(activeRun.status).label}
              </StatusBadge>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void refreshRunsAndCandidates(activeRun.runId)}
              >
                刷新进度
              </Button>
              {(activeRun.status === "queued" || activeRun.status === "running") && (
                <Button type="button" size="sm" variant="outline" onClick={() => void cancelRun(activeRun.runId)}>
                  取消任务
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setProgressExpandedOverride(!effectiveProgressExpanded)}
              >
                {effectiveProgressExpanded ? "收起执行详情" : "展开执行详情"}
              </Button>
            </div>
          ) : poolScope === "all_pending" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void loadCandidatesForScope("all_pending")}
            >
              刷新列表
            </Button>
          ) : null}
        </div>

        {poolScope === "all_pending" ? (
          <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-950">
            当前正在跨批次集中查看全部「待审核」候选商品（最多加载最新 200 条），可一次完成审图入选或批量清理红灯/无货源款；切换回「当前批次」可查看单批抓取漏斗。
          </div>
        ) : activeRun ? (
          <>
            {/* 紧凑单行漏斗摘要条（已完成且无异常时默认仅展示这一行） */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-semibold text-[var(--text-primary)]">
                  抓 {activeRun.progress.discoveredCompetitors} → 过滤入池 {activeRun.progress.passedCompetitors} → 1688 匹配 {activeRun.progress.matchedCandidates} → 绿灯推荐 {activeRun.progress.recommendedCount}
                </span>
                <span className="text-[var(--text-secondary)]">
                  · 来源：{summarizeRunDataSource(activeRun)}
                </span>
                <span className="text-[var(--text-secondary)]">
                  · 耗时：{formatRunDuration(activeRun.createdAt, activeRun.finishedAt)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {(activeWarnings.length > 0 || activeRun.status === "failed" || hasSourceIssues) && (
                  <StatusBadge tone="warning">含告警/异常</StatusBadge>
                )}
                {!effectiveProgressExpanded && activeRun.progress.filteredOutCompetitors > 0 && (
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    前置规则淘汰 {activeRun.progress.filteredOutCompetitors} 款
                  </span>
                )}
              </div>
            </div>

            {effectiveProgressExpanded && (
              <>
            {/* 本次选品数据来源与筛选规则摘要 */}
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="font-semibold text-[var(--text-primary)]">本次选品数据来源</span>
                <span className="text-[var(--text-primary)]">
                  品类：<strong>{formatCategoryLabel(activeRun.config.category, strategyPacks)}</strong>
                </span>
                <span className="text-[var(--text-primary)]">
                  来源：<strong>{summarizeRunDataSource(activeRun)}</strong>
                </span>
                <span className="text-[var(--text-secondary)]">
                  耗时：{formatRunDuration(activeRun.createdAt, activeRun.finishedAt)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--text-secondary)]">
                <span>
                  筛选条件：售价 ${activeRun.config.minPriceUsd}-${activeRun.config.maxPriceUsd} · 评价 {activeRun.config.minReviewCount ?? 5}-{activeRun.config.maxReviewCount}（无销量时≥{activeRun.config.minReviewCount ?? 5}） · 销量 {activeRun.config.minSalesCount ?? 50}~{activeRun.config.maxSalesCount ?? 1000} · 上架 ≤ {activeRun.config.maxListingAgeDays ?? 90}天 · 起批 ≤ {activeRun.config.maxMoq} · 本批上限 {activeRun.config.maxCompetitors} 款
                </span>
                <span>
                  模式：{activeRun.config.bypassCache ? "强制实时抓最新" : "48h 缓存复用"} · {activeRun.config.enableVlmReview === false ? "未启用 VLM" : "启用 VLM 复检"}
                </span>
                {activeRun.progress.lastUpdatedAt && (
                  <span>最近更新：{activeRun.progress.lastUpdatedAt.slice(11, 19)}</span>
                )}
              </div>
            </div>

            {/* 数据获取异常告警 */}
            {(activeWarnings.length > 0 || activeRun.status === "failed") && (
              <div className="rounded-lg border border-amber-400 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 space-y-1">
                <div className="font-semibold">数据获取告警（避免空抓 / 漏抓）</div>
                <ul className="list-disc pl-4 space-y-0.5">
                  {activeRun.status === "failed" && activeRun.errorDetail && (
                    <li>任务异常中断：{activeRun.errorDetail}</li>
                  )}
                  {activeWarnings.map((warning, idx) => (
                    <li key={idx}>{warning}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* 4 阶段执行进度条 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {activeStages.map((stage, idx) => {
                const badge = formatStageStatus(stage.status);
                const stageTotal = stage.total ?? 0;
                const stageCompleted = stage.completed ?? 0;
                const pct =
                  stageTotal > 0
                    ? Math.min(100, Math.round((stageCompleted / stageTotal) * 100))
                    : stage.status === "completed"
                      ? 100
                      : 0;
                const barColor =
                  stage.status === "completed"
                    ? "bg-emerald-600"
                    : stage.status === "warning"
                      ? "bg-amber-500"
                      : stage.status === "failed" || stage.status === "paused"
                        ? "bg-rose-600"
                        : stage.status === "running"
                          ? "bg-blue-600"
                          : "bg-stone-300";
                const borderClass =
                  stage.status === "running"
                    ? "border-blue-400 bg-blue-50/30"
                    : stage.status === "warning"
                      ? "border-amber-300 bg-amber-50/40"
                      : stage.status === "failed" || stage.status === "paused"
                        ? "border-rose-300 bg-rose-50/40"
                        : "border-[var(--border)] bg-[var(--bg-subtle)]";
                return (
                  <div key={stage.stage} className={`rounded-lg border p-3 space-y-2 ${borderClass}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--text-primary)]">
                        阶段 {idx + 1} · {stage.label}
                      </span>
                      <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-200">
                      <div className={`h-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
                      <span className="truncate" title={stage.summary}>{stage.summary ?? "-"}</span>
                      {stageTotal > 0 && <span className="shrink-0 font-medium">{pct}%</span>}
                    </div>
                  </div>
                );
              })}
            </div>


            <RunSourceLogsPanel state={state} />
              </>
            )}
          </>
        ) : (
          <p className="text-sm text-[var(--text-secondary)]">暂无运行记录，请点击右上角「+ 新建选品任务」启动一次任务。</p>
        )}
      </Card>

  );
}
