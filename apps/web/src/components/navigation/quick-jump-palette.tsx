"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { navigationGroups } from "@/components/app-navigation-model";
import { NavIcon, SearchIcon } from "@/components/navigation/nav-icons";

export function QuickJumpPalette({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const normalized = query.trim().toLowerCase();
  const allItems = navigationGroups.flatMap((group) =>
    group.items.map((item) => ({ ...item, groupLabel: group.label })),
  );
  const matchedItems = normalized
    ? allItems.filter(
        (item) =>
          item.label.toLowerCase().includes(normalized) ||
          item.groupLabel.toLowerCase().includes(normalized) ||
          item.href.toLowerCase().includes(normalized),
      )
    : allItems;

  const trimmed = query.trim();

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="快速跳转工作区或按货号搜索"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-16 backdrop-blur-[1px]"
    >
      <button type="button" aria-label="关闭快速跳转" className="absolute inset-0 cursor-default" onClick={onClose} />
      <div className="relative w-full max-w-lg overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-panel)]">
        <div className="flex items-center gap-2.5 border-b border-[var(--border-default)] px-3.5 py-2.5">
          <SearchIcon className="size-4 shrink-0 text-[var(--text-muted)]" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="输入工作区名称（如 选品、订单、物流）或商品货号…"
            className="h-7 w-full bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-subtle)] focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            ESC
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2">
          {trimmed ? (
            <div className="mb-2 border-b border-[var(--border-default)] pb-2">
              <p className="px-2.5 pb-1 text-[11px] font-medium text-[var(--text-subtle)]">按货号直达</p>
              <Link
                href={`/selections?query=${encodeURIComponent(trimmed)}`}
                prefetch={false}
                onClick={onClose}
                className="flex items-center justify-between rounded-lg px-2.5 py-2 text-xs text-[var(--text-primary)] hover:bg-[var(--accent-brand-soft)] hover:text-[var(--accent-primary)]"
              >
                <span>在「已入选商品」中搜索货号 “{trimmed}”</span>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">/selections</span>
              </Link>
              <Link
                href={`/publishing/history?productCode=${encodeURIComponent(trimmed)}`}
                prefetch={false}
                onClick={onClose}
                className="flex items-center justify-between rounded-lg px-2.5 py-2 text-xs text-[var(--text-primary)] hover:bg-[var(--accent-brand-soft)] hover:text-[var(--accent-primary)]"
              >
                <span>在「发布管理」中搜索货号 “{trimmed}”</span>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">/publishing/history</span>
              </Link>
            </div>
          ) : null}

          <p className="px-2.5 pb-1 text-[11px] font-medium text-[var(--text-subtle)]">
            {trimmed ? `匹配工作区（${matchedItems.length}）` : "全部工作区"}
          </p>
          {matchedItems.length > 0 ? (
            <div className="space-y-0.5">
              {matchedItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  {...(item.href === "/" ? {} : { prefetch: false })}
                  onClick={onClose}
                  className="flex items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
                >
                  <span className="flex items-center gap-2.5">
                    <NavIcon name={item.icon} className="size-4 text-[var(--accent-primary)]" />
                    <span>{item.label}</span>
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">{item.groupLabel}</span>
                </Link>
              ))}
            </div>
          ) : (
            <p className="px-2.5 py-4 text-center text-xs text-[var(--text-muted)]">
              没有匹配的工作区，可直接点击上方按货号直达。
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
