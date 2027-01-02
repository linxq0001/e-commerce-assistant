"use client";

import Link from "next/link";
import { useState } from "react";
import type { ProductSelectionRecord } from "@/lib/product-selection-types";
import { Button } from "@/components/ui/button";

const labels = {
  upload_failed: "图片上传失败，尚未提交",
  waiting: "等待采集",
  failed: "待处理",
  draft: "待预检",
  ready: "待确认",
  submitted: "已提交",
  unknown: "先核对结果，勿重复提交",
  published: "已发布",
  rejected: "平台驳回",
};
export type ShoeStore = {
  storeId: string;
  status: keyof typeof labels;
  detail: string;
  draftId?: string;
  revisionId?: string;
  attemptId?: string;
};

export function ShoePublishing({ item, disabled }: { item: ProductSelectionRecord; disabled: boolean }) {
  const [task, setTask] = useState(item.publishing);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const stores = task?.result?.stores ?? [];
  async function act(action: string, store?: ShoeStore) {
    if (busy || disabled) return;
    const confirmed = action === "publish" || action === "retry-upload";
    if (
      confirmed &&
      !window.confirm(
        `确认${action === "retry-upload" ? "重试上传并" : ""}将 ${item.input.productCode} 发布到 ${store?.storeId}？\n仅提交这家店的预检版本 ${store?.revisionId}，其他店不受影响。`,
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(
        `/api/selection/product-selections/${encodeURIComponent(item.selectionId)}/shoe-publishing`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, storeId: store?.storeId, revisionId: store?.revisionId, confirmed }),
        },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "操作失败，请刷新核对");
      setTask(data.publishing);
    } catch (e) {
      setError(e instanceof Error ? e.message : "结果不明，请刷新核对");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mb-3 rounded-lg border border-[#ead9df] bg-white p-3 text-xs text-[#351b35]">
      <header className="flex items-center gap-3">
        <strong>美国女鞋 · 七店审核</strong>
        {task?.result?.templateId && <Link className="font-bold text-[#963852] underline"
          href={`/publishing/drafts/${encodeURIComponent(task.result.templateId)}`}>共用编辑</Link>}
        <span>
          草稿 {stores.filter((s) => s.draftId).length}/7 · 已发布{" "}
          {stores.filter((s) => s.status === "published").length}/7
        </span>
        <span>核验色码 {task?.result?.target} · 仅逐店人工确认后提交</span>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={busy || disabled}
          onClick={() => void act(task?.errorDetail || !stores.length ? "retry" : "refresh")}
        >
          {task?.errorDetail || !stores.length ? "重新核对配置与采集" : "刷新进度"}
        </Button>
      </header>
      {(error || task?.errorDetail) && (
        <p className="py-2 text-rose-700" role="alert">
          {error || task?.errorDetail}
        </p>
      )}
      <div className="mt-2 grid grid-cols-2 gap-x-5">
        {stores.map((s) => (
          <div key={s.storeId} className="flex items-center gap-3 border-t border-[#f0e4e8] py-2">
            <div className="min-w-0 flex-1 break-all">
              <strong>{s.storeId}</strong> · {labels[s.status]}
              <p className="mt-1 text-[#80566b]">
                {s.detail} {s.attemptId}
              </p>
            </div>
            {s.draftId && (
              <Link
                className="font-semibold text-[#963852] underline"
                href={`/publishing/drafts/${encodeURIComponent(s.draftId)}`}
              >
                审核草稿
              </Link>
            )}
            {s.attemptId && (
              <Link href="/publishing" className="underline">
                核对任务
              </Link>
            )}
            {s.status === "upload_failed" && (
              <Button
                type="button"
                size="sm"
                disabled={disabled || busy}
                onClick={() => void act("retry-upload", s)}
              >
                确认重试上传
              </Button>
            )}
            {s.status === "failed" && (
              <Button type="button" size="sm" disabled={disabled || busy} onClick={() => void act("retry", s)}>
                重试建稿
              </Button>
            )}
            {["draft", "ready"].includes(s.status) && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={disabled || busy}
                onClick={() => void act("preflight", s)}
              >
                预检
              </Button>
            )}
            {s.status === "ready" && (
              <Button type="button" size="sm" disabled={disabled || busy} onClick={() => void act("publish", s)}>
                确认发布
              </Button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
