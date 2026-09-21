import { SharedProductPool } from "@/components/shared-product-pool";
import { loadSharedProductPool } from "@/lib/collection-service-client";
import { loadSelectedSupplierProductIds } from "@/lib/product-selection-service-client";
import { isSelectedSharedProduct } from "@/lib/shared-product-selection";

export const dynamic = "force-dynamic";

const defaultPageSize = 20;
const pageSizeOptions = [10, 20, 50, 100, 200];

interface SharedProductsPageProps {
  searchParams: Promise<{
    error?: string;
    notice?: string;
    platform?: string;
    standardCategoryId?: string;
    selectionStatus?: string;
    page?: string;
    limit?: string;
  }>;
}

export default async function SharedProductsPage({ searchParams }: SharedProductsPageProps) {
  const params = await searchParams;
  const requestedPage = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);
  const requestedPageSize = Number.parseInt(params.limit ?? String(defaultPageSize), 10) || defaultPageSize;
  const pageSize = pageSizeOptions.includes(requestedPageSize) ? requestedPageSize : defaultPageSize;
  const selectionStatus = params.selectionStatus === "selected" || params.selectionStatus === "unselected"
    ? params.selectionStatus
    : "";
  const filters = {
    ...(params.platform ? { platform: params.platform } : {}),
    ...(params.standardCategoryId ? { standardCategoryId: params.standardCategoryId } : {}),
    ...(selectionStatus ? { selectionStatus } : {}),
  };
  const [pool, selectedSupplierProductIds] = await Promise.all([
    loadSharedProductPool(filters),
    loadSelectedSupplierProductIds(),
  ]);
  const selectedSupplierIds = new Set(selectedSupplierProductIds);
  const matchingProducts = selectionStatus
    ? pool.products.filter((product) => isSelectedSharedProduct(product, selectedSupplierIds) === (selectionStatus === "selected"))
    : pool.products;
  const pageCount = Math.max(1, Math.ceil(matchingProducts.length / pageSize));
  const currentPage = Math.min(requestedPage, pageCount);
  return <SharedProductPool
    available={pool.available}
    products={matchingProducts.slice((currentPage - 1) * pageSize, currentPage * pageSize)}
    filters={filters}
    page={currentPage}
    pageCount={pageCount}
    pageSize={pageSize}
    selectedSupplierProductIds={selectedSupplierProductIds}
    {...(params.notice ? { notice: params.notice } : {})}
    {...(params.error ? { error: params.error } : {})}
  />;
}
