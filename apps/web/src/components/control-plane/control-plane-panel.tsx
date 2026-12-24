"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiJsonFetch } from "@/lib/api-client";

interface WorkerNode {
  workerId: string;
  capabilities: string[];
  status: string;
  lastHeartbeatAt: string;
  metadata?: Record<string, unknown>;
}

interface ControlPlaneHealthResponse {
  status: string;
  workers: WorkerNode[];
  counts: {
    pausedAuth: number;
    queued: number;
  };
}

interface ControlPlaneJob {
  id: string;
  type: string;
  capability: string;
  status: "queued" | "running" | "paused_auth" | "succeeded" | "failed" | "cancelled";
  workerId: string | null;
  attempts: number;
  maxAttempts: number;
  checkpoint: {
    reason: string;
    code?: string;
    screenshotMediaId?: string;
    metadata?: Record<string, unknown>;
  } | null;
  errorCode: string | null;
  errorDetail: string | null;
  updatedAt: string;
}

interface ControlPlaneJobsResponse {
  jobs: ControlPlaneJob[];
}

const STATUS_BADGE: Record<ControlPlaneJob["status"], string> = {
  queued: "bg-slate-100 text-slate-700 border-slate-200",
  running: "bg-blue-50 text-blue-700 border-blue-200",
  paused_auth: "bg-amber-50 text-amber-800 border-amber-300",
  succeeded: "bg-emerald-50 text-emerald-700 border-emerald-200",
  failed: "bg-rose-50 text-rose-700 border-rose-200",
  cancelled: "bg-zinc-100 text-zinc-600 border-zinc-200",
};

const STATUS_LABEL: Record<ControlPlaneJob["status"], string> = {
  queued: "排队中",
  running: "执行中",
  paused_auth: "待人工登录/验证",
  succeeded: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

function isWorkerOnline(lastHeartbeatAt: string): boolean {
  const ts = Date.parse(lastHeartbeatAt);
  return Number.isFinite(ts) && Date.now() - ts < 60_000;
}

function formatTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString("zh-CN", { hour12: false });
}

export function ControlPlanePanel() {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [notice, setNotice] = useState<string | null>(null);

  const healthQuery = useQuery({
    queryKey: ["control-plane", "health"],
    queryFn: () => apiJsonFetch<ControlPlaneHealthResponse>("/api/control-plane/health"),
    refetchInterval: 5_000,
  });

  const jobsQuery = useQuery({
    queryKey: ["control-plane", "jobs", statusFilter],
    queryFn: () => {
      const qs = statusFilter === "all" ? "?limit=50" : `?status=${encodeURIComponent(statusFilter)}&limit=50`;
      return apiJsonFetch<ControlPlaneJobsResponse>(`/api/control-plane/jobs${qs}`);
    },
    refetchInterval: 5_000,
  });

  const resumeMutation = useMutation({
    mutationFn: async (jobId: string) => {
      return await apiJsonFetch<{ job: ControlPlaneJob }>(
        `/api/control-plane/jobs/${encodeURIComponent(jobId)}/resume`,
        {
          method: "POST",
          body: JSON.stringify({ note: "用户已在控制面板确认完成登录/验证" }),
        },
      );
    },
    onSuccess: (_data, jobId) => {
      setNotice(`任务 ${jobId.slice(0, 8)} 已重新入队，等待本地代理继续执行。`);
      void queryClient.invalidateQueries({ queryKey: ["control-plane"] });
    },
    onError: (error) => {
      setNotice(error instanceof Error ? error.message : "恢复任务失败，请稍后重试。");
    },
  });

  const workers = healthQuery.data?.workers ?? [];
  const onlineWorkers = workers.filter((worker) => isWorkerOnline(worker.lastHeartbeatAt));
  const jobs = jobsQuery.data?.jobs ?? [];
  const pausedJobs = jobs.filter((job) => job.status === "paused_auth");

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">本地代理与任务队列控制台</h1>
          <p className="mt-1 text-sm text-slate-500">
            实时监控 Mac 本地出站代理（local-agent）心跳、能力分布与中断恢复任务。
          </p>
        </div>
        <button
          type="button"
          onClick={() => void queryClient.invalidateQueries({ queryKey: ["control-plane"] })}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          立即刷新
        </button>
      </header>

      {notice && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm text-blue-800">
          {notice}
        </div>
      )}

      <section className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">在线本地代理</div>
          <div className="mt-2 text-2xl font-semibold text-slate-900">
            {onlineWorkers.length} / {workers.length}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">排队任务数</div>
          <div className="mt-2 text-2xl font-semibold text-slate-900">
            {healthQuery.data?.counts.queued ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4">
          <div className="text-xs font-medium text-amber-800">待人工恢复（paused_auth）</div>
          <div className="mt-2 text-2xl font-semibold text-amber-900">
            {healthQuery.data?.counts.pausedAuth ?? pausedJobs.length}
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-semibold text-slate-900">本地代理节点</h2>
        {workers.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">暂无已注册的 local-agent 节点。</p>
        ) : (
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {workers.map((worker) => {
              const online = isWorkerOnline(worker.lastHeartbeatAt);
              return (
                <div
                  key={worker.workerId}
                  className="rounded-lg border border-slate-200 p-3 text-sm"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-900">{worker.workerId}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                        online
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-slate-100 text-slate-500"
                      }`}
                    >
                      {online ? `在线 · ${worker.status}` : "离线"}
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {worker.capabilities.map((cap) => (
                      <span
                        key={cap}
                        className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs text-slate-700"
                      >
                        {cap}
                      </span>
                    ))}
                  </div>
                  <div className="mt-2 text-xs text-slate-500">
                    最后心跳：{formatTime(worker.lastHeartbeatAt)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">云端任务队列</h2>
          <div className="flex flex-wrap gap-1.5">
            {["all", "paused_auth", "running", "queued", "failed", "succeeded"].map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setStatusFilter(status)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                  statusFilter === status
                    ? "bg-slate-900 text-white"
                    : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                {status === "all"
                  ? "全部"
                  : STATUS_LABEL[status as ControlPlaneJob["status"]]}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2">任务类型</th>
                <th className="px-3 py-2">能力</th>
                <th className="px-3 py-2">状态</th>
                <th className="px-3 py-2">节点 / 尝试</th>
                <th className="px-3 py-2">详情 / 检查点</th>
                <th className="px-3 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {jobs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                    当前筛选条件下没有任务记录。
                  </td>
                </tr>
              ) : (
                jobs.map((job) => (
                  <tr key={job.id}>
                    <td className="px-3 py-2 font-mono text-xs text-slate-900">{job.type}</td>
                    <td className="px-3 py-2 text-xs text-slate-700">{job.capability}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_BADGE[job.status]}`}
                      >
                        {STATUS_LABEL[job.status]}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-600">
                      {job.workerId ?? "-"} ({job.attempts}/{job.maxAttempts})
                    </td>
                    <td className="max-w-xs px-3 py-2 text-xs text-slate-600">
                      {job.checkpoint?.reason ?? job.errorDetail ?? formatTime(job.updatedAt)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {job.status === "paused_auth" ? (
                        <button
                          type="button"
                          disabled={resumeMutation.isPending}
                          onClick={() => resumeMutation.mutate(job.id)}
                          className="rounded-md bg-amber-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                        >
                          完成登录后恢复执行
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">-</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
