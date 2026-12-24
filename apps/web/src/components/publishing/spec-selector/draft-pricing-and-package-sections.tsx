"use client";

import { DraftSection, PackageDefaultTag } from "./draft-section";
import {
  type PlatformProduct,
  type SourcePackageInfo,
  type SourcePublishingEvidence,
  inputClass,
  packageWeightFieldIds,
} from "./spec-selector-helpers";
import type { SpecSelectorState } from "./use-spec-selector-state";

export function DraftPricingAndPackageSections({
  platformProduct,
  sourceEvidence,
  sourcePackage,
  state,
}: {
  platformProduct: PlatformProduct;
  sourceEvidence?: SourcePublishingEvidence | undefined;
  sourcePackage?: SourcePackageInfo | undefined;
  state: SpecSelectorState;
}) {
  const {
    fieldSchema,
    setIsDirty,
    priceValue, setPriceValue,
    inventoryValue, setInventoryValue,
    weightValue, setWeightValue,
    dimensions, setDimensions,
    dimensionsSource, setDimensionsSource,
    weightIsDefault,
    dimensionsAreDefault,
    dimensionsOrderValid,
    volumeCubicCm,
  } = state;

  return (
    <>
          <DraftSection
            id="pricing"
            index="05"
            title="售价与库存"
            description="这一组售价和库存应用到每一行参与发布的规格。"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm font-medium text-[var(--text-primary)]">
                <span className="flex flex-wrap items-baseline justify-between gap-2">
                  <span>售价</span>
                  {sourceEvidence?.purchasePrice ? (
                    <span className="text-xs font-normal tabular-nums text-[var(--text-muted)]">
                      1688 货源价：{sourceEvidence.purchasePrice.currency} {sourceEvidence.purchasePrice.amount}
                    </span>
                  ) : null}
                </span>
                <input
                  name="unifiedPrice"
                  inputMode="decimal"
                  value={priceValue}
                  onChange={(event) => { setPriceValue(event.target.value); setIsDirty(true); }}
                  className={inputClass}
                />
              </label>
              <label className="block text-sm font-medium text-[var(--text-primary)]">
                库存
                <input
                  name="unifiedInventory"
                  type="number"
                  min="0"
                  step="1"
                  value={inventoryValue}
                  onChange={(event) => { setInventoryValue(event.target.value); setIsDirty(true); }}
                  className={inputClass}
                />
              </label>
            </div>
          </DraftSection>

          <DraftSection
            id="package"
            index="06"
            title="包装信息"
            description="优先使用 1688 采集件重尺，可按实际包装手工调整。"
          >
            {packageWeightFieldIds(platformProduct, fieldSchema).map((fieldId) => (
              <input key={fieldId} type="hidden" name="packageWeightFieldId" value={fieldId} />
            ))}
            <input type="hidden" name="packageDimensionsSource" value={dimensionsSource} />
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <label className="block text-xs font-medium text-[var(--text-primary)]">
                含包装重量（g）{weightIsDefault ? <PackageDefaultTag /> : null}
                <input
                  name="packageWeight"
                  type="number"
                  min="1"
                  step="1"
                  value={weightValue}
                  onChange={(event) => { setWeightValue(event.target.value); setIsDirty(true); }}
                  className={inputClass}
                />
              </label>
              <label className="block text-xs font-medium text-[var(--text-primary)]">
                长度（cm）{dimensionsAreDefault ? <PackageDefaultTag /> : null}
                <input
                  name="packageLength"
                  value={dimensions.length}
                  type="number"
                  min="0.1"
                  step="0.1"
                  onChange={(event) => {
                    const length = Number(event.target.value) || 0;
                    setDimensions((current) => ({ ...current, length }));
                    setDimensionsSource("manual");
                    setIsDirty(true);
                  }}
                  className={inputClass}
                />
              </label>
              <label className="block text-xs font-medium text-[var(--text-primary)]">
                宽度（cm）
                <input
                  name="packageWidth"
                  value={dimensions.width}
                  type="number"
                  min="0.1"
                  step="0.1"
                  onChange={(event) => {
                    const width = Number(event.target.value) || 0;
                    setDimensions((current) => ({ ...current, width }));
                    setDimensionsSource("manual");
                    setIsDirty(true);
                  }}
                  className={inputClass}
                />
              </label>
              <label className="block text-xs font-medium text-[var(--text-primary)]">
                高度（cm）
                <input
                  name="packageHeight"
                  value={dimensions.height}
                  type="number"
                  min="0.1"
                  step="0.1"
                  onChange={(event) => {
                    const height = Number(event.target.value) || 0;
                    setDimensions((current) => ({ ...current, height }));
                    setDimensionsSource("manual");
                    setIsDirty(true);
                  }}
                  className={inputClass}
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-cell)] bg-[var(--bg-subtle)] px-3.5 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-4">
                <span className="text-[var(--text-muted)]">
                  尺寸汇总：<strong className="font-semibold tabular-nums text-[var(--text-primary)]">{dimensions.length} × {dimensions.width} × {dimensions.height} cm</strong>
                  {dimensionsAreDefault ? <PackageDefaultTag /> : null}
                </span>
                <span className="text-[var(--text-muted)]">
                  商品体积：<strong className="font-semibold tabular-nums text-[var(--text-primary)]">{volumeCubicCm} cm³</strong>
                  {dimensionsAreDefault && sourcePackage?.volumeCubicCm === undefined ? <PackageDefaultTag /> : null}
                </span>
              </div>
              {!dimensionsOrderValid ? (
                <span className="font-medium text-[var(--status-danger-text)]">
                  提示：SHEIN 要求 长度 ≥ 宽度 ≥ 高度 &gt; 0
                </span>
              ) : null}
            </div>
          </DraftSection>

    </>
  );
}
