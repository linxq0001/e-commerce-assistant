import { cva, type VariantProps } from "class-variance-authority";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const alertBannerVariants = cva(
  "flex flex-wrap items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm",
  {
    variants: {
      tone: {
        info: "border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--status-info-text)]",
        success: "border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success-text)]",
        warning: "border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning-text)]",
        danger: "border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-text)]",
      },
    },
    defaultVariants: {
      tone: "info",
    },
  },
);

export interface AlertBannerProps extends VariantProps<typeof alertBannerVariants> {
  title?: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function AlertBanner({
  tone = "info",
  title,
  action,
  className,
  children,
}: AlertBannerProps) {
  const isAlert = tone === "warning" || tone === "danger";
  return (
    <div
      role={isAlert ? "alert" : "status"}
      className={cn(alertBannerVariants({ tone }), className)}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <span className="mt-0.5 shrink-0" aria-hidden="true">
          <BannerIcon tone={tone ?? "info"} />
        </span>
        <div className="min-w-0 flex-1">
          {title ? <p className="font-semibold">{title}</p> : null}
          <div className={cn("leading-5", title ? "mt-0.5 text-xs" : undefined)}>{children}</div>
        </div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

function BannerIcon({ tone }: { tone: "info" | "success" | "warning" | "danger" }) {
  const props = {
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className: "size-4",
  };
  if (tone === "success") return <svg {...props}><circle cx="8" cy="8" r="6" /><path d="M5.5 8.2L7.2 10l3.3-3.8" /></svg>;
  if (tone === "warning") return <svg {...props}><path d="M8 2.2l6 11H2l6-11z" /><path d="M8 6.5v3M8 11.3h.01" /></svg>;
  if (tone === "danger") return <svg {...props}><circle cx="8" cy="8" r="6" /><path d="M6 6l4 4M10 6l-4 4" /></svg>;
  return <svg {...props}><circle cx="8" cy="8" r="6" /><path d="M8 7v4M8 5h.01" /></svg>;
}
