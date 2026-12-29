import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex min-h-20 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] shadow-xs transition-[color,box-shadow,border-color] placeholder:text-[var(--text-subtle)] focus-visible:border-[var(--border-focus)] focus-visible:ring-[3px] focus-visible:ring-[var(--ring-focus)] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-[var(--status-danger-border)]",
        className,
      )}
      {...props}
    />
  );
}
