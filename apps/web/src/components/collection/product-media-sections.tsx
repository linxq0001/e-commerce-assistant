import type { SharedProductDetails } from "@/lib/collection-service-client";
import type { PlatformProduct } from "@/lib/publishing-service-client";

export interface SkuImageGroup {
  skcId: string;
  label: string;
  resources: SharedProductDetails["resources"];
}

export function ClaimedProductMedia({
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
  skuImageGroups: SkuImageGroup[];
}) {
  const classification = platformProduct.content.mediaClassification;
  const colorAxis = product.variants.axes.find(isColorAxis);
  if (classification?.status !== "ready" || !colorAxis) {
    const message = !classification || classification.status === "pending"
      ? "图片正在按颜色归类，刷新页面后即可查看分组。"
      : classification.status === "unsupported"
        ? "来源商品缺少可用于归色的颜色规格或参考图，暂按原始区域展示。"
        : "部分图片无法读取，暂按原始区域展示。";
    return (
      <>
        <div className="mt-6 rounded-2xl border border-[#e2cfd0] bg-[#fffaf7] px-5 py-4 text-sm text-[#835c71]">{message}</div>
        <div className="mt-6 grid gap-8 lg:grid-cols-3">
          <MediaColumn title="主图区" resources={mainImages} productId={product.sourceProductId} />
          <SkuMediaColumn groups={skuImageGroups} productId={product.sourceProductId} />
          <MediaColumn title="详情图" resources={detailImages} productId={product.sourceProductId} />
        </div>
      </>
    );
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

  return (
    <div className="mt-6 divide-y divide-[#d9c3c8] border-y border-[#351b35]">
      {colorAxis.values.map((value) => {
        const references = skuImageGroups.find((group) => group.skcId === value.valueId)?.resources ?? [];
        const colorMainImages = mainImages.filter((resource) => colorByResourceId.get(resource.resourceId) === value.valueId);
        const colorDetailImages = detailImages.filter((resource) => colorByResourceId.get(resource.resourceId) === value.valueId);
        return (
          <ColorMediaGroup
            key={value.valueId}
            label={value.label}
            colorValueId={value.valueId}
            enabled={enabledColors.has(value.valueId)}
            references={references}
            mainImages={colorMainImages}
            detailImages={colorDetailImages}
            productId={product.sourceProductId}
          />
        );
      })}
    </div>
  );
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
  mainImages: SharedProductDetails["resources"];
  detailImages: SharedProductDetails["resources"];
  productId: string;
}) {
  const reference = references[0];
  const referenceHref = reference
    ? `/api/collection/shared-products/${encodeURIComponent(productId)}/assets?ref=${encodeURIComponent(reference.resourceRef)}`
    : undefined;
  return (
    <article className="grid gap-6 py-7 lg:grid-cols-[9.5rem_minmax(0,1fr)] lg:gap-8">
      <header className="lg:sticky lg:top-6 lg:self-start">
        {referenceHref ? (
          <a href={referenceHref} target="_blank" rel="noreferrer" className="block w-24 overflow-hidden rounded-[1.4rem] border border-[#d9c3c8] bg-white transition hover:border-[#c24b61] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c24b61]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={referenceHref} alt={`${label}规格参考图`} className="aspect-square size-full object-cover" />
          </a>
        ) : (
          <div className="grid aspect-square w-24 place-items-center rounded-[1.4rem] border border-dashed border-[#d9c3c8] text-center text-[10px] text-[#835c71]">无规格图</div>
        )}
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
    </article>
  );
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
  return (
    <section className="min-w-0">
      <h4 className="flex items-baseline gap-2 text-sm font-semibold">{title}<span className="font-mono text-[10px] text-[#c24b61]">({resources.length})</span></h4>
      {resources.length ? (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {resources.map((resource) => {
            const href = `/api/collection/shared-products/${encodeURIComponent(productId)}/assets?ref=${encodeURIComponent(resource.resourceRef)}`;
            return (
              <a key={resource.resourceId} href={href} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border border-[#e2cfd0] bg-[#fffaf7] transition hover:border-[#c24b61] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c24b61]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={href} alt={`${title}：${resource.resourceId}`} className="aspect-square size-full object-cover" />
              </a>
            );
          })}
        </div>
      ) : (
        <p className="mt-3 rounded-xl border border-dashed border-[#e2cfd0] px-4 py-6 text-center text-xs text-[#835c71]">这个颜色暂无{title}</p>
      )}
    </section>
  );
}

export function SkuMediaColumn({
  groups,
  productId,
}: {
  groups: SkuImageGroup[];
  productId: string;
}) {
  const count = groups.reduce((total, group) => total + group.resources.length, 0);
  return (
    <article className="border-t border-[#e2cfd0] pt-4">
      <h3 className="font-semibold">按 SKC 分类的图片 <span className="font-mono text-xs text-[#c24b61]">({count})</span></h3>
      {groups.length ? (
        <div className="mt-3 space-y-5">
          {groups.map((group) => (
            <section key={group.skcId}>
              <p className="text-xs font-semibold text-[#835c71]">{group.label}</p>
              <p className="mt-1 font-mono text-[10px] text-[#835c71]">SKC：{group.skcId}</p>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {group.resources.map((resource) => {
                  const href = `/api/collection/shared-products/${encodeURIComponent(productId)}/assets?ref=${encodeURIComponent(resource.resourceRef)}`;
                  return (
                    <a key={resource.resourceId} href={href} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border border-[#e2cfd0] bg-[#fffaf7] hover:border-[#c24b61]">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={href} alt={`${group.label}：${resource.resourceId}`} className="aspect-square size-full object-cover" />
                    </a>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <p className="mt-3 text-xs text-[#835c71]">来源页未提供规格缩略图</p>
      )}
    </article>
  );
}

export function MediaColumn({
  title,
  resources,
  productId,
}: {
  title: string;
  resources: SharedProductDetails["resources"];
  productId: string;
}) {
  return (
    <article className="border-t border-[#e2cfd0] pt-4">
      <h3 className="font-semibold">{title} <span className="font-mono text-xs text-[#c24b61]">({resources.length})</span></h3>
      {resources.length ? (
        <div className="mt-3 grid grid-cols-3 gap-2">
          {resources.map((resource) => {
            const href = `/api/collection/shared-products/${encodeURIComponent(productId)}/assets?ref=${encodeURIComponent(resource.resourceRef)}`;
            return (
              <a key={resource.resourceRef} href={href} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border border-[#e2cfd0] bg-[#fffaf7] hover:border-[#c24b61]">
                {resource.kind === "image"
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={href} alt={`${title}：${resource.resourceId}`} className="aspect-square size-full object-cover" />
                  : <span className="flex aspect-square items-center justify-center px-2 text-center text-xs text-[#835c71]">视频 ↗</span>}
              </a>
            );
          })}
        </div>
      ) : (
        <p className="mt-3 text-xs text-[#835c71]">暂无文件</p>
      )}
    </article>
  );
}

function isColorAxis(axis: SharedProductDetails["variants"]["axes"][number]): boolean {
  return [axis.code, axis.name ?? ""].some((value) => {
    const normalized = value.toLocaleLowerCase().trim().replaceAll(/\s+/g, "");
    return /(^|[-_])(color|colour)([-_]|$)/.test(normalized) || normalized.includes("颜色") || normalized === "色";
  });
}
