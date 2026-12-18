import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const inputControlClass =
  "h-10 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-[15px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-subtle)] focus:border-[var(--border-focus)] focus:ring-2 focus:ring-[var(--ring-focus)] disabled:cursor-not-allowed disabled:bg-[var(--bg-subtle)] disabled:text-[var(--text-muted)]";

export const selectControlClass =
  "h-10 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-[15px] text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)] focus:ring-2 focus:ring-[var(--ring-focus)] disabled:cursor-not-allowed disabled:bg-[var(--bg-subtle)] disabled:text-[var(--text-muted)]";

export const compactInputControlClass =
  "h-9 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-subtle)] focus:border-[var(--border-focus)] focus:ring-2 focus:ring-[var(--ring-focus)] disabled:cursor-not-allowed disabled:bg-[var(--bg-subtle)] disabled:text-[var(--text-muted)]";

export const compactSelectControlClass =
  "h-9 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)] focus:ring-2 focus:ring-[var(--ring-focus)] disabled:cursor-not-allowed disabled:bg-[var(--bg-subtle)] disabled:text-[var(--text-muted)]";

export const textareaControlClass =
  "w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2.5 text-[15px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-subtle)] focus:border-[var(--border-focus)] focus:ring-2 focus:ring-[var(--ring-focus)]";

export const checkboxControlClass =
  "size-4 shrink-0 rounded border border-[var(--border-strong)] accent-[var(--accent-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)] disabled:cursor-not-allowed disabled:opacity-50";

export function FormField({
  label,
  htmlFor,
  hint,
  error,
  className,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: string;
  error?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("grid gap-1.5", className)}>
      <label htmlFor={htmlFor} className="text-sm font-medium text-[var(--text-secondary)]">
        {label}
      </label>
      {children}
      {error ? (
        <p role="alert" className="text-sm text-[var(--status-danger-text)]">{error}</p>
      ) : hint ? (
        <p className="text-[13px] leading-5 text-[var(--text-muted)]">{hint}</p>
      ) : null}
    </div>
  );
}
