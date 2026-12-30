"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiJsonFetch } from "@/lib/api-client";

interface WorkerNode {
  workerId: string;
  capabilities: string[];
  status: string;
  lastHeartbeatAt: string;
  metadata?: { activeJobs?: number };
}

interface HealthResponse {
  status: string;
  workers: WorkerNode[];
  counts: {
    pausedAuth: number;
    queued: number;
    running?: number;
    failed?: number;
  };
}

interface PausedJob {
  id: string;
  type: string;
  capability: string;
  status: string;
  checkpoint: {
    reason: string;
    code?: string;
    screenshotMediaId?: string;
  } | null;
  updatedAt: string;
}

function isWorkerOnline(lastHeartbeatAt: string): boolean {
  const ts = Date.parse(lastHeartbeatAt);
  return Number.isFinite(ts) && Date.now() - ts < 60_000;
}

export function GlobalAgentStatusPill() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);

  const healthQuery = useQuery({
    queryKey: ["control-plane", "health"],
    queryFn: () => apiJsonFetch<HealthResponse>("/api/control-plane/health"),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
    retry: 1,
  });

  const pausedAuthCount = healthQuery.data?.counts.pausedAuth ?? 0;
  const pausedJobsQuery = useQuery({
    queryKey: ["control-plane", "jobs", "paused_auth"],
    queryFn: () =>
      apiJsonFetch<{ jobs: PausedJob[] }>("/api/control-plane/jobs?status=paused_auth&limit=20"),
    enabled: open && pausedAuthCount > 0,
    refetchInterval: open ? 5_000 : false,
    refetchIntervalInBackground: false,
  });

  const resumeMutation = useMutation({
    mutationFn: (jobId: string) =>
      apiJsonFetch<{ job: PausedJob }>(
        `/api/control-plane/jobs/${encodeURIComponent(jobId)}/resume`,
        {
          method: "POST",
          body: JSON.stringify({ note: "用户已通过顶部状态栏确认完成验证" }),
        },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["control-plane"] });
    },
  });

  const workers = healthQuery.data?.workers ?? [];
  const onlineWorkers = workers.filter((w) => isWorkerOnline(w.lastHeartbeatAt));
  const runningCount = healthQuery.data?.counts.running ?? 0;
  const isOnline = onlineWorkers.length > 0;
  const hasPausedAuth = pausedAuthCount > 0;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)] ${
          hasPausedAuth
            ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
            : isOnline
              ? "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
        }`}
        aria-expanded={open}
        aria-label="本地代理与验证状态"
      >
        <span
          className={`size-1.5 rounded-full ${
            hasPausedAuth
              ? "animate-pulse bg-amber-500"
              : isOnline
                ? "bg-emerald-500"
                : "bg-stone-400"
          }`}
          aria-hidden="true"
        />
        <span className="hidden sm:inline">
          {hasPausedAuth
            ? `待人工验证 (${pausedAuthCount})`
            : isOnline
              ? runningCount > 0
                ? `Agent 执行中 ${runningCount}`
                : "Agent 在线"
              : "Agent 离线"}
        </span>
        <span className="sm:hidden">{hasPausedAuth ? pausedAuthCount : isOnline ? "在线" : "离线"}</span>
      </button>

      {open ? (
        <>
          <button
            type="button"
            aria-label="关闭状态浮层"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div className="absolute right-0 top-10 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5 shadow-[var(--shadow-panel)]">
            <div className="flex items-center justify-between border-b border-[var(--border-default)] pb-2">
              <h3 className="text-xs font-semibold text-[var(--text-primary)]">本地代理状态</h3>
              <span className="text-[11px] text-[var(--text-muted)]">
                在线 {onlineWorkers.length} / {workers.length}
              </span>
            </div>

            <div className="mt-2.5 grid grid-cols-3 gap-2 text-center text-[11px]">
              <div className="rounded-lg bg-[var(--bg-subtle)] px-2 py-1.5">
                <div className="font-semibold text-[var(--text-primary)]">
                  {healthQuery.data?.counts.queued ?? 0}
                </div>
                <div className="text-[var(--text-muted)]">排队中</div>
              </div>
              <div className="rounded-lg bg-[var(--bg-subtle)] px-2 py-1.5">
                <div className="font-semibold text-[var(--text-primary)]">{runningCount}</div>
                <div className="text-[var(--text-muted)]">执行中</div>
              </div>
              <div
                className={`rounded-lg px-2 py-1.5 ${
                  hasPausedAuth ? "bg-amber-50 text-amber-900" : "bg-[var(--bg-subtle)]"
                }`}
              >
                <div className="font-semibold">{pausedAuthCount}</div>
                <div className={hasPausedAuth ? "text-amber-700" : "text-[var(--text-muted)]"}>
                  待验证
                </div>
              </div>
            </div>

            {hasPausedAuth ? (
              <div className="mt-3 max-h-72 space-y-2 overflow-y-auto border-t border-[var(--border-default)] pt-2.5">
                {(pausedJobsQuery.data?.jobs ?? []).map((job) => (
                  <div
                    key={job.id}
                    className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold text-amber-950">{job.type}</span>
                      <span className="shrink-0 font-mono text-[10px] text-amber-700">
                        {job.capability}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-amber-900">
                      {job.checkpoint?.reason ?? "需要人工完成登录或验证码验证"}
                    </p>
                    {job.checkpoint?.screenshotMediaId ? (
                      // eslint-disable-next-line @next/next/no-img-element -- checkpoint media served by backend auth route
                      <img
                        src={`/api/worker/media/${encodeURIComponent(job.checkpoint.screenshotMediaId)}`}
                        alt="验证截图"
                        loading="lazy"
                        decoding="async"
                        className="mt-2 max-h-36 w-full rounded border border-amber-200 object-contain bg-white"
                      />
                    ) : null}
                    <button
                      type="button"
                      disabled={resumeMutation.isPending}
                      onClick={() => resumeMutation.mutate(job.id)}
                      className="mt-2 w-full rounded-md bg-amber-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                    >
                      {resumeMutation.isPending ? "恢复中…" : "已完成验证，恢复执行"}
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-[11px] text-[var(--text-muted)]">
                当前无待人工验证的阻塞任务。
              </p>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
