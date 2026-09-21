import Link from "next/link";
import { ProductSelectionList } from "@/components/product-selection-workspace";
import { loadForwarderDirectory, loadProductSelections, type ProductSelectionFilters } from "@/lib/product-selection-service-client";
import { loadSelectionProductImages } from "@/lib/collection-service-client";
import { loadPublishingStoreOptions } from "@/lib/publishing-service-client";

export const dynamic = "force-dynamic";

export default async function SelectedProductsPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string; limit?: string; productCode?: string; category?: string; recommended?: string; createdDate?: string }>;
} = {}) {
  const params = await (searchParams ?? Promise.resolve<{ page?: string; limit?: string; productCode?: string; category?: string; recommended?: string; createdDate?: string }>({}));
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

  return (
    <main className="garden-page min-h-[100dvh] bg-[#f9f0ed] px-4 py-5 text-[#351b35] sm:px-7 sm:py-7 lg:px-10">
      <div className="mx-auto max-w-[1500px]">
        <header className="flex flex-col gap-4 border-b border-stone-300 pb-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-[Iowan_Old_Style,Songti_SC,serif] text-3xl tracking-[-0.04em] sm:text-4xl">已入选商品</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-stone-600">
              管理你已确认入选的商品，查看最终 SHEIN 报价，并按需要发布商品。
            </p>
          </div>
          <Link href="/selection" className="inline-flex min-h-10 self-start items-center justify-center rounded-md bg-stone-900 px-4 text-sm font-medium text-stone-50 hover:bg-stone-800 sm:self-auto">
            新建选品评估
          </Link>
        </header>

        {!data.available ? (
          <p role="alert" className="mt-5 rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
            选品服务当前不可用，暂时无法读取已入选商品。
          </p>
        ) : null}

        <div className="mt-5">
          <ProductSelectionList data={data} currentPage={currentPage} pageCount={pageCount} pageSize={pageSize} productCode={filters.productCode} category={filters.category} recommended={filters.recommended} createdDate={filters.createdDate} publishingStores={publishingStores} collectionImages={collectionImages} forwarders={forwarders} />
        </div>
      </div>
    </main>
  );
}
