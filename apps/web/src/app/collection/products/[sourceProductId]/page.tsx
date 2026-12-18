import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PlatformProductSpecSelector } from "@/components/platform-product-spec-selector";
import { loadCollectionProduct, type SharedProductDetails } from "@/lib/collection-service-client";
import {
  loadPlatformProduct,
  type PlatformProduct,
} from "@/lib/publishing-service-client";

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
    <main className="garden-page min-h-[100dvh] bg-[#f9f0ed] px-4 py-7 text-[#351b35] sm:px-7 sm:py-10 lg:px-10">
      <div className="mx-auto max-w-[1180px]">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[#e2cfd0] pb-5">
          <Link href={isClaimedProductView ? "/publishing/drafts" : "/shared-products"} className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c24b61]">← {isClaimedProductView ? "返回发布草稿" : "返回共享商品池"}</Link>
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
              <DataLine label="商品重量" value={weight ?? "未提供"} />
              <DataLine label="长 × 宽 × 高" value={dimensionsText ?? "未提供"} />
              <DataLine label="商品体积" value={volume ?? "未提供"} />
              <DataLine label="可售规格" value={`${sellableSkus.length} 个组合`} />
              <DataLine label="本地原图" value={`${images.length} 张图片，${videos.length} 个视频`} />
            </dl>
            {product.source.canonicalUrl ? <a className="mt-auto pt-6 text-sm font-semibold text-[#c24b61] underline underline-offset-4" href={product.source.canonicalUrl} target="_blank" rel="noreferrer">在来源平台查看商品 ↗</a> : null}
          </div>
        </section>

        {isClaimedProductView && platformProduct ? <PlatformProductSpecSelector
          platformProduct={platformProduct}
          variants={product.variants}
          returnPath={returnPath}
        /> : <section className="mt-10 border-t-2 border-[#351b35] pt-5">
          <div><p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c24b61]">规格与采购</p><h2 className="mt-2 text-2xl font-semibold">可采购规格</h2></div>
          <div className="mt-6 border-y border-[#e2cfd0] py-5">
            {product.variants.axes.length ? <div className="space-y-6">{product.variants.axes.map((axis, index) => <div key={axis.code}><p className="text-sm font-semibold">{axis.name ?? `规格 ${index + 1}`}</p><div className="mt-3 flex flex-wrap gap-2">{axis.values.map((value) => <StatusPill key={value.valueId}>{value.label}</StatusPill>)}</div></div>)}</div> : <EmptyValue text="没有可用规格" />}
          </div>
        </section>}

        {skuPackageRows.length ? <section className="mt-10 border-t border-[#e2cfd0] pt-6">
          <div className="max-w-3xl"><p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c24b61]">包装信息</p><h2 className="mt-2 text-2xl font-semibold">逐 SKU 的件重尺</h2><p className="mt-3 text-sm leading-6 text-[#835c71]">来自来源页面的商品件重尺，可直接用于目标平台的包装字段。</p></div>
          <div className="mt-6 overflow-x-auto rounded-2xl border border-[#e2cfd0] bg-[#fffaf7]">
            <table className="w-full min-w-[34rem] text-left">
              <thead className="border-b border-[#e2cfd0] text-xs text-[#835c71]"><tr><th className="px-5 py-3 font-medium">规格</th><th className="px-5 py-3 font-medium">重量(g)</th><th className="px-5 py-3 font-medium">长 × 宽 × 高(cm)</th><th className="px-5 py-3 font-medium">体积(cm³)</th></tr></thead>
              <tbody className="divide-y divide-[#eadfdf] text-sm">{skuPackageRows.map((row) => <tr key={row.sourceSkuId}><td className="px-5 py-3">{row.label}</td><td className="px-5 py-3">{row.weightGrams ?? "—"}</td><td className="px-5 py-3">{row.dimensions ?? "—"}</td><td className="px-5 py-3">{row.volumeCubicCm ?? "—"}</td></tr>)}</tbody>
            </table>
          </div>
        </section> : null}

        <section className="mt-10 border-t border-[#e2cfd0] pt-6">
          <div className="max-w-3xl"><p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c24b61]">来源参数</p><h2 className="mt-2 text-2xl font-semibold">商品的来源信息</h2><p className="mt-3 text-sm leading-6 text-[#835c71]">来源商品编号：<span className="font-mono text-xs text-[#351b35]">{product.source.productId}</span></p></div>
          <dl className="mt-6 max-w-3xl divide-y divide-[#e2cfd0] rounded-2xl border border-[#e2cfd0] bg-[#fffaf7] px-5 sm:px-7">{readableAttributes(product.attributes).map((attribute) => <div key={`${attribute.name}-${attribute.value}`} className="grid gap-1 py-3 sm:grid-cols-[minmax(9rem,.42fr)_1fr] sm:gap-6"><dt className="text-xs text-[#835c71]">{attribute.name}</dt><dd className="min-w-0 break-words text-sm leading-6 text-[#351b35]">{attribute.value}</dd></div>)}</dl>
        </section>

        <section className="mt-10 border-t-2 border-[#351b35] pt-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c24b61]">本地媒体</p><h2 className="mt-2 text-2xl font-semibold">已下载的商品素材</h2>
          {isClaimedProductView && platformProduct ? <ClaimedProductMedia
            product={product}
            platformProduct={platformProduct}
            mainImages={[...mainImages, ...galleryImages]}
            detailImages={detailImages}
            skuImageGroups={skuImageGroups}
          /> : <div className="mt-6 grid gap-8 lg:grid-cols-3">
              <MediaColumn title="主图区" resources={[...mainImages, ...galleryImages]} productId={product.sourceProductId} />
              <SkuMediaColumn groups={skuImageGroups} productId={product.sourceProductId} />
              <MediaColumn title="详情图" resources={detailImages} productId={product.sourceProductId} />
            </div>}
          {videos.length ? <div className="mt-8 max-w-3xl"><MediaColumn title="视频" resources={videos} productId={product.sourceProductId} /></div> : null}
        </section>
      </div>
    </main>
  );
}

function ClaimedProductMedia({
  product,
  platformProduct,
  mainImages,
  detailImages,
  skuImageGroups,
}: {
  product: SharedProductDetails;
  platformProduct: PlatformProduct;
  mainImages: SharedProductDetails["resources"];
  detailImages: SharedProductDetails["resources"];
  skuImageGroups: Array<{
    skcId: string;
    label: string;
    resources: SharedProductDetails["resources"];
  }>;
}) {
  const classification = platformProduct.content.mediaClassification;
  const colorAxis = product.variants.axes.find(isColorAxis);
  if (classification?.status !== "ready" || !colorAxis) {
    const message = !classification || classification.status === "pending"
      ? "图片正在按颜色归类，刷新页面后即可查看分组。"
      : classification.status === "unsupported"
        ? "来源商品缺少可用于归色的颜色规格或参考图，暂按原始区域展示。"
        : "部分图片无法读取，暂按原始区域展示。";
    return <>
      <div className="mt-6 rounded-2xl border border-[#e2cfd0] bg-[#fffaf7] px-5 py-4 text-sm text-[#835c71]">{message}</div>
      <div className="mt-6 grid gap-8 lg:grid-cols-3">
        <MediaColumn title="主图区" resources={mainImages} productId={product.sourceProductId} />
        <SkuMediaColumn groups={skuImageGroups} productId={product.sourceProductId} />
        <MediaColumn title="详情图" resources={detailImages} productId={product.sourceProductId} />
      </div>
    </>;
  }

  const colorByResourceId = new Map(platformProduct.content.media?.flatMap((media) =>
    media.sourceResourceId && media.colorValueId ? [[media.sourceResourceId, media.colorValueId] as const] : [],
  ));
  const platformSkuById = new Map((platformProduct.content.skus ?? []).map((sku) => [sku.sourceSkuId, sku]));
  const enabledColors = new Set(product.variants.skus.flatMap((sku) => {
    if (!platformSkuById.get(sku.sourceSkuId)?.enabled) return [];
    const valueId = sku.selections.find((selection) => selection.axisCode === colorAxis.code)?.valueId;
    return valueId ? [valueId] : [];
  }));

  return <div className="mt-6 divide-y divide-[#d9c3c8] border-y border-[#351b35]">
    {colorAxis.values.map((value) => {
      const references = skuImageGroups.find((group) => group.skcId === value.valueId)?.resources ?? [];
      const colorMainImages = mainImages.filter((resource) => colorByResourceId.get(resource.resourceId) === value.valueId);
      const colorDetailImages = detailImages.filter((resource) => colorByResourceId.get(resource.resourceId) === value.valueId);
      return <ColorMediaGroup
        key={value.valueId}
        label={value.label}
        colorValueId={value.valueId}
        enabled={enabledColors.has(value.valueId)}
        references={references}
        mainImages={colorMainImages}
        detailImages={colorDetailImages}
        productId={product.sourceProductId}
      />;
    })}
  </div>;
}

function ColorMediaGroup({
  label,
  colorValueId,
  enabled,
  references,
  mainImages,
  detailImages,
  productId,
}: {
  label: string;
  colorValueId: string;
  enabled: boolean;
  references: Array<{ resourceId: string; resourceRef: string; kind: "image" | "video" }>;
  mainImages: Array<{ resourceId: string; resourceRef: string; kind: "image" | "video"; role: "main" | "gallery" | "sku" | "detail" | null; skcId: string | null }>;
  detailImages: Array<{ resourceId: string; resourceRef: string; kind: "image" | "video"; role: "main" | "gallery" | "sku" | "detail" | null; skcId: string | null }>;
  productId: string;
}) {
  const reference = references[0];
  const referenceHref = reference
    ? `/api/collection/shared-products/${encodeURIComponent(productId)}/assets?ref=${encodeURIComponent(reference.resourceRef)}`
    : undefined;
  return <article className="grid gap-6 py-7 lg:grid-cols-[9.5rem_minmax(0,1fr)] lg:gap-8">
    <header className="lg:sticky lg:top-6 lg:self-start">
      {referenceHref ? <a href={referenceHref} target="_blank" rel="noreferrer" className="block w-24 overflow-hidden rounded-[1.4rem] border border-[#d9c3c8] bg-white transition hover:border-[#c24b61] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c24b61]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={referenceHref} alt={`${label}规格参考图`} className="aspect-square size-full object-cover" />
      </a> : <div className="grid aspect-square w-24 place-items-center rounded-[1.4rem] border border-dashed border-[#d9c3c8] text-center text-[10px] text-[#835c71]">无规格图</div>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <h3 className="font-[Iowan_Old_Style,Songti_SC,serif] text-xl font-semibold">{label}</h3>
        {!enabled ? <span className="rounded-full border border-[#d9c3c8] px-2 py-0.5 text-[10px] text-[#835c71]">未选采购</span> : null}
      </div>
      <p className="mt-1 font-mono text-[10px] text-[#835c71]">{colorValueId}</p>
      <p className="mt-2 text-xs text-[#835c71]">主图 {mainImages.length} · 详情图 {detailImages.length}</p>
    </header>
    <div className="grid min-w-0 gap-7 xl:grid-cols-2">
      <ColorMediaSection title="主图" resources={mainImages} productId={productId} />
      <ColorMediaSection title="详情图" resources={detailImages} productId={productId} />
    </div>
  </article>;
}

function ColorMediaSection({
  title,
  resources,
  productId,
}: {
  title: string;
  resources: Array<{ resourceId: string; resourceRef: string; kind: "image" | "video" }>;
  productId: string;
}) {
  return <section className="min-w-0">
    <h4 className="flex items-baseline gap-2 text-sm font-semibold">{title}<span className="font-mono text-[10px] text-[#c24b61]">({resources.length})</span></h4>
    {resources.length ? <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
      {resources.map((resource) => {
        const href = `/api/collection/shared-products/${encodeURIComponent(productId)}/assets?ref=${encodeURIComponent(resource.resourceRef)}`;
        return <a key={resource.resourceId} href={href} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border border-[#e2cfd0] bg-[#fffaf7] transition hover:border-[#c24b61] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c24b61]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={href} alt={`${title}：${resource.resourceId}`} className="aspect-square size-full object-cover" />
        </a>;
      })}
    </div> : <p className="mt-3 rounded-xl border border-dashed border-[#e2cfd0] px-4 py-6 text-center text-xs text-[#835c71]">这个颜色暂无{title}</p>}
  </section>;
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

function isColorAxis(axis: SharedProductDetails["variants"]["axes"][number]): boolean {
  return [axis.code, axis.name ?? ""].some((value) => {
    const normalized = value.toLocaleLowerCase().trim().replaceAll(/\s+/g, "");
    return /(^|[-_])(color|colour)([-_]|$)/.test(normalized) || normalized.includes("颜色") || normalized === "色";
  });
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
