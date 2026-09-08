"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

type PlatformProduct = {
  platformProductId: string;
  sourceProductId: string;
  platform: string;
  version: number;
  revisionCreatedAt?: string;
  content: {
    sourceTitle?: string;
    title?: { value?: string };
    description?: { value?: string };
    skus?: Array<{ sourceSkuId: string; name?: string; enabled?: boolean }>;
    media?: Array<{ sourceAssetRef?: string }>;
  };
  sourceProduct?: {
    title: { text: string };
    source: {
      platform: string;
      productId: string;
      sourceCategory?: { name: string; path: string[] };
    };
    purchasePrice: { money: { amount: string; currency: string } } | null;
    resources: Array<{
      kind: "image" | "video";
      resourceRef: string;
      role: "main" | "gallery" | "sku" | "detail" | null;
    }>;
    variants: {
      axes: Array<{
        code: string;
        name?: string;
        values: Array<{ valueId: string; label: string }>;
      }>;
      skus: Array<{
        sourceSkuId: string;
        selections: Array<{ axisCode: string; valueId: string }>;
      }>;
    };
  };
};

type ClaimProduct = {
  sourceProductId: string;
  sourcePlatform: string;
  sourceProductCode: string;
  title: string;
  imageResourceRef?: string;
};

type Store = { storeId: string; name: string; platform: string };

export function PlatformProductClaimForm({
  products,
  selectedPlatform,
}: {
  products: ClaimProduct[];
  selectedPlatform: string;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const selectedIds = useMemo(() => new Set(selected), [selected]);

  return (
    <section className="mt-6 rounded-2xl border border-[#e2cfd0] bg-white">
      <details>
        <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 marker:hidden sm:px-6">
          <span>
            <span className="block text-sm font-semibold text-[#351b35]">领取新商品</span>
            <span className="mt-1 block text-xs text-[#835c71]">{products.length} 件采集商品可领取到 {platformLabel(selectedPlatform)}</span>
          </span>
          <span aria-hidden="true" className="text-lg text-[#c24b61]">＋</span>
        </summary>
        <form action="/api/publishing/platform-products/claims" method="post" className="border-t border-[#e2cfd0] p-5 sm:p-6">
          <input type="hidden" name="platform" value={selectedPlatform} />
          <input type="hidden" name="returnPlatform" value={selectedPlatform} />
          {products.length ? (
            <fieldset>
              <legend className="text-sm font-semibold">选择要领取的商品</legend>
              <p className="mt-1 text-xs leading-5 text-[#835c71]">领取后可先编辑平台通用内容，不会立即生成店铺草稿。</p>
              <div className="mt-4 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                {products.map((product) => {
                  const imageUrl = product.imageResourceRef
                    ? assetUrl(product.sourceProductId, product.imageResourceRef)
                    : null;
                  return (
                    <label key={product.sourceProductId} className={`flex cursor-pointer items-center gap-3 rounded-xl border p-3 transition-colors ${
                      selectedIds.has(product.sourceProductId)
                        ? "border-[#c24b61] bg-[#fff0e7]"
                        : "border-[#e2cfd0] bg-[#fffaf7] hover:border-[#cbaeb5]"
                    }`}>
                      <input
                        type="checkbox"
                        name="sourceProductId"
                        value={product.sourceProductId}
                        checked={selectedIds.has(product.sourceProductId)}
                        onChange={() => setSelected((current) => current.includes(product.sourceProductId)
                          ? current.filter((id) => id !== product.sourceProductId)
                          : [...current, product.sourceProductId])}
                        className="accent-[#c24b61]"
                      />
                      {imageUrl ? <ProductImage src={imageUrl} alt="" compact /> : <ImagePlaceholder compact />}
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-[#351b35]">{product.title}</span>
                        <span className="mt-1 block truncate font-mono text-[11px] text-[#835c71]">{product.sourcePlatform} / {product.sourceProductCode}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ) : (
            <p className="rounded-xl bg-[#fff0e7] px-4 py-5 text-sm text-[#835c71]">当前平台没有新的可领取商品。</p>
          )}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#e2cfd0] pt-4">
            <p className="text-sm font-medium text-[#5d3a5a]">选择 {selected.length} 件</p>
            <button disabled={!selected.length} className={primaryButtonClass}>确认领取</button>
          </div>
        </form>
      </details>
    </section>
  );
}

export function PlatformProductPool({
  products,
  stores,
  selectedPlatform,
}: {
  products: PlatformProduct[];
  stores: Store[];
  selectedPlatform: string;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const visibleProducts = products.filter((product) => {
    const haystack = [
      product.content.title?.value,
      product.content.sourceTitle,
      product.sourceProductId,
    ].join(" ").toLocaleLowerCase();
    return haystack.includes(query.trim().toLocaleLowerCase());
  });
  const pageCount = Math.max(1, Math.ceil(visibleProducts.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageProducts = visibleProducts.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  if (!products.length) {
    return (
      <section className="mt-6 rounded-2xl border border-dashed border-[#cbaeb5] bg-white px-6 py-14 text-center">
        <p className="text-lg font-semibold">还没有已领取商品</p>
        <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-[#835c71]">从下方领取新商品。领取后会显示在这里，可先修改平台内容再派发到店铺。</p>
      </section>
    );
  }

  return (
    <section className="mt-6 overflow-hidden rounded-2xl border border-[#e2cfd0] bg-white">
      <header className="flex flex-col gap-4 border-b border-[#e2cfd0] px-5 py-5 sm:flex-row sm:items-end sm:justify-between sm:px-6">
        <div>
          <div className="flex items-center gap-3">
            <h2 className="text-xl font-semibold">已领取商品</h2>
            <span className="rounded-full bg-[#efd6d5] px-2.5 py-1 text-xs font-semibold text-[#7b283a]">{products.length} 件</span>
          </div>
          <p className="mt-2 text-sm text-[#835c71]">选择商品后修改平台通用内容。保存不会覆盖已经生成的店铺草稿。</p>
        </div>
        <label className="w-full sm:w-64">
          <span className="sr-only">搜索已领取商品</span>
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setPage(1);
            }}
            placeholder="搜索标题或来源 ID"
            className={inputClass}
          />
        </label>
      </header>

      {visibleProducts.length ? <>
        <div className="overflow-x-auto">
          <table aria-label="已领取商品列表" className="w-full min-w-[980px] border-collapse text-left text-sm">
            <thead className="bg-[#fff0e7] text-xs text-[#835c71]">
              <tr>
                <th scope="col" className="w-24 px-5 py-3 font-medium">商品图</th>
                <th scope="col" className="min-w-80 px-3 py-3 font-medium">平台商品内容</th>
                <th scope="col" className="min-w-56 px-3 py-3 font-medium">来源商品</th>
                <th scope="col" className="w-32 px-3 py-3 font-medium">销售规格</th>
                <th scope="col" className="w-28 px-3 py-3 font-medium">修订</th>
                <th scope="col" className="w-24 px-5 py-3 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {pageProducts.map((product) => <ProductTableRow
                key={product.platformProductId}
                product={product}
              />)}
            </tbody>
          </table>
        </div>
        <footer className="flex flex-col gap-3 border-t border-[#e2cfd0] px-5 py-4 text-xs sm:flex-row sm:items-center sm:justify-between">
          <label className="flex items-center gap-2 text-[#835c71]">每页显示
            <select
              value={pageSize}
              onChange={(event) => {
                setPageSize(Number(event.currentTarget.value));
                setPage(1);
              }}
              className="rounded-xl border border-[#cbaeb5] bg-white px-3 py-2 text-[#351b35]"
            >
              {[20, 50, 100].map((size) => <option key={size} value={size}>{size} 条 / 页</option>)}
            </select>
          </label>
          <div className="flex items-center justify-between gap-3 sm:justify-end">
            <span className="text-[#835c71]">第 {currentPage} / {pageCount} 页，共 {visibleProducts.length} 件</span>
            <button type="button" disabled={currentPage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))} className={paginationButtonClass}>上一页</button>
            <button type="button" disabled={currentPage >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))} className={paginationButtonClass}>下一页</button>
          </div>
        </footer>
      </> : <p className="px-6 py-14 text-center text-sm text-[#835c71]">没有匹配的已领取商品。</p>}
    </section>
  );
}

function ProductTableRow({ product }: { product: PlatformProduct }) {
  const media = product.content.media?.[0]?.sourceAssetRef;
  const title = product.content.title?.value || product.content.sourceTitle || product.sourceProductId;
  const skus = product.content.skus ?? [];
  const enabledSkuCount = skus.filter((sku) => sku.enabled !== false).length;
  return (
    <tr className="border-t border-[#e2cfd0] align-middle hover:bg-[#fffaf7]">
      <td className="px-5 py-4">{media ? <ProductImage src={assetUrl(product.sourceProductId, media)} alt="" /> : <ImagePlaceholder />}</td>
      <td className="px-3 py-4">
        <p className="line-clamp-2 font-semibold leading-5 text-[#351b35]">{title}</p>
        <p className="mt-1 line-clamp-1 text-xs text-[#835c71]">来源标题：{product.content.sourceTitle || "未提供"}</p>
      </td>
      <td className="px-3 py-4">
        <p className="text-xs font-medium">{platformLabel(product.platform)}</p>
        <p className="mt-1 max-w-60 truncate font-mono text-[11px] text-[#835c71]">{product.sourceProductId}</p>
      </td>
      <td className="px-3 py-4">
        <p className="text-xs font-medium">{enabledSkuCount} / {skus.length} 个启用</p>
        <span className="mt-1.5 inline-block rounded-full bg-[#b9d59f] px-2 py-0.5 text-[11px] font-semibold text-[#244332]">已领取</span>
      </td>
      <td className="px-3 py-4 font-mono text-xs text-[#835c71]">v{product.version}</td>
      <td className="px-5 py-4 text-right">
        <Link href={`/collection/products/${encodeURIComponent(product.sourceProductId)}?platformProductId=${encodeURIComponent(product.platformProductId)}&platform=${encodeURIComponent(product.platform)}`} className="inline-block rounded-full border border-[#c24b61] bg-white px-4 py-2 text-xs font-semibold text-[#7b283a] hover:bg-[#fff0e7] active:translate-y-px">编辑</Link>
      </td>
    </tr>
  );
}

export function PlatformProductEditor({ product, stores, selectedPlatform }: { product: PlatformProduct; stores: Store[]; selectedPlatform: string }) {
  const eligibleStores = stores.filter((store) => store.platform === product.platform);
  const skus = product.content.skus ?? [];
  const sourceProduct = product.sourceProduct;
  const imageRef = sourceProduct?.resources.find((resource) => resource.kind === "image" && resource.role === "main")?.resourceRef
    ?? sourceProduct?.resources.find((resource) => resource.kind === "image")?.resourceRef
    ?? product.content.media?.[0]?.sourceAssetRef;
  const sourceTitle = sourceProduct?.title.text || product.content.sourceTitle || "未提供来源标题";
  const imageCount = sourceProduct?.resources.filter((resource) => resource.kind === "image").length;
  const videoCount = sourceProduct?.resources.filter((resource) => resource.kind === "video").length;

  return (
    <article className="min-w-0 p-5 sm:p-6 lg:p-8">
      <header className="flex flex-col gap-4 border-b border-[#e2cfd0] pb-5 sm:flex-row sm:items-start">
        {imageRef ? <ProductImage src={assetUrl(product.sourceProductId, imageRef)} alt={sourceTitle} large /> : <ImagePlaceholder large />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-[#b9d59f] px-2.5 py-1 text-xs font-semibold text-[#244332]">已领取</span>
            <span className="font-mono text-xs text-[#835c71]">当前修订 v{product.version}</span>
          </div>
          <h3 className="mt-3 text-lg font-semibold leading-6">{product.content.title?.value || sourceTitle}</h3>
          <p className="mt-1 line-clamp-2 text-xs leading-5 text-[#835c71]">来源标题：{sourceTitle}</p>
          <p className="mt-2 font-mono text-[11px] text-[#835c71]">{platformLabel(product.platform)} / {product.sourceProductId}</p>
        </div>
      </header>

      <form action={`/api/publishing/platform-products/${encodeURIComponent(product.platformProductId)}/revisions`} method="post" className="pt-6">
        <input type="hidden" name="returnPlatform" value={selectedPlatform} />
        {sourceProduct ? <section aria-labelledby="source-product-overview" className="border-b border-[#e2cfd0] pb-6">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-[#c24b61]">来源商品</p>
              <h4 id="source-product-overview" className="mt-1 text-base font-semibold">商品原始信息</h4>
            </div>
            <span className="text-xs text-[#835c71]">只读，不会随平台编辑而改变</span>
          </div>
          <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
            <SourceInfo label="采购参考价" value={sourceProduct.purchasePrice ? formatMoney(sourceProduct.purchasePrice.money.amount, sourceProduct.purchasePrice.money.currency) : "暂未获得可靠价格"} />
            <SourceInfo label="来源类目" value={sourceProduct.source.sourceCategory?.path.join(" / ") ?? "未识别"} />
            <SourceInfo label="可售规格" value={`${skus.length} 个组合`} />
            <SourceInfo label="本地素材" value={`${imageCount ?? 0} 张图片，${videoCount ?? 0} 个视频`} />
          </dl>
        </section> : null}

        <PurchasableSkuSelector sourceProduct={sourceProduct} skus={skus} />

        <fieldset>
          <legend className="text-base font-semibold">商品内容</legend>
          <p className="mt-1 text-xs leading-5 text-[#835c71]">这些内容可复用于当前平台的多个店铺。</p>
          <label className={labelClass}>
            英文标题
            <input name="title" defaultValue={product.content.title?.value ?? ""} required className={inputClass} />
          </label>
          <label className={labelClass}>
            英文描述
            <textarea name="description" defaultValue={product.content.description?.value ?? ""} rows={5} className={`${inputClass} resize-y leading-6`} />
          </label>
        </fieldset>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#e2cfd0] pt-5">
          <p className="text-xs text-[#835c71]">保存将创建新的不可变修订。</p>
          <button className={primaryButtonClass}>保存商品内容</button>
        </div>
      </form>

      <form action={`/api/publishing/platform-products/${encodeURIComponent(product.platformProductId)}/placements`} method="post" className="mt-8 rounded-xl bg-[#351b35] p-5 text-[#fffaf7]">
        <h4 className="text-sm font-semibold">派发到店铺</h4>
        <p className="mt-1 text-xs leading-5 text-[#efd6d5]">使用当前修订生成独立的店铺草稿。</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
          <label className="text-xs font-medium">
            目标店铺
            <select name="storeId" required className={darkInputClass}>
              <option value="">选择店铺</option>
              {eligibleStores.map((store) => <option key={store.storeId} value={store.storeId}>{store.name}</option>)}
            </select>
          </label>
          <label className="text-xs font-medium">
            末级类目 ID
            <input name="categoryId" placeholder="已有映射可留空" className={darkInputClass} />
          </label>
          <button disabled={!eligibleStores.length} className="min-h-10 whitespace-nowrap rounded-full bg-[#fffaf7] px-4 py-2.5 text-xs font-semibold text-[#351b35] transition-transform active:translate-y-px disabled:cursor-not-allowed disabled:opacity-40">生成店铺草稿</button>
        </div>
        {!eligibleStores.length ? <p className="mt-3 text-xs text-[#ffc8b4]">当前平台还没有可用店铺，请先到店铺管理中添加。</p> : null}
      </form>
    </article>
  );
}

function PurchasableSkuSelector({
  sourceProduct,
  skus,
}: {
  sourceProduct: PlatformProduct["sourceProduct"];
  skus: NonNullable<PlatformProduct["content"]["skus"]>;
}) {
  const sourceSkuById = new Map(sourceProduct?.variants.skus.map((sku) => [sku.sourceSkuId, sku]) ?? []);
  const axisByCode = new Map(sourceProduct?.variants.axes.map((axis) => [axis.code, axis]) ?? []);
  const [enabledSkuIds, setEnabledSkuIds] = useState(() => new Set(skus.filter((sku) => sku.enabled !== false).map((sku) => sku.sourceSkuId)));

  return <fieldset className="mb-6 border-b border-[#e2cfd0] pb-6">
    <legend className="text-base font-semibold">可采购规格</legend>
    <p className="mt-1 text-xs leading-5 text-[#835c71]">选择要保留到平台商品池的实际规格组合。来源商品数据保持只读。</p>
    {skus.length ? <div className="mt-4 grid gap-2 sm:grid-cols-2">
      {skus.map((sku) => {
        const sourceSku = sourceSkuById.get(sku.sourceSkuId);
        const selectionLabel = sourceSku?.selections.map((selection) => {
          const axis = axisByCode.get(selection.axisCode);
          const value = axis?.values.find((item) => item.valueId === selection.valueId);
          return value?.label ?? selection.valueId;
        }).join(" / ") || sku.sourceSkuId;
        return <label key={sku.sourceSkuId} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
          enabledSkuIds.has(sku.sourceSkuId) ? "border-[#c24b61]/45 bg-[#fff0e7]" : "border-[#e2cfd0] bg-[#fffaf7] hover:border-[#cbaeb5]"
        }`}>
          <input type="hidden" name="skuSourceId" value={sku.sourceSkuId} />
          <input type="checkbox" name="enabledSkuId" value={sku.sourceSkuId} checked={enabledSkuIds.has(sku.sourceSkuId)} onChange={(event) => {
            const enabled = event.currentTarget.checked;
            setEnabledSkuIds((current) => {
              const next = new Set(current);
              if (enabled) next.add(sku.sourceSkuId);
              else next.delete(sku.sourceSkuId);
              return next;
            });
          }} className="mt-0.5 size-4 shrink-0 accent-[#c24b61]" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-[#351b35]">{selectionLabel}</span>
            <span className="mt-1 block font-mono text-[10px] text-[#835c71]">{sku.sourceSkuId}</span>
            <span className="sr-only">{sku.sourceSkuId} 平台规格名</span>
            <input name="skuName" defaultValue={sku.name ?? ""} placeholder="平台规格名（可选）" className={`${inputClass} mt-3`} />
          </span>
        </label>;
      })}
    </div> : <p className="mt-4 rounded-xl bg-[#fff0e7] px-4 py-3 text-sm text-[#835c71]">这个商品没有可选择的 SKU。</p>}
  </fieldset>;
}

function SourceInfo({ label, value }: { label: string; value: string }) {
  return <div className="rounded-xl bg-[#fff0e7] px-3 py-3">
    <dt className="text-xs text-[#835c71]">{label}</dt>
    <dd className="mt-1 break-words text-sm font-medium text-[#351b35]">{value}</dd>
  </div>;
}

function ImagePlaceholder({ compact = false, large = false }: { compact?: boolean; large?: boolean }) {
  const size = compact ? "size-12" : large ? "size-24" : "size-16";
  return <span aria-label="暂无商品图" className={`grid ${size} shrink-0 place-items-center rounded-lg border border-dashed border-[#cbaeb5] bg-white text-[10px] text-[#835c71]`}>暂无图</span>;
}

function ProductImage({ src, alt, compact = false, large = false }: { src: string; alt: string; compact?: boolean; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <ImagePlaceholder compact={compact} large={large} />;
  const size = compact ? "size-12" : large ? "size-24" : "size-16";
  return <img src={src} alt={alt} onError={() => setFailed(true)} className={`${size} shrink-0 rounded-lg border border-[#e2cfd0] object-cover`} />;
}

function assetUrl(sourceProductId: string, resourceRef: string) {
  return `/api/collection/shared-products/${encodeURIComponent(sourceProductId)}/assets?ref=${encodeURIComponent(resourceRef)}`;
}

const inputClass = "mt-2 block min-h-10 w-full rounded-xl border border-[#cbaeb5] bg-white px-3 py-2.5 text-sm text-[#351b35] outline-none placeholder:text-[#835c71] focus:border-[#c24b61] focus:ring-2 focus:ring-[#c24b61]/20";
const darkInputClass = "mt-2 block min-h-10 w-full rounded-xl border border-white/20 bg-[#4b2c4b] px-3 py-2.5 text-sm text-[#fffaf7] outline-none placeholder:text-[#efd6d5] focus:border-[#ffc8b4] focus:ring-2 focus:ring-[#ffc8b4]/30";
const labelClass = "mt-5 block text-xs font-medium text-[#5d3a5a]";
const primaryButtonClass = "whitespace-nowrap rounded-full bg-[#c24b61] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#a93750] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-40";
const paginationButtonClass = "rounded-full border border-[#cbaeb5] bg-white px-3 py-2 font-semibold text-[#351b35] hover:bg-[#fff0e7] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-40";

function platformLabel(platform: string) {
  return platform === "shein-us-marketplace" ? "SHEIN US Marketplace" : platform;
}

function formatMoney(amount: string, currency: string) {
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(Number(amount));
}
