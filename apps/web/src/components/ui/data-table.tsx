import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function DataTableContainer({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "selection-table-scroll overflow-x-auto rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)]",
        className,
      )}
    >
      {children}
    </div>
  );
}

export const dataTableHeadClass =
  "border-b-2 border-[var(--border-strong)] bg-[var(--bg-table-head)] text-left text-sm font-semibold text-[var(--text-primary)]";

export const dataTableRowClass =
  "border-b border-[var(--border-default)] even:bg-[var(--bg-row-even)] last:border-b-0 transition-colors hover:bg-[var(--bg-row-hover)]";

export const dataTableCellClass = "px-3.5 py-3 text-sm text-[var(--text-primary)]";
