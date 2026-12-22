"use client";

import { useEffect, useState } from "react";

export type DraftCopyGeneration = {
  status: "queued" | "running" | "pending_confirmation" | "confirmed" | "auto_confirmed" | "manual_confirmed" | "failed" | "stale";
  provider?: string;
  model?: string;
  reason?: string;
};

/**
 * AI 文案的状态与动作。生成中和生成失败都不阻断发布，所以这里只做状态说明；
 * 生成中时自动轮询草稿状态并在落地后刷新页面，确认或重新生成后也会刷新页面带回最新英文文案。
 */
export function PlatformDraftCopyActions({
  draftId,
  generation,
  hasAiCopy,
  allowGenerateWhenEmpty = false,
  compact = false,
  adoptAll = false,
  disabled = false,
}: {
  draftId: string;
  generation: DraftCopyGeneration | undefined;
  hasAiCopy: boolean;
  allowGenerateWhenEmpty?: boolean;
  compact?: boolean;
  adoptAll?: boolean;
  disabled?: boolean;
}) {
  const [overrideGeneration, setOverrideGeneration] = useState<DraftCopyGeneration | undefined>(undefined);
  const [pending, setPending] = useState<"confirm" | "regenerate" | "adopt-all" | undefined>();
  const [error, setError] = useState("");
  const activeGeneration = overrideGeneration ?? generation;
  const generating = activeGeneration?.status === "queued" || activeGeneration?.status === "running";

  useEffect(() => {
    if (adoptAll || !generating) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const poll = async () => {
      if (cancelled || attempts >= 40) return;
      attempts += 1;
      try {
        const response = await fetch(
          `/api/publishing/platform-drafts/${encodeURIComponent(draftId)}`,
          { signal: AbortSignal.timeout(10_000) },
        );
        if (!response.ok || cancelled) return;
        const body = await response.json() as {
          copyGeneration?: DraftCopyGeneration;
          content?: { copyGeneration?: DraftCopyGeneration };
        };
        const latest = body.copyGeneration ?? body.content?.copyGeneration;
        if (latest && latest.status !== "queued" && latest.status !== "running") {
          cancelled = true;
          window.location.reload();
        }
      } catch {
        // 忽略单次轮询失败，下个周期继续查。
      } finally {
        if (!cancelled && attempts < 40) timer = setTimeout(() => void poll(), 1_500);
      }
    };
    timer = setTimeout(() => void poll(), 1_500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [adoptAll, generating, draftId]);

  if (!activeGeneration && !allowGenerateWhenEmpty && !adoptAll) return null;

  async function run(action: "confirm" | "regenerate" | "adopt-all") {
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
      if (action === "regenerate") {
        setOverrideGeneration({ status: "queued" });
        return;
      }
      window.location.reload();
    } catch {
      setError("请求中断，请稍后重试。");
    } finally {
      setPending(undefined);
    }
  }

  if (adoptAll) {
    return (
      <div className="mt-3">
        <button type="button" disabled={disabled || Boolean(pending)}
          title={disabled ? "请先保存当前修改" : undefined}
          onClick={() => void run("adopt-all")}
          className="rounded-md border border-[var(--accent-brand)] px-2.5 py-1.5 text-xs font-medium text-[var(--accent-brand)] disabled:opacity-50">
          {pending ? "正在采纳…" : "一键采纳全部 AI 建议并放行"}
        </button>
        {error ? <p role="alert" className="mt-1 text-xs text-[var(--status-danger-text)]">{error}</p> : null}
      </div>
    );
  }

  if (compact) {
    return (
      <div className="inline-flex flex-wrap items-center gap-1.5">
        {activeGeneration ? (
          <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${chipClass(activeGeneration.status)}`}>
            {activeGeneration.status === "failed"
              ? `文案生成失败（${formatFailureReason(activeGeneration.reason)}）`
              : statusLabel(activeGeneration.status)}
          </span>
        ) : null}
        {activeGeneration?.status === "pending_confirmation" && activeGeneration.reason ? (
          <span className="text-xs text-[var(--status-warning-text)]">{activeGeneration.reason}</span>
        ) : null}
        {hasAiCopy && activeGeneration?.status === "pending_confirmation" ? (
          <button
            type="button"
            disabled={Boolean(pending)}
            onClick={() => void run("confirm")}
            className="inline-flex h-7 items-center rounded-md border border-[var(--accent-brand)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--accent-brand)] transition-colors hover:bg-[var(--accent-brand-soft)] disabled:opacity-50"
          >{pending === "confirm" ? "正在确认…" : "确认 AI 文案"}</button>
        ) : null}
        <button
          type="button"
          disabled={Boolean(pending) || generating}
          onClick={() => void run("regenerate")}
          className="inline-flex h-7 items-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-50"
        >{pending === "regenerate" ? "正在排队…" : activeGeneration ? "重新生成标题和描述" : "生成英文标题和描述"}</button>
        {error ? <span role="alert" className="text-xs text-[var(--status-danger-text)]">{error}</span> : null}
      </div>
    );
  }

  return (
    <div className="mt-2 space-y-2">
      {activeGeneration ? (
        <p className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium ${chipClass(activeGeneration.status)}`}>
          {statusLabel(activeGeneration.status)}
        </p>
      ) : null}
      {activeGeneration?.status === "pending_confirmation" ? (
        <p className="text-xs text-[var(--text-muted)]">
          {activeGeneration.reason ?? "AI 生成，待确认：确认或自己改写后才能发布。"}
        </p>
      ) : null}
      {activeGeneration?.status === "failed" ? (
        <p className="text-xs text-[var(--text-muted)]">
          生成失败（{formatFailureReason(activeGeneration.reason)}），草稿仍可人工填写。
        </p>
      ) : null}
      {activeGeneration?.status === "stale" ? (
        <p className="text-xs text-[var(--text-muted)]">这份候选已经过期，没有覆盖当前内容。</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {hasAiCopy && activeGeneration?.status === "pending_confirmation" ? (
          <button
            type="button"
            disabled={Boolean(pending)}
            onClick={() => void run("confirm")}
            className="inline-flex h-8 items-center rounded-md border border-[var(--accent-brand)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--accent-brand)] transition-colors hover:bg-[var(--accent-brand-soft)] disabled:opacity-50"
          >{pending === "confirm" ? "正在确认…" : "确认 AI 文案"}</button>
        ) : null}
        <button
          type="button"
          disabled={Boolean(pending) || generating}
          onClick={() => void run("regenerate")}
          className="inline-flex h-8 items-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-50"
        >{pending === "regenerate" ? "正在排队…" : activeGeneration ? "重新生成标题和描述" : "生成英文标题和描述"}</button>
      </div>
      {error ? <p role="alert" className="text-xs text-[var(--status-danger-text)]">{error}</p> : null}
    </div>
  );
}

function formatFailureReason(reason: string | undefined): string {
  const labels: Record<string, string> = {
    draft_copy_ai_unavailable: "未配置文案 AI 密钥",
    provider_unauthorized: "AI 密钥鉴权失败",
    timeout: "模型响应超时",
    title_too_long: "生成标题超过 150 字符",
  };
  if (!reason) return "未知原因";
  return labels[reason] ?? reason;
}

function statusLabel(status: DraftCopyGeneration["status"]) {
  const labels: Record<DraftCopyGeneration["status"], string> = {
    queued: "文案生成中",
    running: "文案生成中",
    pending_confirmation: "AI 文案待确认",
    confirmed: "人工已确认",
    manual_confirmed: "人工已确认",
    auto_confirmed: "系统已自动确认",
    failed: "文案生成失败",
    stale: "文案候选已过期",
  };
  return labels[status];
}

function chipClass(status: DraftCopyGeneration["status"]) {
  if (status === "pending_confirmation") {
    return "border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning-text)]";
  }
  if (status === "failed") {
    return "border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-text)]";
  }
  if (status === "confirmed" || status === "manual_confirmed" || status === "auto_confirmed") {
    return "border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success-text)]";
  }
  return "border-[var(--border-default)] bg-[var(--bg-subtle)] text-[var(--text-muted)]";
}
