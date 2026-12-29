import { usd } from "@/components/order-profit-format";
import { OrderProfitSection, OrderProfitTableShell, OrderProfitUnavailable } from "@/components/order-profit-states";
import { loadOrderProfitReport } from "@/lib/settlement-service-client";

export const dynamic = "force-dynamic";

export default async function InvalidOrdersPage() {
  const result = await loadOrderProfitReport({ allowMissingPricing: true, view: "invalid" });
  if (!result.available || !result.report) return <OrderProfitUnavailable message={result.error} />;
  const { invalid, summary } = result.report;

  return (
    <div className="flex flex-col gap-6">
      <OrderProfitSection title="无效订单（不进入收益统计）" hint={`${summary.invalidOrderCount} 单 · ${invalid.length} 行`}>
        <OrderProfitTableShell
          headers={["店铺", "订单号", "状态", "下单时间", "货号", "规格", "预计收入", "库存标识"]}
          rightAlignFrom={6}
          emptyText="没有无效订单。"
          rows={invalid.map((row) => [
            row.storeName,
            row.orderNumber,
            row.orderStatus,
            row.orderCreatedAt,
            row.productCode,
            row.spec,
            usd(row.expectedIncomeUsd),
            row.stockMark,
          ])}
        />
      </OrderProfitSection>
    </div>
  );
}
