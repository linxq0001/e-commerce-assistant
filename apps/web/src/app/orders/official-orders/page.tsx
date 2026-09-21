import { OfficialOrderTable } from "@/components/official-order-table";
import { OrderProfitUnavailable } from "@/components/order-profit-states";
import { loadSelectionProductImages } from "@/lib/collection-service-client";
import { loadOrderProfitReport } from "@/lib/settlement-service-client";

export const dynamic = "force-dynamic";

export default async function OfficialOrdersPage() {
  const result = await loadOrderProfitReport();
  if (!result.available || !result.report) return <OrderProfitUnavailable message={result.error} />;
  const { orders, summary } = result.report;
  const loaded = await loadSelectionProductImages(orders.map((row) => row.sourceProductId));
  const images = loaded.map((image) => ({
    sourceProductId: image.sourceProductId,
    resourceRef: image.resourceRef,
    alt: image.alt,
  }));

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">
        官方订单
        <span className="ml-2 font-normal text-stone-500">
          {summary.officialOrderCount} 单 · 货代已签收 {summary.receivedOrderCount} 单 · 未签收 {summary.unreceivedOrderCount} 单
        </span>
      </h2>
      <OfficialOrderTable rows={orders} images={images} />
    </section>
  );
}
