import { DomainSubnav } from "@/components/navigation/domain-subnav";
import { operationReportsTabs } from "@/components/app-navigation-model";

export default function ReportsLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <main className="min-h-[calc(100dvh-3.25rem)] bg-[var(--bg-canvas)] px-4 py-4 text-[var(--text-primary)] sm:px-6 sm:py-5 lg:px-7">
      <div className="mx-auto flex max-w-[1600px] flex-col gap-4">
        <header className="flex flex-col gap-3">
          <div>
            <p className="text-xs font-medium tracking-wide text-[var(--text-muted)]">
              运营报表
            </p>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-[22px]">
                运营报表
              </h1>
              <p className="max-w-3xl text-sm leading-5 text-[var(--text-secondary)]">
                订单汇总每日北京时间 07:00 自动更新，商品每日监控于 07:10 自动同步全量在架商品并支持紫鸟 7 店流量一键采集。
              </p>
            </div>
          </div>
          <DomainSubnav ariaLabel="运营报表分页" items={operationReportsTabs} />
        </header>
        {children}
      </div>
    </main>
  );
}
