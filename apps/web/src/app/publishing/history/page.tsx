import PublishingPage from "../page";
import type { ManagementParams } from "@/lib/publication-console-client";

export const dynamic = "force-dynamic";

export default async function PublishingHistoryPage({ searchParams }: {
  searchParams?: Promise<ManagementParams & { query?: string }>;
}) {
  const params = await searchParams ?? {};
  const code = params.productCode || params.query;
  return PublishingPage({ searchParams: Promise.resolve({
    ...params, view: "records", range: params.range || "all", ...(code ? { productCode: code } : {}),
  }) });
}
