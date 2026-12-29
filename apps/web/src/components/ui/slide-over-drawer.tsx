"use client";

import type { ReactNode, RefObject } from "react";
import { cn } from "@/lib/utils";

export function SlideOverDrawer({
  dialogRef,
  ariaLabel,
  title,
  subtitle,
  onClose,
  footer,
  className,
  children,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  ariaLabel: string;
  title: string;
  subtitle?: string;
  onClose: () => void;
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <dialog
      ref={dialogRef}
      aria-label={ariaLabel}
      className={cn("selection-editor-drawer", className)}
    >
      <header className="flex items-start justify-between gap-3 border-b border-[var(--border-default)] px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-[var(--text-primary)]">{title}</h2>
          {subtitle ? <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">{subtitle}</p> : null}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭面板"
          className="inline-flex h-8 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] shadow-xs hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] active:bg-[var(--bg-muted)]"
        >
          关闭
        </button>
      </header>
      <div className="selection-editor-content">{children}</div>
      {footer ? (
        <footer className="border-t border-[var(--border-default)] px-5 py-3.5">{footer}</footer>
      ) : null}
    </dialog>
  );
}
