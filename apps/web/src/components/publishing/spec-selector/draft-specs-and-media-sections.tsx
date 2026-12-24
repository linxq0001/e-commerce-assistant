"use client";

import { PadLibrary } from "../../pad-library";
import { DraftSection } from "./draft-section";
import { SkcImageEditor } from "./skc-image-editor";
import {
  type PlatformProduct,
  type SourceVariants,
  appendSkcImage,
  customVariantValueToken,
  ghostButtonClass,
  inputClass,
  removeSkcImage,
  reorderSkcImage,
  secondaryButtonClass,
  trimSkcImagesToLimit,
} from "./spec-selector-helpers";
import type { SpecSelectorState } from "./use-spec-selector-state";

export function DraftSpecsAndMediaSections({
  platformProduct,
  variants,
  state,
}: {
  platformProduct: PlatformProduct;
  variants: SourceVariants;
  state: SpecSelectorState;
}) {
  const {
    isDirty,
    setIsDirty,
    enabledSkuIds,
    selectedImageGroups, setSelectedImageGroups,
    classifying,
    classificationError,
    reclassifyImages,
    padResourceIds, setPadResourceIds,
    allowPads,
    usesPadLibrary,
    maxImagesPerSkc,
    variantMapping,
    platformAxes,
    setAxisMapping,
    setValueMapping,
    toggleAxisValue,
    invertAxisValues,
    axisValueSelected,
    setRevisionOverride,
    isSkcEnabled,
  } = state;

  return (
    <>
          <DraftSection
            id="specs"
            index="03"
            title="规格信息"
            description="保留需要发布的颜色和尺码组合，未匹配完整的平台映射将自动展开供核对。"
            action={variants.axes.length ? (
              <span className="rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-1 text-xs font-medium tabular-nums text-[var(--text-secondary)]">
                已启用 {enabledSkuIds.size} 个 SKU
              </span>
            ) : undefined}
          >
            {variants.axes.length ? (
              <div className="space-y-5">
                {variants.axes.map((axis, index) => {
                  const axisLabel = axis.name ?? `规格 ${index + 1}`;
                  const enabledAxisValues = axis.values.filter((value) => axisValueSelected(axis.code, value.valueId));
                  const mappingCandidates = enabledAxisValues.length ? enabledAxisValues : axis.values;
                  const platformAxis = platformAxes.find((candidate) =>
                    candidate.id === variantMapping[axis.code]?.attributeId);
                  const mappedCount = platformAxis
                    ? mappingCandidates.filter((value) => Boolean(variantMapping[axis.code]?.values?.[value.valueId])).length
                    : 0;
                  const allMapped = Boolean(platformAxis)
                    && mappingCandidates.length > 0
                    && mappedCount === mappingCandidates.length;

                  return (
                    <div key={axis.code} className="border-b border-[var(--border-cell)] pb-5 last:border-b-0 last:pb-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-[var(--text-primary)]">
                          {axisLabel}
                          <span className="ml-2 text-xs font-normal tabular-nums text-[var(--text-muted)]">
                            已选 {enabledAxisValues.length} / {axis.values.length}
                          </span>
                        </p>
                        <button type="button" aria-label={`反选 ${axisLabel}`} onClick={() => invertAxisValues(axis.code)} className={secondaryButtonClass}>
                          反选
                        </button>
                      </div>

                      <div className="mt-2.5 flex flex-wrap gap-2">
                        {axis.values.map((value) => {
                          const selected = axisValueSelected(axis.code, value.valueId);
                          return (
                            <button
                              key={value.valueId}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => toggleAxisValue(axis.code, value.valueId)}
                              className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors active:translate-y-px ${
                                selected
                                  ? "border-[var(--accent-brand)] bg-[var(--accent-brand)] text-white"
                                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                              }`}
                            >
                              {value.label}
                            </button>
                          );
                        })}
                      </div>

                      <details
                        open={platformAxes.length > 0 && !allMapped}
                        className="mt-3 rounded-lg border border-[var(--border-cell)] bg-[var(--bg-subtle)]/65 px-3.5 py-2.5 text-xs"
                      >
                        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium text-[var(--text-secondary)]">
                          <span>
                            {platformAxis
                              ? `平台规格映射：${platformAxis.label} · 已匹配 ${mappedCount} / ${mappingCandidates.length}`
                              : platformAxes.length
                                ? "平台规格映射：待关联平台规格轴"
                                : "平台规格映射（读取类目字段后可调整）"}
                          </span>
                          <span className="text-[var(--accent-brand)]">
                            {allMapped ? "已匹配 · 展开调整" : "展开配置"}
                          </span>
                        </summary>

                        <div className="mt-3 space-y-3 border-t border-[var(--border-cell)] pt-3">
                          <label className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="w-20 shrink-0 text-[var(--text-muted)]">平台规格轴</span>
                            <select
                              value={variantMapping[axis.code]?.attributeId ?? ""}
                              onChange={(event) => setAxisMapping(axis.code, event.target.value)}
                              className={`${inputClass} mt-0 max-w-sm text-xs`}
                            >
                              <option value="">未映射</option>
                              {platformAxes.map((candidate) => (
                                <option key={candidate.id} value={candidate.id}>
                                  {candidate.label}{candidate.labelEn ? ` / ${candidate.labelEn}` : ""}
                                </option>
                              ))}
                            </select>
                          </label>

                          {platformAxis ? (
                            <div className="grid gap-2.5 sm:grid-cols-2">
                              {mappingCandidates.map((value) => (
                                <label key={value.valueId} className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-cell)] bg-[var(--bg-surface)] px-2.5 py-2 text-xs">
                                  <span className="shrink-0 font-medium text-[var(--text-primary)]">{value.label}</span>
                                  <select
                                    value={variantMapping[axis.code]?.values?.[value.valueId] ?? ""}
                                    onChange={(event) => setValueMapping(axis.code, value.valueId, event.target.value)}
                                    className="h-8 min-w-0 max-w-[13rem] flex-1 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                                  >
                                    <option value="">未映射</option>
                                    {platformAxis.role === "main" ? (
                                      <option value={customVariantValueToken}>自定义（{value.label}）</option>
                                    ) : null}
                                    {platformAxis.options.map((option) => (
                                      <option key={option.id} value={option.id}>
                                        {option.label}{option.groupLabel ? ` · ${option.groupLabel}` : ""}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              ))}
                            </div>
                          ) : (
                            <p className="text-xs text-[var(--text-muted)]">
                              未映射的来源规格不会提交到 SHEIN；请先选择平台规格轴，再确认已启用规格值。
                            </p>
                          )}
                        </div>
                      </details>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-[var(--text-muted)]">没有可用规格。</p>
            )}
          </DraftSection>

          <DraftSection
            id="media"
            index="04"
            title="媒体信息"
            action={
              <button
                type="button"
                className={ghostButtonClass}
                onClick={() => void reclassifyImages()}
                disabled={isDirty || classifying}
                title={isDirty ? "请先保存草稿修改" : "重新识别整款商品的图片颜色"}
              >
                {classifying ? "正在重新分色…" : "重新识别分色"}
              </button>
            }
            description="SKC 对应图片按颜色分组：首张为主规格图，其余为细节图；按住图片拖到目标位置即可排序，或移除不需要的图片。"
          >
            {classificationError ? <p role="alert" className="text-sm text-[var(--status-danger-text)]">{classificationError}</p> : null}
            {allowPads && !platformProduct.content.firstListingPadResourceIds?.length
              ? <PadLibrary draft={platformProduct.platformProductId} />
              : allowPads ? <div className="mb-3">
              <p className="text-sm text-[var(--text-secondary)]">
                首次上架垫图已选 {padResourceIds.length}/3。首次提交时按选择顺序置顶到对应颜色的详情图，复色时移除。
              </p>
              {padResourceIds.length ? <ol aria-label="垫图发布顺序" className="mt-2 flex gap-2">
                {padResourceIds.map((id, index) => {
                  const image = selectedImageGroups.flatMap((group) => group.images).find((item) => item.sourceResourceId === id);
                  return image ? <li key={id} className="w-14 text-center text-xs text-[var(--text-secondary)]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={image.src} alt={`垫图 ${index + 1}`} className="aspect-square w-full rounded-md object-cover" />
                    {index + 1}
                  </li> : null;
                })}
              </ol> : null}
            </div> : null}
            {selectedImageGroups.length ? (
              <SkcImageEditor
                draftId={platformProduct.platformProductId}
                groups={selectedImageGroups}
                initialAiCandidates={platformProduct.aiGeneratedMedia ?? []}
                isGroupEnabled={isSkcEnabled}
                maxImagesPerSkc={maxImagesPerSkc}
                usesPadLibrary={usesPadLibrary}
                {...(allowPads && platformProduct.content.firstListingPadResourceIds?.length ? {
                  padResourceIds,
                  onTogglePad: (id: string) => {
                    setIsDirty(true);
                    setPadResourceIds((current) => current.includes(id)
                      ? current.filter((entry) => entry !== id)
                      : current.length < 3 ? [...current, id] : current);
                  },
                } : {})}
                onMove={(skcId, fromIndex, toIndex) => {
                  setIsDirty(true);
                  setSelectedImageGroups((current) => reorderSkcImage(current, skcId, fromIndex, toIndex));
                }}
                onRemove={(skcId, sourceResourceId) => {
                  setIsDirty(true);
                  setPadResourceIds((current) => current.filter((id) => id !== sourceResourceId));
                  setSelectedImageGroups((current) => removeSkcImage(current, skcId, sourceResourceId));
                }}
                onTrimGroup={(skcId, maxCount) => {
                  setIsDirty(true);
                  setSelectedImageGroups((current) => {
                    const updated = trimSkcImagesToLimit(current, skcId, maxCount);
                    const keptIds = new Set(updated.flatMap((group) => group.images.map((image) => image.sourceResourceId)));
                    setPadResourceIds((ids) => ids.filter((id) => keptIds.has(id)));
                    return updated;
                  });
                }}
                onUploaded={(skcId, image, replaceId) => {
                  setIsDirty(true);
                  if (replaceId) setPadResourceIds((ids) => ids.map((id) => id === replaceId ? image.sourceResourceId : id));
                  setSelectedImageGroups((current) => replaceId ? current.map((group) =>
                    group.skcId !== skcId ? group : { ...group, images: group.images.map((item) =>
                      item.sourceResourceId === replaceId ? image : item) }) : appendSkcImage(current, skcId, image));
                }}
                onSwatchUpdated={(skcId, color, revisionId) => {
                  if (revisionId) {
                    setRevisionOverride({ base: platformProduct.revisionId ?? "", next: revisionId });
                  }
                  setSelectedImageGroups((current) => current.map((group) =>
                    group.skcId !== skcId ? group : {
                      ...group,
                      ...(color ? { generatedSwatchColor: color } : {}),
                      generatedSwatchSrc: `/api/publishing/platform-drafts/${encodeURIComponent(platformProduct.platformProductId)}/generated-media?colorValueId=${encodeURIComponent(skcId)}&slot=swatch&v=${encodeURIComponent(`${color ?? ""}-${Date.now()}`)}`,
                    }));
                }}
              />
            ) : (
              <p className="text-sm text-[var(--text-muted)]">没有可发布的 SKC 图片，请先在采集商品里确认规格图片。</p>
            )}
          </DraftSection>

    </>
  );
}
