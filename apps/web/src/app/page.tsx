import Link from "next/link";
import { Suspense } from "react";
import { DashboardCockpit } from "@/components/dashboard-cockpit";
import { ServiceOverview } from "@/components/service-overview";
import { PageShell } from "@/components/ui/page-shell";
import { DashboardCockpitSkeleton, ServiceOverviewSkeleton } from "@/components/ui/skeleton";
import { loadConfiguredServiceStatuses } from "@/lib/configured-service-statuses";
import { loadDashboardSummary } from "@/lib/dashboard-summary";

export const dynamic = "force-dynamic";

async function DashboardSection() {
  return <DashboardCockpit summary={await loadDashboardSummary()} />;
}

async function ServicesSection() {
  return <ServiceOverview {...await loadConfiguredServiceStatuses()} />;
}

export default function HomePage() {
  return (
    <PageShell
      eyebrow="运营总览"
      title="运营驾驶舱"
      description="集中查看商品选品、平台资料、官方订单及七个底层工作区运行态势。"
      actions={
        <>
          <Link
            href="/selection"
            prefetch={false}
            className="inline-flex min-h-8 items-center justify-center rounded-md bg-[var(--accent-brand)] px-3 text-xs font-medium text-white shadow-xs transition-colors hover:bg-[var(--accent-brand-hover)]"
          >
            新建选品评估
          </Link>
          <Link
            href="/selections"
            prefetch={false}
            className="inline-flex min-h-8 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] shadow-xs transition-colors hover:bg-[var(--bg-subtle)]"
          >
            已入选商品
          </Link>
        </>
      }
    >
      <div className="space-y-3.5">
        <Suspense fallback={<DashboardCockpitSkeleton />}>
          <DashboardSection />
        </Suspense>
        <Suspense fallback={<ServiceOverviewSkeleton />}>
          <ServicesSection />
        </Suspense>
      </div>
    </PageShell>
  );
}
