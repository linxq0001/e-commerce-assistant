import { redirect } from "next/navigation";
import { buildReportsRedirectUrl } from "@/components/reports/order-summary-shared";

export default async function ReportsIndexPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
  const params = (await searchParams) ?? {};
  const tab = Array.isArray(params.tab) ? params.tab[0] : params.tab;
  if (tab === "analytics") {
    redirect(buildReportsRedirectUrl("/reports/analytics", params));
  }
  redirect(buildReportsRedirectUrl("/reports/order-summary", params));
}
