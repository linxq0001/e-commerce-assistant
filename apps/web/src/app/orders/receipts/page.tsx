import { OfficialOrderTable } from "@/components/official-order-table";
import { OrderProfitUnavailable } from "@/components/order-profit-states";
import { loadSelectionProductImages } from "@/lib/collection-service-client";
import { loadOrderProfitReport } from "@/lib/settlement-service-client";

export const dynamic = "force-dynamic";

export default async function ForwarderReceiptsPage() {
  const result = await loadOrderProfitReport({ allowMissingPricing: true });
  if (!result.available || !result.report) return <OrderProfitUnavailable message={result.error} />;
  const pricingUnavailable = Boolean(result.report.pricingUnavailable);
  const received = result.report.orders.filter((row) => row.received);
  const loaded = pricingUnavailable ? [] : await loadSelectionProductImages(received.map((row) => row.sourceProductId));
  const images = loaded.map((image) => ({
    sourceProductId: image.sourceProductId,
    resourceRef: image.resourceRef,
    alt: image.alt,
  }));

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">
        货代收货
        <span className="ml-2 font-normal text-stone-500">
          {result.report.summary.packageCount} 个包裹 · {received.length} 件 · 货代支出 {result.report.summary.forwarderCostCny.toFixed(2)} 元
        </span>
      </h2>
      {pricingUnavailable ? <OrderProfitUnavailable message="选品服务暂时不可用，采购成本和收益暂未计算。货代收货记录仍可查看。" /> : null}
      <OfficialOrderTable variant="forwarder" rows={received} images={images} pricingUnavailable={pricingUnavailable} />
    </section>
  );
}
