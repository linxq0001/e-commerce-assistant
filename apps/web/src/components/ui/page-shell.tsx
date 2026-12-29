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
  subnav?: ReactNode;
  banner?: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * 统一工作台页面骨架：约束页面宽度、清爽页头、可选同域二级 Tab 与统一告警插槽。
 */
export function PageShell({
  width = "wide",
  eyebrow,
  title,
  description,
  actions,
  subnav,
  banner,
  className,
  children,
}: PageShellProps) {
  return (
    <main
      className={cn(
        "min-h-[calc(100dvh-3.25rem)] bg-[var(--bg-canvas)] px-4 py-4 text-[var(--text-primary)] sm:px-6 sm:py-5 lg:px-7",
        className,
      )}
    >
      <div className={cn("mx-auto", widthClasses[width])}>
        <header className={cn("flex flex-col gap-3", subnav ? "" : "border-b border-[var(--border-default)] pb-4")}>
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              {eyebrow ? (
                <p className="text-xs font-medium tracking-wide text-[var(--text-muted)]">
                  {eyebrow}
                </p>
              ) : null}
              <div className="mt-0.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-[22px]">
                  {title}
                </h1>
                {description ? (
                  <p className="max-w-3xl text-sm leading-5 text-[var(--text-secondary)]">
                    {description}
                  </p>
                ) : null}
              </div>
            </div>
            {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
          </div>
          {subnav ? <div>{subnav}</div> : null}
        </header>

        {banner ? <div className="mt-4 space-y-2">{banner}</div> : null}

        <div className="mt-4">{children}</div>
      </div>
    </main>
  );
}
