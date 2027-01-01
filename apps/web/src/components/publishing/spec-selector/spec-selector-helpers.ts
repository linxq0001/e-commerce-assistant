import type { RuleDrivenFieldRule, RuleDrivenFieldValue } from "../../rule-driven-dynamic-fields";
import type { DraftCopyGeneration } from "../../platform-draft-copy-actions";

export type CategoryResolution = {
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

export type PlatformProduct = {
  shoeSelectionId?: string;
  shoeStoreId?: string;
  shoeOverrides?: string[];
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
export const customVariantValueToken = "__custom__";

export type PlatformVariantAxis = {
  id: string;
  label: string;
  labelEn?: string;
  role?: "main" | "other";
  options: Array<{ id: string; label: string; labelEn?: string; groupLabel?: string }>;
};

export type SourceVariants = {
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

export type SourcePublishingEvidence = {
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

export type PublishingStoreOption = {
  storeId: string;
  name: string;
  platform: string;
  connectionStatus?: string;
};

export type FieldSchema = {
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

export function toggleAxisValueSelection(
  selectedValues: AxisValueSelection,
  axisCode: string,
  valueId: string,
): AxisValueSelection {
  const values = new Set(selectedValues[axisCode] ?? []);
  if (values.has(valueId)) values.delete(valueId);
  else values.add(valueId);
  return { ...selectedValues, [axisCode]: values };
}

export type VariantMappingState = Record<
  string,
  {
    attributeId: string;
    values: Record<string, string>;
    customLabels?: Record<string, string>;
  }
>;

export function isColorVariantAxis(
  axis: SourceVariants["axes"][number],
  platformAxis: PlatformVariantAxis | undefined,
): boolean {
  if (platformAxis?.role === "main") return true;
  const text = `${axis.code} ${axis.name ?? ""}`.toLowerCase();
  return text.includes("color") || text.includes("colour") || text.includes("颜色") || text.includes("主规格");
}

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
      customLabels: Object.fromEntries((axis.values ?? []).flatMap((value) =>
        typeof value.valueId === "string" && value.platformValueSource === "custom"
          ? [[value.valueId, value.platformValueLabel ?? value.sourceLabel ?? ""]]
          : [])),
    },
  ] as const]));
}

/** 把界面上的映射写成草稿的 variantAxes；标签取平台规则里的原文或用户自定义名，便于复核。 */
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
        const rawCustomLabel = entry.customLabels && Object.hasOwn(entry.customLabels, value.valueId)
          ? entry.customLabels[value.valueId] ?? ""
          : before?.platformValueSource === "custom" && before.platformValueLabel
            ? before.platformValueLabel
            : value.label;
        return {
          valueId: value.valueId,
          sourceLabel: value.label,
          platformValueId: custom ? "" : option?.id ?? (optionId || ""),
          platformValueLabel: custom
            ? rawCustomLabel.trim()
            : option?.label ?? (optionId ? before?.platformValueLabel ?? "" : ""),
          ...(custom ? { platformValueSource: "custom" as const } : {}),
        };
      }),
    };
  });
}

export function unifiedSkuField<T>(
  skus: NonNullable<PlatformProduct["content"]["skus"]>,
  read: (sku: NonNullable<PlatformProduct["content"]["skus"]>[number]) => T | undefined,
): T | undefined {
  const enabled = skus.filter((sku) => sku.enabled !== false);
  const basis = enabled.length ? enabled : skus;
  const values = basis.map(read);
  const first = values[0];
  return first === undefined || values.some((value) => value !== first) ? undefined : first;
}

export function confidenceLabel(confidence: CategoryResolution["confidence"]): string {
  if (confidence === "high") return "高置信度";
  if (confidence === "medium") return "中置信度";
  if (confidence === "low") return "低置信度";
  return "未识别";
}

export function confidenceTone(confidence: CategoryResolution["confidence"]): "success" | "warning" | "danger" {
  if (confidence === "high") return "success";
  if (confidence === "medium") return "warning";
  return "danger";
}

export function candidateLabel(resolution: CategoryResolution, categoryId: string): string {
  const candidate = resolution.candidates?.find((item) => item.categoryId === categoryId);
  if (!candidate) return categoryId;
  return candidate.path?.length ? candidate.path.join(" > ") : candidate.label;
}

export const maxTitleLength = 150;
export const sheinMaxSkcGalleryMedia = 11;

export type PlatformProductSpecSelectorProps = {
  platformProduct: PlatformProduct;
  variants: SourceVariants;
  sourceEvidence?: SourcePublishingEvidence | undefined;
  sourcePackage?: SourcePackageInfo | undefined;
  imageGroups?: SkcImageGroup[] | undefined;
  unassignedImages?: SkcImageGroup["images"] | undefined;
  stores?: PublishingStoreOption[] | undefined;
  returnPath: string;
};

export const defaultDimensionsCm = [25, 15, 10] as const;
export const defaultWeightGrams = 500;

// 与发布服务的草稿默认值保持一致；旧草稿里逐 SKU 的随机库存不当作默认值。
export const defaultSkuPrice = "99";
export const defaultSkuInventory = 0;


export function packageWeightFieldIds(platformProduct: PlatformProduct, fieldSchema: FieldSchema | null): string[] {
  const labels = new Map<string, string>((fieldSchema?.fields ?? []).flatMap((field) =>
    field.label ? [[field.id, field.label] as const] : []));
  const fieldIds = new Set([...Object.keys(platformProduct.content.dynamicFields ?? {}), ...labels.keys()]);
  return [...fieldIds].filter((fieldId) => {
    const name = `${fieldId} ${labels.get(fieldId) ?? ""}`;
    return /(包装|package|packed)/i.test(name) && /(重量|weight)/i.test(name);
  });
}

export function formatBeijingDateTime(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    dateStyle: "short",
    timeStyle: "medium",
  }).format(new Date(parsed));
}

export const inputClass = "mt-1.5 block h-9 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)] focus:ring-2 focus:ring-[var(--ring-focus)]";
export const primaryButtonClass = "inline-flex min-h-9 items-center justify-center whitespace-nowrap rounded-md bg-[var(--accent-brand)] px-4 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[var(--accent-brand-hover)] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-45";
export const secondaryButtonClass = "inline-flex min-h-8 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-45";
export const ghostButtonClass = "inline-flex min-h-8 items-center justify-center rounded-md border border-[var(--accent-brand)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--accent-brand)] transition-colors hover:bg-[var(--accent-brand-soft)] disabled:cursor-not-allowed disabled:opacity-45";
export const imageActionClass = "rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger-text)] disabled:cursor-not-allowed disabled:opacity-35";
