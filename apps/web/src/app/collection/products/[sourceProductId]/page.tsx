import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PlatformProductSpecSelector } from "@/components/platform-product-spec-selector";
import {
  ClaimedProductMedia,
  MediaColumn,
  SkuMediaColumn,
} from "@/components/collection/product-media-sections";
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
      <main className="min-h-[calc(100dvh-3rem)] bg-[var(--bg-canvas)] px-5 py-10 text-[var(--text-primary)]">
        <Card className="mx-auto max-w-3xl p-8">
          <h1 className="text-2xl font-semibold">无法读取采集商品</h1>
          <p className="mt-3 text-sm text-[var(--text-secondary)]">商品不存在，或采集服务当前不可用。</p>
          <Link href="/collection" prefetch={false} className={`${buttonVariants({ variant: "primary" })} mt-6`}>
            返回采集工作台
          </Link>
        </Card>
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
  const weight = product.package?.weightGrams
    ? `${product.package.weightGrams} g`
    : sourceAttributeValue(product.attributes, ["商品重量", "单件重量", "单件重", "毛重", "净重", "重量", "weight"]);
  const dimensions = product.package?.dimensionsCm;
  const dimensionsText = dimensions
    ? `${dimensions.length} × ${dimensions.width} × ${dimensions.height} cm`
    : undefined;
  const volumeCubicCm = product.package?.volumeCubicCm;
  const volume = volumeCubicCm
    ? `${volumeCubicCm} cm³`
    : sourceAttributeValue(product.attributes, ["商品体积", "包装体积", "体积", "volume"]);
  const skuPackageRows = product.variants.skus.flatMap((sku) => {
    if (!sku.package) return [];
    const labels = sku.selections.flatMap((selection) => skuLabels.get(selection.valueId) ?? []);
    return [{
      sourceSkuId: sku.sourceSkuId,
      label: labels.length ? labels.join(" / ") : sku.sourceSkuId,
      weightGrams: sku.package.weightGrams,
      dimensions: sku.package.dimensionsCm
        ? `${sku.package.dimensionsCm.length} × ${sku.package.dimensionsCm.width} × ${sku.package.dimensionsCm.height}`
        : undefined,
      volumeCubicCm: sku.package.volumeCubicCm,
    }];
  });
  const mainImage = mainImages[0] ?? images[0];
  const mediaUrl = mainImage
    ? `/api/collection/shared-products/${encodeURIComponent(product.sourceProductId)}/assets?ref=${encodeURIComponent(mainImage.resourceRef)}`
    : undefined;

  return (
    <main className="min-h-[calc(100dvh-3.25rem)] bg-[var(--bg-canvas)] px-4 py-5 text-[var(--text-primary)] sm:px-6 sm:py-6 lg:px-7">
      <div className="mx-auto max-w-[1200px]">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-default)] pb-4">
          <Link href={isClaimedProductView ? "/publishing/drafts" : "/shared-products"} prefetch={false} className="text-xs font-medium text-[var(--accent-primary)] hover:underline">← {isClaimedProductView ? "返回发布草稿" : "返回共享商品池"}</Link>
          <p className="font-mono text-xs text-[var(--text-muted)]">采集于 {formatDate(product.collectedAt)}</p>
        </header>

        <section className="mt-6 overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)] lg:grid lg:grid-cols-[minmax(0,1.1fr)_minmax(360px,.9fr)]">
          <div className="bg-[var(--bg-subtle)]">
            {mediaUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={mediaUrl} alt={`原图：${product.title.text}`} className="aspect-[4/3] size-full object-cover lg:aspect-auto lg:min-h-[480px]" />
            ) : <div className="grid aspect-[4/3] place-items-center p-6 text-center text-sm text-[var(--text-muted)]">没有可用的本地图片</div>}
          </div>
          <div className="flex flex-col p-6 sm:p-8">
            <div className="flex flex-wrap gap-2"><StatusPill>{platformLabel(product.source.platform)}</StatusPill><StatusPill>{product.source.sourceCategory?.name ?? "来源类目待确认"}</StatusPill></div>
            <h1 className="mt-4 text-2xl font-semibold leading-snug tracking-tight text-[var(--text-primary)] sm:text-3xl">{product.title.text}</h1>
            <div className="mt-6 border-y border-[var(--border-default)] py-4">
              <p className="text-xs font-semibold text-[var(--text-muted)]">采购参考价</p>
              {product.purchasePrice ? <><p className="mt-1 font-mono text-3xl font-bold tracking-tight text-[var(--text-primary)]">{formatMoney(product.purchasePrice.money.amount, product.purchasePrice.money.currency)}</p><p className="mt-1.5 text-xs text-[var(--text-muted)]">当前可采购规格中的最高单件价</p></> : <EmptyValue text="暂未获得可靠的采购价格" />}
            </div>
            <dl className="mt-4 divide-y divide-[var(--border-cell)]">
              <DataLine label="来源类目" value={product.source.sourceCategory?.path.join(" / ") ?? "未识别"} />
              <DataLine label="商品重量" value={weight ?? "未提供"} />
              <DataLine label="长 × 宽 × 高" value={dimensionsText ?? "未提供"} />
              <DataLine label="商品体积" value={volume ?? "未提供"} />
              <DataLine label="可售规格" value={`${sellableSkus.length} 个组合`} />
              <DataLine label="本地原图" value={`${images.length} 张图片，${videos.length} 个视频`} />
            </dl>
            {product.source.canonicalUrl ? <a className="mt-auto pt-6 text-sm font-semibold text-[var(--accent-primary)] underline underline-offset-4 hover:text-[var(--accent-primary-hover)]" href={product.source.canonicalUrl} target="_blank" rel="noreferrer">在来源平台查看商品 ↗</a> : null}
          </div>
        </section>

        {isClaimedProductView && platformProduct ? <PlatformProductSpecSelector
          platformProduct={platformProduct}
          variants={product.variants}
          returnPath={returnPath}
        /> : <section className="mt-8 border-t border-[var(--border-default)] pt-6">
          <div><p className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">规格与采购</p><h2 className="mt-1 text-xl font-semibold">可采购规格</h2></div>
          <div className="mt-4 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-card)]">
            {product.variants.axes.length ? <div className="space-y-5">{product.variants.axes.map((axis, index) => <div key={axis.code}><p className="text-sm font-semibold">{axis.name ?? `规格 ${index + 1}`}</p><div className="mt-2.5 flex flex-wrap gap-2">{axis.values.map((value) => <StatusPill key={value.valueId}>{value.label}</StatusPill>)}</div></div>)}</div> : <EmptyValue text="没有可用规格" />}
          </div>
        </section>}

        {skuPackageRows.length ? <section className="mt-8 border-t border-[var(--border-default)] pt-6">
          <div className="max-w-3xl"><p className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">包装信息</p><h2 className="mt-1 text-xl font-semibold">逐 SKU 的件重尺</h2><p className="mt-1.5 text-sm leading-6 text-[var(--text-secondary)]">来自来源页面的商品件重尺，可直接用于目标平台的包装字段。</p></div>
          <div className="mt-4 overflow-x-auto rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)]">
            <table className="w-full min-w-[34rem] text-left">
              <thead><tr><th className="px-5 py-3">规格</th><th className="px-5 py-3">重量(g)</th><th className="px-5 py-3">长 × 宽 × 高(cm)</th><th className="px-5 py-3">体积(cm³)</th></tr></thead>
              <tbody className="text-sm">{skuPackageRows.map((row) => <tr key={row.sourceSkuId}><td className="px-5 py-3">{row.label}</td><td className="px-5 py-3">{row.weightGrams ?? "—"}</td><td className="px-5 py-3">{row.dimensions ?? "—"}</td><td className="px-5 py-3">{row.volumeCubicCm ?? "—"}</td></tr>)}</tbody>
            </table>
          </div>
        </section> : null}

        <section className="mt-8 border-t border-[var(--border-default)] pt-6">
          <div className="max-w-3xl"><p className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">来源参数</p><h2 className="mt-1 text-xl font-semibold">商品的来源信息</h2><p className="mt-1.5 text-sm leading-6 text-[var(--text-secondary)]">来源商品编号：<span className="font-mono text-xs text-[var(--text-primary)]">{product.source.productId}</span></p></div>
          <dl className="mt-4 max-w-3xl divide-y divide-[var(--border-cell)] rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-5 shadow-[var(--shadow-card)] sm:px-6">{readableAttributes(product.attributes).map((attribute) => <div key={`${attribute.name}-${attribute.value}`} className="grid gap-1 py-3 sm:grid-cols-[minmax(9rem,.42fr)_1fr] sm:gap-6"><dt className="text-xs text-[var(--text-muted)]">{attribute.name}</dt><dd className="min-w-0 break-words text-sm leading-6 text-[var(--text-primary)]">{attribute.value}</dd></div>)}</dl>
        </section>

        <section className="mt-8 border-t border-[var(--border-default)] pt-6">
          <p className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">本地媒体</p><h2 className="mt-1 text-xl font-semibold">已下载的商品素材</h2>
          {isClaimedProductView && platformProduct ? <ClaimedProductMedia
            product={product}
            platformProduct={platformProduct}
            mainImages={[...mainImages, ...galleryImages]}
            detailImages={detailImages}
            skuImageGroups={skuImageGroups}
          /> : <div className="mt-5 grid gap-6 lg:grid-cols-3">
              <MediaColumn title="主图区" resources={[...mainImages, ...galleryImages]} productId={product.sourceProductId} />
              <SkuMediaColumn groups={skuImageGroups} productId={product.sourceProductId} />
              <MediaColumn title="详情图" resources={detailImages} productId={product.sourceProductId} />
            </div>}
          {videos.length ? <div className="mt-6 max-w-3xl"><MediaColumn title="视频" resources={videos} productId={product.sourceProductId} /></div> : null}
        </section>
      </div>
    </main>
  );
}

function DataLine({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return <div className="flex items-baseline justify-between gap-4 py-2"><dt className="shrink-0 text-xs text-[var(--text-muted)]">{label}</dt><dd className={`text-right text-sm text-[var(--text-primary)] ${mono ? "font-mono text-xs" : ""}`}>{value}</dd></div>;
}

function StatusPill({ children }: { children: React.ReactNode }) {
  return <span className="rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-xs font-medium text-[var(--text-secondary)]">{children}</span>;
}

function EmptyValue({ text }: { text: string }) {
  return <p className="text-sm text-[var(--text-muted)]">{text}</p>;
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

function sourceAttributeValue(
  attributes: Array<{ name: string; value: string }>,
  names: string[],
): string | undefined {
  const valuesByName = new Map(attributes.map((attribute) => [normalizeAttributeName(attribute.name), attribute.value.trim()]));
  return names.map(normalizeAttributeName).map((name) => valuesByName.get(name)).find(Boolean);
}

function normalizeAttributeName(name: string): string {
  return name.toLocaleLowerCase().replaceAll(/[\s_()-]/g, "");
}
