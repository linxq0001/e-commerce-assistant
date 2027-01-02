"use client";

import { useCallback, useEffect, useState } from "react";
import {
  formatJobStatusBadge,
  formatOperationTypeLabel,
  type BulkOperationJobView,
} from "./operations-tools-helpers";

export interface OperationsToolsJobsPanelProps {
  activeJobId: string | null;
  onActiveJobChange: (jobId: string | null) => void;
  refreshSignal: number;
  onJobFinished?: () => void;
}

export function OperationsToolsJobsPanel(props: OperationsToolsJobsPanelProps) {
  const { activeJobId, onActiveJobChange, refreshSignal, onJobFinished } = props;
  const [jobs, setJobs] = useState<BulkOperationJobView[]>([]);
  const [detail, setDetail] = useState<BulkOperationJobView | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadJobs = useCallback(async () => {
    setLoadingList(true);
    try {
      const response = await fetch("/api/maintenance/operations/jobs?limit=25", {
        cache: "no-store",
      });
      if (!response.ok) return;
      const body = (await response.json()) as { items?: BulkOperationJobView[] };
      setJobs(body.items ?? []);
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/maintenance/operations/jobs?limit=25", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { items?: BulkOperationJobView[] } | null) => {
        if (!cancelled && body?.items) {
          setJobs(body.items);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [refreshSignal]);

  useEffect(() => {
    if (!activeJobId) {
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wasRunning = false;

    const poll = async () => {
      try {
        const response = await fetch(`/api/maintenance/operations/jobs/${activeJobId}`, {
          cache: "no-store",
        });
        if (!response.ok || cancelled) return;
        const body = (await response.json()) as { job?: BulkOperationJobView };
        if (!body.job || cancelled) return;
        setDetail(body.job);
        if (body.job.status === "queued" || body.job.status === "running") {
          wasRunning = true;
          timer = setTimeout(() => void poll(), 2000);
        } else {
          void loadJobs();
          if (wasRunning) {
            onJobFinished?.();
          }
        }
      } catch {
        // Ignore transient poll errors
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [activeJobId, loadJobs, onJobFinished]);

  const handleRetryFailed = async (jobId: string) => {
    setRetrying(true);
    setError(null);
    try {
      const response = await fetch(`/api/maintenance/operations/jobs/${jobId}/retry-failed`, {
        method: "POST",
      });
      const body = (await response.json().catch(() => null)) as {
        job?: BulkOperationJobView;
        detail?: string;
      } | null;
      if (!response.ok || !body?.job) {
        throw new Error(body?.detail ?? "重试失败项请求失败");
      }
      onActiveJobChange(body.job.jobId);
      void loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "重试失败项请求失败");
    } finally {
      setRetrying(false);
    }
  };

  return (
    <section className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
          批量操作任务与历史记录
        </h3>
        <button
          type="button"
          onClick={() => void loadJobs()}
          className="rounded-md border border-[var(--border-default)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        >
          {loadingList ? "刷新中…" : "刷新"}
        </button>
      </div>

      {error ? (
        <div className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <div className="max-h-96 overflow-auto rounded-lg border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
          {jobs.length === 0 ? (
            <div className="p-4 text-center text-xs text-[var(--text-muted)]">暂无批量操作记录</div>
          ) : (
            jobs.map((job) => {
              const badge = formatJobStatusBadge(job.status);
              const active = job.jobId === activeJobId;
              return (
                <button
                  key={job.jobId}
                  type="button"
                  onClick={() => onActiveJobChange(job.jobId)}
                  className={`flex w-full flex-col gap-1 px-3 py-2.5 text-left transition ${
                    active ? "bg-[var(--bg-hover)]" : "hover:bg-[var(--bg-canvas)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--text-primary)]">
                      {formatOperationTypeLabel(job.operationType)}
                    </span>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${badge.className}`}>
                      {badge.label}
                    </span>
                  </div>
                  <div className="truncate text-xs text-[var(--text-secondary)]">{job.summary}</div>
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                    <span>
                      成功 {job.succeededCount} / 失败 {job.failedCount} / 共 {job.totalCount}
                    </span>
                    <span>{new Date(job.createdAt).toLocaleString("zh-CN", { hour12: false })}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="max-h-96 overflow-auto rounded-lg border border-[var(--border-subtle)] p-3">
          {!detail ? (
            <div className="p-6 text-center text-xs text-[var(--text-muted)]">
              请选择左侧任务查看执行进度与逐条结果
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
                <div>
                  <div className="text-sm font-semibold text-[var(--text-primary)]">
                    {detail.summary}
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                    共 {detail.totalCount} 项 · 成功 {detail.succeededCount} · 失败 {detail.failedCount} · 跳过{" "}
                    {detail.skippedCount}
                  </div>
                </div>
                {detail.failedCount > 0 && detail.status !== "running" && detail.status !== "queued" ? (
                  <button
                    type="button"
                    disabled={retrying}
                    onClick={() => void handleRetryFailed(detail.jobId)}
                    className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                  >
                    {retrying ? "提交中…" : `仅重试失败项 (${detail.failedCount})`}
                  </button>
                ) : null}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="bg-[var(--bg-canvas)] text-[var(--text-muted)]">
                    <tr>
                      <th className="px-2 py-1.5 font-medium">店铺</th>
                      <th className="px-2 py-1.5 font-medium">货号 / SKC</th>
                      <th className="px-2 py-1.5 font-medium">状态</th>
                      <th className="px-2 py-1.5 font-medium">结果 / 原因</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {(detail.items ?? []).map((item) => (
                      <tr key={item.itemId}>
                        <td className="px-2 py-1.5 whitespace-nowrap text-[var(--text-secondary)]">
                          {item.storeName}
                        </td>
                        <td className="px-2 py-1.5 whitespace-nowrap">
                          <span className="font-medium text-[var(--text-primary)]">
                            {item.productCode || "—"}
                          </span>
                          <span className="ml-1.5 text-[11px] text-[var(--text-muted)]">
                            {item.skc || item.spu}
                          </span>
                        </td>
                        <td className="px-2 py-1.5 whitespace-nowrap">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[11px] ${
                              item.status === "succeeded"
                                ? "bg-emerald-100 text-emerald-700"
                                : item.status === "failed"
                                  ? "bg-rose-100 text-rose-700"
                                  : item.status === "running"
                                    ? "bg-blue-100 text-blue-700"
                                    : "bg-slate-100 text-slate-600"
                            }`}
                          >
                            {item.status === "succeeded"
                              ? "成功"
                              : item.status === "failed"
                                ? "失败"
                                : item.status === "running"
                                  ? "执行中"
                                  : item.status === "skipped"
                                    ? "跳过"
                                    : "排队"}
                          </span>
                        </td>
                        <td className="px-2 py-1.5 text-[var(--text-secondary)]">
                          {item.errorMessage ? (
                            <span className="text-rose-700">{item.errorMessage}</span>
                          ) : (
                            <span>{item.status === "succeeded" ? "已完成并同步本地缓存" : "—"}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
