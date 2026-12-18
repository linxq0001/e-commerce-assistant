"use client";

import Link from "next/link";
import { useRef } from "react";
import type { PublicationTaskSummary } from "@/lib/publication-console-client";
import { listingProgress } from "@/lib/first-listing-progress";
import { PublicationProgress } from "./publication-progress";
import { SlideOverDrawer } from "./ui/slide-over-drawer";

function storeStatus(task: PublicationTaskSummary) {
  if (task.status === "rejected" || task.listingStage === "rejected") return "被拒";
  if (task.status === "result_unknown" || task.status === "awaiting_manual_submit") return "待确认";
  if (task.status === "cancelled" || task.controlState === "cancelled") return "已结束";
  if (task.group === "failed") return "失败";
  if (task.group === "paused") return "已暂停";
  const progress = listingProgress(task);
  if (progress) return progress.label;
  if (task.status === "platform_processing") return "待审核";
  if (task.group === "completed") return "已完成";
  if (task.group === "queued") return "排队中";
  return "发布中";
}

const attention = new Set(["失败", "被拒", "待确认", "已暂停", "待人工处理", "待人工上架"]);

export function StoreProgressSummary({ tasks, title }: { tasks: PublicationTaskSummary[]; title: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  if (!tasks.length) return null;

  const stores = tasks
    .filter((task, i) => tasks.findIndex((other) => other.storeId === task.storeId) === i)
    .map((task) => ({ task, status: storeStatus(task) }))
    .sort((a, b) => Number(attention.has(b.status)) - Number(attention.has(a.status)));
  const counts = new Map<string, number>();
  for (const { status } of stores) counts.set(status, (counts.get(status) ?? 0) + 1);
  const groups = Array.from(counts, ([status, count]) => `${count} 店${status}`);
  const urgent = stores.filter(({ status }) => attention.has(status)).length;
  const summary = groups.length <= 2 ? groups.join(" · ")
    : urgent ? `${urgent} 店待处理 · 共 ${stores.length} 店` : `${stores.length} 店 · 查看进度`;
  const color = urgent ? "text-red-700" : counts.has("待审核") ? "text-amber-700"
    : counts.has("已完成") && counts.size === 1 ? "text-emerald-700" : "text-blue-700";

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        className={`mt-1 block text-left text-xs font-medium hover:underline ${color}`}
        onClick={() => dialog.current?.showModal()}
      >
        {summary} <span aria-hidden="true">›</span>
      </button>
      <SlideOverDrawer
        dialogRef={dialog}
        className="[&>header>button]:shrink-0"
        ariaLabel="发布进度"
        title={`发布进度 · ${stores.length} 家店铺`}
        subtitle={title}
        onClose={() => dialog.current?.close()}
      >
        <div className="divide-y divide-[var(--border-default)]">
          {stores.map(({ task }) => (
            <Link key={task.attemptId} href={`/publishing?attemptId=${encodeURIComponent(task.attemptId)}`}
              className="block pb-4 pt-2 hover:bg-[var(--bg-subtle)]">
              <PublicationProgress task={task} detail />
            </Link>
          ))}
        </div>
      </SlideOverDrawer>
    </>
  );
}
