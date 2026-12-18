import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const widthClasses = {
  wide: "max-w-[1440px]",
  narrow: "max-w-5xl",
  full: "max-w-none",
} as const;

export interface PageShellProps {
  width?: keyof typeof widthClasses;
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  banner?: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * 统一工作台页面骨架：约束页面宽度、紧凑页头与动作区、统一告警插槽。
 */
export function PageShell({
  width = "wide",
  eyebrow,
  title,
  description,
  actions,
  banner,
  className,
  children,
}: PageShellProps) {
  return (
    <main className={cn("min-h-[calc(100dvh-3rem)] bg-[var(--bg-canvas)] px-4 py-3.5 text-[var(--text-primary)] sm:px-6 sm:py-4 lg:px-7", className)}>
      <div className={cn("mx-auto", widthClasses[width])}>
        <header className="flex flex-col gap-2 border-b border-[var(--border-strong)] pb-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            {eyebrow ? (
              <p className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                {eyebrow}
              </p>
            ) : null}
            <div className="mt-0.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)]">
                {title}
              </h1>
              {description ? (
                <p className="max-w-3xl text-sm leading-6 text-[var(--text-secondary)]">
                  {description}
                </p>
              ) : null}
            </div>
          </div>
          {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
        </header>

        {banner ? <div className="mt-3 space-y-2">{banner}</div> : null}

        <div className="mt-3.5">{children}</div>
      </div>
    </main>
  );
}
