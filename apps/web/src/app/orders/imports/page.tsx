import { OrderProfitImport } from "@/components/order-profit-import";
import { OrderProfitSection, OrderProfitTableShell, OrderProfitUnavailable } from "@/components/order-profit-states";
import { loadOrderProfitReport } from "@/lib/settlement-service-client";

export const dynamic = "force-dynamic";

export default async function SettlementImportsPage() {
  const result = await loadOrderProfitReport();
  if (!result.available || !result.report) return <OrderProfitUnavailable message={result.error} />;

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">导入文件</h2>
        <OrderProfitImport />
        <p className="text-xs leading-5 text-stone-500">
          官方订单导出是平台某一时刻的完整快照，重新导入会用新导出整体替换旧明细；货代台账按收货日期累积，同一份文件重复导入不会重复计费。
        </p>
      </section>

      <OrderProfitSection title="导入记录" hint={`${result.report.imports.length} 次`}>
        <OrderProfitTableShell
          headers={["类型", "文件", "行数", "收货日", "导入时间"]}
          emptyText="还没有导入任何文件。"
          rows={result.report.imports.map((row) => [
            row.kind === "official_orders" ? "官方订单" : "货代台账",
            row.fileName,
            String(row.rowCount),
            row.receivedLabel || "—",
            row.importedAt.slice(0, 16).replace("T", " "),
          ])}
        />
      </OrderProfitSection>
    </div>
  );
}
