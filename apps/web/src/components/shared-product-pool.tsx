"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { CollectionWorkspaceFilters, SharedProduct } from "@/lib/collection-service-client";

interface SharedProductPoolProps {
  available: boolean;
  products: SharedProduct[];
  filters?: CollectionWorkspaceFilters;
  hasNextPage?: boolean;
  notice?: string;
  error?: string;
}

const targetPlatform = "shein-us-marketplace";

export function SharedProductPool({
  available,
  products,
  filters = {},
  hasNextPage = false,
  notice,
  error,
}: SharedProductPoolProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [claimingProductId, setClaimingProductId] = useState<string | null>(null);
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allSelected = products.length > 0 && products.every((product) => selected.has(product.sourceProductId));
  const toggleProduct = (sourceProductId: string) => {
    setSelectedIds((current) => current.includes(sourceProductId)
      ? current.filter((id) => id !== sourceProductId)
      : [...current, sourceProductId]);
  };

  return (
    <main className="garden-page min-h-[100dvh] bg-[#f9f0ed] text-[#351b35]">
      <div className="mx-auto max-w-[1480px] px-4 py-5 sm:px-7 lg:px-10">
        <header className="flex flex-wrap items-end justify-between gap-5 border-b border-[#e2cfd0] pb-5">
          <div>
            <Link href="/" className="font-mono text-[10px] uppercase tracking-[0.24em] text-[#c24b61]">Commerce assistant / Shared pool</Link>
            <h1 className="mt-3 font-[Iowan_Old_Style,Songti_SC,serif] text-4xl leading-none tracking-[-0.045em] sm:text-5xl">独立共享商品池</h1>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-[#835c71]">按行查看已校验采集商品，选择后直接认领到目标平台的平台商品池。</p>
          </div>
          <Link href={collectionHref(filters)} className="rounded-full border border-[#cbaeb5] px-4 py-2 text-sm font-medium hover:bg-white">返回采集工作台</Link>
        </header>

        {notice ? <p role="status" className="mt-5 rounded-2xl border border-[#c24b61]/30 bg-[#fff0e7] px-4 py-3 text-sm text-[#7b283a]">{notice} <Link href="/publishing" className="font-semibold underline underline-offset-4">前往平台商品池</Link></p> : null}
        {error ? <p role="alert" className="mt-5 rounded-2xl border border-[#e47a55]/40 bg-[#fff0e7] px-4 py-3 text-sm text-[#7b283a]">{error}</p> : null}

        {!available ? (
          <section className="mt-6 rounded-[1.8rem] border border-[#e47a55]/40 bg-white p-6">
            <h2 className="text-xl font-semibold">采集服务当前不可用</h2>
            <p className="mt-2 text-sm text-[#835c71]">启动 collection-service 后刷新本页；共享商品池数据仍由采集服务拥有。</p>
          </section>
        ) : (
          <>
            <PoolFilters filters={filters} />
            <form id="shared-product-bulk-claim" action="/api/publishing/shared-product-claims" method="post" className="mt-5 flex flex-wrap items-center gap-3 rounded-2xl bg-[#351b35] p-4 text-[#fff0e7]">
              <input type="hidden" name="returnSearch" value={poolQuery(filters)} />
              <span className="text-sm font-semibold">已选择 {selectedIds.length} 件</span>
              <label className="ml-auto flex items-center gap-2 text-xs">
                目标平台
                <select name="platform" defaultValue={targetPlatform} className="rounded-full border border-white/20 bg-[#4b2c4b] px-3 py-2 text-[#fff0e7]">
                  <option value={targetPlatform}>SHEIN US Marketplace</option>
                </select>
              </label>
              <button disabled={!selectedIds.length} className="rounded-full bg-[#c24b61] px-4 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-45">批量认领到平台商品池</button>
            </form>

            {products.length ? (
              <div className="mt-5 overflow-x-auto rounded-[1.8rem] border border-[#e2cfd0] bg-white">
                <table className="w-full min-w-[1020px] border-collapse text-left text-sm">
                  <thead className="bg-[#fff0e7] text-xs text-[#835c71]">
                    <tr>
                      <th scope="col" className="w-14 px-4 py-3">
                        <input aria-label="全选本页" type="checkbox" checked={allSelected} onChange={() => setSelectedIds(allSelected ? [] : products.map((product) => product.sourceProductId))} />
                      </th>
                      <th scope="col" className="px-3 py-3 font-medium">来源</th>
                      <th scope="col" className="min-w-64 px-3 py-3 font-medium">商品</th>
                      <th scope="col" className="px-3 py-3 font-medium">类目 / 价格</th>
                      <th scope="col" className="px-3 py-3 font-medium">SKU / 媒体</th>
                      <th scope="col" className="px-3 py-3 font-medium">数据质量</th>
                      <th scope="col" className="px-4 py-3 font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {products.map((product) => <ProductRow key={product.sourceProductId} product={product} returnSearch={poolQuery(filters)} selected={selected.has(product.sourceProductId)} claiming={claimingProductId === product.sourceProductId} onToggle={() => toggleProduct(product.sourceProductId)} onClaim={() => setClaimingProductId(product.sourceProductId)} onCancelClaim={() => setClaimingProductId(null)} />)}
                  </tbody>
                </table>
              </div>
            ) : <p className="mt-5 rounded-[1.8rem] border border-dashed border-[#cbaeb5] px-4 py-12 text-center text-sm text-[#835c71]">没有符合筛选条件的可认领采集商品。</p>}

            <PoolPagination filters={filters} hasNextPage={hasNextPage} />
          </>
        )}
      </div>
    </main>
  );
}

function PoolFilters({ filters }: { filters: CollectionWorkspaceFilters }) {
  return <form method="get" className="mt-6 grid gap-2 rounded-2xl border border-[#e2cfd0] bg-white p-3 sm:grid-cols-2 xl:grid-cols-5">
    <select name="platform" defaultValue={filters.platform ?? ""} aria-label="来源平台筛选" className={filterClass}><option value="">全部来源</option><option value="1688">1688</option><option value="shein">SHEIN</option><option value="aliexpress">AliExpress</option></select>
    <select name="standardCategoryId" defaultValue={filters.standardCategoryId ?? ""} aria-label="标准类目筛选" className={filterClass}><option value="">全部类目</option><option value="adult-fashion-jewelry.necklace">项链</option><option value="adult-fashion-jewelry.earring">耳饰</option><option value="adult-fashion-jewelry.bracelet">手链</option><option value="adult-fashion-jewelry.ring">戒指</option></select>
    <input name="qualityIssue" defaultValue={filters.qualityIssue ?? ""} placeholder="质量问题代码" aria-label="质量问题筛选" className={filterClass} />
    <select name="archived" defaultValue={filters.archived ?? ""} aria-label="归档状态筛选" className={filterClass}><option value="false">未归档</option><option value="">全部归档状态</option><option value="true">已归档</option></select>
    <button className="rounded-full bg-[#351b35] px-3 py-2 text-xs font-semibold text-white">筛选商品池</button>
  </form>;
}

function ProductRow({
  product,
  returnSearch,
  selected,
  claiming,
  onToggle,
  onClaim,
  onCancelClaim,
}: {
  product: SharedProduct;
  returnSearch: string;
  selected: boolean;
  claiming: boolean;
  onToggle: () => void;
  onClaim: () => void;
  onCancelClaim: () => void;
}) {
  const [selectedPlatform, setSelectedPlatform] = useState(false);
  const price = product.purchasePrice ? `${product.purchasePrice.money.currency} ${product.purchasePrice.money.amount}` : "价格待核对";
  return <tr className="border-t border-[#e2cfd0] align-top hover:bg-[#fffaf7]">
    <td className="px-4 py-4"><input form="shared-product-bulk-claim" name="sourceProductId" value={product.sourceProductId} aria-label={`选择 ${product.title.text}`} type="checkbox" checked={selected} onChange={onToggle} /></td>
    <td className="px-3 py-4"><p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#c24b61]">{product.source.platform}</p><p className="mt-1 text-xs text-[#835c71]">{product.source.productId}</p></td>
    <td className="px-3 py-4"><p className="font-medium">{product.title.text}</p><Link href={`/collection/products/${encodeURIComponent(product.sourceProductId)}`} className="mt-2 inline-block text-xs font-semibold text-[#c24b61] underline underline-offset-4">查看详情</Link></td>
    <td className="px-3 py-4 text-xs"><p>{product.standardCategoryId ?? "未标准化类目"}</p><p className="mt-2 font-medium text-[#835c71]">{price}</p></td>
    <td className="px-3 py-4 text-xs text-[#835c71]">{product.skuCount} 个 SKU<br />{product.imageCount} 图 / {product.videoCount} 视频</td>
    <td className="px-3 py-4 text-xs text-[#7b283a]">{product.qualityIssues.length ? product.qualityIssues.map((issue) => issue.code).join(" · ") : "无数据质量问题"}</td>
    <td className="px-4 py-4"><div className="flex flex-col items-start gap-2">{claiming ? <form action="/api/publishing/shared-product-claims" method="post" className="w-44 rounded-xl border border-[#c24b61]/35 bg-[#fff0e7] p-3"><input type="hidden" name="sourceProductId" value={product.sourceProductId} /><input type="hidden" name="returnSearch" value={returnSearch} /><p className="font-mono text-[10px] tracking-[0.12em] text-[#c24b61]">选择认领平台</p><label className="mt-2 flex items-center gap-2 text-xs font-medium"><input type="checkbox" name="platform" value={targetPlatform} checked={selectedPlatform} onChange={(event) => setSelectedPlatform(event.currentTarget.checked)} />SHEIN US Marketplace</label><div className="mt-3 flex gap-2"><button disabled={!selectedPlatform} className="rounded-full bg-[#c24b61] px-3 py-1.5 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-45">确认认领</button><button type="button" onClick={onCancelClaim} className="rounded-full border border-[#cbaeb5] px-3 py-1.5 text-xs">取消</button></div></form> : <button type="button" onClick={onClaim} className="rounded-full border border-[#c24b61] px-3 py-2 text-xs font-semibold text-[#7b283a]">认领</button>}<form action={`/api/collection/shared-products/${encodeURIComponent(product.sourceProductId)}/archive`} method="post"><button className="rounded-full border border-[#cbaeb5] px-3 py-2 text-xs">归档</button></form></div></td>
  </tr>;
}

function PoolPagination({ filters, hasNextPage }: { filters: CollectionWorkspaceFilters; hasNextPage: boolean }) {
  const offset = filters.offset ?? 0;
  if (!offset && !hasNextPage) return null;
  return <nav aria-label="商品池分页" className="mt-6 flex items-center justify-center gap-3 text-xs">
    {offset > 0 ? <Link href={poolPageHref(filters, Math.max(0, offset - 24))} className="rounded-full border border-[#cbaeb5] px-4 py-2">上一页</Link> : null}
    <span className="font-mono text-[#835c71]">第 {Math.floor(offset / 24) + 1} 页</span>
    {hasNextPage ? <Link href={poolPageHref(filters, offset + 24)} className="rounded-full border border-[#cbaeb5] px-4 py-2">下一页</Link> : null}
  </nav>;
}

function poolPageHref(filters: CollectionWorkspaceFilters, offset: number): string {
  const query = new URLSearchParams(poolQuery(filters));
  query.delete("offset");
  if (offset) query.set("offset", String(offset));
  return `/shared-products${query.size ? `?${query}` : ""}`;
}

function poolQuery(filters: CollectionWorkspaceFilters): string {
  const query = new URLSearchParams();
  for (const key of ["platform", "standardCategoryId", "qualityIssue", "archived"] as const) {
    const value = filters[key];
    if (value) query.set(key, value);
  }
  if (filters.offset) query.set("offset", String(filters.offset));
  return query.toString();
}

function collectionHref(filters: CollectionWorkspaceFilters): string {
  const query = new URLSearchParams(poolQuery(filters));
  query.delete("offset");
  return `/collection${query.size ? `?${query}` : ""}`;
}

const filterClass = "rounded-full border border-[#e2cfd0] bg-white px-3 py-2 text-xs outline-none focus:border-[#c24b61] focus:ring-2 focus:ring-[#c24b61]/15";
