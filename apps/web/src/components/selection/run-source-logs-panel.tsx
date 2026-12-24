"use client";

import Link from "next/link";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  SOURCE_FILTER_REASON_LABELS,
  formatSourceBreakdownText,
  formatSourceLogStatus,
  formatSourceMode,
} from "./auto-selection-helpers";
import type { AutoSelectionWorkspaceState } from "./use-auto-selection-workspace";

export function RunSourceLogsPanel({ state }: { state: AutoSelectionWorkspaceState }) {
  const {
    retryingSourceKey,
    verifyingAuth,
    setSourceDetailsOpen,
    activeRun,
    activeSourceLogs,
    hasSourceIssues,
    effectiveShowSourceDetails,
    retryRunSource,
    openAuthVerification,
    resumeRun,
  } = state;

  if (!activeRun) return null;

  return (
    <>
            {activeSourceLogs.length > 0 && (
              <div className="rounded-lg border border-[var(--border)]">
                <div className="flex w-full items-center justify-between px-3.5 py-2 text-left text-xs">
                  <button
                    type="button"
                    onClick={() => setSourceDetailsOpen(!effectiveShowSourceDetails)}
                    className="flex flex-1 flex-wrap items-center gap-2 text-left hover:opacity-80"
                  >
                    <span className="font-semibold text-[var(--text-primary)]">
                      各数据源抓取明细 ({activeSourceLogs.length} 个来源)
                    </span>
                    {hasSourceIssues && (
                      <StatusBadge tone="warning">存在空抓或失败源</StatusBadge>
                    )}
                    <span className="text-[var(--text-secondary)]">
                      {effectiveShowSourceDetails ? "（收起明细）" : "（展开明细）"}
                    </span>
                  </button>
                  {hasSourceIssues && activeRun.status !== "running" && activeRun.status !== "queued" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={retryingSourceKey !== null}
                      onClick={() => void retryRunSource(activeRun.runId)}
                    >
                      {retryingSourceKey === "__all__" ? "重试中..." : "重试异常数据源"}
                    </Button>
                  )}
                </div>
                {effectiveShowSourceDetails && (
                  <div className="overflow-x-auto border-t border-[var(--border)]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                        <tr>
                          <th className="px-3 py-2">数据源</th>
                          <th className="px-3 py-2">获取方式 / 页数</th>
                          <th className="px-3 py-2">原始抓取</th>
                          <th className="px-3 py-2">通过 / 过滤 / 已知</th>
                          <th className="px-3 py-2">状态</th>
                          <th className="px-3 py-2">淘汰分布（filterBreakdown）与诊断</th>
                          <th className="px-3 py-2 text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {activeSourceLogs.map((log) => {
                          const statusBadge = formatSourceLogStatus(log.status);
                          const breakdownEntries = Object.entries(log.filterBreakdown ?? {})
                            .filter(([, count]) => count > 0)
                            .sort((a, b) => b[1] - a[1]);
                          const canRetrySource =
                            (log.status === "empty" || log.status === "error") &&
                            activeRun.status !== "running" &&
                            activeRun.status !== "queued";
                          const rowClass =
                            log.status === "empty"
                              ? "bg-amber-50/60"
                              : log.status === "error" || log.status === "paused"
                                ? "bg-rose-50/60"
                                : log.status === "skipped"
                                  ? "bg-stone-50/60"
                                  : "";
                          return (
                            <tr key={log.sourceKey} className={rowClass}>
                              <td className="px-3 py-2 font-medium text-[var(--text-primary)]">
                                {log.label}
                              </td>
                              <td className="px-3 py-2 text-[var(--text-secondary)]">
                                {formatSourceMode(log.mode)}
                                {typeof log.pagesFetched === "number" && log.pagesFetched > 0
                                  ? ` · ${log.pagesFetched} 页`
                                  : ""}
                              </td>
                              <td className="px-3 py-2 font-medium">
                                {log.rawFetchedCount} 条
                              </td>
                              <td className="px-3 py-2 text-[var(--text-secondary)]">
                                通过 {log.passedCount} · 过滤 {log.filteredOutCount}
                                {(log.alreadyKnownCount ?? 0) > 0 ? ` · 已知 ${log.alreadyKnownCount}` : ""}
                              </td>
                              <td className="px-3 py-2">
                                <StatusBadge tone={statusBadge.tone}>{statusBadge.label}</StatusBadge>
                              </td>
                              <td className="px-3 py-2 text-[var(--text-secondary)] space-y-1">
                                <div>
                                  {log.status === "skipped"
                                    ? (log.skipReason ?? "已达本批目标数量，跳过剩余来源")
                                    : log.errorMessage
                                      ? log.errorMessage
                                      : log.status === "empty"
                                        ? "返回 0 条商品，建议检查品类/关键词或风控状态"
                                        : log.filteredOutCount > 0 || (log.alreadyKnownCount ?? 0) > 0
                                          ? formatSourceBreakdownText(log)
                                          : log.rawFetchedCount > 0 && log.passedCount === 0
                                            ? "抓取数据全部被规则或去重过滤"
                                            : "正常"}
                                </div>
                                {breakdownEntries.length > 0 && (
                                  <div className="flex flex-wrap gap-1">
                                    {breakdownEntries.map(([code, count]) => (
                                      <StatusBadge key={code} tone="neutral">
                                        {SOURCE_FILTER_REASON_LABELS[code] ?? code} {count}
                                      </StatusBadge>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right">
                                {canRetrySource ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={retryingSourceKey !== null}
                                    onClick={() => void retryRunSource(activeRun.runId, log.sourceKey)}
                                  >
                                    {retryingSourceKey === log.sourceKey ? "重试中..." : "重试此源"}
                                  </Button>
                                ) : (
                                  <span className="text-[11px] text-[var(--text-secondary)]">-</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {activeRun.status === "paused_auth" && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
                <div>
                  <div className="font-semibold">
                    「{activeRun.pausePlatform === "1688" ? "1688" : "SHEIN 前台"}」任务已暂停
                  </div>
                  <div className="text-xs mt-0.5">
                    {activeRun.pauseReason ?? "请在采集工作台重新连接对应来源并完成人工验证，完成后点击右侧继续运行。"}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!activeRun.pauseReason?.includes("熔断暂停") && <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={verifyingAuth}
                    onClick={() => void openAuthVerification(activeRun)}
                  >
                    {verifyingAuth ? "等待浏览器完成验证…" : "打开浏览器人工验证"}
                  </Button>}
                  <Link
                    href="/collection"
                    className="inline-flex h-8 items-center rounded-md border border-amber-700 px-3 text-xs font-medium text-amber-950 hover:bg-amber-100"
                  >
                    前往采集连接处理
                  </Link>
                  <Button type="button" size="sm" onClick={() => void resumeRun(activeRun.runId)}>
                    {activeRun.pauseReason?.includes("熔断暂停") ? "排查后继续运行" : "已完成验证，继续运行"}
                  </Button>
                </div>
              </div>
            )}

    </>
  );
}
