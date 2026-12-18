"use client";

import { useEffect, useState } from "react";
import type { PublicationTaskSummary } from "@/lib/publication-console-client";
import { publicationStepLabel, publicationTaskStatusLabel } from "./publishing-ui-labels";
import { listingProgress, stages } from "@/lib/first-listing-progress";

export function usePublicationProgress(enabled = true) {
  const [tasks, setTasks] = useState<PublicationTaskSummary[]>([]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let loading = false;
    const refresh = async () => {
      if (loading || document.hidden) return;
      loading = true;
      try {
        const response = await fetch("/api/publishing/publication-tasks?limit=500&includePublished=1", {
          cache: "no-store", signal: controller.signal,
        });
        if (response.ok) {
          const body = await response.json();
          if (Array.isArray(body.items)) setTasks(body.items);
        }
      } catch {
        // 下次刷新继续读取已经持久化的进度。
      } finally { loading = false; }
    };
    void refresh();
    const timer = setInterval(refresh, 3000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [enabled]);
  return tasks;
}

export function PublicationProgress({ task, detail = false }: { task: PublicationTaskSummary; detail?: boolean }) {
  const upload = task.mediaUpload;
  const failed = task.group === "failed";
  const done = task.group === "completed";
  const listing = listingProgress(task);
  const afterSubmit = task.status === "published" || task.status === "platform_processing";
  const uploaded = upload && upload.total > 0 ? upload.completed / upload.total : 0;
  const complete = task.steps.filter((step) => step.status === "completed").length;
  const partial = task.currentStep === "media_upload" && !task.steps.some((s) => s.step === "media_upload" && s.status === "completed") ? uploaded : 0;
  const total = task.steps.length + 1 + (task.listingStage ? stages.length - 1 : 0);
  const count = listing ? task.steps.length + 1 + listing.index : afterSubmit ? task.steps.length : complete + partial;
  const pct = done ? 100 : Math.min(99, Math.floor(count * 100 / total));
  const waiting = task.group === "queued" || task.group === "paused" || task.executionState?.startsWith("waiting_")
    || task.status.startsWith("awaiting_") || task.controlState === "pause_requested" || task.controlState === "cancel_requested";
  const label = waiting ? publicationTaskStatusLabel(task)
    : task.status === "rejected" ? "商品审核未通过" : task.status === "result_unknown" ? "提交结果待确认"
    : listing ? listing.label
    : task.status === "platform_processing" ? "等待平台审核" : done ? "已发布"
      : failed ? `${publicationStepLabel(task.currentStep)}失败`
        : task.currentStep ? publicationStepLabel(task.currentStep)
        : task.status === "queued" && task.group === "running" ? "正在执行" : publicationTaskStatusLabel(task);
  return (
    <span className={`mt-1.5 block min-w-0 text-xs ${failed ? "text-red-700" : "text-[var(--text-secondary)]"}`}>
      <span className="flex flex-wrap justify-between gap-1">
        <span>{task.storeName} · {label}{task.listingSchedule?.timedOut ? " · 已等待超过 24 小时" : ""}</span>
        <span className="tabular-nums">{upload ? `图片 ${upload.completed}/${upload.total} · ` : ""}{pct}%</span>
      </span>
      <span role="progressbar" aria-label={`${task.storeName} 发布步骤进度`} aria-valuenow={pct} className="mt-1 block h-1.5 overflow-hidden rounded-full bg-black/10">
        <span className={`block h-full rounded-full ${failed ? "bg-red-600" : done ? "bg-emerald-600" : "bg-orange-600"}`} style={{ width: `${pct}%` }} />
      </span>
      {detail && !failed && task.currentStep === "media_upload" && upload ? <span className="mt-1 block">最近上传 {upload.current}</span> : null}
      {detail && (task.listingReason || (failed && task.platformReason)) ? <span className="mt-1 block break-words">{task.listingReason || task.platformReason}</span> : null}
    </span>
  );
}
