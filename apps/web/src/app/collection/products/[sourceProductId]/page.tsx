import Link from "next/link";
import { PlatformProductMediaClassifier } from "@/components/platform-product-media-classifier";
import { PlatformProductSpecSelector } from "@/components/platform-product-spec-selector";
import { loadCollectionProduct } from "@/lib/collection-service-client";
import { loadPlatformProduct } from "@/lib/publishing-service-client";

export const dynamic = "force-dynamic";

export default async function CollectionProductPage({
  params,
  searchParams,
}: {
  params: Promise<{ sourceProductId: string }>;
  searchParams: Promise<{ platformProductId?: string; platform?: string }>;
}) {
  const { sourceProductId } = await params;
  const query = await searchParams;
  const loaded = await loadCollectionProduct(sourceProductId);
  if (!loaded) {
    return (
      <main className="garden-page min-h-[100dvh] bg-[#f9f0ed] px-5 py-12 text-[#351b35]">
        <div className="mx-auto max-w-3xl rounded-[1.8rem] border border-[#e2cfd0] bg-white p-8">
          <h1 className="text-2xl font-semibold">无法读取采集商品</h1>
          <p className="mt-3 text-sm text-[#835c71]">商品不存在，或采集服务当前不可用。</p>
          <Link href="/collection" className="mt-6 inline-block rounded-full bg-[#c24b61] px-4 py-2 text-sm text-white">返回采集工作台</Link>
        </div>
      </main>
    );
  }

  const { product } = loaded;
  const platformProduct = query.platformProductId
    ? await loadPlatformProduct(query.platformProductId)
    : undefined;
  const isClaimedProductView = platformProduct?.sourceProductId === sourceProductId;
  const returnPath = `/collection/products/${encodeURIComponent(sourceProductId)}?platformProductId=${encodeURIComponent(query.platformProductId ?? "")}&platform=${encodeURIComponent(query.platform ?? platformProduct?.platform ?? "")}`;
  const images = product.resources.filter((resource) => resource.kind === "image");
  const videos = product.resources.filter((resource) => resource.kind === "video");
  const mainImages = images.filter((resource) => resource.role === "main");
  const skuLabels = new Map(product.variants.axes.flatMap((axis) =>
    axis.values.map((value) => [value.valueId, value.label] as const),
  ));
  const skuImageGroups = [...images
    .filter((image) => image.role === "sku" && image.skcId)
    .reduce((groups, resource) => {
      const skcId = resource.skcId!;
      const current = groups.get(skcId) ?? [];
      current.push(resource);
      groups.set(skcId, current);
      return groups;
    }, new Map<string, typeof images>())]
    .map(([skcId, resources]) => ({
      skcId,
      label: skuLabels.get(skcId) ?? `SKC ${skcId}`,
      resources,
    }));
  const galleryImages = images.filter((resource) => resource.role === "gallery" || !resource.role);
  const detailImages = images.filter((resource) => resource.role === "detail");
  const sellableSkus = product.variants.skus.filter((sku) => sku.enabled);
  const mainImage = mainImages[0] ?? images[0];
  const mediaUrl = mainImage
    ? `/api/collection/shared-products/${encodeURIComponent(product.sourceProductId)}/assets?ref=${encodeURIComponent(mainImage.resourceRef)}`
    : undefined;

  return (
    <main className="garden-page min-h-[100dvh] bg-[#f9f0ed] px-4 py-7 text-[#351b35] sm:px-7 sm:py-10 lg:px-10">
      <div className="mx-auto max-w-[1180px]">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[#e2cfd0] pb-5">
          <Link href={isClaimedProductView ? "/publishing/platform-products" : "/shared-products"} className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c24b61]">← {isClaimedProductView ? "返回平台商品池" : "返回共享商品池"}</Link>
          <p className="font-mono text-[10px] tracking-[0.12em] text-[#835c71]">采集于 {formatDate(product.collectedAt)}</p>
        </header>

        <section className="mt-7 overflow-hidden rounded-[2rem] border border-[#e2cfd0] bg-[#fffaf7] lg:grid lg:grid-cols-[minmax(0,1.1fr)_minmax(360px,.9fr)]">
          <div className="bg-[#fff0e7]">
            {mediaUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={mediaUrl} alt={`原图：${product.title.text}`} className="aspect-[4/3] size-full object-cover lg:aspect-auto lg:min-h-[510px]" />
            ) : <div className="grid aspect-[4/3] place-items-center p-6 text-center text-sm text-[#835c71]">没有可用的本地图片</div>}
          </div>
          <div className="flex flex-col p-6 sm:p-9">
            <div className="flex flex-wrap gap-2"><StatusPill>{platformLabel(product.source.platform)}</StatusPill><StatusPill>{product.source.sourceCategory?.name ?? "来源类目待确认"}</StatusPill></div>
            <h1 className="mt-5 font-[Iowan_Old_Style,Songti_SC,serif] text-3xl leading-[1.05] tracking-[-0.045em] sm:text-5xl">{product.title.text}</h1>
            <div className="mt-8 border-y border-[#eadfdf] py-5">
              <p className="text-xs font-semibold text-[#7b283a]">采购参考价</p>
              {product.purchasePrice ? <><p className="mt-1 font-[Iowan_Old_Style,Songti_SC,serif] text-5xl tracking-[-0.05em]">{formatMoney(product.purchasePrice.money.amount, product.purchasePrice.money.currency)}</p><p className="mt-2 text-xs text-[#835c71]">当前可采购规格中的最高单件价</p></> : <EmptyValue text="暂未获得可靠的采购价格" />}
            </div>
            <dl className="mt-4 divide-y divide-[#eadfdf]">
              <DataLine label="来源类目" value={product.source.sourceCategory?.path.join(" / ") ?? "未识别"} />
              <DataLine label="可售规格" value={`${sellableSkus.length} 个组合`} />
              <DataLine label="本地原图" value={`${images.length} 张图片，${videos.length} 个视频`} />
            </dl>
            {product.source.canonicalUrl ? <a className="mt-auto pt-6 text-sm font-semibold text-[#c24b61] underline underline-offset-4" href={product.source.canonicalUrl} target="_blank" rel="noreferrer">在来源平台查看商品 ↗</a> : null}
          </div>
        </section>

        {isClaimedProductView && platformProduct ? <>
          <PlatformProductSpecSelector
            platformProduct={platformProduct}
            variants={product.variants}
            returnPath={returnPath}
          />
          <PlatformProductMediaClassifier
            platformProduct={platformProduct}
            images={images}
            variants={{ axes: product.variants.axes }}
            returnPath={returnPath}
          />
        </> : <section className="mt-10 border-t-2 border-[#351b35] pt-5">
          <div><p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c24b61]">规格与采购</p><h2 className="mt-2 text-2xl font-semibold">可采购规格</h2></div>
          <div className="mt-6 border-y border-[#e2cfd0] py-5">
            {product.variants.axes.length ? <div className="space-y-6">{product.variants.axes.map((axis, index) => <div key={axis.code}><p className="text-sm font-semibold">{axis.name ?? `规格 ${index + 1}`}</p><div className="mt-3 flex flex-wrap gap-2">{axis.values.map((value) => <StatusPill key={value.valueId}>{value.label}</StatusPill>)}</div></div>)}</div> : <EmptyValue text="没有可用规格" />}
          </div>
        </section>}

        <section className="mt-10 border-t border-[#e2cfd0] pt-6">
          <div className="max-w-3xl"><p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c24b61]">来源参数</p><h2 className="mt-2 text-2xl font-semibold">商品的来源信息</h2><p className="mt-3 text-sm leading-6 text-[#835c71]">来源商品编号：<span className="font-mono text-xs text-[#351b35]">{product.source.productId}</span></p></div>
          <dl className="mt-6 max-w-3xl divide-y divide-[#e2cfd0] rounded-2xl border border-[#e2cfd0] bg-[#fffaf7] px-5 sm:px-7">{readableAttributes(product.attributes).map((attribute) => <div key={`${attribute.name}-${attribute.value}`} className="grid gap-1 py-3 sm:grid-cols-[minmax(9rem,.42fr)_1fr] sm:gap-6"><dt className="text-xs text-[#835c71]">{attribute.name}</dt><dd className="min-w-0 break-words text-sm leading-6 text-[#351b35]">{attribute.value}</dd></div>)}</dl>
        </section>

        <section className="mt-10 border-t-2 border-[#351b35] pt-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c24b61]">本地媒体</p><h2 className="mt-2 text-2xl font-semibold">已下载的商品素材</h2>
          <div className="mt-6 grid gap-8 lg:grid-cols-3">
            <MediaColumn title="主图区" resources={[...mainImages, ...galleryImages]} productId={product.sourceProductId} />
            <SkuMediaColumn groups={skuImageGroups} productId={product.sourceProductId} />
            <MediaColumn title="详情图" resources={detailImages} productId={product.sourceProductId} />
          </div>
          {videos.length ? <div className="mt-8 max-w-3xl"><MediaColumn title="视频" resources={videos} productId={product.sourceProductId} /></div> : null}
        </section>
      </div>
    </main>
  );
}

function SkuMediaColumn({
  groups,
  productId,
}: {
  groups: Array<{
    skcId: string;
    label: string;
    resources: Array<{ resourceId: string; resourceRef: string; kind: "image" | "video" }>;
  }>;
  productId: string;
}) {
  const count = groups.reduce((total, group) => total + group.resources.length, 0);
  return <article className="border-t border-[#e2cfd0] pt-4">
    <h3 className="font-semibold">按 SKC 分类的图片 <span className="font-mono text-xs text-[#c24b61]">({count})</span></h3>
    {groups.length ? <div className="mt-3 space-y-5">
      {groups.map((group) => <section key={group.skcId}>
        <p className="text-xs font-semibold text-[#835c71]">{group.label}</p>
        <p className="mt-1 font-mono text-[10px] text-[#835c71]">SKC：{group.skcId}</p>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {group.resources.map((resource) => {
            const href = `/api/collection/shared-products/${encodeURIComponent(productId)}/assets?ref=${encodeURIComponent(resource.resourceRef)}`;
            return <a key={resource.resourceId} href={href} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border border-[#e2cfd0] bg-[#fffaf7] hover:border-[#c24b61]">
              <img src={href} alt={`${group.label}：${resource.resourceId}`} className="aspect-square size-full object-cover" />
            </a>;
          })}
        </div>
      </section>)}
    </div> : <p className="mt-3 text-xs text-[#835c71]">来源页未提供规格缩略图</p>}
  </article>;
}

function MediaColumn({
  title,
  resources,
  productId,
}: {
  title: string;
  resources: Array<{ resourceId: string; resourceRef: string; kind: "image" | "video"; role: "main" | "gallery" | "sku" | "detail" | null; skcId: string | null }>;
  productId: string;
}) {
  return <article className="border-t border-[#e2cfd0] pt-4">
    <h3 className="font-semibold">{title} <span className="font-mono text-xs text-[#c24b61]">({resources.length})</span></h3>
    {resources.length ? <div className="mt-3 grid grid-cols-3 gap-2">
      {resources.map((resource) => {
        const href = `/api/collection/shared-products/${encodeURIComponent(productId)}/assets?ref=${encodeURIComponent(resource.resourceRef)}`;
        return <a key={resource.resourceRef} href={href} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border border-[#e2cfd0] bg-[#fffaf7] hover:border-[#c24b61]">
          {resource.kind === "image"
            ? <img src={href} alt={`${title}：${resource.resourceId}`} className="aspect-square size-full object-cover" />
            : <span className="flex aspect-square items-center justify-center px-2 text-center text-xs text-[#835c71]">视频 ↗</span>}
        </a>;
      })}
    </div> : <p className="mt-3 text-xs text-[#835c71]">暂无文件</p>}
  </article>;
}

function DataLine({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return <div className="flex items-baseline justify-between gap-4 py-2"><dt className="shrink-0 text-xs text-[#835c71]">{label}</dt><dd className={`text-right text-sm text-[#351b35] ${mono ? "font-mono text-xs" : ""}`}>{value}</dd></div>;
}

function StatusPill({ children }: { children: React.ReactNode }) {
  return <span className="rounded-full border border-[#e2cfd0] bg-white px-2.5 py-1 text-xs text-[#5d3a5a]">{children}</span>;
}

function EmptyValue({ text }: { text: string }) {
  return <p className="text-sm text-[#835c71]">{text}</p>;
}

function platformLabel(platform: string): string {
  return platform === "1688" ? "1688" : platform === "shein" ? "SHEIN" : platform === "aliexpress" ? "AliExpress" : platform;
}

function formatMoney(amount: string, currency: string): string {
  return new Intl.NumberFormat("zh-CN", { style: "currency", currency, maximumFractionDigits: 2 }).format(Number(amount));
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function readableAttributes(attributes: Array<{ name: string; value: string }>) {
  return attributes.filter((attribute) => attribute.name.trim() && attribute.name !== "-" && attribute.value.trim() && !/^\d+(?:,\d+)*$/.test(attribute.name));
}
