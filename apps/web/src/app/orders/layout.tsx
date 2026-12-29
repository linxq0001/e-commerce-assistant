import { OrderProfitNav } from "@/components/order-profit-nav";

export default function OrdersLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <main className="min-h-[calc(100dvh-3.25rem)] bg-[var(--bg-canvas)] px-4 py-4 text-[var(--text-primary)] sm:px-6 sm:py-5 lg:px-7">
      <div className="mx-auto flex max-w-[1440px] flex-col gap-4">
        <header className="flex flex-col gap-3">
          <div>
            <p className="text-xs font-medium tracking-wide text-[var(--text-muted)]">
              发布与履约
            </p>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-[22px]">
                订单收益
              </h1>
              <p className="max-w-3xl text-sm leading-5 text-[var(--text-secondary)]">
                自动同步 SHEIN 官方订单与售后退货，结合货代按日收货台账和选品采购价，查看履约与订单收益。
              </p>
            </div>
          </div>
          <OrderProfitNav />
        </header>
        {children}
      </div>
    </main>
  );
}
