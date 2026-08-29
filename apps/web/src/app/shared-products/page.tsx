import { SharedProductPool } from "@/components/shared-product-pool";
import { loadSharedProductPool } from "@/lib/collection-service-client";

export const dynamic = "force-dynamic";

interface SharedProductsPageProps {
  searchParams: Promise<{
    error?: string;
    notice?: string;
    platform?: string;
    standardCategoryId?: string;
    qualityIssue?: string;
    archived?: string;
    offset?: string;
  }>;
}

export default async function SharedProductsPage({ searchParams }: SharedProductsPageProps) {
  const params = await searchParams;
  const offset = Math.max(0, Number.parseInt(params.offset ?? "0", 10) || 0);
  const filters = {
    ...(params.platform ? { platform: params.platform } : {}),
    ...(params.standardCategoryId ? { standardCategoryId: params.standardCategoryId } : {}),
    ...(params.qualityIssue ? { qualityIssue: params.qualityIssue } : {}),
    ...(params.archived === undefined ? { archived: "false" } : params.archived ? { archived: params.archived } : {}),
    offset,
  };
  const pool = await loadSharedProductPool(filters);
  return <SharedProductPool
    available={pool.available}
    products={pool.products}
    filters={filters}
    hasNextPage={pool.hasNextPage}
    {...(params.notice ? { notice: params.notice } : {})}
    {...(params.error ? { error: params.error } : {})}
  />;
}
