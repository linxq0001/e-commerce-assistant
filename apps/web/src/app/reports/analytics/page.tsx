import type { Metadata } from "next";
import { OrderSummaryAnalyticsWorkspace } from "@/components/reports/order-summary-analytics-workspace";
import { parseOrderSummaryFilterParams } from "@/components/reports/order-summary-shared";

export const metadata: Metadata = {
  title: "运营分析 · 运营报表",
};

export const dynamic = "force-dynamic";

export default async function ReportsAnalyticsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
  const params = (await searchParams) ?? {};
  const initialFilters = parseOrderSummaryFilterParams(params);
  return (
    <OrderSummaryAnalyticsWorkspace
      key={JSON.stringify(initialFilters)}
      initialFilters={initialFilters}
    />
  );
}
