import { OrderProfitNav } from "@/components/order-profit-nav";

export default function OrdersLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <main className="garden-page min-h-[100dvh] bg-[#f9f0ed] px-4 py-5 text-[#351b35] sm:px-7 sm:py-7 lg:px-10">
      <div className="mx-auto flex max-w-[1500px] flex-col gap-5">
        <header className="flex flex-col gap-4 border-b border-stone-300 pb-5">
          <div>
            <h1 className="font-[Iowan_Old_Style,Songti_SC,serif] text-3xl tracking-[-0.04em] sm:text-4xl">订单收益</h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-stone-600">
              导入 SHEIN 官方订单导出与货代按日收货台账，按货号关联已入选商品的采购价，得到每个已收货订单的收益。
            </p>
          </div>
          <OrderProfitNav />
        </header>
        {children}
      </div>
    </main>
  );
}
