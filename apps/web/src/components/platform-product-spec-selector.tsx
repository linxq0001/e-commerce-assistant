"use client";

import { useRef, useState, type FormEvent } from "react";
import { StatusBadge } from "@/components/ui/badge";
import { draftSections } from "@/lib/draft-sections";
import { PlatformDraftCopyActions } from "./platform-draft-copy-actions";
import { PlatformDraftReferenceDrawer } from "./platform-draft-reference-panel";
import { PlatformProductPublishDialog } from "./platform-product-pool";
import { countDraftSkcs } from "./store-publish-quotas";
import { buildDraftRevisionPayload } from "./publishing/spec-selector/build-draft-revision-payload";
import {
  type PlatformProductSpecSelectorProps,
  primaryButtonClass,
  secondaryButtonClass,
  variantAxesFromMapping,
} from "./publishing/spec-selector/spec-selector-helpers";
import { useSpecSelectorState } from "./publishing/spec-selector/use-spec-selector-state";
import { DraftBasicAndAttributesSections } from "./publishing/spec-selector/draft-basic-and-attributes-sections";
import { DraftSpecsAndMediaSections } from "./publishing/spec-selector/draft-specs-and-media-sections";
import { DraftPricingAndPackageSections } from "./publishing/spec-selector/draft-pricing-and-package-sections";

export {
  type AiGeneratedMediaCandidate,
  type AxisValueSelection,
  type PlatformVariantAxis,
  type SkcImageGroup,
  type SourcePackageInfo,
  type VariantAxisMappingEntry,
  appendSkcImage,
  buildAxisValueSelection,
  enabledSkuIdsFromAxisSelection,
  invertAxisValueSelection,
  removeSkcImage,
  reorderSkcImage,
  trimSkcImagesToLimit,
  variantAxesFromMapping,
  variantMappingFromAxes,
} from "./publishing/spec-selector/spec-selector-helpers";

export function PlatformProductSpecSelector({
  platformProduct,
  variants,
  sourceEvidence,
  sourcePackage,
  imageGroups = [],
  unassignedImages = [],
  stores = [],
  returnPath,
}: PlatformProductSpecSelectorProps) {
  const state = useSpecSelectorState({
    platformProduct,
    variants,
    sourceEvidence,
    sourcePackage,
    imageGroups,
  });

  const {
    skus,
    titleValue,
    fieldSchema,
    showReferenceDrawer, setShowReferenceDrawer,
    isDirty, setIsDirty,
    showPublishDialog, setShowPublishDialog,
    enabledSkuIds,
    selectedImageGroups,
    classifying,
    padResourceIds,
    allowPads,
    variantMapping,
    platformAxes,
    currentRevisionId,
    copyGeneration,
    hasAiReview,
    checklist,
    sectionIssueCount,
    canOpenPublish,
    sourceAttributeCount,
  } = state;

  const shared = platformProduct.shoeSelectionId && !platformProduct.shoeStoreId;
  const [follow,setFollow] = useState<string[]>([]);
  const formRef = useRef<HTMLFormElement>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>();

  async function submitDraft(formElement: HTMLFormElement) {
    if (saving) return;
    setSaving(true);
    setSaveError(undefined);
    const form = new FormData(formElement);
    const payload = buildDraftRevisionPayload(form);
    const encodedId = encodeURIComponent(platformProduct.platformProductId);
    try {
      const response = await fetch(`/api/publishing/platform-products/${encodedId}/revisions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(platformProduct.shoeSelectionId ? {...payload,baseRevisionId:currentRevisionId,follow} : payload),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          detail?: unknown;
          title?: unknown;
        } | null;
        const message =
          typeof body?.detail === "string" && body.detail.trim()
            ? body.detail
            : typeof body?.title === "string" && body.title.trim()
              ? body.title
              : "发布草稿保存失败";
        setSaveError(message);
        return;
      }
      setIsDirty(false);
      const draftReturnPath = `/publishing/drafts/${encodedId}`;
      const rawReturnPath = String(form.get("returnPath") ?? "");
      const safeReturnPath =
        rawReturnPath === draftReturnPath || rawReturnPath.startsWith("/collection/products/")
          ? rawReturnPath
          : "/publishing/drafts";
      const destination = new URL(safeReturnPath, window.location.origin);
      const returnPlatform = String(form.get("returnPlatform") ?? "");
      if (returnPlatform) destination.searchParams.set("platform", returnPlatform);
      const report = platformProduct.shoeSelectionId ? (await response.json()).report as string[] : [];
      destination.searchParams.set("success", report?.length ? report.join("；") : "发布草稿已保存");
      window.location.assign(`${destination.pathname}${destination.search}`);
    } catch {
      setSaveError("发布草稿保存失败，请检查网络连接后重试。");
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitDraft(event.currentTarget);
  }

  return (
    <>
      {platformProduct.shoeSelectionId && <div className="mb-4 rounded-lg border bg-white p-4 text-sm">
        <strong>{shared?"七店共用编辑":"单店编辑 · "+platformProduct.shoeStoreId}</strong>
        <p>{shared?"保存后同步标题、描述、图片、属性及规格启用状态。跳过单店覆盖、已提交及结果不明的店铺。SKU 映射、报价和物流请在单店维护。":"改动的字段仅本店生效。勾选下列字段后保存，恢复跟随共用稿。"}</p>
        {platformProduct.shoeOverrides?.map(key=><label key={key} className="mr-4 inline-flex gap-2">
          <input type="checkbox" checked={follow.includes(key)} onChange={e=>{setIsDirty(true);setFollow(e.target.checked?[...follow,key]:follow.filter(v=>v!==key))}}/>
          恢复跟随 {key}
        </label>)}
        <a className="ml-2 underline" href="/selections">返回已入选商品逐店预检</a>
      </div>}
      <div className="lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:items-start lg:gap-6">
        {/* 左侧固定章节导航栏 + 就绪状态 + 1688 对照抽屉入口 */}
        <div className="mb-4 lg:sticky lg:top-16 lg:mb-0">
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5 shadow-[var(--shadow-card)]">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-cell)] pb-3">
              <h2 className="text-xs font-semibold tracking-wide text-[var(--text-primary)]">SHEIN 发布信息</h2>
              <StatusBadge tone={checklist.length ? "warning" : "success"} className="px-2 py-0.5 text-[11px]">
                {checklist.length ? `${checklist.length} 项待办` : "检查已就绪"}
              </StatusBadge>
            </div>

            {hasAiReview ? (
              <PlatformDraftCopyActions draftId={platformProduct.platformProductId}
                generation={copyGeneration} hasAiCopy={false} adoptAll disabled={isDirty} />
            ) : null}
            <nav aria-label="草稿章节" className="mt-2.5 overflow-x-auto lg:overflow-visible">
              <ol className="flex gap-1 whitespace-nowrap lg:flex-col">
                {draftSections.map((section, index) => {
                  const issues = sectionIssueCount(section.id);
                  return (
                    <li key={section.id}>
                      <a
                        href={`#${section.id}`}
                        className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                      >
                        <span className="inline-flex items-center gap-2">
                          <span className="font-mono text-[11px] text-[var(--text-subtle)]">
                            {String(index + 1).padStart(2, "0")}
                          </span>
                          <span>{section.label}</span>
                        </span>
                        {issues > 0 ? (
                          <span className="rounded-full bg-[var(--status-warning-bg)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--status-warning-text)]">
                            {issues}
                          </span>
                        ) : (
                          <span className="text-[11px] font-semibold text-[var(--status-success-text)]" aria-label="已完成">
                            ✓
                          </span>
                        )}
                      </a>
                    </li>
                  );
                })}
              </ol>
            </nav>

            {checklist.length ? (
              <div className="mt-3 hidden border-t border-[var(--border-cell)] pt-3 lg:block">
                <p className="text-[11px] font-semibold text-[var(--text-muted)]">待处理项</p>
                <ul className="mt-1.5 space-y-1">
                  {checklist.map((item) => (
                    <li key={item.id}>
                      <a
                        href={`#${item.sectionId}`}
                        className="flex items-center justify-between gap-1.5 rounded-md px-2 py-1 text-[11px] text-[var(--status-warning-text)] transition-colors hover:bg-[var(--status-warning-bg)]/60"
                      >
                        <span className="truncate">{item.label}</span>
                        <span aria-hidden="true" className="shrink-0">→</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="mt-3 border-t border-[var(--border-cell)] pt-3">
              <button
                type="button"
                aria-expanded={showReferenceDrawer}
                onClick={() => setShowReferenceDrawer(true)}
                className={`${secondaryButtonClass} w-full`}
              >
                {`1688 对照 (${sourceAttributeCount})`}
              </button>
            </div>
          </div>
        </div>

        {/* 右侧聚焦编辑区 */}
        <form
          ref={formRef}
          id="platform-draft-form"
          method="post"
          inert={classifying}
          onSubmit={handleSubmit}
          noValidate
          onInput={() => setIsDirty(true)}
          onChange={() => setIsDirty(true)}
          className="min-w-0 space-y-5"
        >
          <input type="hidden" name="returnPlatform" value={platformProduct.platform} />
          <input type="hidden" name="returnPath" value={returnPath} />
          <input type="hidden" name="productCodeSource" value={platformProduct.content.productCode?.source ?? "collected_product"} />
          <input type="hidden" name="dynamicFieldsJson" value={JSON.stringify(fieldSchema?.dynamicFields ?? platformProduct.content.dynamicFields ?? {})} />
          <input type="hidden" name="variantAxesJson" value={JSON.stringify(variantAxesFromMapping(
            variants, variantMapping, platformAxes, platformProduct.content.variantAxes,
          ))} />
          {selectedImageGroups.some((group) => group.images.length > 0) ? <input type="hidden" name="mediaSelectionJson" value={JSON.stringify(
            selectedImageGroups.flatMap((group) => group.images.map(({ sourceResourceId }) => ({
              sourceResourceId,
              colorValueId: group.skcId,
            }))),
          )} /> : null}
          {allowPads ? <input type="hidden" name="hasFirstListingPads" value="1" /> : null}
          {allowPads ? padResourceIds.map((id) => <input key={id} type="hidden" name="firstListingPadResourceId" value={id} />) : null}
          {Object.entries(platformProduct.content.defaults ?? {}).map(([name, value]) =>
            <input key={name} type="hidden" name={name} value={value ?? ""} />)}
          {skus.map((sku) => <input key={`source-${sku.sourceSkuId}`} type="hidden" name="skuSourceId" value={sku.sourceSkuId} />)}
          {skus.map((sku) => <input key={`name-${sku.sourceSkuId}`} type="hidden" name="skuName" value={sku.name ?? ""} />)}
          {[...enabledSkuIds].map((skuId) => <input key={`enabled-${skuId}`} type="hidden" name="enabledSkuId" value={skuId} />)}


          <DraftBasicAndAttributesSections
            platformProduct={platformProduct}
            sourceEvidence={sourceEvidence}
            state={state}
          />
          <DraftSpecsAndMediaSections
            platformProduct={platformProduct}
            variants={variants}
            unassignedImages={unassignedImages}
            state={state}
          />
          <DraftPricingAndPackageSections
            platformProduct={platformProduct}
            sourceEvidence={sourceEvidence}
            sourcePackage={sourcePackage}
            state={state}
          />
          <div className="sticky bottom-0 z-10 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-5 py-3 shadow-[var(--shadow-panel)] backdrop-blur-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-[var(--text-muted)]">
                  已启用 <strong className="font-semibold tabular-nums text-[var(--text-primary)]">{enabledSkuIds.size}</strong> 个 SKU
                </span>
                <span className="text-[var(--border-strong)]" aria-hidden="true">·</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 font-medium ${
                    isDirty
                      ? "bg-[var(--status-warning-bg)] text-[var(--status-warning-text)]"
                      : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                  }`}
                >
                  {isDirty ? "有未保存修改（请先保存再发布）" : "内容已保存"}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!platformProduct.shoeSelectionId && <button
                  type="button"
                  disabled={!canOpenPublish}
                  title={isDirty ? "请先保存发布草稿后再发布" : !currentRevisionId ? "请先保存形成草稿版本" : undefined}
                  onClick={() => setShowPublishDialog(true)}
                  className={secondaryButtonClass}
                >
                  发布到店铺
                </button>}
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => { if (formRef.current) void submitDraft(formRef.current); }}
                  className={primaryButtonClass}
                >
                  {saving ? "保存中..." : shared ? "保存并同步可编辑店铺" : "保存发布草稿"}
                </button>
              </div>
            </div>
            {saveError ? (
              <p role="alert" className="mt-2 text-xs text-[var(--status-danger-text,#b91c1c)]">
                {saveError}
              </p>
            ) : null}
          </div>
        </form>
      </div>

      {showReferenceDrawer ? (
        <PlatformDraftReferenceDrawer
          open={showReferenceDrawer}
          onClose={() => setShowReferenceDrawer(false)}
          sourceEvidence={sourceEvidence}
          sourcePackage={sourcePackage}
        />
      ) : null}

      {showPublishDialog && currentRevisionId ? (
        <PlatformProductPublishDialog
          platformDraftId={platformProduct.platformProductId}
          revisionId={currentRevisionId}
          title={titleValue.trim() || platformProduct.sourceProductId}
          requiredSkcCount={countDraftSkcs(platformProduct.content, variants.axes)}
          stores={stores}
          onClose={() => setShowPublishDialog(false)}
        />
      ) : null}
    </>
  );
}
