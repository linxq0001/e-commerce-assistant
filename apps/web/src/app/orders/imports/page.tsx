import { OrderProfitImport } from "@/components/order-profit-import";
import { OrderProfitSection, OrderProfitTableShell, OrderProfitUnavailable } from "@/components/order-profit-states";
import { loadOrderProfitReport } from "@/lib/settlement-service-client";
import { loadManagedStores } from "@/lib/store-service-client";

export const dynamic = "force-dynamic";

const beijingTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  dateStyle: "short",
  timeStyle: "short",
});

function formatImportedAt(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? beijingTime.format(new Date(parsed)) : value;
}

export default async function SettlementImportsPage() {
  const [result, storeDirectory] = await Promise.all([
    loadOrderProfitReport({ allowMissingPricing: true }),
    loadManagedStores(),
  ]);
  if (!result.available || !result.report) return <OrderProfitUnavailable message={result.error} />;
  const stores = storeDirectory.stores
    .filter((store) => store.platform === "shein-us-marketplace")
    .map((store) => ({ storeId: store.storeId, name: store.name }));

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">导入文件</h2>
        <OrderProfitImport stores={stores} />
        <p className="text-xs leading-5 text-stone-500">
          官方订单文件作为自动同步的补录来源，按店铺和订单行合并，不会删除历史记录；货代台账按收货日期累积，系统自动识别弘联、寰宇、零界限或明仕速，同一份文件重复导入不会重复计费。
        </p>
      </section>

      <OrderProfitSection title="导入记录" hint={`${result.report.imports.length} 次`}>
        <OrderProfitTableShell
          headers={["类型", "店铺 / 货代", "文件", "行数", "收货日", "导入时间"]}
          emptyText="还没有导入任何文件。"
          rows={result.report.imports.map((row) => [
            row.kind === "official_orders" ? "官方订单" : "货代台账",
            row.kind === "official_orders" ? row.storeName || "—" : row.forwarderName || "—",
            row.fileName,
            String(row.rowCount),
            row.receivedLabel || "—",
            formatImportedAt(row.importedAt),
          ])}
        />
      </OrderProfitSection>
    </div>
  );
}
