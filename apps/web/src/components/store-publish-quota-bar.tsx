"use client";

import { formatQuotaUpdatedAt } from "./store-publish-quotas";

export function StorePublishQuotaBar({
  visible,
  lastUpdatedAt,
  refreshing,
  loading,
  disabled,
  onRefresh,
}: {
  visible: boolean;
  lastUpdatedAt: string | null;
  refreshing: boolean;
  loading: boolean;
  disabled?: boolean;
  onRefresh: () => void;
}) {
  if (!visible) return null;
  const formatted = formatQuotaUpdatedAt(lastUpdatedAt);
  return (
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
      <span>
        {refreshing
          ? "正在刷新各店额度…"
          : formatted
            ? `发布额度缓存 · 更新于 ${formatted}`
            : loading
              ? "正在读取店铺发布额度…"
              : "发布额度（本地缓存）"}
      </span>
      <button
        type="button"
        disabled={disabled || refreshing}
        onClick={onRefresh}
        className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-60"
      >
        {refreshing ? "刷新中…" : "刷新额度"}
      </button>
    </div>
  );
}
