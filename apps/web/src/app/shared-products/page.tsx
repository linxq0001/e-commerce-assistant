import { SharedProductPool, type PoolFilters } from "@/components/shared-product-pool";
import { loadSharedProductPool } from "@/lib/collection-service-client";
import { loadSelectedSupplierProductIds } from "@/lib/product-selection-service-client";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { isSelectedSharedProduct } from "@/lib/shared-product-selection";

export const dynamic = "force-dynamic";

async function loadClaims() {
  try {
    const response = await publishingServiceFetch("/v1/platform-drafts?platform=shein-us-marketplace&view=claims");
    if (!response.ok) return null;
    const body = await response.json() as { items: Array<{ sourceProductId: string; platformProductId: string }> };
    return new Map(body.items.map(item => [item.sourceProductId, item.platformProductId]));
  } catch {
    return null;
  }
}

export default async function SharedProductsPage({ searchParams }: {
  searchParams: Promise<PoolFilters & { error?: string; notice?: string; page?: string; limit?: string }>;
}) {
  const params = await searchParams;
  const requested = Number(params.limit);
  const pageSize = [10, 20, 50, 100, 200].includes(requested) ? requested : 20;
  const filters: PoolFilters = {};
  for (const key of ["platform", "standardCategoryId", "selectionStatus", "q", "stage"] as const) {
    const value = params[key];
    if (typeof value === "string" && value.trim()) filters[key] = value.trim();
  }
  const [pool, selectedIds, claims] = await Promise.all([
    loadSharedProductPool(filters), loadSelectedSupplierProductIds(), loadClaims(),
  ]);
  const selected = new Set(selectedIds);
  const q = filters.q?.toLowerCase() ?? "";
  const offer = /1688\.com\/offer\/(\d+)/.exec(q)?.[1];
  const matches = pool.products.filter(product => {
    if (filters.selectionStatus && isSelectedSharedProduct(product, selected) !== (filters.selectionStatus === "selected")) return false;
    if (offer) return product.source.platform === "1688" && product.source.productId === offer;
    return !q || [product.source.productId, product.title.text, product.source.canonicalUrl].some(s => s?.toLowerCase().includes(q));
  });
  const pending = matches.filter(p => !claims?.has(p.sourceProductId));
  const stage = filters.stage ?? (q || !claims ? "all" : "pending");
  const rows = stage === "pending" ? pending : stage === "claimed" ? matches.filter(p => claims?.has(p.sourceProductId)) : matches;
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(pageCount, Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1));
  return <SharedProductPool key={JSON.stringify(filters)} available={pool.available}
    products={rows.slice((page - 1) * pageSize, page * pageSize)}
    items={rows.map(p => ({ id: p.sourceProductId, code: p.source.productId, draft: claims?.get(p.sourceProductId) ?? null }))}
    total={matches.length} pending={pending.length} selectedSupplierProductIds={selectedIds} unavailable={!claims}
    filters={filters} page={page} pageCount={pageCount} pageSize={pageSize}
    {...(params.notice ? { notice: params.notice } : {})}
    {...(params.error ? { error: params.error } : {})} />;
}
