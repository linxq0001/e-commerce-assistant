"use client";

import type { RefObject } from "react";
import { ForwarderSelect } from "@/components/product-selection-evaluation";
import { ProductImage } from "@/components/product-selection-row-details";
import type { SelectionProductImage } from "@/lib/collection-service-client";
import { moneyCny, moneyUsd, percent } from "@/lib/money-format";
import type { ForwarderDirectory, ProductSelectionRecord } from "@/lib/product-selection-types";

const categoryLabels: Record<string, string> = {
  women_apparel: "女装",
  women_shoes: "女鞋",
  women_bags: "女包",
  women_brooches: "女士胸针",
};

export function SelectedProductEditorDialog({
  editorRef,
  item,
  image,
  forwarders,
  supplierPriceCny,
  shippingCostCny,
  weightKg,
  forwarderId,
  competitorProductUrl,
  savingCost,
  costValid,
  costChanged,
  productChanged,
  calculationPending,
  forwarderSelectionPending,
  costError,
  previewError,
  saveNotice,
  onSupplierPriceChange,
  onShippingCostChange,
  onWeightChange,
  onForwarderChange,
  onCompetitorUrlChange,
  onClose,
  onSave,
}: {
  editorRef: RefObject<HTMLDialogElement | null>;
  item: ProductSelectionRecord;
  image?: SelectionProductImage | undefined;
  forwarders?: ForwarderDirectory | null | undefined;
  supplierPriceCny: string;
  shippingCostCny: string;
  weightKg: string;
  forwarderId: string;
  competitorProductUrl: string;
  savingCost: boolean;
  costValid: boolean;
  costChanged: boolean;
  productChanged: boolean;
  calculationPending: boolean;
  forwarderSelectionPending: boolean;
  costError: string;
  previewError: string;
  saveNotice: string;
  onSupplierPriceChange: (value: string) => void;
  onShippingCostChange: (value: string) => void;
  onWeightChange: (value: string) => void;
  onForwarderChange: (value: string) => void;
  onCompetitorUrlChange: (value: string) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  return (
    <dialog ref={editorRef} aria-label={`调整商品 ${item.input.productCode}`} className="selection-editor-drawer" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header className="flex items-center justify-between gap-3 border-b border-[#e2cfd0] px-5 py-4">
        <h2 className="text-lg font-semibold">调整商品</h2>
        <button type="button" onClick={onClose} disabled={savingCost} aria-label="关闭调整面板" className="min-h-9 rounded-md border border-[#d9c0c6] bg-[var(--bg-surface)] px-3 text-sm font-medium text-[var(--text-primary)] shadow-xs hover:bg-[var(--bg-subtle)] active:bg-[var(--bg-muted)]">关闭</button>
      </header>
      <fieldset className="selection-editor-content min-w-0" disabled={savingCost}>
        <div className="flex items-center gap-3">
          <ProductImage image={image} sourceProductId={item.collection.sourceProductId} selectionId={item.selectionId} />
          <div><p className="break-all font-mono text-sm font-semibold">{item.input.productCode}</p><p className="mt-1 text-xs text-[#835c71]">{categoryLabels[item.input.category] ?? item.input.category}</p></div>
        </div>
        <section aria-label="供货成本" className="min-w-0">
          <p className="text-xs font-semibold text-[#351b35]">供货成本</p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="min-w-0 text-[11px] font-medium text-[#835c71]">
              <span className="mb-1 block">供货价</span>
              <span className="relative block">
                <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center font-mono text-xs text-[#835c71]">¥</span>
                <input aria-label="供货价（人民币）" type="number" min="0.01" step="0.01" inputMode="decimal" value={supplierPriceCny} onChange={(event) => onSupplierPriceChange(event.target.value)} className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-[#fffaf7] py-1 pl-5 pr-2 font-mono text-sm font-semibold text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60" />
              </span>
            </label>
            <label className="min-w-0 text-[11px] font-medium text-[#835c71]">
              <span className="mb-1 block">重量</span>
              <span className="relative block">
                <input aria-label="重量（kg）" type="number" min="0.001" step="0.001" inputMode="decimal" value={weightKg} onChange={(event) => onWeightChange(event.target.value)} className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-[#fffaf7] py-1 pl-2 pr-7 font-mono text-sm font-semibold text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60" />
                <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center font-mono text-xs text-[#835c71]">kg</span>
              </span>
            </label>
            <label className="min-w-0 text-[11px] font-medium text-[#835c71]">
              <span className="mb-1 block">运费</span>
              <span className="relative block">
                <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center font-mono text-xs text-[#835c71]">¥</span>
                <input aria-label="运费（人民币）" type="number" min="0" step="0.01" inputMode="decimal" value={shippingCostCny} onChange={(event) => onShippingCostChange(event.target.value)} className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-[#fffaf7] py-1 pl-5 pr-2 font-mono text-sm font-semibold text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60" />
              </span>
            </label>
            <label className="min-w-0 text-[11px] font-medium text-[#835c71]">
              <span className="mb-1 block">货代</span>
              <ForwarderSelect
                directory={forwarders}
                followLabel="跟随主货代"
                value={forwarderId}
                onChange={(event) => onForwarderChange(event.target.value)}
                className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-[#fffaf7] px-2 text-sm font-semibold text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60"
              />
            </label>
          </div>
          <dl className="mt-3 flex flex-wrap items-baseline justify-between gap-2 border-t border-[#e2cfd0] pt-2">
            <dt className="text-[11px] text-[#835c71]">总成本</dt>
            <dd className="font-mono text-sm font-semibold text-[#351b35]">{moneyCny(item.calculations.totalCostCny)}</dd>
          </dl>
          <p role="status" className="mt-2 min-h-5 text-[11px] leading-5 text-[#835c71]">{!costValid ? "供货价和重量必须大于 0" : previewError ? "重新计算失败" : calculationPending || forwarderSelectionPending ? "正在重新计算；当前为上次结果" : costChanged ? "已重新计算，可保存商品调整" : "修改后自动重新计算"}</p>
          {costError ? <p role="alert" className="mt-2 text-xs leading-5 text-rose-700">{costError}</p> : null}
          {previewError ? <p role="alert" className="mt-2 text-xs leading-5 text-rose-700">{previewError}</p> : null}
        </section>
        <section aria-label="竞品参考" className="min-w-0">
          <p className="text-xs font-semibold text-[#351b35]">竞品参考</p>
          <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 gap-y-2">
            <div>
              <dt className="text-[11px] text-[#835c71]">竞品毛利率</dt>
              <dd className="mt-0.5 font-mono text-sm font-semibold text-[#351b35]">{percent(item.calculations.competitorMargin)}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] text-[#835c71]">SHEIN 竞品价</dt>
              <dd className="mt-0.5 font-mono text-sm font-semibold text-[#351b35]">{moneyUsd(item.input.competitorPriceUsd)}</dd>
            </div>
          </dl>
          <label className="mt-3 block min-w-0 text-[11px] font-medium text-[#835c71]">
            <span className="mb-1 block">SHEIN 竞品链接</span>
            <input aria-label="SHEIN 竞品链接" type="url" placeholder="SHEIN 商品详情页链接" value={competitorProductUrl} onChange={(event) => onCompetitorUrlChange(event.target.value)} className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-white px-3 py-1 text-sm text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60" />
          </label>
        </section>
      </fieldset>
      <footer className="border-t border-[#e2cfd0] px-5 py-4">
        <button type="button" onClick={onSave} disabled={!productChanged || savingCost || !costValid || calculationPending || forwarderSelectionPending} className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-[#351b35] px-4 text-sm font-semibold text-[#fff0e7] transition-colors hover:bg-[#4b2c4b] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]">{savingCost ? "保存中…" : "保存商品调整"}</button>
        {saveNotice ? <p role="status" className="mt-2 text-xs font-medium text-emerald-700">{saveNotice}</p> : null}
      </footer>
    </dialog>
  );
}
