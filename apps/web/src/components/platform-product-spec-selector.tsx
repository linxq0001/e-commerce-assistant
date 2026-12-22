"use client";

import { PadLibrary } from "./pad-library";
import { type DragEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StatusBadge } from "@/components/ui/badge";
import { draftSections } from "@/lib/draft-sections";
import {
  RuleDrivenDynamicFields,
  type RuleDrivenFieldRule,
  type RuleDrivenFieldValue,
} from "./rule-driven-dynamic-fields";
import { PlatformDraftCopyActions, type DraftCopyGeneration } from "./platform-draft-copy-actions";
import { PlatformDraftReferenceDrawer, type DraftChecklistItem } from "./platform-draft-reference-panel";
import { PlatformProductPublishDialog } from "./platform-product-pool";
import { countDraftSkcs } from "./store-publish-quotas";

type CategoryResolution = {
  resolvedAt?: string;
  confidence?: "high" | "medium" | "low" | "none";
  source?: "rules" | "ai" | "platform_api";
  selectedCategoryId?: string;
  evidence?: string[];
  candidates?: Array<{
    categoryId: string;
    label: string;
    path?: string[];
    score?: number;
    reason?: string;
  }>;
};

export type AiGeneratedMediaCandidate = {
  candidateId: string;
  colorValueId: string;
  sourceResourceId: string;
  template: "studio_cleanup" | "model_wear";
  targetSlot: "detail" | "square";
  status: "queued" | "running" | "pending_review" | "applied" | "discarded" | "failed";
  width?: number;
  height?: number;
  model?: string;
  reason?: string;
};

type PlatformProduct = {
  platformProductId: string;
  revisionId?: string;
  validationIssues?: string[];
  sourceProductId: string;
  platform: string;
  copyGeneration?: DraftCopyGeneration;
  aiGeneratedMedia?: AiGeneratedMediaCandidate[];
  content: {
    productCode?: { value?: string; source?: string };
    title?: { value?: string; source?: string };
    description?: { value?: string; source?: string };
    searchKeywords?: { value?: string[]; source?: string };
    visualStyleTags?: {
      tags?: string[];
      extractedAt?: string;
      model?: string;
      briefVersion?: string;
      productPositioning?: string;
      silhouetteAndDetails?: string[];
      wearingOccasions?: string[];
      misleadingSourceTerms?: string[];
    };
    copyGeneration?: DraftCopyGeneration;
    categoryId?: string;
    categoryResolution?: CategoryResolution;
    dynamicFields?: Record<string, {
      value?: unknown;
      source?: string;
      evidenceRef?: string;
      confidence?: "high" | "medium" | "low";
      reason?: string;
    }>;
    defaults?: {
      shipFrom?: string;
      warehouse?: string;
      currency?: string;
      logisticsTemplate?: string;
      serviceTemplate?: string;
    };
    mediaClassification?: {
      colorAxisCode?: string;
    };
    firstListingPadResourceIds?: string[];
    skus?: Array<{
      sourceSkuId: string;
      name?: string;
      enabled?: boolean;
      inventory?: number;
      price?: { amount?: string; confirmed?: boolean } | null;
    }>;
    variantAxes?: VariantAxisMappingEntry[];
  };
};

export type VariantAxisMappingEntry = {
  axisCode?: string;
  sourceName?: string;
  platformAttributeId?: string;
  platformAttributeLabel?: string;
  values?: Array<{
    valueId?: string;
    sourceLabel?: string;
    platformValueId?: string;
    platformValueLabel?: string;
    platformValueSource?: "enum" | "custom";
  }>;
};

/** 平台主规格允许自定义值时，用这个值在界面上表示“填来源颜色本身”。 */
const customVariantValueToken = "__custom__";

export type PlatformVariantAxis = {
  id: string;
  label: string;
  labelEn?: string;
  role?: "main" | "other";
  options: Array<{ id: string; label: string; labelEn?: string; groupLabel?: string }>;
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

type SourcePublishingEvidence = {
  productCode: string;
  sourceTitle?: string;
  canonicalUrl?: string;
  categoryLabel?: string;
  purchasePrice?: { amount: string; currency: string } | null;
  attributes: Array<{ name: string; value: string }>;
};

export type SourcePackageInfo = {
  weightGrams?: number;
  dimensionsCm?: { length: number; width: number; height: number };
  volumeCubicCm?: number;
  /** 数值来源：采集、人工改动，或采集缺失时的系统默认值。 */
  weightSource?: "collected_product" | "generated" | "manual";
  dimensionsSource?: "collected_product" | "generated" | "manual";
};

type PublishingStoreOption = {
  storeId: string;
  name: string;
  platform: string;
  connectionStatus?: string;
};

type FieldSchema = {
  categoryId: string;
  revisionId?: string;
  ruleVersionId: string;
  rulesSource?: "local-cache" | "platform-page" | "shein-api";
  fields: Array<Partial<RuleDrivenFieldRule> & { id: string; required: boolean }>;
  dynamicFields: Record<string, RuleDrivenFieldValue>;
  issues: string[];
  sourceMappedFieldIds: string[];
  optionalAiFieldIds?: string[];
  variantAxes?: PlatformVariantAxis[];
  variantAxisMapping?: VariantAxisMappingEntry[];
  aiFill?: {
    filledFieldIds: string[];
    candidateCount?: number;
    error?: string;
  };
};

export type SkcImageGroup = {
  skcId: string;
  label: string;
  generatedSquareSrc?: string;
  generatedSwatchSrc?: string;
  generatedSwatchColor?: string;
  images: Array<{
    sourceResourceId: string;
    src: string;
    isManual?: boolean;
    isAiGenerated?: boolean;
    isDetail?: boolean;
  }>;
};

export function appendSkcImage(
  groups: SkcImageGroup[],
  skcId: string,
  image: SkcImageGroup["images"][number],
): SkcImageGroup[] {
  const index = groups.findIndex((group) => group.skcId === skcId);
  if (index < 0) return groups;
  const target = groups[index]!;
  if (target.images.some((item) => item.sourceResourceId === image.sourceResourceId)) return groups;
  const next = [...groups];
  next[index] = { ...target, images: [...target.images, image] };
  return next;
}

export function reorderSkcImage(
  groups: SkcImageGroup[],
  skcId: string,
  fromIndex: number,
  toIndex: number,
): SkcImageGroup[] {
  const groupIndex = groups.findIndex((group) => group.skcId === skcId);
  const group = groups[groupIndex];
  if (!group || fromIndex === toIndex || fromIndex < 0 || toIndex < 0 ||
    fromIndex >= group.images.length || toIndex >= group.images.length) return groups;
  const images = [...group.images];
  const [moved] = images.splice(fromIndex, 1);
  if (!moved) return groups;
  images.splice(toIndex, 0, moved);
  const next = [...groups];
  next[groupIndex] = { ...group, images };
  return next;
}

export function removeSkcImage(
  groups: SkcImageGroup[],
  skcId: string,
  sourceResourceId: string,
): SkcImageGroup[] {
  const groupIndex = groups.findIndex((group) => group.skcId === skcId);
  const group = groups[groupIndex];
  if (!group || group.images.length <= 1 || !group.images.some((image) => image.sourceResourceId === sourceResourceId)) {
    return groups;
  }
  const next = [...groups];
  next[groupIndex] = {
    ...group,
    images: group.images.filter((image) => image.sourceResourceId !== sourceResourceId),
  };
  return next;
}

export function trimSkcImagesToLimit(
  groups: SkcImageGroup[],
  skcId: string,
  maxCount: number,
): SkcImageGroup[] {
  const groupIndex = groups.findIndex((group) => group.skcId === skcId);
  const group = groups[groupIndex];
  if (!group || maxCount < 1 || group.images.length <= maxCount) return groups;
  const next = [...groups];
  next[groupIndex] = { ...group, images: group.images.slice(0, maxCount) };
  return next;
}

export type AxisValueSelection = Record<string, Set<string>>;

export function buildAxisValueSelection(
  variants: SourceVariants,
  enabledSkuIds: Set<string>,
): AxisValueSelection {
  return Object.fromEntries(variants.axes.map((axis) => [
    axis.code,
    new Set(axis.values.flatMap((value) => variants.skus.some((sku) =>
      enabledSkuIds.has(sku.sourceSkuId) && sku.selections.some((selection) =>
        selection.axisCode === axis.code && selection.valueId === value.valueId))
      ? [value.valueId]
      : [])),
  ]));
}

export function invertAxisValueSelection(
  selectedValues: AxisValueSelection,
  variants: SourceVariants,
  axisCode: string,
): AxisValueSelection {
  const axis = variants.axes.find((item) => item.code === axisCode);
  if (!axis) return selectedValues;
  const current = selectedValues[axisCode] ?? new Set<string>();
  return {
    ...selectedValues,
    [axisCode]: new Set(axis.values.flatMap((value) => current.has(value.valueId) ? [] : [value.valueId])),
  };
}

export function enabledSkuIdsFromAxisSelection(
  variants: SourceVariants,
  selectedValues: AxisValueSelection,
  availableSkuIds: Set<string>,
): Set<string> {
  return new Set(variants.skus.flatMap((sku) =>
    availableSkuIds.has(sku.sourceSkuId) && sku.selections.every((selection) =>
      selectedValues[selection.axisCode]?.has(selection.valueId) !== false)
      ? [sku.sourceSkuId]
      : []));
}

function toggleAxisValueSelection(
  selectedValues: AxisValueSelection,
  axisCode: string,
  valueId: string,
): AxisValueSelection {
  const values = new Set(selectedValues[axisCode] ?? []);
  if (values.has(valueId)) values.delete(valueId);
  else values.add(valueId);
  return { ...selectedValues, [axisCode]: values };
}

type VariantMappingState = Record<string, { attributeId: string; values: Record<string, string> }>;

export function variantMappingFromAxes(axes: VariantAxisMappingEntry[] | undefined): VariantMappingState {
  return Object.fromEntries((axes ?? []).flatMap((axis) => typeof axis.axisCode !== "string" ? [] : [[
    axis.axisCode,
    {
      attributeId: axis.platformAttributeId ?? "",
      values: Object.fromEntries((axis.values ?? []).flatMap((value) =>
        typeof value.valueId === "string"
          ? [[value.valueId, value.platformValueSource === "custom"
              ? customVariantValueToken
              : value.platformValueId ?? ""]]
          : [])),
    },
  ] as const]));
}

/** 把界面上的映射写成草稿的 variantAxes；标签取平台规则里的原文，便于复核。 */
export function variantAxesFromMapping(
  variants: SourceVariants,
  mapping: VariantMappingState,
  platformAxes: PlatformVariantAxis[] | undefined,
  fallback: VariantAxisMappingEntry[] | undefined,
): VariantAxisMappingEntry[] {
  const fallbackByAxisCode = new Map((fallback ?? []).flatMap((axis) =>
    typeof axis.axisCode === "string" ? [[axis.axisCode, axis] as const] : []));
  return variants.axes.map((axis) => {
    const entry = mapping[axis.code] ?? { attributeId: "", values: {} };
    const platformAxis = (platformAxes ?? []).find((candidate) => candidate.id === entry.attributeId);
    const previous = fallbackByAxisCode.get(axis.code);
    const previousValues = new Map((previous?.values ?? []).flatMap((value) =>
      typeof value.valueId === "string" ? [[value.valueId, value] as const] : []));
    return {
      axisCode: axis.code,
      sourceName: axis.name ?? axis.code,
      platformAttributeId: platformAxis?.id ?? (entry.attributeId ? entry.attributeId : ""),
      platformAttributeLabel: platformAxis?.label ?? previous?.platformAttributeLabel ?? "",
      values: axis.values.map((value) => {
        const optionId = entry.values[value.valueId] ?? "";
        const custom = optionId === customVariantValueToken;
        const option = platformAxis?.options.find((candidate) => candidate.id === optionId);
        const before = previousValues.get(value.valueId);
        return {
          valueId: value.valueId,
          sourceLabel: value.label,
          platformValueId: custom ? "" : option?.id ?? (optionId || ""),
          platformValueLabel: custom
            ? value.label
            : option?.label ?? (optionId ? before?.platformValueLabel ?? "" : ""),
          ...(custom ? { platformValueSource: "custom" as const } : {}),
        };
      }),
    };
  });
}

function unifiedSkuField<T>(
  skus: NonNullable<PlatformProduct["content"]["skus"]>,
  read: (sku: NonNullable<PlatformProduct["content"]["skus"]>[number]) => T | undefined,
): T | undefined {
  const enabled = skus.filter((sku) => sku.enabled !== false);
  const basis = enabled.length ? enabled : skus;
  const values = basis.map(read);
  const first = values[0];
  return first === undefined || values.some((value) => value !== first) ? undefined : first;
}

function confidenceLabel(confidence: CategoryResolution["confidence"]): string {
  if (confidence === "high") return "高置信度";
  if (confidence === "medium") return "中置信度";
  if (confidence === "low") return "低置信度";
  return "未识别";
}

function confidenceTone(confidence: CategoryResolution["confidence"]): "success" | "warning" | "danger" {
  if (confidence === "high") return "success";
  if (confidence === "medium") return "warning";
  return "danger";
}

function candidateLabel(resolution: CategoryResolution, categoryId: string): string {
  const candidate = resolution.candidates?.find((item) => item.categoryId === categoryId);
  if (!candidate) return categoryId;
  return candidate.path?.length ? candidate.path.join(" > ") : candidate.label;
}

const maxTitleLength = 150;
const sheinMaxSkcGalleryMedia = 11;

export function PlatformProductSpecSelector({
  platformProduct,
  variants,
  sourceEvidence,
  sourcePackage,
  imageGroups = [],
  stores = [],
  returnPath,
}: {
  platformProduct: PlatformProduct;
  variants: SourceVariants;
  sourceEvidence?: SourcePublishingEvidence;
  sourcePackage?: SourcePackageInfo;
  imageGroups?: SkcImageGroup[];
  stores?: PublishingStoreOption[];
  returnPath: string;
}) {
  const skus = platformProduct.content.skus ?? [];
  const [titleValue, setTitleValue] = useState(platformProduct.content.title?.value ?? "");
  const [descriptionValue, setDescriptionValue] = useState(platformProduct.content.description?.value ?? "");
  const [searchKeywordsText, setSearchKeywordsText] = useState(
    (platformProduct.content.searchKeywords?.value ?? []).join(", "),
  );
  const [keywordsCopied, setKeywordsCopied] = useState(false);
  const [categoryId, setCategoryId] = useState(platformProduct.content.categoryId ?? "");
  const [fieldSchema, setFieldSchema] = useState<FieldSchema | null>(null);
  const [schemaError, setSchemaError] = useState("");
  const [schemaNotice, setSchemaNotice] = useState("");
  const [loadingSchema, setLoadingSchema] = useState(false);
  const [resolution, setResolution] = useState<CategoryResolution | undefined>(
    platformProduct.content.categoryResolution,
  );
  const [resolving, setResolving] = useState(false);
  const [resolutionError, setResolutionError] = useState("");
  const [localCategoryCount, setLocalCategoryCount] = useState<number | null>(null);
  const [catalogSyncedAt, setCatalogSyncedAt] = useState<string>("");
  const [showReferenceDrawer, setShowReferenceDrawer] = useState(false);
  const [showCategoryOptions, setShowCategoryOptions] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [prevSyncedCategoryId, setPrevSyncedCategoryId] = useState(
    platformProduct.content.categoryId?.trim() ?? "",
  );
  const [prevSyncedResolution, setPrevSyncedResolution] = useState(
    platformProduct.content.categoryResolution,
  );
  const incomingCategoryId = platformProduct.content.categoryId?.trim() ?? "";
  if (!isDirty) {
    if (incomingCategoryId !== prevSyncedCategoryId) {
      setPrevSyncedCategoryId(incomingCategoryId);
      if (incomingCategoryId && !categoryId.trim()) {
        setCategoryId(incomingCategoryId);
      }
    }
    if (platformProduct.content.categoryResolution !== prevSyncedResolution) {
      setPrevSyncedResolution(platformProduct.content.categoryResolution);
      if (platformProduct.content.categoryResolution && !resolution) {
        setResolution(platformProduct.content.categoryResolution);
      }
    }
  }
  const [showPublishDialog, setShowPublishDialog] = useState(false);

  const availableSkuIds = new Set(skus.map((sku) => sku.sourceSkuId));
  const [editedAxes, setEditedAxes] = useState<AxisValueSelection | null>(null);
  // 从规格轴反推会补齐原本未启用的组合，仅在主动编辑规格后使用。
  const enabledSkuIds = editedAxes
    ? enabledSkuIdsFromAxisSelection(variants, editedAxes, availableSkuIds)
    : new Set(skus.filter((sku) => sku.enabled !== false).map((sku) => sku.sourceSkuId));
  const selectedAxisValues = editedAxes ?? buildAxisValueSelection(variants, enabledSkuIds);
  const [selectedImageGroups, setSelectedImageGroups] = useState(imageGroups);
  const [classifying, setClassifying] = useState(false);
  const [classificationError, setClassificationError] = useState("");
  const classificationUrl = `/api/publishing/platform-drafts/${encodeURIComponent(platformProduct.platformProductId)}/media-classification`;
  const classificationRequest = useRef<AbortController | null>(null);
  useEffect(() => () => classificationRequest.current?.abort(), [classificationUrl]);

  async function reclassifyImages() {
    if (!window.confirm("重新识别整款商品的图片颜色？将从采集原图重新分组和排序，之前移除的原图可能重新出现。手动上传和已采用的 AI 图片会保留。")) return;
    setClassificationError("");
    setClassifying(true);
    const controller = new AbortController();
    classificationRequest.current = controller;
    try {
      const response = await fetch(classificationUrl, {
        method: "POST", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      });
      if (!response.ok) throw new Error();
      const deadline = Date.now() + 120_000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const progress = await fetch(classificationUrl, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
        });
        if (!progress.ok) throw new Error();
        const job = await progress.json() as { status: string; result?: string };
        if (controller.signal.aborted) return;
        if (job.status !== "completed") continue;
        if (job.result === "ready") {
          window.location.reload();
          return;
        }
        setClassificationError(job.result === "unsupported" ? "缺少可识别的颜色规格或参考图片。" : "分色失败，请稍后重新识别。");
        return;
      }
      setClassificationError("后台仍在分色，请稍后刷新页面查看结果。");
    } catch {
      if (!controller.signal.aborted) setClassificationError("暂时无法获取分色结果，请刷新页面后重试。");
    } finally {
      setClassifying(false);
    }
  }
  const [padResourceIds, setPadResourceIds] = useState(platformProduct.content.firstListingPadResourceIds ?? []);
  const allowPads = platformProduct.platform === "shein-us-marketplace";
  const usesPadLibrary = allowPads && !platformProduct.content.firstListingPadResourceIds?.length;
  const maxImagesPerSkc = platformProduct.platform === "shein-us-marketplace" ? sheinMaxSkcGalleryMedia : undefined;
  const [variantMapping, setVariantMapping] = useState<VariantMappingState>(
    () => variantMappingFromAxes(platformProduct.content.variantAxes),
  );
  const platformAxes = fieldSchema?.variantAxes ?? [];

  // 售价、库存和包装尺寸（带体积与长≥宽≥高实时计算）。
  const initialPrice = String(unifiedSkuField(skus, (sku) => sku.price?.amount) ?? defaultSkuPrice);
  const initialInventory = String(unifiedSkuField(skus, (sku) => sku.inventory) ?? defaultSkuInventory);
  const [priceValue, setPriceValue] = useState(initialPrice);
  const [inventoryValue, setInventoryValue] = useState(initialInventory);
  const [weightValue, setWeightValue] = useState(String(sourcePackage?.weightGrams ?? defaultWeightGrams));
  const initialDimensions = sourcePackage?.dimensionsCm ?? {
    length: defaultDimensionsCm[0],
    width: defaultDimensionsCm[1],
    height: defaultDimensionsCm[2],
  };
  const [dimensions, setDimensions] = useState(initialDimensions);
  const [dimensionsSource, setDimensionsSource] = useState<"collected_product" | "generated" | "manual">(
    !sourcePackage?.dimensionsCm || sourcePackage.dimensionsSource === "generated"
      ? "generated"
      : sourcePackage.dimensionsSource ?? "collected_product",
  );

  const setAxisMapping = (axisCode: string, attributeId: string) => {
    setIsDirty(true);
    setVariantMapping((current) => {
      const axis = platformAxes.find((candidate) => candidate.id === attributeId);
      return {
        ...current,
        [axisCode]: {
          attributeId,
          // 换轴后旧的平台规格值不再属于这个轴，保留跨轴不会生效的映射会误导复核。
          values: attributeId === current[axisCode]?.attributeId
            ? current[axisCode]?.values ?? {}
            : Object.fromEntries([...variants.axes.find((item) => item.code === axisCode)?.values ?? []]
              .flatMap((value) => axis?.options.some((option) => option.id === value.valueId)
                ? [[value.valueId, value.valueId] as const]
                : [])),
        },
      };
    });
  };

  const setValueMapping = (axisCode: string, valueId: string, platformValueId: string) => {
    setIsDirty(true);
    setVariantMapping((current) => ({
      ...current,
      [axisCode]: {
        attributeId: current[axisCode]?.attributeId ?? "",
        values: { ...current[axisCode]?.values, [valueId]: platformValueId },
      },
    }));
  };

  const toggleAxisValue = (axisCode: string, valueId: string) => {
    setIsDirty(true);
    setEditedAxes((current) => toggleAxisValueSelection(current ?? selectedAxisValues, axisCode, valueId));
  };

  const invertAxisValues = (axisCode: string) => {
    setIsDirty(true);
    setEditedAxes((current) => invertAxisValueSelection(current ?? selectedAxisValues, variants, axisCode));
  };

  const axisValueSelected = (axisCode: string, valueId: string) =>
    selectedAxisValues[axisCode]?.has(valueId) === true;

  const [fillingAttributes, setFillingAttributes] = useState(false);
  const [schemaRenderSeq, setSchemaRenderSeq] = useState(0);
  const [revisionOverride, setRevisionOverride] = useState<{ base: string; next: string } | null>(null);
  const currentRevisionId = revisionOverride && revisionOverride.base === (platformProduct.revisionId ?? "")
    ? revisionOverride.next
    : (platformProduct.revisionId ?? "");
  const autoAiFilledCategories = useRef(new Set<string>());
  const fieldSchemaRequest = useRef<AbortController | null>(null);

  const requestFieldSchema = useCallback(async (
    requestedCategoryId: string,
    options: { fillWithAi?: boolean; allowAutoFill?: boolean } = {},
  ) => {
    fieldSchemaRequest.current?.abort();
    const controller = new AbortController();
    fieldSchemaRequest.current = controller;
    setFieldSchema((current) => current?.categoryId === requestedCategoryId ? current : null);
    async function fetchSchema(
      targetCategoryId: string,
      fetchOptions: { fillWithAi?: boolean; allowAutoFill?: boolean },
    ) {
      const fillWithAi = fetchOptions.fillWithAi === true;
      const allowAutoFill = fetchOptions.allowAutoFill === true;
      setLoadingSchema(true);
      setFillingAttributes(fillWithAi);
      setSchemaError("");
      setSchemaNotice("");
      let shouldAutoFillAfterLoad = false;
      try {
        const response = await fetch(`/api/publishing/platform-drafts/${encodeURIComponent(platformProduct.platformProductId)}/field-schema`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            categoryId: targetCategoryId,
            localOnly: platformProduct.platform !== "shein-us-marketplace",
            ...(fillWithAi ? { fillWithAi: true } : {}),
          }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(fillWithAi ? 90_000 : 30_000)]),
        });
        const body = await response.json().catch(() => null) as (FieldSchema & { code?: string; detail?: string }) | null;
        if (controller.signal.aborted) return;
        if (!response.ok || !body?.fields || !body.dynamicFields) {
          setSchemaError(body?.code === "platform_rules_not_cached"
            ? "本地暂无该类目的字段，请先同步类目数据。"
            : body?.code === "store_connection_required" || body?.code === "shein_openapi_authorization_required"
              ? "请先在店铺管理中连接已授权 SHEIN API 的店铺，然后重试。"
              : body?.detail ?? "无法读取属性，请检查末级类目 ID 和店铺授权。");
          return;
        }
        setFieldSchema(body);
        if (body.revisionId) setRevisionOverride({ base: platformProduct.revisionId ?? "", next: body.revisionId });
        if (fillWithAi && body.aiFill?.filledFieldIds.length) setSchemaRenderSeq((seq) => seq + 1);
        if (body.variantAxisMapping) setVariantMapping(variantMappingFromAxes(body.variantAxisMapping));
        if (fillWithAi && body.aiFill) {
          if (body.aiFill.error) {
            setSchemaError(`AI 补齐属性失败：${body.aiFill.error}`);
          } else if (body.aiFill.filledFieldIds.length > 0) {
            setSchemaNotice(`AI 已补齐 ${body.aiFill.filledFieldIds.length} 项属性，请核对后保存。`);
          } else if (body.aiFill.candidateCount === 0) {
            setSchemaNotice("当前没有可由 AI 补齐的空白枚举属性。");
          } else {
            setSchemaNotice("AI 未能从当前商品信息中确定可自动补齐的属性，请手工选择。");
          }
        }
        if (!fillWithAi && allowAutoFill && !autoAiFilledCategories.current.has(body.categoryId)) {
          const hasAiSuggestions = Object.values(body.dynamicFields).some(
            (entry) => entry?.source === "ai_suggestion",
          );
          const isFieldEmpty = (fieldId: string) => {
            const val = body.dynamicFields[fieldId]?.value;
            return Array.isArray(val)
              ? val.length === 0
              : (val === undefined || val === null || String(val).trim() === "");
          };
          const hasMissingRequired = body.fields.some(
            (field) => field.required && Boolean(field.options?.length) && isFieldEmpty(field.id),
          );
          const hasMissingFillableFields = body.fields.some(
            (field) => (field.required || field.requirement === "recommended")
              && Boolean(field.options?.length)
              && isFieldEmpty(field.id),
          );
          const optionalIds = body.optionalAiFieldIds ?? [];
          const needsOptionalFill = optionalIds.some(isFieldEmpty)
            && !optionalIds.some((id) => body.dynamicFields[id]?.source === "ai_suggestion");
          if (hasMissingRequired || needsOptionalFill || (!hasAiSuggestions && hasMissingFillableFields)) {
            autoAiFilledCategories.current.add(body.categoryId);
            shouldAutoFillAfterLoad = true;
          }
        }
      } catch {
        if (!controller.signal.aborted) {
          setSchemaError(fillWithAi ? "AI 补齐属性超时，可手动填写或重试。" : "读取类目字段超时，请重试。");
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoadingSchema(false);
          setFillingAttributes(false);
        }
      }
      if (shouldAutoFillAfterLoad && !controller.signal.aborted) {
        await fetchSchema(targetCategoryId, { fillWithAi: true });
      }
    }
    await fetchSchema(requestedCategoryId, options);
  }, [platformProduct.platformProductId, platformProduct.platform, platformProduct.revisionId]);

  useEffect(() => {
    const savedCategoryId = platformProduct.content.categoryId?.trim();
    if (!savedCategoryId) return;
    const timer = setTimeout(() => void requestFieldSchema(savedCategoryId, { allowAutoFill: true }), 0);
    return () => clearTimeout(timer);
  }, [platformProduct.content.categoryId, requestFieldSchema]);

  const loadFieldSchema = () => {
    if (!categoryId.trim() || loadingSchema) return;
    void requestFieldSchema(categoryId.trim());
  };

  const fillAttributesWithAi = () => {
    if (!categoryId.trim() || loadingSchema) return;
    autoAiFilledCategories.current.add(categoryId.trim());
    void requestFieldSchema(categoryId.trim(), { fillWithAi: true });
  };

  const identifyCategory = useCallback(async (refreshCatalog: boolean, force = false) => {
    if (resolving) return;
    setResolving(true);
    setResolutionError("");
    const requestAtStart = fieldSchemaRequest.current;
    try {
      const response = await fetch(
        `/api/publishing/platform-drafts/${encodeURIComponent(platformProduct.platformProductId)}/category-resolution`,
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ refreshCatalog, localOnly: !refreshCatalog, rerun: refreshCatalog || force, force }),
          signal: AbortSignal.timeout(120_000),
        },
      );
      const body = await response.json().catch(() => null) as {
        resolution?: CategoryResolution;
        localCategoryCount?: number;
        catalogSyncedAt?: string;
        code?: string;
        detail?: string;
      } | null;
      if (!response.ok || !body?.resolution) {
        setResolutionError(body?.code === "category_catalog_not_cached"
          ? "本地尚无平台类目目录，请先点“同步平台目录”。"
          : body?.detail ?? "自动识别失败，请重试。");
        return;
      }
      if (requestAtStart !== fieldSchemaRequest.current || requestAtStart?.signal.aborted) return;
      setResolution(body.resolution);
      if (typeof body.localCategoryCount === "number") setLocalCategoryCount(body.localCategoryCount);
      setCatalogSyncedAt(body.catalogSyncedAt ?? "");
      const identified = body.resolution.selectedCategoryId?.trim();
      if (identified) {
        setCategoryId(identified);
        await requestFieldSchema(identified);
      } else {
        setResolutionError("没有足够证据识别末级类目，请从候选类目中选择或手工填写。");
      }
    } catch {
      setResolutionError("自动识别超时，请重试。");
    } finally {
      setResolving(false);
    }
  }, [platformProduct.platformProductId, requestFieldSchema, resolving]);

  const adoptCandidate = (candidateCategoryId: string) => {
    setCategoryId(candidateCategoryId);
    setShowCategoryOptions(false);
    setIsDirty(true);
    void requestFieldSchema(candidateCategoryId, { allowAutoFill: true });
  };

  // 草稿还没有末级类目时自动识别一次，不需要人工点“立即识别”。
  // 标记放在 setTimeout 回调内，避免 React StrictMode 首次挂载卸载取消定时器后永久跳过。
  const autoIdentifyStarted = useRef(false);
  useEffect(() => {
    if (autoIdentifyStarted.current) return;
    if (platformProduct.content.categoryId?.trim() || resolution) return;
    const timer = setTimeout(() => {
      if (autoIdentifyStarted.current) return;
      autoIdentifyStarted.current = true;
      void identifyCategory(false);
    }, 0);
    return () => clearTimeout(timer);
  }, [platformProduct.content.categoryId, resolution, identifyCategory]);

  const attributeIssueCount = fieldSchema?.issues.filter((issue) => issue.startsWith("field:")).length ?? 0;
  const fieldRules = fieldSchema ? Object.fromEntries(fieldSchema.fields.map((field) => [field.id, {
    required: field.required,
    requirement: field.requirement ?? (field.required ? "required" : "optional"),
    label: field.label ?? field.id,
    ...(field.labelEn ? { labelEn: field.labelEn } : {}),
    control: field.control ?? "text",
    options: field.options ?? [],
    optionLabels: field.optionLabels ?? {},
    conditions: field.conditions ?? [],
    constraints: field.constraints ?? {},
  } satisfies RuleDrivenFieldRule])) : {};

  const colorAxisCode = platformProduct.content.mediaClassification?.colorAxisCode;
  const colorAxis = variants.axes.find((axis) =>
    (colorAxisCode && axis.code === colorAxisCode)
    || axis.code === "color"
    || /颜色|color|colour/i.test(axis.name ?? axis.code),
  );
  const isSkcEnabled = (skcId: string) => {
    if (!skus.length || !colorAxis) return true;
    return selectedAxisValues[colorAxis.code]?.has(skcId) === true;
  };

  const titleCharCount = [...titleValue.trim()].length;
  const titleOverLimit = titleCharCount > maxTitleLength;
  const copyGeneration = platformProduct.copyGeneration ?? platformProduct.content.copyGeneration;
  const hasAiReview = copyGeneration?.status === "pending_confirmation"
    || platformProduct.validationIssues?.includes("copy:ai-pending")
    || Object.values(platformProduct.content.dynamicFields ?? {}).some((field) => field.source === "ai_suggestion")
    || Boolean(platformProduct.validationIssues?.some((issue) => issue.endsWith(":ai-review") && issue.startsWith("field:")));
  const weightNumber = Number(weightValue);
  const weightIsDefault = sourcePackage?.weightGrams === undefined || sourcePackage?.weightSource === "generated";
  const dimensionsAreDefault = dimensionsSource === "generated";
  const dimensionsOrderValid = dimensions.length >= dimensions.width
    && dimensions.width >= dimensions.height
    && dimensions.height > 0;
  const volumeCubicCm = dimensions.length > 0 && dimensions.width > 0 && dimensions.height > 0
    ? Number((dimensions.length * dimensions.width * dimensions.height).toFixed(2))
    : (sourcePackage?.volumeCubicCm ?? defaultDimensionsCm[0] * defaultDimensionsCm[1] * defaultDimensionsCm[2]);

  const checklist = useMemo<DraftChecklistItem[]>(() => {
    const items: DraftChecklistItem[] = [];
    if (!titleValue.trim()) items.push({ id: "title-req", label: "填写英文商品标题", sectionId: "basic" });
    else if (titleOverLimit) items.push({ id: "title-len", label: `英文标题超出 ${maxTitleLength} 字符上限`, sectionId: "basic" });
    if (!descriptionValue.trim()) items.push({ id: "desc-req", label: "填写英文商品描述", sectionId: "basic" });
    if (
      platformProduct.validationIssues?.includes("copy:ai-pending")
      || (copyGeneration?.status === "pending_confirmation"
        && (platformProduct.content.title?.source === "ai_suggestion"
          || platformProduct.content.description?.source === "ai_suggestion"))
    ) {
      items.push({ id: "copy-ai", label: "确认或改写 AI 英文文案", sectionId: "basic" });
    }
    if (!categoryId.trim()) items.push({ id: "cat-req", label: "识别或填写末级类目 ID", sectionId: "basic" });
    else if (platformProduct.validationIssues?.includes("category:ai-review")) {
      items.push({ id: "cat-ai", label: "复核低置信度的末级类目", sectionId: "basic" });
    }
    if (categoryId.trim() && !fieldSchema) {
      items.push({ id: "attr-schema", label: loadingSchema ? "正在读取类目字段" : "读取类目字段", sectionId: "attributes" });
    }
    if (fieldSchema) {
      const missingRequired = fieldSchema.fields.filter((rule) => {
        if (!rule.required || !(rule.conditions ?? []).every(({ fieldId, equals }) =>
          fieldSchema.dynamicFields[fieldId]?.value === equals)) return false;
        const val = fieldSchema.dynamicFields[rule.id]?.value;
        return Array.isArray(val) ? val.length === 0 : (val === undefined || val === null || String(val).trim() === "");
      });
      const pendingAi = fieldSchema.fields.filter((rule) =>
        (rule.required && fieldSchema.dynamicFields[rule.id]?.source === "ai_suggestion")
        || platformProduct.validationIssues?.includes(`field:${rule.id}:ai-review`));
      if (missingRequired.length) {
        items.push({ id: "attr-req", label: `补齐 ${missingRequired.length} 项必填属性`, sectionId: "attributes" });
      }
      if (pendingAi.length) {
        items.push({ id: "attr-ai", label: `确认 ${pendingAi.length} 项 AI 候选属性`, sectionId: "attributes" });
      }
    }
    if (skus.length > 0 && enabledSkuIds.size === 0) {
      items.push({ id: "sku-req", label: "至少保留 1 个可采购 SKU", sectionId: "specs" });
    }
    const activeGroups = selectedImageGroups.filter((group) =>
      !skus.length || !colorAxis || selectedAxisValues[colorAxis.code]?.has(group.skcId) === true);
    if (activeGroups.some((group) => group.images.length === 0) || (selectedImageGroups.length === 0)) {
      items.push({ id: "media-req", label: "启用颜色各保留至少 1 张图", sectionId: "media" });
    } else if (maxImagesPerSkc !== undefined && activeGroups.some((group) => group.images.length > maxImagesPerSkc)) {
      items.push({ id: "media-max", label: `每个启用颜色最多保留 ${maxImagesPerSkc} 张图`, sectionId: "media" });
    }
    const parsedPrice = Number(priceValue);
    if (!priceValue.trim() || !Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      items.push({ id: "price-req", label: "填写大于 0 的统一售价", sectionId: "pricing" });
    }
    if (!dimensionsOrderValid || !Number.isFinite(weightNumber) || weightNumber <= 0) {
      items.push({ id: "pkg-req", label: "检查重量与长 ≥ 宽 ≥ 高", sectionId: "package" });
    }
    return items;
  }, [
    titleValue,
    titleOverLimit,
    descriptionValue,
    copyGeneration?.status,
    platformProduct.validationIssues,
    platformProduct.content.title?.source,
    platformProduct.content.description?.source,
    categoryId,
    fieldSchema,
    loadingSchema,
    skus.length,
    enabledSkuIds.size,
    selectedImageGroups,
    colorAxis,
    selectedAxisValues,
    priceValue,
    dimensionsOrderValid,
    weightNumber,
    maxImagesPerSkc,
  ]);

  const sectionIssueCount = (sectionId: string) =>
    checklist.filter((item) => item.sectionId === sectionId).length;

  const canOpenPublish = !isDirty && Boolean(currentRevisionId);
  const trimmedCategoryId = categoryId.trim();
  const matchedCategoryLabel = trimmedCategoryId
    ? (resolution?.candidates?.some((item) => item.categoryId === trimmedCategoryId)
      ? candidateLabel(resolution, trimmedCategoryId)
      : `已选类目 #${trimmedCategoryId}`)
    : (resolving ? "正在自动识别末级类目…" : "尚未识别或填写末级类目");
  const sourceAttributeCount = (sourceEvidence?.attributes ?? []).filter((item) => item.name !== "货号").length;

  return (
    <>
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
          id="platform-draft-form"
          inert={classifying}
          action={`/api/publishing/platform-products/${encodeURIComponent(platformProduct.platformProductId)}/revisions`}
          method="post"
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
            selectedImageGroups.flatMap((group) => group.images.map(({ sourceResourceId }) => ({ sourceResourceId }))),
          )} /> : null}
          {allowPads ? <input type="hidden" name="hasFirstListingPads" value="1" /> : null}
          {allowPads ? padResourceIds.map((id) => <input key={id} type="hidden" name="firstListingPadResourceId" value={id} />) : null}
          {Object.entries(platformProduct.content.defaults ?? {}).map(([name, value]) =>
            <input key={name} type="hidden" name={name} value={value ?? ""} />)}
          {skus.map((sku) => <input key={`source-${sku.sourceSkuId}`} type="hidden" name="skuSourceId" value={sku.sourceSkuId} />)}
          {skus.map((sku) => <input key={`name-${sku.sourceSkuId}`} type="hidden" name="skuName" value={sku.name ?? ""} />)}
          {[...enabledSkuIds].map((skuId) => <input key={`enabled-${skuId}`} type="hidden" name="enabledSkuId" value={skuId} />)}

          <DraftSection
            id="basic"
            index="01"
            title="基础信息"
            description="确认英文标题、平台末级类目与英文详情描述。"
          >
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="draft-english-title" className="text-sm font-medium text-[var(--text-primary)]">
                  商品标题（英语 · 旧模式）
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  {platformProduct.platform === "shein-us-marketplace" ? (
                    <PlatformDraftCopyActions
                      draftId={platformProduct.platformProductId}
                      generation={copyGeneration}
                      hasAiCopy={platformProduct.content.title?.source === "ai_suggestion"
                        || platformProduct.content.description?.source === "ai_suggestion"}
                      allowGenerateWhenEmpty
                      compact
                    />
                  ) : null}
                  <span className={`font-mono text-xs font-medium tabular-nums ${titleOverLimit ? "text-[var(--status-danger-text)]" : "text-[var(--text-muted)]"}`}>
                    {`${titleCharCount} / ${maxTitleLength} 字`}
                  </span>
                </div>
              </div>
              <input
                id="draft-english-title"
                name="title"
                value={titleValue}
                onChange={(event) => { setTitleValue(event.target.value); setIsDirty(true); }}
                required
                className={inputClass}
              />
              {sourceEvidence?.sourceTitle ? (
                <p className="mt-1.5 text-xs text-[var(--text-muted)]">
                  1688 原标题：<span className="text-[var(--text-secondary)]">{sourceEvidence.sourceTitle}</span>
                </p>
              ) : null}
            </div>

            <div className="grid gap-4 lg:grid-cols-[13rem_minmax(0,1fr)]">
              <label className="block text-sm font-medium text-[var(--text-primary)]">
                商品货号
                <input
                  name="productCode"
                  value={sourceEvidence?.productCode ?? platformProduct.content.productCode?.value ?? ""}
                  readOnly
                  required
                  className={`${inputClass} bg-[var(--bg-subtle)] font-mono text-[var(--text-muted)]`}
                />
              </label>

              <div>
                <span className="block text-sm font-medium text-[var(--text-primary)]">SHEIN 末级类目</span>
                <div className="mt-1.5 flex min-h-9 flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 py-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-[var(--text-primary)]">{matchedCategoryLabel}</span>
                    {resolution?.confidence && resolution.confidence !== "none" ? (
                      <StatusBadge tone={confidenceTone(resolution.confidence)} className="shrink-0 px-2 py-0 text-[11px]">
                        {confidenceLabel(resolution.confidence)}
                      </StatusBadge>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                      <span>ID</span>
                      <input
                        name="categoryId"
                        aria-label="SHEIN 末级类目 ID"
                        value={categoryId}
                        onChange={(event) => {
                          fieldSchemaRequest.current?.abort();
                          fieldSchemaRequest.current = new AbortController();
                          setCategoryId(event.target.value);
                          setFieldSchema(null);
                          setLoadingSchema(false);
                          setFillingAttributes(false);
                          setSchemaError("");
                          setSchemaNotice("");
                          setIsDirty(true);
                        }}
                        required
                        placeholder="类目 ID"
                        className="h-7 w-24 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                      />
                    </label>
                    <button
                      type="button"
                      aria-expanded={showCategoryOptions}
                      onClick={() => setShowCategoryOptions((current) => !current)}
                      className="inline-flex h-7 items-center rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-canvas)]"
                    >
                      {showCategoryOptions ? "收起候选" : "换候选 / 重识别"}
                    </button>
                  </div>
                </div>

                {showCategoryOptions || resolutionError ? (
                  <div className="mt-2 space-y-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[var(--text-muted)]">
                        {localCategoryCount !== null ? `本地共 ${localCategoryCount} 个末级类目` : "切换候选类目或重新识别"}
                        {catalogSyncedAt ? ` · 最近同步 ${formatBeijingDateTime(catalogSyncedAt)}` : ""}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <button type="button" disabled={resolving} onClick={() => void identifyCategory(false, true)} className={ghostButtonClass}>
                          {resolving ? "正在识别…" : resolution ? "重新识别" : "立即识别"}
                        </button>
                        <button type="button" disabled={resolving} onClick={() => void identifyCategory(true, true)} className={secondaryButtonClass}>
                          同步平台目录
                        </button>
                      </div>
                    </div>
                    {resolution?.candidates?.length ? (
                      <ul className="space-y-1.5 border-t border-[var(--border-cell)] pt-2">
                        {resolution.candidates.map((candidate) => (
                          <li key={candidate.categoryId} className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              aria-pressed={candidate.categoryId === categoryId}
                              onClick={() => adoptCandidate(candidate.categoryId)}
                              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                                candidate.categoryId === categoryId
                                  ? "border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success-text)]"
                                  : "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-brand)]"
                              }`}
                            >
                              {(candidate.path?.length ? candidate.path.join(" > ") : candidate.label)}（ID {candidate.categoryId}）
                            </button>
                            <span className="text-[var(--text-muted)]">{candidate.reason}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {resolutionError ? (
                      <p role="alert" className="rounded-lg border-l-4 border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3 py-2 text-[var(--status-danger-text)]">
                        {resolutionError}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>

            <label className="block text-sm font-medium text-[var(--text-primary)]">
              商品描述（英语）
              <textarea
                name="description"
                value={descriptionValue}
                onChange={(event) => { setDescriptionValue(event.target.value); setIsDirty(true); }}
                required
                rows={4}
                className={`${inputClass} h-auto min-h-24 resize-y py-2 leading-6`}
              />
            </label>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="draft-search-keywords" className="text-sm font-medium text-[var(--text-primary)]">
                  搜索关键词（英语 · 逗号或换行分隔）
                </label>
                <button
                  type="button"
                  disabled={!searchKeywordsText.trim()}
                  onClick={() => {
                    void navigator.clipboard?.writeText(searchKeywordsText.trim());
                    setKeywordsCopied(true);
                    setTimeout(() => setKeywordsCopied(false), 1500);
                  }}
                  className="inline-flex h-7 items-center rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-40"
                >
                  {keywordsCopied ? "已复制关键词" : "复制关键词"}
                </button>
              </div>
              <textarea
                id="draft-search-keywords"
                name="searchKeywordsText"
                value={searchKeywordsText}
                onChange={(event) => { setSearchKeywordsText(event.target.value); setIsDirty(true); }}
                rows={2}
                placeholder="例如：women pointed toe pumps, block heel office shoes, casual slingback heels"
                className={`${inputClass} h-auto min-h-16 resize-y py-2 leading-6`}
              />
              {(platformProduct.content.visualStyleTags?.tags?.length
                || platformProduct.content.visualStyleTags?.productPositioning
                || platformProduct.content.visualStyleTags?.misleadingSourceTerms?.length) ? (
                <div className="mt-2 space-y-1.5 text-xs text-[var(--text-muted)]">
                  {platformProduct.content.visualStyleTags?.productPositioning ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>视觉买手定位：</span>
                      <span className="rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)]">
                        {platformProduct.content.visualStyleTags.productPositioning}
                      </span>
                    </div>
                  ) : null}
                  {platformProduct.content.visualStyleTags?.tags?.length ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>图片视觉款式词：</span>
                      {platformProduct.content.visualStyleTags.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {platformProduct.content.visualStyleTags?.misleadingSourceTerms?.length ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>已忽略 1688 冲突词：</span>
                      {platformProduct.content.visualStyleTags.misleadingSourceTerms.map((term) => (
                        <span
                          key={term}
                          className="rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-muted)] line-through"
                        >
                          {term}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </DraftSection>

          <DraftSection
            id="attributes"
            index="02"
            title="商品属性"
            description="相同末级类目共用同一套属性，优先匹配 1688 参数并高亮待确认项。"
            action={
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={!categoryId.trim() || loadingSchema} onClick={fillAttributesWithAi} className={secondaryButtonClass}>
                  {fillingAttributes ? "AI 补齐中…" : "AI 补齐属性"}
                </button>
                <button type="button" disabled={!categoryId.trim() || loadingSchema} onClick={loadFieldSchema} className={ghostButtonClass}>
                  {loadingSchema && !fillingAttributes ? "正在读取…" : "读取 SHEIN 类目字段"}
                </button>
              </div>
            }
          >
            {schemaError ? (
              <p role="alert" className="rounded-lg border-l-4 border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--status-danger-text)]">
                {schemaError}
              </p>
            ) : null}
            {!schemaError && schemaNotice ? (
              <p role="status" className="rounded-lg border-l-4 border-[var(--status-info-border,var(--border-strong))] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
                {schemaNotice}
              </p>
            ) : null}
            {fieldSchema ? (
              <div key={`${fieldSchema.categoryId}:${fieldSchema.ruleVersionId}:${schemaRenderSeq}`} className="space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--bg-subtle)] px-3 py-2 text-xs">
                  <span className="text-[var(--text-muted)]">
                    {fieldSchema.rulesSource === "shein-api" ? "SHEIN API · " : fieldSchema.rulesSource === "local-cache" ? "本地缓存 · " : ""}规则版本 <span className="font-mono text-[var(--text-secondary)]">{fieldSchema.ruleVersionId}</span>
                    {` · 已从 1688 自动匹配 ${fieldSchema.sourceMappedFieldIds.length} 项`}
                  </span>
                  {attributeIssueCount ? (
                    <span className="font-medium text-[var(--status-warning-text)]">
                      仍有 {attributeIssueCount} 项属性待处理
                    </span>
                  ) : (
                    <span className="font-medium text-[var(--status-success-text)]">
                      类目字段检查已通过
                    </span>
                  )}
                </div>
                <RuleDrivenDynamicFields fields={fieldSchema.dynamicFields} rules={fieldRules} />
              </div>
            ) : (
              <p role="status" className="text-xs text-[var(--text-muted)]">
                {loadingSchema ? "正在读取类目字段…"
                  : categoryId.trim() ? "类目字段尚未加载，请点击「读取 SHEIN 类目字段」。"
                  : "选定末级类目后将自动加载属性字段。"}
              </p>
            )}
          </DraftSection>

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
                <button
                  type="button"
                  disabled={!canOpenPublish}
                  title={isDirty ? "请先保存发布草稿后再发布" : !currentRevisionId ? "请先保存形成草稿版本" : undefined}
                  onClick={() => setShowPublishDialog(true)}
                  className={secondaryButtonClass}
                >
                  发布到店铺
                </button>
                <button type="submit" className={primaryButtonClass}>保存发布草稿</button>
              </div>
            </div>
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

function SkcImageEditor({
  draftId,
  groups,
  initialAiCandidates,
  isGroupEnabled,
  maxImagesPerSkc,
  usesPadLibrary = false,
  padResourceIds = [],
  onTogglePad,
  onMove,
  onRemove,
  onTrimGroup,
  onUploaded,
  onSwatchUpdated,
}: {
  draftId: string;
  groups: SkcImageGroup[];
  initialAiCandidates: AiGeneratedMediaCandidate[];
  isGroupEnabled: (skcId: string) => boolean;
  maxImagesPerSkc?: number | undefined;
  usesPadLibrary?: boolean;
  padResourceIds?: string[];
  onTogglePad?: (id: string) => void;
  onMove: (skcId: string, fromIndex: number, toIndex: number) => void;
  onRemove: (skcId: string, sourceResourceId: string) => void;
  onTrimGroup?: (skcId: string, maxCount: number) => void;
  onUploaded: (skcId: string, image: SkcImageGroup["images"][number], replaceId?: string) => void;
  onSwatchUpdated?: (skcId: string, color?: string, revisionId?: string) => void;
}) {
  const [dragging, setDragging] = useState<{ skcId: string; index: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<{ skcId: string; index: number } | null>(null);
  const [uploadingSkcId, setUploadingSkcId] = useState<string | null>(null);
  const [uploadErrors, setUploadErrors] = useState<Record<string, string>>({});
  const [aiCandidates, setAiCandidates] = useState<AiGeneratedMediaCandidate[]>(initialAiCandidates);
  const [aiBusyKey, setAiBusyKey] = useState<string | null>(null);
  const [swatchBusySkcId, setSwatchBusySkcId] = useState<string | null>(null);

  async function saveSwatchColor(skcId: string, payload: { color?: string; regenerate?: boolean }) {
    setSwatchBusySkcId(skcId);
    setUploadErrors((current) => ({ ...current, [skcId]: "" }));
    try {
      const response = await fetch(
        `/api/publishing/platform-drafts/${encodeURIComponent(draftId)}/generated-media`,
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ colorValueId: skcId, ...payload }),
          signal: AbortSignal.timeout(15_000),
        },
      );
      const body = await response.json().catch(() => null) as {
        detail?: string;
        swatch?: { color?: string };
        draft?: { revisionId?: string };
      } | null;
      if (!response.ok) {
        setUploadErrors((current) => ({
          ...current,
          [skcId]: body?.detail ?? "色块更新失败，请稍后重试。",
        }));
        return;
      }
      onSwatchUpdated?.(skcId, body?.swatch?.color ?? payload.color, body?.draft?.revisionId);
    } catch {
      setUploadErrors((current) => ({
        ...current,
        [skcId]: "色块更新请求中断，请重试。",
      }));
    } finally {
      setSwatchBusySkcId(null);
    }
  }

  const hasActiveAiJob = aiCandidates.some((item) => item.status === "queued" || item.status === "running");
  useEffect(() => {
    if (!hasActiveAiJob) return;
    let cancelled = false;
    let ticks = 0;
    const poll = async () => {
      if (cancelled || ticks >= 40) return;
      ticks += 1;
      try {
        const response = await fetch(`/api/publishing/platform-drafts/${encodeURIComponent(draftId)}`, {
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok || cancelled) return;
        const body = await response.json() as { aiGeneratedMedia?: AiGeneratedMediaCandidate[] };
        if (Array.isArray(body.aiGeneratedMedia)) {
          setAiCandidates(body.aiGeneratedMedia);
        }
      } catch {
        // 忽略单次轮询异常。
      }
    };
    const interval = setInterval(() => void poll(), 2_500);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [hasActiveAiJob, draftId]);

  async function requestAiImage(
    skcId: string,
    template: "studio_cleanup" | "model_wear",
    targetSlot: "detail" | "square",
  ) {
    setAiBusyKey(`${skcId}:${template}`);
    setUploadErrors((current) => ({ ...current, [skcId]: "" }));
    try {
      const response = await fetch(
        `/api/publishing/platform-drafts/${encodeURIComponent(draftId)}/ai-images`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ colorValueId: skcId, template, targetSlot }),
          signal: AbortSignal.timeout(30_000),
        },
      );
      const body = await response.json().catch(() => null) as {
        detail?: string;
        draft?: { aiGeneratedMedia?: AiGeneratedMediaCandidate[] };
      } | null;
      if (!response.ok) {
        setUploadErrors((current) => ({
          ...current,
          [skcId]: body?.detail ?? "AI 生图排队失败，请检查配置后重试。",
        }));
        return;
      }
      if (body?.draft?.aiGeneratedMedia) {
        setAiCandidates(body.draft.aiGeneratedMedia);
      }
    } catch {
      setUploadErrors((current) => ({
        ...current,
        [skcId]: "AI 生图请求超时或网络异常。",
      }));
    } finally {
      setAiBusyKey(null);
    }
  }

  async function actOnCandidate(
    skcId: string,
    candidateId: string,
    action: "apply" | "discard",
    payload?: { targetSlot?: "detail" | "square"; position?: "first" | "append" },
  ) {
    setAiBusyKey(`${candidateId}:${action}`);
    setUploadErrors((current) => ({ ...current, [skcId]: "" }));
    try {
      const response = await fetch(
        `/api/publishing/platform-drafts/${encodeURIComponent(draftId)}/ai-images/${encodeURIComponent(candidateId)}/${action}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload ?? {}),
          signal: AbortSignal.timeout(30_000),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { detail?: string };
        setUploadErrors((current) => ({
          ...current,
          [skcId]: body.detail ?? "操作失败，请稍后重试。",
        }));
        return;
      }
      window.location.reload();
    } catch {
      setUploadErrors((current) => ({
        ...current,
        [skcId]: "操作请求中断，请重试。",
      }));
    } finally {
      setAiBusyKey(null);
    }
  }
  const finishDragging = () => {
    setDragging(null);
    setDropTarget(null);
  };
  const startDragging = (event: DragEvent<HTMLElement>, skcId: string, index: number) => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", `${skcId}:${index}`);
    setDragging({ skcId, index });
  };
  const dragOver = (event: DragEvent<HTMLElement>, skcId: string, index: number) => {
    if (dragging?.skcId !== skcId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropTarget({ skcId, index });
  };
  const dropImage = (event: DragEvent<HTMLElement>, skcId: string, index: number) => {
    event.preventDefault();
    if (dragging?.skcId === skcId && dragging.index !== index) {
      onMove(skcId, dragging.index, index);
    }
    finishDragging();
  };

  async function uploadFiles(skcId: string, files: FileList | null, replaceId?: string) {
    if (!files?.length || uploadingSkcId) return;
    setUploadingSkcId(skcId);
    setUploadErrors((current) => ({ ...current, [skcId]: "" }));
    const initialCount = groups.find((group) => group.skcId === skcId)?.images.length ?? 0;
    let uploadedCount = 0;
    try {
      for (const file of Array.from(files)) {
        if (!replaceId && maxImagesPerSkc !== undefined && initialCount + uploadedCount >= maxImagesPerSkc) {
          setUploadErrors((current) => ({
            ...current,
            [skcId]: `每个颜色最多保留 ${maxImagesPerSkc} 张主/细节图，请先移除多余图片或使用「替换」。`,
          }));
          break;
        }
        const body = new FormData();
        body.set("file", file);
        body.set("colorValueId", skcId);
        const response = await fetch(`/api/publishing/platform-drafts/${encodeURIComponent(draftId)}/media`, {
          method: "POST",
          body,
          signal: AbortSignal.timeout(30_000),
        });
        const payload = await response.json().catch(() => null) as {
          detail?: string;
          media?: { sourceResourceId?: string; src?: string };
        } | null;
        if (!response.ok || !payload?.media?.sourceResourceId || !payload.media.src) {
          setUploadErrors((current) => ({
            ...current,
            [skcId]: payload?.detail ?? "本地详情图上传失败，请检查格式和大小后重试。",
          }));
          break;
        }
        uploadedCount += 1;
        onUploaded(skcId, {
          sourceResourceId: payload.media.sourceResourceId,
          src: payload.media.src,
          isManual: true,
        }, replaceId);
      }
    } catch {
      setUploadErrors((current) => ({
        ...current,
        [skcId]: "本地详情图上传超时或网络异常，请重试。",
      }));
    } finally {
      setUploadingSkcId(null);
    }
  }

  const renderGroupBody = (group: SkcImageGroup) => {
    const overLimitCount = maxImagesPerSkc !== undefined && group.images.length > maxImagesPerSkc
      ? group.images.length - maxImagesPerSkc
      : 0;
    const padOriginalLimit = usesPadLibrary && maxImagesPerSkc !== undefined
      ? Math.max(1, maxImagesPerSkc - 3)
      : undefined;
    const overPadLimitCount = padOriginalLimit !== undefined && group.images.length > padOriginalLimit
      ? group.images.length - padOriginalLimit
      : 0;
    return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-cell)] pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="text-sm font-semibold text-[var(--text-primary)]">{group.label}</h4>
          <span className="text-xs tabular-nums text-[var(--text-muted)]">共 {group.images.length} 张</span>
          {overLimitCount > 0 ? (
            <StatusBadge tone="danger" className="text-[11px]">
              超出 {maxImagesPerSkc} 张上限（多 {overLimitCount} 张，无法发布）
            </StatusBadge>
          ) : overPadLimitCount > 0 && padOriginalLimit !== undefined ? (
            <StatusBadge tone="warning" className="text-[11px]">
              含 3 张垫图后超出 {maxImagesPerSkc} 张（首次上架会裁掉后 {overPadLimitCount} 张，建议保留前 {padOriginalLimit} 张）
            </StatusBadge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {overPadLimitCount > 0 && padOriginalLimit !== undefined && onTrimGroup ? (
            <button
              type="button"
              onClick={() => onTrimGroup(group.skcId, padOriginalLimit)}
              className="inline-flex items-center rounded-lg border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--status-warning-text)] transition-colors hover:opacity-90"
            >
              保留前 {padOriginalLimit} 张（含 3 垫图）
            </button>
          ) : null}
          {overLimitCount > 0 && maxImagesPerSkc !== undefined && onTrimGroup ? (
            <button
              type="button"
              onClick={() => onTrimGroup(group.skcId, maxImagesPerSkc)}
              className="inline-flex items-center rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--status-danger-text)] transition-colors hover:opacity-90"
            >
              保留前 {maxImagesPerSkc} 张
            </button>
          ) : null}
          {group.generatedSquareSrc || group.generatedSwatchSrc ? (
            <div className="flex items-center gap-2.5 text-xs text-[var(--text-muted)]">
              {group.generatedSquareSrc ? (
                <span className="inline-flex items-center gap-1.5">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={group.generatedSquareSrc} alt={`${group.label} 自动方形图`} className="size-7 rounded border border-[var(--border-default)] object-cover" />
                  <span>方形图</span>
                </span>
              ) : null}
              {group.generatedSwatchSrc ? (
                <span className="inline-flex items-center gap-1.5">
                  <label className="relative inline-flex cursor-pointer items-center gap-1.5" title="点击修改色块颜色">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={group.generatedSwatchSrc} alt={`${group.label} 自动色块图`} className="size-7 rounded border border-[var(--border-default)] object-cover" />
                    <input
                      type="color"
                      aria-label={`调整 ${group.label} 色块颜色`}
                      disabled={swatchBusySkcId === group.skcId}
                      value={group.generatedSwatchColor && /^#[0-9a-fA-F]{6}$/.test(group.generatedSwatchColor) ? group.generatedSwatchColor : "#000000"}
                      onChange={(event) => void saveSwatchColor(group.skcId, { color: event.target.value })}
                      className="sr-only"
                    />
                    <span>色块{group.generatedSwatchColor ? ` (${group.generatedSwatchColor})` : ""}</span>
                  </label>
                  <button
                    type="button"
                    disabled={swatchBusySkcId === group.skcId}
                    onClick={() => void saveSwatchColor(group.skcId, { regenerate: true })}
                    className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-45"
                  >
                    {swatchBusySkcId === group.skcId ? "取色中…" : "重取"}
                  </button>
                </span>
              ) : null}
            </div>
          ) : null}

          <button
            type="button"
            disabled={Boolean(aiBusyKey)}
            onClick={() => void requestAiImage(group.skcId, "studio_cleanup", "square")}
            className={ghostButtonClass}
          >
            {aiBusyKey === `${group.skcId}:studio_cleanup` ? "排队中…" : "AI 去字棚拍"}
          </button>
          <button
            type="button"
            disabled={Boolean(aiBusyKey)}
            onClick={() => void requestAiImage(group.skcId, "model_wear", "detail")}
            className={ghostButtonClass}
          >
            {aiBusyKey === `${group.skcId}:model_wear` ? "排队中…" : "AI 模特穿戴"}
          </button>
          <label className={`${secondaryButtonClass} cursor-pointer ${uploadingSkcId && uploadingSkcId !== group.skcId ? "pointer-events-none opacity-45" : ""}`}>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              disabled={Boolean(uploadingSkcId)}
              aria-label={`为 ${group.label} 上传详情图`}
              className="sr-only"
              onChange={(event) => {
                const selected = event.target.files;
                void uploadFiles(group.skcId, selected).finally(() => {
                  event.target.value = "";
                });
              }}
            />
            {uploadingSkcId === group.skcId ? "上传中…" : "上传详情图"}
          </label>
        </div>
      </div>

      {uploadErrors[group.skcId] ? (
        <p role="alert" className="mt-2.5 rounded-lg border-l-4 border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger-text)]">
          {uploadErrors[group.skcId]}
        </p>
      ) : null}

      {group.images.length ? (
        <div className="mt-3 grid grid-cols-3 gap-2.5 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {group.images.map((image, index) => {
            const isDragging = dragging?.skcId === group.skcId && dragging.index === index;
            const isDropTarget = dropTarget?.skcId === group.skcId && dropTarget.index === index;
            const padIndex = padResourceIds.indexOf(image.sourceResourceId);
            return (
              <figure
                key={image.sourceResourceId}
                draggable
                data-skc-id={group.skcId}
                data-image-index={index}
                id={`image-${image.sourceResourceId}`}
                data-source-resource-id={image.sourceResourceId}
                onDragStart={(event) => startDragging(event, group.skcId, index)}
                onDragOver={(event) => dragOver(event, group.skcId, index)}
                onDrop={(event) => dropImage(event, group.skcId, index)}
                onDragEnd={finishDragging}
                className={`relative min-w-0 scroll-mt-32 target:ring-2 target:ring-red-500 cursor-grab overflow-hidden rounded-xl border bg-[var(--bg-surface)] transition active:cursor-grabbing ${
                  isDropTarget ? "border-[var(--accent-brand)] outline outline-2 outline-offset-2 outline-[var(--accent-brand)]" : "border-[var(--border-default)]"
                } ${isDragging ? "scale-[0.98] opacity-45" : "opacity-100"}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={image.src} alt={`${group.label} SKC 图片 ${index + 1}`} className="aspect-square w-full object-cover" />
                <span className={`absolute left-1.5 top-1.5 rounded-full px-2 py-0.5 text-[10px] font-medium text-white ${
                  index === 0 ? "bg-[var(--accent-brand)]/90" : "bg-[var(--accent-ink)]/75"
                }`}>
                  {index === 0 ? "主规格图 · 1" : `细节图 · ${index + 1}`}
                </span>
                {image.isManual ? (
                  <span className="absolute right-1.5 top-1.5 rounded-full bg-[var(--status-success-text)]/90 px-2 py-0.5 text-[10px] font-medium text-white">
                    本地上传
                  </span>
                ) : image.isAiGenerated ? (
                  <span className="absolute right-1.5 top-1.5 rounded-full bg-[var(--accent-brand)]/90 px-2 py-0.5 text-[10px] font-medium text-white">
                    AI 生成
                  </span>
                ) : null}
                <figcaption className="flex items-center justify-between gap-1 border-t border-[var(--border-cell)] bg-[var(--bg-subtle)]/50 px-2 py-1">
                  {onTogglePad && (image.isDetail || image.isManual) && !image.isAiGenerated ? <button
                    type="button"
                    aria-pressed={padIndex >= 0}
                    disabled={padIndex < 0 && padResourceIds.length === 3}
                    onClick={() => onTogglePad(image.sourceResourceId)}
                    className={imageActionClass}
                  >{padIndex >= 0 ? `垫图 ${padIndex + 1}` : "选作垫图"}</button>
                    : <span className="select-none text-[11px] text-[var(--text-muted)]" aria-hidden="true">⠿ 按住拖动</span>}
                  <label className={`${imageActionClass} cursor-pointer`}>
                    替换
                    <input type="file" className="sr-only" accept="image/jpeg,image/png,image/webp"
                      aria-label={`替换 ${group.label} 图片 ${index + 1}`} disabled={!!uploadingSkcId}
                      onChange={(event) => {
                        const input = event.currentTarget;
                        void uploadFiles(group.skcId, input.files, image.sourceResourceId).finally(() => { input.value = ""; });
                      }} />
                  </label>
                  <button
                    type="button"
                    aria-label={`移除 ${group.label} 图片 ${index + 1}`}
                    disabled={group.images.length === 1}
                    onClick={() => onRemove(group.skcId, image.sourceResourceId)}
                    className={imageActionClass}
                  >
                    移除
                  </button>
                </figcaption>
              </figure>
            );
          })}
        </div>
      ) : (
        <p className="mt-3 text-xs text-[var(--text-muted)]">当前颜色暂无详情图，可点击右上角“上传详情图”添加本地图片。</p>
      )}
      {(() => {
        const groupCandidates = aiCandidates.filter(
          (candidate) => candidate.colorValueId === group.skcId && candidate.status !== "discarded",
        );
        if (!groupCandidates.length) return null;
        return (
          <div className="mt-3 space-y-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
            <div className="text-xs font-medium text-[var(--text-secondary)]">
              AI 商品图候选（对比原图后确认应用）
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {groupCandidates.map((candidate) => {
                const sourceImg = group.images.find((img) => img.sourceResourceId === candidate.sourceResourceId);
                const templateLabel = candidate.template === "model_wear" ? "欧美模特穿戴" : "去字棚拍精修";
                return (
                  <div
                    key={candidate.candidateId}
                    className="flex flex-col gap-2 rounded-lg border border-[var(--border-cell)] bg-[var(--bg-subtle)]/50 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--text-primary)]">{templateLabel}</span>
                      <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                        {candidate.status === "queued" || candidate.status === "running"
                          ? "生成中…"
                          : candidate.status === "pending_review"
                            ? "待审核"
                            : candidate.status === "applied"
                              ? "已应用"
                              : `失败 (${candidate.reason ?? "unknown"})`}
                      </span>
                    </div>
                    {candidate.status === "pending_review" || candidate.status === "applied" ? (
                      <>
                        <div className="grid grid-cols-2 gap-1.5">
                          {sourceImg ? (
                            <div className="space-y-1">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={sourceImg.src} alt="原图" className="aspect-square w-full rounded border border-[var(--border-default)] object-cover" />
                              <div className="text-center text-[10px] text-[var(--text-muted)]">原图</div>
                            </div>
                          ) : null}
                          <div className="space-y-1">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={`/api/publishing/platform-drafts/${encodeURIComponent(draftId)}/ai-images/${encodeURIComponent(candidate.candidateId)}`}
                              alt={`AI 候选 ${templateLabel}`}
                              className="aspect-square w-full rounded border border-[var(--accent-brand)] object-cover"
                            />
                            <div className="text-center text-[10px] text-[var(--accent-brand)]">AI 候选</div>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            disabled={Boolean(aiBusyKey)}
                            onClick={() => void actOnCandidate(group.skcId, candidate.candidateId, "apply", { targetSlot: "square" })}
                            className="inline-flex h-7 items-center rounded border border-[var(--accent-brand)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--accent-brand)] hover:bg-[var(--accent-brand-soft)] disabled:opacity-50"
                          >
                            应用为方形图
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(aiBusyKey)}
                            onClick={() => void actOnCandidate(group.skcId, candidate.candidateId, "apply", { targetSlot: "detail", position: "first" })}
                            className="inline-flex h-7 items-center rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                          >
                            设为主细节图
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(aiBusyKey)}
                            onClick={() => void actOnCandidate(group.skcId, candidate.candidateId, "discard")}
                            className="inline-flex h-7 items-center rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-muted)] hover:text-[var(--status-danger-text)] disabled:opacity-50"
                          >
                            丢弃
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center justify-end">
                        <button
                          type="button"
                          disabled={Boolean(aiBusyKey)}
                          onClick={() => void actOnCandidate(group.skcId, candidate.candidateId, "discard")}
                          className="text-[11px] text-[var(--text-muted)] underline hover:text-[var(--status-danger-text)]"
                        >
                          移除记录
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}
    </>
    );
  };

  return (
    <div className="space-y-3.5">
      {groups.map((group) => {
        const enabled = isGroupEnabled(group.skcId);
        if (!enabled) {
          return (
            <details key={group.skcId} className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)]/70 p-3.5">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-[var(--text-muted)]">
                <span>{group.label}（已停用，不参与上传）</span>
                <span>共 {group.images.length} 张 · 展开查看</span>
              </summary>
              <div className="mt-3">{renderGroupBody(group)}</div>
            </details>
          );
        }
        return (
          <article key={group.skcId} className="rounded-xl border border-[var(--border-cell)] bg-[var(--bg-subtle)]/35 p-4">
            {renderGroupBody(group)}
          </article>
        );
      })}
    </div>
  );
}

// SHEIN 的包装信息按同一组商品级数值填入每个 SKU；采集缺失时用默认件重尺，重量与尺寸均允许人工调整。
// 默认值与发布服务 package-field-defaults.ts 保持一致，改动时两处一起改。
const defaultDimensionsCm = [25, 15, 10] as const;
const defaultWeightGrams = 500;

// 与发布服务的草稿默认值保持一致；旧草稿里逐 SKU 的随机库存不当作默认值。
const defaultSkuPrice = "99";
const defaultSkuInventory = 0;

function PackageDefaultTag() {
  return <span className="ml-1.5 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--text-muted)]">系统默认</span>;
}

// 人工改过的重量要写回草稿里对应的 SHEIN 包装重量字段，否则发布时仍会填默认值。
function packageWeightFieldIds(platformProduct: PlatformProduct, fieldSchema: FieldSchema | null): string[] {
  const labels = new Map<string, string>((fieldSchema?.fields ?? []).flatMap((field) =>
    field.label ? [[field.id, field.label] as const] : []));
  const fieldIds = new Set([...Object.keys(platformProduct.content.dynamicFields ?? {}), ...labels.keys()]);
  return [...fieldIds].filter((fieldId) => {
    const name = `${fieldId} ${labels.get(fieldId) ?? ""}`;
    return /(包装|package|packed)/i.test(name) && /(重量|weight)/i.test(name);
  });
}

function formatBeijingDateTime(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    dateStyle: "short",
    timeStyle: "medium",
  }).format(new Date(parsed));
}

/**
 * 章节卡片容器：每个章节独立成高对比暖白卡片，序号、标题与右侧汇总动作一目了然。
 */
function DraftSection({ id, index, title, description, action, children }: {
  id: string;
  index: string;
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className="scroll-mt-20 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-card)] sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-cell)] pb-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="rounded bg-[var(--accent-brand-soft)] px-2 py-0.5 font-mono text-xs font-semibold text-[var(--accent-brand)]">
              {index}
            </span>
            <h3 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">{title}</h3>
          </div>
          {description ? <p className="mt-1 text-xs text-[var(--text-muted)]">{description}</p> : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

const inputClass = "mt-1.5 block h-9 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)] focus:ring-2 focus:ring-[var(--ring-focus)]";
const primaryButtonClass = "inline-flex min-h-9 items-center justify-center whitespace-nowrap rounded-md bg-[var(--accent-brand)] px-4 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[var(--accent-brand-hover)] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-45";
const secondaryButtonClass = "inline-flex min-h-8 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-45";
const ghostButtonClass = "inline-flex min-h-8 items-center justify-center rounded-md border border-[var(--accent-brand)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--accent-brand)] transition-colors hover:bg-[var(--accent-brand-soft)] disabled:cursor-not-allowed disabled:opacity-45";
const imageActionClass = "rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger-text)] disabled:cursor-not-allowed disabled:opacity-35";
