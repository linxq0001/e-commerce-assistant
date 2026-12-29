import Link from "next/link";
import { SelectionCenterSubnav } from "@/components/navigation/domain-subnav";
import { ProductSelectionList } from "@/components/product-selection-workspace";
import { AlertBanner } from "@/components/ui/alert-banner";
import { PageShell } from "@/components/ui/page-shell";
import { loadForwarderDirectory, loadProductSelections, type ProductSelectionFilters } from "@/lib/product-selection-service-client";
import { loadSelectionProductImages } from "@/lib/collection-service-client";
import { loadPublishingStoreOptions } from "@/lib/publishing-service-client";

export const dynamic = "force-dynamic";

export default async function SelectedProductsPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string; limit?: string; productCode?: string; category?: string; recommended?: string; createdDate?: string; notice?: string; error?: string }>;
}) {
  const params = await (searchParams ?? Promise.resolve<{ page?: string; limit?: string; productCode?: string; category?: string; recommended?: string; createdDate?: string; notice?: string; error?: string }>({}));
  const requestedPage = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);
  const requestedPageSize = Number.parseInt(params.limit ?? "10", 10) || 10;
  const pageSize = [10, 20, 50, 100, 200].includes(requestedPageSize) ? requestedPageSize : 10;
  const filters: ProductSelectionFilters = {
    productCode: params.productCode?.trim() ?? "",
    category: params.category ?? "",
    recommended: params.recommended ?? "",
    createdDate: params.createdDate ?? "",
  };
  const [initialData, publishingStores, forwarders] = await Promise.all([
    loadProductSelections(requestedPage, pageSize, filters),
    loadPublishingStoreOptions(),
    loadForwarderDirectory(),
  ]);
  let data = initialData;
  const pageCount = Math.max(1, Math.ceil(data.page.total / data.page.limit));
  const currentPage = Math.min(requestedPage, pageCount);
  if (data.available && currentPage !== requestedPage) {
    data = await loadProductSelections(currentPage, pageSize, filters);
  }
  const collectionImages = await loadSelectionProductImages(data.items.map((item) => item.collection.sourceProductId));

  const banners = (
    <>
      {params.notice ? <AlertBanner tone="success">{params.notice}</AlertBanner> : null}
      {params.error ? <AlertBanner tone="danger">{params.error}</AlertBanner> : null}
      {!data.available ? (
        <AlertBanner tone="danger">选品服务当前不可用，暂时无法读取已入选商品。</AlertBanner>
      ) : null}
    </>
  );

  return (
    <PageShell
      eyebrow="选品与采集"
      title="已入选商品"
      description="管理你已确认入选的商品，查看最终 SHEIN 报价，并按需要发布商品。"
      subnav={<SelectionCenterSubnav />}
      actions={
        <Link
          href="/selection"
          prefetch={false}
          className="inline-flex min-h-9 items-center justify-center rounded-md bg-[var(--accent-brand)] px-3.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-[var(--accent-brand-hover)] sm:text-sm"
        >
          新建选品评估
        </Link>
      }
      banner={params.notice || params.error || !data.available ? banners : undefined}
    >
      <ProductSelectionList
        data={data}
        currentPage={currentPage}
        pageCount={pageCount}
        pageSize={pageSize}
        productCode={filters.productCode}
        category={filters.category}
        recommended={filters.recommended}
        createdDate={filters.createdDate}
        publishingStores={publishingStores}
        collectionImages={collectionImages}
        forwarders={forwarders}
      />
    </PageShell>
  );
}
