"use client";

import Link from "next/link";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  type AutoSelectionWorkspaceProps,
  formatCategoryLabel,
} from "./selection/auto-selection-helpers";
import { useAutoSelectionWorkspace } from "./selection/use-auto-selection-workspace";
import { TaskLauncherPanel } from "./selection/task-launcher-panel";
import { RunProgressPanel } from "./selection/run-progress-panel";
import { CandidatePoolSection } from "./selection/candidate-pool-section";

export {
  type CandidateGradeFilter,
  type CandidatePrimaryGrade,
  type PoolScopeMode,
  type ReviewStatusFilter,
  classifyCandidateGrade,
  filterAutoSelectionCandidates,
  formatReviewStatus,
  formatRunOptionLabel,
  formatSourceBreakdownText,
  shouldAutoExpandRunProgress,
  summarizeCandidatePool,
} from "./selection/auto-selection-helpers";

export function AutoSelectionWorkspace({
  initialData,
  forwarders,
  stores,
}: AutoSelectionWorkspaceProps) {
  const state = useAutoSelectionWorkspace({ initialData, forwarders, stores });
  const {
    strategyPacks,
    notice,
    error,
    showLauncher,
    setShowLauncher,
    poolScope,
    activeRun,
  } = state;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              自动选品工作台
            </h1>
            {poolScope === "all_pending" ? (
              <StatusBadge tone="info">
                当前视图 · 全部历史待审核
              </StatusBadge>
            ) : activeRun ? (
              <StatusBadge tone="neutral">
                当前批次 · {formatCategoryLabel(activeRun.config.category, strategyPacks)} · {activeRun.createdAt.slice(5, 16).replace("T", " ")}
              </StatusBadge>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            清晰追踪每批选品的数据来源、4 阶段执行进度与货源匹配状态，避免空抓或漏抓
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={showLauncher ? "outline" : "default"}
            onClick={() => setShowLauncher((v) => !v)}
          >
            {showLauncher ? "收起新建面板" : "+ 新建选品任务"}
          </Button>
          <Link
            href="/selection-radar"
            className="inline-flex min-h-9 items-center rounded-md border border-[var(--border)] px-3 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
          >
            选品雷达 · 找方向
          </Link>
          <Link
            href="/selection"
            className="inline-flex min-h-9 items-center rounded-md border border-[var(--border)] px-3 text-sm text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
          >
            手工评估
          </Link>
          <Link
            href="/selections"
            className="inline-flex min-h-9 items-center rounded-md bg-stone-900 px-3 text-sm font-medium text-white hover:bg-stone-800"
          >
            已入选商品
          </Link>
        </div>
      </div>

      {!initialData.available && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          选品服务当前未连接，请确认 `selection-service` 与对应 worker 已启动。
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900">
          {error}
        </div>
      )}


      {showLauncher && (
        <TaskLauncherPanel forwarders={forwarders} stores={stores} state={state} />
      )}

      <RunProgressPanel state={state} />

      <CandidatePoolSection state={state} />
    </div>
  );
}
