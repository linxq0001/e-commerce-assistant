"use client";

import { useState } from "react";

type PlatformProduct = {
  platformProductId: string;
  sourceProductId: string;
  platform: string;
  content: {
    title?: { value?: string };
    description?: { value?: string };
    skus?: Array<{ sourceSkuId: string; name?: string; enabled?: boolean }>;
  };
};

type SourceVariants = {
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

export function PlatformProductSpecSelector({
  platformProduct,
  variants,
  returnPath,
}: {
  platformProduct: PlatformProduct;
  variants: SourceVariants;
  returnPath: string;
}) {
  const skus = platformProduct.content.skus ?? [];
  const [enabledSkuIds, setEnabledSkuIds] = useState(() => new Set(
    skus.filter((sku) => sku.enabled !== false).map((sku) => sku.sourceSkuId),
  ));

  const toggleAxisValue = (axisCode: string, valueId: string) => {
    const affectedSkuIds = variants.skus
      .filter((sku) => sku.selections.some((selection) => selection.axisCode === axisCode && selection.valueId === valueId))
      .map((sku) => sku.sourceSkuId);
    const selected = affectedSkuIds.some((skuId) => enabledSkuIds.has(skuId));
    setEnabledSkuIds((current) => {
      const next = new Set(current);
      for (const skuId of affectedSkuIds) {
        if (selected) next.delete(skuId);
        else if (skus.some((sku) => sku.sourceSkuId === skuId)) next.add(skuId);
      }
      return next;
    });
  };

  const axisValueSelected = (axisCode: string, valueId: string) => variants.skus.some((sku) =>
    enabledSkuIds.has(sku.sourceSkuId) && sku.selections.some((selection) => selection.axisCode === axisCode && selection.valueId === valueId),
  );

  return <section className="mt-10 border-t-2 border-[#351b35] pt-5">
    <div>
      <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c24b61]">规格与采购</p>
      <h2 className="mt-2 text-2xl font-semibold">可采购规格</h2>
      <p className="mt-2 text-sm leading-6 text-[#835c71]">保留需要采购的颜色和尺码。来源商品资料不会被修改。</p>
    </div>
    <form action={`/api/publishing/platform-products/${encodeURIComponent(platformProduct.platformProductId)}/revisions`} method="post" className="mt-6 border-y border-[#e2cfd0] py-5">
      <input type="hidden" name="returnPlatform" value={platformProduct.platform} />
      <input type="hidden" name="returnPath" value={returnPath} />
      <input type="hidden" name="title" value={platformProduct.content.title?.value ?? ""} />
      <input type="hidden" name="description" value={platformProduct.content.description?.value ?? ""} />
      {skus.map((sku) => <input key={`source-${sku.sourceSkuId}`} type="hidden" name="skuSourceId" value={sku.sourceSkuId} />)}
      {skus.map((sku) => <input key={`name-${sku.sourceSkuId}`} type="hidden" name="skuName" value={sku.name ?? ""} />)}
      {[...enabledSkuIds].map((skuId) => <input key={`enabled-${skuId}`} type="hidden" name="enabledSkuId" value={skuId} />)}

      {variants.axes.length ? <div className="space-y-6">
        {variants.axes.map((axis, index) => <div key={axis.code}>
          <p className="text-sm font-semibold">{axis.name ?? `规格 ${index + 1}`}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {axis.values.map((value) => {
              const selected = axisValueSelected(axis.code, value.valueId);
              return <button
                key={value.valueId}
                type="button"
                aria-pressed={selected}
                onClick={() => toggleAxisValue(axis.code, value.valueId)}
                className={`rounded-full border px-4 py-2 text-sm font-medium transition-colors active:translate-y-px ${
                  selected
                    ? "border-[#c24b61] bg-[#c24b61] text-white"
                    : "border-[#e2cfd0] bg-white text-[#5d3a5a] hover:border-[#cbaeb5]"
                }`}
              >{value.label}</button>;
            })}
          </div>
        </div>)}
      </div> : <p className="text-sm text-[#835c71]">没有可用规格。</p>}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#e2cfd0] pt-5">
        <p className="text-sm text-[#835c71]">已选择 {enabledSkuIds.size} 个可采购组合</p>
        <button className="whitespace-nowrap rounded-full bg-[#c24b61] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#a93750] active:translate-y-px">保存可采购规格</button>
      </div>
    </form>
  </section>;
}
