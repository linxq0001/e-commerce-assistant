import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { OrderSummaryReportWorkspace } from "@/components/reports/order-summary-report-workspace";
import {
  buildReportsRedirectUrl,
  parseOrderSummaryFilterParams,
} from "@/components/reports/order-summary-shared";

export const metadata: Metadata = {
  title: "订单明细 · 运营报表",
};

export const dynamic = "force-dynamic";

export default async function OrderSummaryReportPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
  const params = (await searchParams) ?? {};
  const tab = Array.isArray(params.tab) ? params.tab[0] : params.tab;
  if (tab === "analytics") {
    redirect(buildReportsRedirectUrl("/reports/analytics", params));
  }

  const initialFilters = parseOrderSummaryFilterParams(params);
  return (
    <OrderSummaryReportWorkspace
      key={JSON.stringify(initialFilters)}
      initialFilters={initialFilters}
    />
  );
}
