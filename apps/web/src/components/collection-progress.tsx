"use client";

import { useState } from "react";
import { useActiveTaskQuery } from "@/hooks/use-active-task-query";
import type { CollectionBatch } from "@/lib/collection-service-client";

interface CollectionProgressProps {
  initialBatches: CollectionBatch[];
  onlyActive?: boolean;
  maxItems?: number;
}

interface BatchProgress {
  batchId: string;
  stage: string;
  detail: string;
  percent: number;
  active: boolean;
}

const terminalStatuses = new Set(["succeeded", "completed_with_errors", "failed", "cancelled"]);
const itemStatusLabels: Record<string, string> = {
  queued: "排队中",
  collecting: "采集中",
  needs_login: "需要登录",
  succeeded: "成功",
  duplicate: "已采集",
  failed: "失败",
  interrupted: "已中断",
  cancelled: "已取消",
};

export function CollectionProgress({
  initialBatches,
  onlyActive = false,
  maxItems,
}: CollectionProgressProps) {
  const [polledState, setPolledState] = useState<{
    base: CollectionBatch[];
    items: CollectionBatch[];
  } | null>(null);
  const [pendingItemId, setPendingItemId] = useState<string | undefined>();
  const [actionError, setActionError] = useState<string | undefined>();
  const batches = polledState?.base === initialBatches ? polledState.items : initialBatches;

  async function runItemAction(itemId: string, action: "retry" | "cancel") {
    if (pendingItemId) return;
    setPendingItemId(itemId);
    setActionError(undefined);
    try {
      const response = await fetch(
        `/api/collection/items/${encodeURIComponent(itemId)}/${action}`,
        { method: "POST" },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          detail?: unknown;
          title?: unknown;
        } | null;
        const message =
          typeof body?.detail === "string" && body.detail.trim()
            ? body.detail
            : typeof body?.title === "string" && body.title.trim()
              ? body.title
              : action === "retry"
                ? "重试失败"
                : "取消失败";
        setActionError(message);
        return;
      }
      window.location.reload();
    } catch {
      setActionError(action === "retry" ? "重试请求失败，请稍后重试。" : "取消请求失败，请稍后重试。");
    } finally {
      setPendingItemId(undefined);
    }
  }
  const progress = batches.map((batch) => ({
    batch,
    summary: describeCollectionProgress(batch),
  }));
  const active = progress.some(({ summary }) => summary.active);
  const displayed = (onlyActive ? progress.filter(({ summary }) => summary.active) : progress)
    .slice(0, maxItems);

  useActiveTaskQuery<{ items?: CollectionBatch[] }>({
    queryKey: ["collection", "batches", "progress"],
    queryFn: async () => {
      const response = await fetch("/api/collection/batches?limit=12", { cache: "no-store" });
      if (!response.ok) throw new Error("Failed to fetch collection progress");
      const body = (await response.json()) as { items?: CollectionBatch[] };
      if (Array.isArray(body.items)) {
        setPolledState({ base: initialBatches, items: body.items });
      }
      return body;
    },
    enabled: active,
    intervalMs: 2_500,
    isActive: (data) =>
      data === undefined
        ? active
        : (data.items ?? []).some((batch) => describeCollectionProgress(batch).active),
  });

  if (!displayed.length) return null;
  return (
    <div aria-live="polite" className="mt-4 space-y-2">
      {displayed.map(({ batch, summary }) => (
        <article key={summary.batchId} className="rounded-2xl border border-[#eadfdf] bg-[#fffaf7] px-4 py-3">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#c24b61]">
                {summary.active ? "实时采集进度" : "最近采集结果"}
              </p>
              <p className="mt-1 text-sm font-semibold text-[#351b35]">{summary.stage}</p>
              <p className="mt-0.5 text-xs text-[#835c71]">{summary.detail}</p>
            </div>
            <span className="shrink-0 font-mono text-sm text-[#7b283a]">{summary.percent}%</span>
          </div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#eadfdf]" aria-label={`${summary.stage} ${summary.percent}%`}>
            <div
              className={`h-full rounded-full bg-[#c24b61] transition-[width] duration-500 ${summary.active ? "animate-pulse" : ""}`}
              style={{ width: `${summary.percent}%` }}
            />
          </div>
          {batch.discoveryErrorDetail ? (
            <p className="mt-3 rounded-xl bg-[#fff0e7] px-3 py-2 text-xs text-[#7b283a]">{batch.discoveryErrorDetail}</p>
          ) : null}
          {actionError ? (
            <p role="alert" className="mt-3 rounded-xl bg-[#fff0e7] px-3 py-2 text-xs text-[#7b283a]">{actionError}</p>
          ) : null}
          {batch.items.length ? (
            <div className="mt-3 space-y-2 border-t border-[#eadfdf] pt-3">
              {batch.items.map((item) => (
                <div key={item.itemId} className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl bg-white/60 px-3 py-2 text-xs">
                  <span className="shrink-0 font-mono text-[#c24b61]">{item.platform}</span>
                  <span className="min-w-0 flex-1 truncate text-[#835c71]">{item.errorDetail ?? item.submittedUrl}</span>
                  <span className="shrink-0 font-medium">{itemStatusLabels[item.status] ?? item.status}</span>
                  {item.status === "failed" || item.status === "interrupted" || item.status === "needs_login" ? (
                    <button
                      type="button"
                      disabled={pendingItemId === item.itemId}
                      onClick={() => void runItemAction(item.itemId, "retry")}
                      className="rounded-full border border-[#cbaeb5] px-2 py-1 hover:bg-white disabled:opacity-50"
                    >
                      重试
                    </button>
                  ) : null}
                  {item.status === "queued" ? (
                    <button
                      type="button"
                      disabled={pendingItemId === item.itemId}
                      onClick={() => void runItemAction(item.itemId, "cancel")}
                      className="rounded-full border border-[#e47a55]/50 px-2 py-1 text-[#7b283a] hover:bg-white disabled:opacity-50"
                    >
                      取消
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </article>
      ))}
    </div>
  );
}

export function describeCollectionProgress(batch: CollectionBatch): BatchProgress {
  const counts = batch.counts;
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
  const completed = (counts.succeeded ?? 0) + (counts.duplicate ?? 0) +
    (counts.failed ?? 0) + (counts.cancelled ?? 0);
  const blocked = counts.needs_login ?? 0;
  const working = counts.collecting ?? 0;

  if (blocked || batch.status === "needs_login") {
    return {
      batchId: batch.batchId,
      stage: "等待登录或验证",
      detail: "登录或验证页面已打开；完成后将自动继续全部待处理采集。",
      percent: total ? Math.round((completed / total) * 100) : 0,
      active: true,
    };
  }
  if (batch.kind === "list" && (batch.discoveryStatus === "queued" || batch.discoveryStatus === "discovering")) {
    return {
      batchId: batch.batchId,
      stage: batch.discoveryStatus === "discovering" ? "正在发现列表商品" : "等待发现列表商品",
      detail: `已发现 ${batch.discoveredCount} 件，最多收集 100 件。`,
      percent: Math.min(20, Math.max(4, Math.round(batch.discoveredCount / 5))),
      active: true,
    };
  }
  if (terminalStatuses.has(batch.status)) {
    const alreadyCollected = total > 0 && (counts.duplicate ?? 0) === total;
    return {
      batchId: batch.batchId,
      stage: alreadyCollected
        ? "已采集"
        : batch.status === "succeeded"
        ? "采集完成"
        : batch.status === "cancelled"
          ? "采集已取消"
          : batch.status === "failed"
            ? "采集失败"
            : "采集完成，存在需处理项目",
      detail: `已处理 ${completed}/${total || batch.discoveredCount} 件。`,
      percent: 100,
      active: false,
    };
  }
  if (batch.status === "interrupted") {
    return {
      batchId: batch.batchId,
      stage: "采集已中断",
      detail: `已处理 ${completed}/${total || batch.discoveredCount} 件，可逐项重试。`,
      percent: total ? Math.round((completed / total) * 100) : 0,
      active: false,
    };
  }
  return {
    batchId: batch.batchId,
    stage: working ? "正在采集商品详情" : "等待采集商品详情",
    detail: `已处理 ${completed}/${total || batch.discoveredCount} 件${working ? `，当前正在处理 ${working} 件` : ""}。`,
    percent: total ? Math.max(10, Math.round((completed / total) * 100)) : 10,
    active: true,
  };
}
