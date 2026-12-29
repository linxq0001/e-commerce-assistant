"use client";

import { SelectionCenterSubnav } from "@/components/navigation/domain-subnav";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  type AutoSelectionWorkspaceProps,
  formatCategoryLabel,
} from "./selection/auto-selection-helpers";
import { useAutoSelectionWorkspace } from "./selection/use-auto-selection-workspace";
import { RunHistorySidebar } from "./selection/run-history-sidebar";
import { TaskLauncherDrawer } from "./selection/task-launcher-drawer";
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
    sidebarOpen,
    setSidebarOpen,
    setShowLauncher,
    poolScope,
    activeRun,
  } = state;

  return (
    <div className="mx-auto max-w-[1440px] space-y-4 px-4 py-4 sm:px-6 sm:py-5 lg:px-7">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setSidebarOpen((v) => !v)}
            >
              {sidebarOpen ? "收起批次栏" : "展开批次栏"}
            </Button>
            <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-[22px]">
              自动选品工作台
            </h1>
            {poolScope === "all_pending" ? (
              <StatusBadge tone="info">
                当前视图 · 全部历史待审核
              </StatusBadge>
            ) : activeRun ? (
              <StatusBadge tone="neutral">
                {formatCategoryLabel(activeRun.config.category, strategyPacks)} · {activeRun.createdAt.slice(5, 16).replace("T", " ")}
              </StatusBadge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="default"
              onClick={() => setShowLauncher(true)}
            >
              + 新建选品任务
            </Button>
          </div>
        </div>
        <SelectionCenterSubnav />
      </div>

      {!initialData.available && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          选品服务当前未连接，请确认 `selection-service` 与对应 worker 已启动。
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-900">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-300 bg-rose-50 px-4 py-2.5 text-sm text-rose-900">
          {error}
        </div>
      )}

      <div className="flex flex-col lg:flex-row items-start gap-4">
        {sidebarOpen && <RunHistorySidebar state={state} />}
        <div className="flex-1 min-w-0 w-full space-y-3">
          <RunProgressPanel state={state} />
          <CandidatePoolSection state={state} />
        </div>
      </div>

      <TaskLauncherDrawer forwarders={forwarders} stores={stores} state={state} />
    </div>
  );
}
