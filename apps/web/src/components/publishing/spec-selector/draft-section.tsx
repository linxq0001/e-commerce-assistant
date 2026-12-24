"use client";

import type { ReactNode } from "react";

export function PackageDefaultTag() {
  return <span className="ml-1.5 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--text-muted)]">系统默认</span>;
}

// 人工改过的重量要写回草稿里对应的 SHEIN 包装重量字段，否则发布时仍会填默认值。

export function DraftSection({ id, index, title, description, action, children }: {
  id: string;
  index: string;
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className="scroll-mt-20 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-card)] sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-cell)] pb-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="rounded bg-[var(--accent-brand-soft)] px-2 py-0.5 font-mono text-xs font-semibold text-[var(--accent-brand)]">
              {index}
            </span>
            <h3 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">{title}</h3>
          </div>
          {description ? <p className="mt-1 text-xs text-[var(--text-muted)]">{description}</p> : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}
