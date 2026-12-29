import Link from "next/link";
import { money, profitNode } from "@/components/order-profit-format";
import { OrderProfitSection, OrderProfitTableShell, OrderProfitUnavailable } from "@/components/order-profit-states";
import { loadOrderProfitReport } from "@/lib/settlement-service-client";

export const dynamic = "force-dynamic";

export default async function OrderProfitOverviewPage() {
  const result = await loadOrderProfitReport({ view: "overview" });
  if (!result.available || !result.report) return <OrderProfitUnavailable message={result.error} />;
  const { summary, parameters, byReceivedDay, byProductCode } = result.report;

  if (summary.receivedLineCount === 0 && summary.unreceivedOrderCount === 0 && summary.invalidOrderCount === 0) {
    return (
      <p className="rounded-[var(--radius-xl)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-8 text-sm text-[var(--text-muted)] shadow-[var(--shadow-card)]">
        还没有导入文件或同步订单。可前往
        <Link href="/orders/official-orders" className="mx-1 underline">官方订单</Link>
        触发店铺同步，或到
        <Link href="/orders/imports" className="mx-1 underline">导入文件</Link>
        上传官方订单导出和货代收货台账。
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="货代已收货" value={`${summary.receivedOrderCount} 单`} hint={`${summary.packageCount} 个包裹 · ${summary.receivedLineCount} 件`} />
        <Metric label="货代支出" value={money(summary.forwarderCostCny)} hint="国际物流费 + 操作费 + 打包费" />
        <Metric label="商品成本" value={money(summary.productCostCny)} hint="选品记录里的采购价 + 国内运费" />
        <Metric label="收益" value={money(summary.profitCny)} hint={`结算收入 ${money(summary.incomeCny)} − 货代支出 ${money(summary.forwarderCostCny)} − 商品成本 ${money(summary.productCostCny)} − 尾程运费 ${money(summary.lastMileFreightCny)}`} accent />
      </section>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-stone-600">
        <span>结算汇率 <span className="tabular-nums">{parameters.exchangeRateCnyPerUsd}</span> 人民币 / 美元</span>
        <span>尾程运费 <span className="tabular-nums">{money(parameters.lastMileFreightCny)}</span> / 包裹</span>
        <span>未收货 <span className="tabular-nums">{summary.unreceivedOrderCount}</span> 单</span>
        <span>无效订单 <span className="tabular-nums">{summary.invalidOrderCount}</span> 单</span>
        <span>{summary.missingPriceLineCount > 0
          ? `${summary.missingPriceLineCount} 行没有选品记录，收益留空`
          : "已收货订单全部匹配到选品记录"}</span>
        <Link href="/orders/official-orders" className="underline">查看官方订单</Link>
        <Link href="/orders/returns" className="underline">查看售后退货</Link>
        <Link href="/orders/receipts" className="underline">查看货代收货</Link>
        <Link href="/orders/invalid" className="underline">查看无效订单</Link>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <OrderProfitSection title="按收货日" hint={`${byReceivedDay.length} 天`}>
          <OrderProfitTableShell
            headers={["收货日", "货代", "包裹", "件数", "货代支出", "收益"]}
            rightAlignFrom={2}
            emptyText="还没有货代已收货的订单。"
            rows={byReceivedDay.map((row) => [
              row.receivedLabel,
              row.forwarderNames.join("、") || "—",
              String(row.packageCount),
              String(row.lineCount),
              money(row.forwarderCostCny),
              profitNode(row.profitCny),
            ])}
          />
        </OrderProfitSection>

        <OrderProfitSection title="按货号" hint={`${byProductCode.length} 个货号`}>
          <OrderProfitTableShell
            headers={["货号", "件数", "结算收入", "货代支出", "商品成本", "收益"]}
            rightAlignFrom={1}
            emptyText="还没有货代已收货的订单。"
            rows={byProductCode.map((row) => [
              row.productCode,
              String(row.lineCount),
              money(row.incomeCny),
              money(row.forwarderCostCny),
              money(row.productCostCny),
              profitNode(row.profitCny),
            ])}
          />
        </OrderProfitSection>
      </div>
    </div>
  );
}

function Metric({ label, value, hint, accent = false }: { label: string; value: string; hint: string; accent?: boolean }) {
  return (
    <div className={`rounded-[var(--radius-xl)] border px-4 py-3.5 shadow-[var(--shadow-card)] ${accent ? "border-[var(--status-success-border)] bg-[var(--status-success-bg)]" : "border-[var(--border-default)] bg-[var(--bg-surface)]"}`}>
      <p className="text-xs font-medium text-[var(--text-muted)]">{label}</p>
      <p className="mt-1.5 font-mono text-2xl font-semibold text-[var(--text-primary)] tabular-nums">{value}</p>
      <p className="mt-1 text-xs leading-5 text-[var(--text-muted)]">{hint}</p>
    </div>
  );
}
