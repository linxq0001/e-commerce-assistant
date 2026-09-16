"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export type DraftCopyGeneration = {
  status: "queued" | "running" | "pending_confirmation" | "confirmed" | "failed" | "stale";
  provider?: string;
  model?: string;
  reason?: string;
};

/**
 * AI 文案的状态与动作。生成中和生成失败都不阻断发布，所以这里只做状态说明；
 * 只有已经落地的 AI 文案需要运营人员确认或改写后才能发布。
 */
export function PlatformDraftCopyActions({
  draftId,
  generation,
  hasAiCopy,
}: {
  draftId: string;
  generation: DraftCopyGeneration | undefined;
  hasAiCopy: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<"confirm" | "regenerate" | undefined>();
  const [error, setError] = useState("");
  if (!generation) return null;

  async function run(action: "confirm" | "regenerate") {
    setPending(action);
    setError("");
    try {
      const response = await fetch(
        `/api/publishing/platform-drafts/${encodeURIComponent(draftId)}/copy/${action}`,
        { method: "POST", signal: AbortSignal.timeout(30_000) },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { detail?: string };
        setError(body.detail ?? "操作失败，请稍后重试。");
        return;
      }
      router.refresh();
    } catch {
      setError("请求中断，请稍后重试。");
    } finally {
      setPending(undefined);
    }
  }

  return (
    <div className="mt-2 space-y-2">
      <p className={`garden-caption inline-flex rounded-full px-2.5 py-1 ${chipClass(generation.status)}`}>
        {statusLabel(generation.status)}
      </p>
      {generation.status === "pending_confirmation" ? (
        <p className="garden-caption text-[var(--garden-muted)]">
          AI 生成，待确认：确认或自己改写后才能发布。
        </p>
      ) : null}
      {generation.status === "failed" ? (
        <p className="garden-caption text-[var(--garden-muted)]">
          生成失败（{generation.reason ?? "未知原因"}），草稿仍可人工填写。
        </p>
      ) : null}
      {generation.status === "stale" ? (
        <p className="garden-caption text-[var(--garden-muted)]">这份候选已经过期，没有覆盖当前内容。</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {hasAiCopy && generation.status === "pending_confirmation" ? (
          <button
            type="button"
            disabled={Boolean(pending)}
            onClick={() => void run("confirm")}
            className="garden-caption rounded-full border border-[var(--garden-border-strong)] px-3 py-1 text-[var(--garden-plum)] disabled:opacity-50"
          >{pending === "confirm" ? "正在确认…" : "确认 AI 文案"}</button>
        ) : null}
        <button
          type="button"
          disabled={Boolean(pending)}
          onClick={() => void run("regenerate")}
          className="garden-caption rounded-full border border-[var(--garden-border-strong)] px-3 py-1 text-[var(--garden-muted)] disabled:opacity-50"
        >{pending === "regenerate" ? "正在排队…" : "重新生成标题和描述"}</button>
      </div>
      {error ? <p role="alert" className="garden-caption text-[var(--garden-rose)]">{error}</p> : null}
    </div>
  );
}

function statusLabel(status: DraftCopyGeneration["status"]) {
  const labels: Record<DraftCopyGeneration["status"], string> = {
    queued: "文案生成中",
    running: "文案生成中",
    pending_confirmation: "AI 文案待确认",
    confirmed: "AI 文案已确认",
    failed: "文案生成失败",
    stale: "文案候选已过期",
  };
  return labels[status];
}

function chipClass(status: DraftCopyGeneration["status"]) {
  if (status === "pending_confirmation") return "bg-[var(--garden-lilac)] text-[var(--garden-plum)]";
  if (status === "failed") return "bg-[var(--garden-cream)] text-[var(--garden-plum)]";
  if (status === "confirmed") return "bg-[var(--garden-leaf)]/25 text-[var(--garden-leaf-ink)]";
  return "border border-[var(--garden-border)] text-[var(--garden-muted)]";
}
