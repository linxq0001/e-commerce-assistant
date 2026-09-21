"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { ProductSelectionDialog } from "@/components/product-selection-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PaginationNav } from "@/components/ui/pagination-nav";
import type { CollectionWorkspaceFilters, SharedProduct } from "@/lib/collection-service-client";
import { isSelectedSharedProduct } from "@/lib/shared-product-selection";

interface SharedProductPoolProps {
  available: boolean;
  products: SharedProduct[];
  filters?: CollectionWorkspaceFilters;
  page?: number;
  pageCount?: number;
  pageSize?: number;
  notice?: string;
  error?: string;
  selectedSupplierProductIds?: string[];
}

const targetPlatform = "shein-us-marketplace";
const defaultPageSize = 20;

export function SharedProductPool({
  available,
  products,
  filters = {},
  page = 1,
  pageCount = 1,
  pageSize = defaultPageSize,
  notice,
  error,
  selectedSupplierProductIds = [],
}: SharedProductPoolProps) {
  const router = useRouter();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [claimingProductId, setClaimingProductId] = useState<string | null>(null);
  const [evaluatingProduct, setEvaluatingProduct] = useState<SharedProduct>();
  const [savedNotice, setSavedNotice] = useState("");
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedSupplierIds = useMemo(() => new Set(selectedSupplierProductIds), [selectedSupplierProductIds]);
  const allSelected = products.length > 0 && products.every((product) => selected.has(product.sourceProductId));
  const toggleProduct = (sourceProductId: string) => {
    setSelectedIds((current) => current.includes(sourceProductId)
      ? current.filter((id) => id !== sourceProductId)
      : [...current, sourceProductId]);
  };
  const statusNotice = savedNotice || notice;
  const returnSearch = poolQuery(filters, page, pageSize);

  return (
    <main className="garden-page min-h-[100dvh] bg-[var(--background)] text-[var(--garden-plum)]">
      <div className="mx-auto max-w-[1480px] px-4 py-5 sm:px-7 lg:px-10">
        <header className="border-b border-[var(--garden-border)] pb-5">
          <div>
            <p className="garden-caption font-medium text-[var(--garden-rose)]">采集商品</p>
            <h1 className="mt-3 text-4xl font-semibold leading-none tracking-[-0.045em] sm:text-5xl">独立共享商品池</h1>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-[var(--garden-muted)]">按行查看已校验采集商品，选择目标平台后直接生成发布草稿；不再需要的商品可以删除。</p>
          </div>
        </header>

        {statusNotice ? <p role="status" className="mt-5 flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-[var(--garden-leaf)] bg-[var(--garden-surface)] px-4 py-3 text-sm text-[var(--garden-leaf-ink)]"><span>{statusNotice}</span><Link href={savedNotice ? "/selections" : "/publishing/drafts"} className="font-semibold text-[var(--garden-leaf-ink)] underline underline-offset-4">{savedNotice ? "查看已入选商品" : "前往发布草稿"}</Link></p> : null}
        {error ? <p role="alert" className="mt-5 rounded-[var(--radius)] border border-[var(--garden-peach)] bg-[var(--garden-cream)] px-4 py-3 text-sm text-[var(--garden-plum)]">{error}</p> : null}

        {!available ? (
          <Card className="mt-6 p-6">
            <h2 className="garden-heading text-2xl font-semibold">采集服务当前不可用</h2>
            <p className="mt-2 text-sm text-[var(--garden-muted)]">共享商品池数据仍由采集服务拥有。启动 collection-service 后刷新本页。</p>
          </Card>
        ) : (
          <>
            <PoolFilters filters={filters} />
            <form id="shared-product-bulk-claim" action="/api/publishing/shared-product-claims" method="post" className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-3 rounded-[var(--radius)] bg-[var(--garden-plum)] p-4 text-[var(--garden-cream)]">
              <input type="hidden" name="returnSearch" value={returnSearch} />
              <span className="text-sm font-semibold">已选择 {selectedIds.length} 件</span>
              <label className="ml-auto flex items-center gap-2 text-xs">
                目标平台
                <select name="platform" defaultValue={targetPlatform} className="min-h-10 rounded-xl border border-white/25 bg-[#4b2c4b] px-3 py-2 text-[var(--garden-cream)] outline-none focus:border-[var(--garden-peach)]">
                  <option value={targetPlatform}>SHEIN US Marketplace</option>
                </select>
              </label>
              <Button type="submit" variant="primary" disabled={!selectedIds.length} className="text-xs">批量生成发布草稿</Button>
              <button
                type="submit"
                formAction="/api/collection/shared-products/delete"
                disabled={!selectedIds.length}
                onClick={(event) => {
                  if (!window.confirm(`确定删除所选的 ${selectedIds.length} 件商品吗？删除后不可恢复。`)) event.preventDefault();
                }}
                className="inline-flex min-h-10 items-center justify-center rounded-lg border border-white/30 px-4 text-xs font-medium text-[var(--garden-cream)] transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--garden-peach)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-45"
              >批量删除</button>
            </form>

            {products.length ? (
              <Card className="mt-5 overflow-hidden">
                <div className="selection-table-scroll overflow-x-auto">
                  <table className="w-full min-w-[1040px] border-collapse text-left text-sm">
                    <thead className="garden-caption bg-[var(--garden-cream)] text-[var(--garden-muted)]">
                      <tr>
                        <th scope="col" className="w-14 px-4 py-3">
                          <input aria-label="全选本页" type="checkbox" checked={allSelected} onChange={() => setSelectedIds(allSelected ? [] : products.map((product) => product.sourceProductId))} className={checkboxClass} />
                        </th>
                        <th scope="col" className="w-24 px-3 py-3 font-medium">商品图</th>
                        <th scope="col" className="px-3 py-3 font-medium">来源</th>
                        <th scope="col" className="min-w-72 px-3 py-3 font-medium">商品</th>
                        <th scope="col" className="px-3 py-3 font-medium">类目 / 价格</th>
                        <th scope="col" className="px-3 py-3 font-medium">SKU / 媒体</th>
                        <th scope="col" className="min-w-72 px-4 py-3 font-medium">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {products.map((product) => <ProductRow key={product.sourceProductId} product={product} returnSearch={returnSearch} selected={selected.has(product.sourceProductId)} claiming={claimingProductId === product.sourceProductId} alreadySelected={isSelectedSharedProduct(product, selectedSupplierIds)} onToggle={() => toggleProduct(product.sourceProductId)} onClaim={() => setClaimingProductId(product.sourceProductId)} onCancelClaim={() => setClaimingProductId(null)} onEvaluate={() => setEvaluatingProduct(product)} />)}
                    </tbody>
                  </table>
                </div>
                <PaginationNav
                  ariaLabel="商品池分页"
                  page={page}
                  pageCount={pageCount}
                  pageSize={pageSize}
                  hrefForPage={(target) => poolPageHref(filters, target, pageSize)}
                  formAction="/shared-products"
                  sizeSelectId="shared-pool-page-size"
                  hiddenFields={[
                    ...(filters.platform ? [{ name: "platform", value: filters.platform }] : []),
                    ...(filters.standardCategoryId ? [{ name: "standardCategoryId", value: filters.standardCategoryId }] : []),
                    ...(filters.selectionStatus ? [{ name: "selectionStatus", value: filters.selectionStatus }] : []),
                  ]}
                />
              </Card>
            ) : (
              <Card className="mt-5 border-dashed px-6 py-14 text-center">
                <h2 className="garden-heading text-2xl font-semibold">没有符合筛选条件的采集商品</h2>
                <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-[var(--garden-muted)]">调整来源平台、类目或入选状态筛选；也可以前往采集工作台新增商品。</p>
                <Link href="/collection" className={`${buttonVariants({ variant: "outline" })} mt-5 text-xs`}>前往采集工作台</Link>
              </Card>
            )}
          </>
        )}
      </div>
      {evaluatingProduct ? <ProductSelectionDialog product={evaluatingProduct} onClose={() => setEvaluatingProduct(undefined)} onSaved={(text) => { setEvaluatingProduct(undefined); setSavedNotice(text); router.refresh(); }} /> : null}
    </main>
  );
}

function PoolFilters({ filters }: { filters: CollectionWorkspaceFilters }) {
  return <form method="get" className="mt-6 grid gap-2 rounded-[var(--radius)] border border-[var(--garden-border)] bg-[var(--garden-surface)] p-3 sm:grid-cols-2 xl:grid-cols-4">
    <select name="platform" defaultValue={filters.platform ?? ""} aria-label="来源平台筛选" className={filterClass}><option value="">全部来源</option><option value="1688">1688</option><option value="shein">SHEIN</option><option value="aliexpress">AliExpress</option></select>
    <select name="standardCategoryId" defaultValue={filters.standardCategoryId ?? ""} aria-label="类目筛选" className={filterClass}><option value="">全部类目</option><option value="women-apparel">女装</option><option value="women-shoes">女鞋</option></select>
    <select name="selectionStatus" defaultValue={filters.selectionStatus ?? ""} aria-label="入选状态筛选" className={filterClass}><option value="">全部入选状态</option><option value="unselected">未入选商品</option><option value="selected">已入选商品</option></select>
    <Button type="submit" variant="default">筛选商品池</Button>
  </form>;
}

function ProductRow({
  product,
  returnSearch,
  selected,
  claiming,
  alreadySelected,
  onToggle,
  onClaim,
  onCancelClaim,
  onEvaluate,
}: {
  product: SharedProduct;
  returnSearch: string;
  selected: boolean;
  claiming: boolean;
  alreadySelected: boolean;
  onToggle: () => void;
  onClaim: () => void;
  onCancelClaim: () => void;
  onEvaluate: () => void;
}) {
  const [selectedPlatform, setSelectedPlatform] = useState(false);
  const price = product.purchasePrice ? `${product.purchasePrice.money.currency} ${product.purchasePrice.money.amount}` : "价格待核对";
  const sourceCategory = product.source.sourceCategory;
  const categoryAttribute = product.attributes?.find(({ name }) => name === "产品类别")?.value;
  // 来源页面（1688）的官方类目优先；标准类目和卖家自填属性只作为回退。
  const sourceCategoryName = sourceCategory?.path.length ? sourceCategory.path.join(" / ") : sourceCategory?.name;
  const category = sourceCategoryName ?? product.standardCategoryId ?? categoryAttribute ?? "类目待补充";
  const sourceHref = product.source.canonicalUrl;
  const mainImageUrl = product.media
    ? `/api/collection/shared-products/${encodeURIComponent(product.sourceProductId)}/assets?ref=${encodeURIComponent(product.media.resourceRef)}`
    : null;
  return <tr className="border-t border-[var(--garden-border)] align-top transition-colors hover:bg-[var(--garden-cream)]">
    <td className="px-4 py-4"><input form="shared-product-bulk-claim" name="sourceProductId" value={product.sourceProductId} aria-label={`选择 ${product.title.text}`} type="checkbox" checked={selected} onChange={onToggle} className={checkboxClass} /></td>
    <td className="px-3 py-4">
      {mainImageUrl ? <img src={mainImageUrl} alt="" loading="lazy" decoding="async" className="h-16 w-16 rounded-lg border border-[var(--garden-border)] object-cover" /> : <div aria-label="暂无商品图" className="flex h-16 w-16 items-center justify-center rounded-lg border border-dashed border-[var(--garden-border-strong)] bg-[var(--garden-surface)] text-[10px] text-[var(--garden-muted)]">暂无图</div>}
    </td>
    <td className={cellClass}>{sourceHref ? <a href={sourceHref} target="_blank" rel="noreferrer" title="在来源平台查看商品" className="block focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--garden-rose)]"><p className="garden-caption uppercase tracking-[0.12em] text-[var(--garden-rose-hover)]">{product.source.platform}</p><p className="mt-1 text-xs text-[var(--garden-muted)]">{product.source.productId} ↗</p></a> : <><p className="garden-caption uppercase tracking-[0.12em] text-[var(--garden-rose-hover)]">{product.source.platform}</p><p className="mt-1 text-xs text-[var(--garden-muted)]">{product.source.productId}</p></>}</td>
    <td className={cellClass}><p className="font-medium text-[var(--garden-plum)]">{product.title.text}</p><Link href={`/collection/products/${encodeURIComponent(product.sourceProductId)}`} className={linkClass}>查看详情</Link></td>
    <td className={cellClass}>
      <p>{category}</p>
      {sourceCategoryName ? <p className="garden-caption mt-1 text-[var(--garden-muted)]">来源类目</p> : null}
      <p className="mt-2 font-medium tabular-nums text-[var(--garden-muted)]">{price}</p>
    </td>
    <td className={`${cellClass} text-[var(--garden-muted)]`}>{product.skuCount} 个 SKU<br />{product.imageCount} 图 / {product.videoCount} 视频</td>
    <td className="px-4 py-4">
      <div className="flex flex-wrap items-start gap-2">
        {product.source.platform === "1688" ? (alreadySelected ? <Link href="/selections" className={buttonVariants({ variant: "outline", className: "text-xs" })}>已入选商品</Link> : <Button type="button" variant="outline" onClick={onEvaluate} className="text-xs">选品评估</Button>) : null}
        {claiming ? <form action="/api/publishing/shared-product-claims" method="post" className="w-56 rounded-xl border border-[var(--garden-rose)] bg-[var(--garden-cream)] p-3"><input type="hidden" name="sourceProductId" value={product.sourceProductId} /><input type="hidden" name="returnSearch" value={returnSearch} /><p className="garden-caption tracking-[0.12em] text-[var(--garden-rose-hover)]">选择认领平台</p><label className="mt-2 flex items-center gap-2 text-xs font-medium text-[var(--garden-plum)]"><input type="checkbox" name="platform" value={targetPlatform} checked={selectedPlatform} onChange={(event) => setSelectedPlatform(event.currentTarget.checked)} className={checkboxClass} />SHEIN US Marketplace</label><div className="mt-3 flex gap-2"><Button type="submit" variant="primary" disabled={!selectedPlatform} className="flex-1 text-xs">确认认领</Button><Button type="button" variant="outline" onClick={onCancelClaim} className="text-xs">取消</Button></div></form> : <Button type="button" variant="primary" onClick={onClaim} className="text-xs">认领</Button>}
        <form action="/api/collection/shared-products/delete" method="post" onSubmit={(event) => { if (!window.confirm(`确定删除“${product.title.text}”吗？删除后不可恢复。`)) event.preventDefault(); }}><input type="hidden" name="sourceProductId" value={product.sourceProductId} /><input type="hidden" name="returnSearch" value={returnSearch} /><Button type="submit" variant="outline" className="text-xs text-[var(--garden-rose-hover)]">删除</Button></form>
      </div>
    </td>
  </tr>;
}

function poolPageHref(filters: CollectionWorkspaceFilters, page: number, pageSize: number): string {
  const query = poolQuery(filters, page, pageSize);
  return `/shared-products${query ? `?${query}` : ""}`;
}

function poolQuery(filters: CollectionWorkspaceFilters, page = 1, pageSize = defaultPageSize): string {
  const query = new URLSearchParams();
  for (const key of ["platform", "standardCategoryId", "selectionStatus"] as const) {
    const value = filters[key];
    if (value) query.set(key, value);
  }
  if (page > 1) query.set("page", String(page));
  if (pageSize !== defaultPageSize) query.set("limit", String(pageSize));
  return query.toString();
}

const cellClass = "px-3 py-4 text-xs";
const checkboxClass = "size-4 accent-[var(--garden-rose)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--garden-rose)]";
const linkClass = "mt-2 inline-block text-xs font-semibold text-[var(--garden-rose-hover)] underline underline-offset-4 hover:text-[var(--garden-plum)]";
const filterClass = "min-h-10 w-full rounded-xl border border-[var(--garden-border-strong)] bg-[var(--garden-surface)] px-3 py-2 text-sm text-[var(--garden-plum)] outline-none focus:border-[var(--garden-rose)] focus:ring-2 focus:ring-[var(--garden-rose)]/20";
