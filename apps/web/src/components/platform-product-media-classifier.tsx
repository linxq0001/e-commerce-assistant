"use client";

import { useState } from "react";

type PlatformProduct = {
  platformProductId: string;
  platform?: string;
  content: {
    title?: { value?: string };
    description?: { value?: string };
    skus?: Array<{ sourceSkuId: string; name?: string; enabled?: boolean }>;
    media?: Array<{
      sourceAssetRef?: string;
      skcId?: string | null;
      mappingSource?: "source" | "path" | "manual" | "unassigned";
    }>;
  };
};

type ImageResource = {
  resourceId: string;
  resourceRef: string;
  role: "main" | "gallery" | "sku" | "detail" | null;
  skcId: string | null;
};

type Variants = {
  axes: Array<{
    code: string;
    name?: string;
    values: Array<{ valueId: string; label: string }>;
  }>;
};

export function PlatformProductMediaClassifier({
  platformProduct,
  images,
  variants,
  returnPath,
}: {
  platformProduct: PlatformProduct;
  images: ImageResource[];
  variants: Variants;
  returnPath: string;
}) {
  const mediaByRef = new Map((platformProduct.content.media ?? [])
    .filter((media): media is Required<Pick<NonNullable<PlatformProduct["content"]["media"]>[number], "sourceAssetRef">> & typeof media => Boolean(media.sourceAssetRef))
    .map((media) => [media.sourceAssetRef, media]));
  const colorAxis = variants.axes.find((axis) => /color|colour|颜色/i.test(`${axis.code} ${axis.name ?? ""}`)) ?? variants.axes[0];
  const skcOptions = colorAxis?.values ?? [];
  const classifiedImages = images.filter((image) => image.role === "main" || image.role === "gallery" || image.role === "detail");
  const initialMappings = new Map(classifiedImages.map((image) => [
    image.resourceRef,
    currentMapping(image, mediaByRef.get(image.resourceRef)),
  ]));
  const [changes, setChanges] = useState<Map<string, string | null>>(() => new Map());

  return <section className="mt-10 border-t-2 border-[#351b35] pt-5">
    <div>
      <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c24b61]">图片与 SKC</p>
      <h2 className="mt-2 text-2xl font-semibold">按 SKC 分类主图和详情图</h2>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-[#835c71]">系统仅解析现有图片路径；不会移动、复制或修改来源图片。`skc/unassigned` 的图片可保留通用，或由你确认归属的颜色 SKC。</p>
    </div>
    <form action={`/api/publishing/platform-products/${encodeURIComponent(platformProduct.platformProductId)}/revisions`} method="post" className="mt-6 border-y border-[#e2cfd0] py-5">
      <input type="hidden" name="returnPlatform" value={platformProduct.platform ?? ""} />
      <input type="hidden" name="returnPath" value={returnPath} />
      <input type="hidden" name="title" value={platformProduct.content.title?.value ?? ""} />
      <input type="hidden" name="description" value={platformProduct.content.description?.value ?? ""} />
      {(platformProduct.content.skus ?? []).map((sku) => <input key={`sku-${sku.sourceSkuId}`} type="hidden" name="skuSourceId" value={sku.sourceSkuId} />)}
      {(platformProduct.content.skus ?? []).map((sku) => <input key={`sku-name-${sku.sourceSkuId}`} type="hidden" name="skuName" value={sku.name ?? ""} />)}
      {(platformProduct.content.skus ?? []).filter((sku) => sku.enabled !== false).map((sku) => <input key={`enabled-${sku.sourceSkuId}`} type="hidden" name="enabledSkuId" value={sku.sourceSkuId} />)}

      {classifiedImages.length ? <div className="grid gap-3 lg:grid-cols-2">
        {classifiedImages.map((image) => {
          const mapping = initialMappings.get(image.resourceRef)!;
          const selectedSkcId = changes.has(image.resourceRef)
            ? changes.get(image.resourceRef) ?? ""
            : mapping.skcId ?? "";
          return <label key={image.resourceId} className="rounded-2xl border border-[#e2cfd0] bg-[#fffaf7] p-4">
            {changes.has(image.resourceRef) ? <>
              <input type="hidden" name="mediaAssignmentSourceAssetRef" value={image.resourceRef} />
              <input type="hidden" name="mediaAssignmentSkcId" value={selectedSkcId} />
            </> : null}
            <span className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold">{roleLabel(image.role)}</span>
              <span className={`rounded-full px-2 py-1 text-[11px] font-semibold ${mapping.mappingSource === "unassigned" ? "bg-[#efd6d5] text-[#7b283a]" : "bg-[#b9d59f] text-[#244332]"}`}>{mappingLabel(mapping.mappingSource)}</span>
            </span>
            <span className="mt-2 block break-all font-mono text-[10px] text-[#835c71]">{image.resourceRef}</span>
            <span className="mt-4 block text-xs font-medium text-[#5d3a5a]">归属颜色 SKC
              <select value={selectedSkcId} onChange={(event) => setChanges((current) => {
                const next = new Map(current);
                const value = event.currentTarget.value || null;
                if (value === (mapping.skcId ?? null)) next.delete(image.resourceRef);
                else next.set(image.resourceRef, value);
                return next;
              })} className="mt-2 block min-h-10 w-full rounded-xl border border-[#cbaeb5] bg-white px-3 py-2 text-sm text-[#351b35] outline-none focus:border-[#c24b61] focus:ring-2 focus:ring-[#c24b61]/20">
                <option value="">通用图片（不归入 SKC）</option>
                {skcOptions.map((value) => <option key={value.valueId} value={value.valueId}>{value.label}</option>)}
              </select>
            </span>
          </label>;
        })}
      </div> : <p className="rounded-xl bg-[#fff0e7] px-4 py-4 text-sm text-[#835c71]">没有可分类的主图或详情图。</p>}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#e2cfd0] pt-5">
        <p className="text-xs text-[#835c71]">保存仅创建图片路径到 SKC 的映射，不会改变文件路径。</p>
        <button className="rounded-full bg-[#c24b61] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#a93750] active:translate-y-px">保存图片分类</button>
      </div>
    </form>
  </section>;
}

function currentMapping(
  image: ImageResource,
  saved: { skcId?: string | null; mappingSource?: "source" | "path" | "manual" | "unassigned" } | undefined,
) {
  if (saved) return { skcId: saved.skcId ?? null, mappingSource: saved.mappingSource ?? "unassigned" };
  if (image.skcId && image.skcId !== "unassigned") return { skcId: image.skcId, mappingSource: "source" as const };
  const pathSkcId = /^skc\/([^/]+)\/(?:images|videos)\//.exec(image.resourceRef)?.[1];
  return pathSkcId && pathSkcId !== "unassigned"
    ? { skcId: pathSkcId, mappingSource: "path" as const }
    : { skcId: null, mappingSource: "unassigned" as const };
}

function mappingLabel(source: "source" | "path" | "manual" | "unassigned") {
  if (source === "path") return "已按路径归入 SKC";
  if (source === "source") return "来源已标注 SKC";
  if (source === "manual") return "已人工确认";
  return "待分类 / 通用";
}

function roleLabel(role: ImageResource["role"]) {
  return role === "detail" ? "详情图" : role === "gallery" ? "主图区图片" : "主图";
}
