import { OfficialOrderTable } from "@/components/official-order-table";
import { OrderProfitUnavailable } from "@/components/order-profit-states";
import { loadSelectionProductImages } from "@/lib/collection-service-client";
import { loadOrderProfitReport } from "@/lib/settlement-service-client";

export const dynamic = "force-dynamic";

type ReceiptsSearchParams = {
  page?: string;
  pageSize?: string;
  q?: string;
  sort?: string;
};

function parsePositiveInt(raw: string | undefined, fallback: number, max: number): number {
  const value = Math.floor(Number(raw));
  return Number.isFinite(value) && value >= 1 ? Math.min(value, max) : fallback;
}

export default async function ForwarderReceiptsPage({
  searchParams,
}: {
  searchParams?: Promise<ReceiptsSearchParams>;
} = {}) {
  const params = await (searchParams ?? Promise.resolve<ReceiptsSearchParams>({}));
  const page = parsePositiveInt(params.page, 1, 100000);
  const pageSize = parsePositiveInt(params.pageSize, 20, 100);
  const q = params.q?.trim() || undefined;
  const sort = params.sort === "newest" ? "newest" : undefined;
  const result = await loadOrderProfitReport({
    allowMissingPricing: true,
    view: "receipts",
    page,
    pageSize,
    ...(q ? { q } : {}),
    ...(sort ? { sort } : {}),
  });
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
          {result.report.summary.packageCount} 个包裹 · {result.report.summary.receivedLineCount} 件 · 货代支出 {result.report.summary.forwarderCostCny.toFixed(2)} 元
        </span>
      </h2>
      {pricingUnavailable ? <OrderProfitUnavailable message="选品服务暂时不可用，采购成本和收益暂未计算。货代收货记录仍可查看。" /> : null}
      <OfficialOrderTable
        variant="forwarder"
        rows={received}
        images={images}
        pricingUnavailable={pricingUnavailable}
        {...(result.report.pagination ? {
          serverPagination: {
            ...result.report.pagination,
            query: q ?? "",
            receipt: "received",
            sort: sort ?? "oldest",
          },
        } : {})}
      />
    </section>
  );
}
