import { OfficialOrderTable } from "@/components/official-order-table";
import { OrderProfitUnavailable } from "@/components/order-profit-states";
import { loadSelectionProductImages } from "@/lib/collection-service-client";
import type { OrderProfitReport } from "@/lib/order-profit-types";
import { loadOrderProfitReport, loadOrderSyncData } from "@/lib/settlement-service-client";
import { OrderSyncPanel } from "@/components/order-sync-panel";

export const dynamic = "force-dynamic";

type OfficialOrdersSearchParams = {
  notice?: string;
  error?: string;
  page?: string;
  pageSize?: string;
  q?: string;
  receipt?: string;
  sort?: string;
};

function parsePositiveInt(raw: string | undefined, fallback: number, max: number): number {
  const value = Math.floor(Number(raw));
  return Number.isFinite(value) && value >= 1 ? Math.min(value, max) : fallback;
}

export default async function OfficialOrdersPage({
  searchParams,
}: {
  searchParams?: Promise<OfficialOrdersSearchParams>;
}) {
  const params = await (searchParams ?? Promise.resolve<OfficialOrdersSearchParams>({}));
  const page = parsePositiveInt(params.page, 1, 100000);
  const pageSize = parsePositiveInt(params.pageSize, 20, 100);
  const q = params.q?.trim() || undefined;
  const receipt = params.receipt === "received" || params.receipt === "pending" ? params.receipt : undefined;
  const sort = params.sort === "oldest" ? "oldest" : undefined;
  const [result, sync] = await Promise.all([
    loadOrderProfitReport({
      allowMissingPricing: true,
      view: "official-orders",
      page,
      pageSize,
      ...(q ? { q } : {}),
      ...(receipt ? { receipt } : {}),
      ...(sort ? { sort } : {}),
    }),
    loadOrderSyncData(),
  ]);
  const syncError = params.error ?? sync.error;

  return (
    <div className="flex flex-col gap-6">
      <OrderSyncPanel
        statuses={sync.statuses}
        runs={sync.runs}
        {...(params.notice ? { notice: params.notice } : {})}
        {...(syncError ? { error: syncError } : {})}
      />
      {result.report
        ? await renderOrders(result.report, { query: q ?? "", receipt: receipt ?? "all", sort: sort ?? "newest" })
        : <OrderProfitUnavailable message={result.error} />}
    </div>
  );
}

async function renderOrders(
  { orders, summary, pagination, pricingUnavailable = false }: OrderProfitReport,
  filters: { query: string; receipt: "all" | "received" | "pending"; sort: "newest" | "oldest" },
) {
  const images = pricingUnavailable ? [] : await loadSelectionProductImages(orders.map((row) => row.sourceProductId));
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">
        官方订单
        <span className="ml-2 font-normal text-stone-500">
          {summary.officialOrderCount} 单 · 货代已签收 {summary.receivedOrderCount} 单 · 未签收 {summary.unreceivedOrderCount} 单
        </span>
      </h2>
      {pricingUnavailable ? <OrderProfitUnavailable message="选品服务暂时不可用，采购成本和收益暂未计算。已同步的官方订单仍可查看。" /> : null}
      <OfficialOrderTable
        rows={orders}
        images={images}
        pricingUnavailable={pricingUnavailable}
        {...(pagination ? { serverPagination: { ...pagination, ...filters } } : {})}
      />
    </section>
  );
}
