import { PageShell } from "@/components/ui/page-shell";
import { cn } from "@/lib/utils";

export function Skeleton({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "skeleton-shimmer block rounded-[var(--radius-md)] bg-[var(--bg-muted)]",
        className,
      )}
    />
  );
}

export function DashboardCockpitSkeleton() {
  return (
    <div className="space-y-3.5" role="status" aria-live="polite" aria-label="正在加载运营数据">
      <span className="sr-only">正在加载运营数据…</span>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div
            key={index}
            className="rounded-[var(--radius-xl)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3.5 shadow-[var(--shadow-card)]"
          >
            <div className="flex items-center justify-between gap-2">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-4 w-4 rounded-full" />
            </div>
            <Skeleton className="mt-2.5 h-8 w-20" />
            <Skeleton className="mt-2 h-3.5 w-40" />
          </div>
        ))}
      </div>

      <div className="grid gap-3.5 lg:grid-cols-3">
        <div className="rounded-[var(--radius-xl)] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)] lg:col-span-2">
          <div className="flex items-center justify-between border-b border-[var(--border-default)] px-4 py-3">
            <div className="space-y-1.5">
              <Skeleton className="h-5 w-32" />
              <Skeleton className="h-3.5 w-56" />
            </div>
            <Skeleton className="h-6 w-20 rounded-full" />
          </div>
          <div className="space-y-3 px-4 py-3.5">
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="flex items-center justify-between gap-4 border-b border-[var(--border-cell)] pb-3 last:border-b-0 last:pb-0">
                <div className="space-y-1.5">
                  <Skeleton className="h-4 w-52" />
                  <Skeleton className="h-3.5 w-72 max-w-full" />
                </div>
                <Skeleton className="h-8 w-24 shrink-0" />
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-[var(--radius-xl)] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)]">
          <div className="border-b border-[var(--border-default)] px-4 py-3">
            <Skeleton className="h-5 w-28" />
            <Skeleton className="mt-1.5 h-3.5 w-40" />
          </div>
          <div className="space-y-3 px-4 py-3.5">
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="space-y-1.5 border-b border-[var(--border-cell)] pb-3 last:border-b-0 last:pb-0">
                <Skeleton className="h-4 w-36" />
                <Skeleton className="h-3.5 w-24" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function ServiceOverviewSkeleton() {
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" role="status" aria-live="polite" aria-label="正在检查服务状态">
      <span className="sr-only">正在检查服务状态…</span>
      {Array.from({ length: 6 }, (_, index) => (
        <div
          key={index}
          className="rounded-[var(--radius-xl)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)]"
        >
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-5 w-28" />
            <Skeleton className="h-6 w-20 rounded-full" />
          </div>
          <Skeleton className="mt-2.5 h-4 w-full" />
          <div className="mt-4 flex flex-wrap gap-2">
            <Skeleton className="h-7 w-20" />
            <Skeleton className="h-7 w-20" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function SettingsCardSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="正在检测店铺浏览器提供方"
      className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)]"
    >
      <span className="sr-only">正在检测店铺浏览器提供方…</span>
      <div className="flex items-start justify-between gap-4 border-b border-[var(--border-default)] px-5 py-4">
        <div className="space-y-1.5">
          <Skeleton className="h-5 w-36" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <Skeleton className="h-6 w-24 rounded-full" />
      </div>
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <Skeleton className="h-9 w-64" />
          <Skeleton className="h-9 w-28" />
        </div>
        <Skeleton className="h-14 w-full" />
      </div>
    </div>
  );
}

export function OrdersContentSkeleton({ label = "正在加载订单收益数据…" }: { label?: string }) {
  return (
    <div className="flex flex-col gap-6" role="status" aria-live="polite" aria-label={label}>
      <span className="sr-only">{label}</span>
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div
            key={index}
            className="rounded-[var(--radius-xl)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3.5 shadow-[var(--shadow-card)]"
          >
            <Skeleton className="h-4 w-24" />
            <Skeleton className="mt-2.5 h-7 w-28" />
            <Skeleton className="mt-2 h-3.5 w-44" />
          </div>
        ))}
      </section>
      <div className="grid gap-6 xl:grid-cols-2">
        {Array.from({ length: 2 }, (_, index) => (
          <div
            key={index}
            className="overflow-hidden rounded-[var(--radius-xl)] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)]"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-default)] px-4 py-3">
              <Skeleton className="h-5 w-28" />
              <Skeleton className="h-4 w-16" />
            </div>
            <div className="space-y-3 p-4">
              {Array.from({ length: 5 }, (_, rowIndex) => (
                <div key={rowIndex} className="grid grid-cols-4 gap-3">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-full" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function PageLoadingSkeleton({
  variant = "table",
  label = "正在加载工作区…",
  width = "wide",
}: {
  variant?: "dashboard" | "table" | "cards" | "settings";
  label?: string;
  width?: "wide" | "narrow" | "full";
}) {
  const resolvedWidth = variant === "settings" ? "narrow" : width;
  return (
    <PageShell width={resolvedWidth} title="加载中" description={label}>
      {variant === "dashboard" ? (
        <div className="space-y-3.5">
          <DashboardCockpitSkeleton />
          <ServiceOverviewSkeleton />
        </div>
      ) : variant === "settings" ? (
        <div className="space-y-4">
          <SettingsCardSkeleton />
          <SettingsCardSkeleton />
        </div>
      ) : variant === "cards" ? (
        <div className="space-y-4" role="status" aria-live="polite" aria-label={label}>
          <span className="sr-only">{label}</span>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }, (_, index) => (
              <div
                key={index}
                className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)]"
              >
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-5 w-32" />
                  <Skeleton className="h-6 w-20 rounded-full" />
                </div>
                <Skeleton className="mt-3 h-4 w-full" />
                <Skeleton className="mt-2 h-4 w-2/3" />
                <div className="mt-4 flex gap-2">
                  <Skeleton className="h-8 w-24" />
                  <Skeleton className="h-8 w-20" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-3.5" role="status" aria-live="polite" aria-label={label}>
          <span className="sr-only">{label}</span>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-center gap-2">
              <Skeleton className="h-8 w-44" />
              <Skeleton className="h-8 w-28" />
              <Skeleton className="h-8 w-28" />
            </div>
            <Skeleton className="h-8 w-24" />
          </div>
          <div className="overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)]">
            <div className="border-b border-[var(--border-default)] bg-[var(--bg-table-head)] px-4 py-3">
              <div className="grid grid-cols-5 gap-4">
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-4 w-16" />
              </div>
            </div>
            <div className="divide-y divide-[var(--border-default)] px-4">
              {Array.from({ length: 6 }, (_, index) => (
                <div key={index} className="grid grid-cols-5 items-center gap-4 py-3.5">
                  <div className="flex items-center gap-3">
                    <Skeleton className="size-11 shrink-0 rounded-lg" />
                    <Skeleton className="h-4 w-24" />
                  </div>
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-20" />
                  <Skeleton className="h-6 w-20 rounded-full" />
                  <Skeleton className="h-8 w-20" />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </PageShell>
  );
}

export function DetailPageSkeleton({ label = "正在加载商品详情…" }: { label?: string }) {
  return (
    <main
      role="status"
      aria-live="polite"
      aria-label={label}
      className="min-h-[calc(100dvh-3rem)] bg-[var(--bg-canvas)] px-4 py-4 text-[var(--text-primary)] sm:px-6 lg:px-7"
    >
      <span className="sr-only">{label}</span>
      <div className="mx-auto max-w-[1200px] space-y-4">
        <div className="flex items-center justify-between gap-2">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-4 w-24" />
        </div>
        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)] sm:px-5">
          <div className="flex items-start gap-4">
            <Skeleton className="size-16 shrink-0 rounded-lg" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-center gap-2">
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-5 w-16 rounded-md" />
              </div>
              <Skeleton className="h-6 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          </div>
        </div>
        <div className="grid gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)]">
            <Skeleton className="h-5 w-24" />
            <div className="mt-4 space-y-2.5">
              {Array.from({ length: 6 }, (_, index) => (
                <Skeleton key={index} className="h-8 w-full" />
              ))}
            </div>
          </div>
          <div className="space-y-4">
            {Array.from({ length: 3 }, (_, index) => (
              <div
                key={index}
                className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-card)]"
              >
                <Skeleton className="h-5 w-32" />
                <div className="mt-4 space-y-3">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-20 w-full" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}
