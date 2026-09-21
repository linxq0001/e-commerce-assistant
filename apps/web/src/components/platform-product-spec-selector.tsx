"use client";

import { type DragEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  RuleDrivenDynamicFields,
  type RuleDrivenFieldRule,
  type RuleDrivenFieldValue,
} from "./rule-driven-dynamic-fields";

type CategoryResolution = {
  resolvedAt?: string;
  confidence?: "high" | "medium" | "low" | "none";
  source?: "rules" | "ai";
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

type PlatformProduct = {
  platformProductId: string;
  sourceProductId: string;
  platform: string;
  content: {
    productCode?: { value?: string; source?: string };
    title?: { value?: string };
    description?: { value?: string };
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
  categoryLabel?: string;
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

type FieldSchema = {
  categoryId: string;
  ruleVersionId: string;
  rulesSource?: "local-cache" | "platform-page";
  fields: Array<Partial<RuleDrivenFieldRule> & { id: string; required: boolean }>;
  dynamicFields: Record<string, RuleDrivenFieldValue>;
  issues: string[];
  sourceMappedFieldIds: string[];
  variantAxes?: PlatformVariantAxis[];
  variantAxisMapping?: VariantAxisMappingEntry[];
};

export type SkcImageGroup = {
  skcId: string;
  label: string;
  images: Array<{
    sourceResourceId: string;
    src: string;
  }>;
};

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
  const values = skus.map(read);
  const first = values[0];
  return first === undefined || values.some((value) => value !== first) ? undefined : first;
}

function confidenceLabel(confidence: CategoryResolution["confidence"]): string {
  if (confidence === "high") return "高置信度";
  if (confidence === "medium") return "中置信度";
  if (confidence === "low") return "低置信度";
  return "未识别";
}

function confidenceClass(confidence: CategoryResolution["confidence"]): string {
  if (confidence === "high") return "bg-[#eef5e8] text-[#41603b]";
  if (confidence === "medium") return "bg-[#fff7e0] text-[#7a5b12]";
  return "bg-[#fff0e7] text-[#7b283a]";
}

function candidateLabel(resolution: CategoryResolution, categoryId: string): string {
  const candidate = resolution.candidates?.find((item) => item.categoryId === categoryId);
  if (!candidate) return categoryId;
  return candidate.path?.length ? candidate.path.join(" > ") : candidate.label;
}

export function PlatformProductSpecSelector({
  platformProduct,
  variants,
  sourceEvidence,
  sourcePackage,
  imageGroups = [],
  returnPath,
}: {
  platformProduct: PlatformProduct;
  variants: SourceVariants;
  sourceEvidence?: SourcePublishingEvidence;
  sourcePackage?: SourcePackageInfo;
  imageGroups?: SkcImageGroup[];
  returnPath: string;
}) {
  const skus = platformProduct.content.skus ?? [];
  const [categoryId, setCategoryId] = useState(platformProduct.content.categoryId ?? "");
  const [fieldSchema, setFieldSchema] = useState<FieldSchema | null>(null);
  const [schemaError, setSchemaError] = useState("");
  const [loadingSchema, setLoadingSchema] = useState(false);
  const [resolution, setResolution] = useState<CategoryResolution | undefined>(
    platformProduct.content.categoryResolution,
  );
  const [resolving, setResolving] = useState(false);
  const [resolutionError, setResolutionError] = useState("");
  const [localCategoryCount, setLocalCategoryCount] = useState<number | null>(null);
  const [catalogSyncedAt, setCatalogSyncedAt] = useState<string>("");
  const availableSkuIds = new Set(skus.map((sku) => sku.sourceSkuId));
  const [selectedAxisValues, setSelectedAxisValues] = useState(() => buildAxisValueSelection(variants, new Set(
    skus.filter((sku) => sku.enabled !== false).map((sku) => sku.sourceSkuId),
  )));
  const enabledSkuIds = enabledSkuIdsFromAxisSelection(variants, selectedAxisValues, availableSkuIds);
  const [selectedImageGroups, setSelectedImageGroups] = useState(imageGroups);
  const [variantMapping, setVariantMapping] = useState<VariantMappingState>(
    () => variantMappingFromAxes(platformProduct.content.variantAxes),
  );
  const platformAxes = fieldSchema?.variantAxes ?? [];

  const setAxisMapping = (axisCode: string, attributeId: string) => {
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
    setVariantMapping((current) => ({
      ...current,
      [axisCode]: {
        attributeId: current[axisCode]?.attributeId ?? "",
        values: { ...current[axisCode]?.values, [valueId]: platformValueId },
      },
    }));
  };

  const toggleAxisValue = (axisCode: string, valueId: string) => {
    setSelectedAxisValues((current) => toggleAxisValueSelection(current, axisCode, valueId));
  };

  const invertAxisValues = (axisCode: string) => {
    setSelectedAxisValues((current) => invertAxisValueSelection(current, variants, axisCode));
  };

  const axisValueSelected = (axisCode: string, valueId: string) =>
    selectedAxisValues[axisCode]?.has(valueId) === true;

  const requestFieldSchema = useCallback(async (requestedCategoryId: string) => {
    setLoadingSchema(true);
    setSchemaError("");
    try {
      const response = await fetch(`/api/publishing/platform-drafts/${encodeURIComponent(platformProduct.platformProductId)}/field-schema`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ categoryId: requestedCategoryId, localOnly: true }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = await response.json().catch(() => null) as (FieldSchema & { code?: string; detail?: string }) | null;
      if (!response.ok || !body?.fields || !body.dynamicFields) {
        setFieldSchema(null);
        setSchemaError(body?.code === "platform_rules_not_cached"
          ? "该类目的字段方案尚未存入本地库。当前页面只读取本地数据，不会打开 SHEIN 发布页。"
          : body?.detail ?? "无法读取该类目字段，请检查末级类目 ID 和本地数据。");
        return;
      }
      setFieldSchema(body);
      // 字段方案带回了「实际会用的映射」（自动匹配 + 已确认的人工覆盖），读到后直接展示它。
      if (body.variantAxisMapping) setVariantMapping(variantMappingFromAxes(body.variantAxisMapping));
    } catch {
      setFieldSchema(null);
      setSchemaError("读取类目字段超时，请重试。");
    } finally {
      setLoadingSchema(false);
    }
  }, [platformProduct.platformProductId]);

  useEffect(() => {
    const savedCategoryId = platformProduct.content.categoryId?.trim();
    if (!savedCategoryId) return;
    // 草稿已保存类目时自动读取字段；延后到任务队列，避免在 effect 里同步更新状态触发级联渲染。
    const timer = setTimeout(() => void requestFieldSchema(savedCategoryId), 0);
    return () => clearTimeout(timer);
  }, [platformProduct.content.categoryId, requestFieldSchema]);

  const loadFieldSchema = () => {
    if (!categoryId.trim() || loadingSchema) return;
    void requestFieldSchema(categoryId.trim());
  };

  const identifyCategory = useCallback(async (refreshCatalog: boolean) => {
    if (resolving) return;
    setResolving(true);
    setResolutionError("");
    try {
      const response = await fetch(
        `/api/publishing/platform-drafts/${encodeURIComponent(platformProduct.platformProductId)}/category-resolution`,
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ refreshCatalog, rerun: true }),
          signal: AbortSignal.timeout(120_000),
        },
      );
      const body = await response.json().catch(() => null) as {
        resolution?: CategoryResolution;
        localCategoryCount?: number;
        catalogSyncedAt?: string;
        detail?: string;
      } | null;
      if (!response.ok || !body?.resolution) {
        setResolutionError(body?.detail ?? "自动识别失败，请确认店铺连接后重试。");
        return;
      }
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
    void requestFieldSchema(candidateCategoryId);
  };

  // 草稿还没有末级类目时自动识别一次，不需要人工点“立即识别”。
  const autoIdentifyStarted = useRef(false);
  useEffect(() => {
    if (autoIdentifyStarted.current) return;
    if (platformProduct.content.categoryId?.trim() || resolution) return;
    autoIdentifyStarted.current = true;
    const timer = setTimeout(() => void identifyCategory(false), 0);
    return () => clearTimeout(timer);
  }, [platformProduct.content.categoryId, resolution, identifyCategory]);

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

  // 售价和库存按商品统一填写：各行一致时沿用该值，否则回到草稿默认值，保存时写到每一行。
  const unifiedPrice = unifiedSkuField(skus, (sku) => sku.price?.amount) ?? defaultSkuPrice;
  const unifiedInventory = unifiedSkuField(skus, (sku) => sku.inventory) ?? defaultSkuInventory;

  return <form
    id="platform-draft-form"
    action={`/api/publishing/platform-products/${encodeURIComponent(platformProduct.platformProductId)}/revisions`}
    method="post"
    noValidate
    className="min-w-0"
  >
    <div className="border-b border-[var(--garden-border)] pb-6">
      <p className="garden-caption font-medium text-[var(--garden-rose)]">发布字段</p>
      <h2 className="mt-2 text-2xl font-semibold">SHEIN 发布信息</h2>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-[var(--garden-muted)]">字段按 SHEIN 发布页组织；多语种描述和店铺履约配置不在这里重复编辑。</p>
    </div>
      <input type="hidden" name="returnPlatform" value={platformProduct.platform} />
      <input type="hidden" name="returnPath" value={returnPath} />
      <input type="hidden" name="productCodeSource" value={platformProduct.content.productCode?.source ?? "collected_product"} />
      <input type="hidden" name="dynamicFieldsJson" value={JSON.stringify(fieldSchema?.dynamicFields ?? platformProduct.content.dynamicFields ?? {})} />
      <input type="hidden" name="variantAxesJson" value={JSON.stringify(variantAxesFromMapping(
        variants, variantMapping, platformAxes, platformProduct.content.variantAxes,
      ))} />
      {imageGroups.length ? <input type="hidden" name="mediaSelectionJson" value={JSON.stringify(
        selectedImageGroups.flatMap((group) => group.images.map(({ sourceResourceId }) => ({ sourceResourceId }))),
      )} /> : null}
      {Object.entries(platformProduct.content.defaults ?? {}).map(([name, value]) =>
        <input key={name} type="hidden" name={name} value={value ?? ""} />)}
      {skus.map((sku) => <input key={`source-${sku.sourceSkuId}`} type="hidden" name="skuSourceId" value={sku.sourceSkuId} />)}
      {skus.map((sku) => <input key={`name-${sku.sourceSkuId}`} type="hidden" name="skuName" value={sku.name ?? ""} />)}
      {[...enabledSkuIds].map((skuId) => <input key={`enabled-${skuId}`} type="hidden" name="enabledSkuId" value={skuId} />)}

      <div className="mt-9 space-y-10">
        <DraftSection
          id="basic"
          index="01"
          title="基础信息"
          description="对应 SHEIN 发布页的基础信息区，标题固定使用旧模式。"
        >
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <DraftField label="商品标题（英语 · 旧模式）" name="title" defaultValue={platformProduct.content.title?.value ?? ""} required />
            <label className="block text-sm font-medium">商品货号
              <input name="productCode" value={sourceEvidence?.productCode ?? platformProduct.content.productCode?.value ?? ""} readOnly required className={`${inputClass} bg-[var(--garden-lilac)]/40`} />
              <span className="mt-1 block text-xs font-normal text-[var(--garden-muted)]">与商品列表中的已有货号保持一致。</span>
            </label>
            <label className="block text-sm font-medium">SHEIN 末级类目
              <input name="categoryId" value={categoryId} onChange={(event) => { setCategoryId(event.target.value); setFieldSchema(null); }} required className={inputClass} />
              <span className="mt-1 block text-xs font-normal text-[var(--garden-muted)]">系统按 1688 标题、来源类目和参数自动识别；也可以手工填写平台末级类目 ID。</span>
            </label>
          </div>

          <div className="rounded-2xl border border-[var(--garden-border)] bg-[var(--garden-surface)] p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 max-w-2xl">
                <p className="text-sm font-semibold">类目自动识别</p>
                <p className="mt-1 text-xs leading-5 text-[var(--garden-muted)]">匹配在本地完成；只有首次收录或类目目录过期时才需要打开一次 SHEIN 发布页读取类目树。
                  {localCategoryCount !== null ? `本地已收录 ${localCategoryCount} 个女鞋/女装末级类目。` : ""}
                  {catalogSyncedAt ? ` 最近同步：${catalogSyncedAt.slice(0, 19).replace("T", " ")}。` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={resolving} onClick={() => void identifyCategory(false)} className={ghostButtonClass}>{resolving ? "正在识别…" : resolution ? "重新识别" : "立即识别"}</button>
                <button type="button" disabled={resolving} onClick={() => void identifyCategory(true)} className={secondaryButtonClass}>重新读取平台类目目录</button>
              </div>
            </div>
            {resolution ? <div className="mt-4 space-y-2 border-t border-[var(--garden-border)] pt-3">
              <p className="text-sm">
                <span className={`mr-2 rounded-full px-2 py-0.5 text-xs font-semibold ${confidenceClass(resolution.confidence)}`}>
                  {confidenceLabel(resolution.confidence)}
                </span>
                {resolution.selectedCategoryId
                  ? <>采用 <span className="font-semibold">{candidateLabel(resolution, resolution.selectedCategoryId)}</span>（ID {resolution.selectedCategoryId}）</>
                  : "没有足够证据自动采用一个类目，请从候选中选择。"}
              </p>
              {resolution.evidence?.length ? <p className="text-xs text-[var(--garden-muted)]">依据：{resolution.evidence.join("；")}</p> : null}
              {resolution.evidence?.includes("catalog-truncated") ? <p className="text-xs text-[var(--garden-muted)]">SHEIN 发布页类目树没有读全，系统已把该结果降为中等置信度；请在发布前确认类目是否为末级类目。</p> : null}
              {resolution.candidates?.length ? <ul className="space-y-1 pt-1">
                {resolution.candidates.map((candidate) => <li key={candidate.categoryId} className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    aria-pressed={candidate.categoryId === categoryId}
                    onClick={() => adoptCandidate(candidate.categoryId)}
                    className={`rounded-full border px-2.5 py-1 font-medium transition-colors ${candidate.categoryId === categoryId ? "border-[var(--garden-leaf-ink)] bg-[var(--garden-leaf)]/45 text-[var(--garden-leaf-ink)]" : "border-[var(--garden-border-strong)] bg-[var(--garden-surface)] text-[var(--garden-plum)] hover:border-[var(--garden-rose)]"}`}
                  >{(candidate.path?.length ? candidate.path.join(" > ") : candidate.label)}（ID {candidate.categoryId}）</button>
                  <span className="text-[var(--garden-muted)]">{candidate.reason}</span>
                </li>)}
              </ul> : null}
              {resolution.confidence === "high" ? null : <p className="text-xs text-[var(--garden-rose)]">自动识别置信度不足，请在发布前确认类目是否正确。</p>}
            </div> : <p className="mt-3 text-xs text-[var(--garden-muted)]">{resolving ? "正在读取平台类目目录并匹配来源证据…" : "尚未识别。识别结果会连同置信度和备选类目一起显示在这里，发布前只需确认。"}</p>}
            {resolutionError ? <p role="alert" className="mt-3 rounded-xl border-l-4 border-[var(--garden-rose)] bg-[var(--garden-cream)] px-3 py-2 text-xs text-[var(--garden-plum)]">{resolutionError}</p> : null}
          </div>

          <label className="block text-sm font-medium">商品描述（英语）
            <textarea name="description" defaultValue={platformProduct.content.description?.value ?? ""} required rows={5} className={`${inputClass} resize-y leading-6`} />
          </label>
        </DraftSection>

        <DraftSection
          id="attributes"
          index="02"
          title="商品属性"
          description="相同末级类目共用同一套属性。系统读取该类目的必填、重要和普通属性，先用 1688 参数精确匹配，再对仍然缺失的必填枚举给出带依据的 AI 候选；这些候选会标出置信度并在发布前请你确认。"
          action={<button type="button" disabled={!categoryId.trim() || loadingSchema} onClick={loadFieldSchema} className={ghostButtonClass}>{loadingSchema ? "正在读取…" : "读取 SHEIN 类目字段"}</button>}
        >
          {schemaError ? <p role="alert" className="rounded-2xl border-l-4 border-[var(--garden-rose)] bg-[var(--garden-cream)] px-4 py-3 text-xs text-[var(--garden-plum)]">{schemaError}</p> : null}
          {fieldSchema ? <div key={`${fieldSchema.categoryId}:${fieldSchema.ruleVersionId}`}>
            <p className="text-xs text-[var(--garden-muted)]">已读取规则 {fieldSchema.ruleVersionId}（{fieldSchema.rulesSource === "platform-page" ? "刚从 SHEIN 发布页读取，之后本地复用" : "来自本地缓存"}）；从 1688 自动匹配 {fieldSchema.sourceMappedFieldIds.length} 个字段。</p>
            {fieldSchema.issues.length ? <p className="mt-2 rounded-xl bg-[var(--garden-cream)] px-3 py-2 text-xs text-[var(--garden-plum)]">当前仍有 {fieldSchema.issues.length} 项发布前检查未通过；补齐后保存，再选择店铺预检。</p> : <p className="mt-2 rounded-xl bg-[var(--garden-leaf)]/35 px-3 py-2 text-xs text-[var(--garden-leaf-ink)]">当前类目字段检查已通过。</p>}
            <RuleDrivenDynamicFields fields={fieldSchema.dynamicFields} rules={fieldRules} />
          </div> : <p className="text-xs text-[var(--garden-muted)]">尚未读取规则。原有字段会继续保留。</p>}
        </DraftSection>

        <DraftSection id="specs" index="03" title="规格信息" description="保留需要发布的颜色和尺码组合；每个组合都会生成一条 SKU 行。">
          {variants.axes.length ? <div className="space-y-5">
            {variants.axes.map((axis, index) => {
              const axisLabel = axis.name ?? `规格 ${index + 1}`;
              return <div key={axis.code} className="border-b border-[var(--garden-border)] pb-5 last:border-b-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold">{axisLabel}</p>
                  <button type="button" aria-label={`反选 ${axisLabel}`} onClick={() => invertAxisValues(axis.code)} className={secondaryButtonClass}>反选</button>
                </div>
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
                          ? "border-[var(--garden-rose)] bg-[var(--garden-rose)] text-white"
                          : "border-[var(--garden-border)] bg-[var(--garden-surface)] text-[var(--garden-plum)] hover:border-[var(--garden-border-strong)]"
                      }`}
                    >{value.label}</button>;
                  })}
                </div>
                <div className="mt-3 grid gap-2 border-t border-dashed border-[var(--garden-border)] pt-3">
                  <label className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="w-28 shrink-0 text-[var(--garden-muted)]">平台规格轴</span>
                    <select
                      value={variantMapping[axis.code]?.attributeId ?? ""}
                      onChange={(event) => setAxisMapping(axis.code, event.target.value)}
                      className={`${inputClass} max-w-md`}
                    >
                      <option value="">未映射</option>
                      {platformAxes.map((candidate) => <option key={candidate.id} value={candidate.id}>
                        {candidate.label}{candidate.labelEn ? ` / ${candidate.labelEn}` : ""} · ID {candidate.id}
                      </option>)}
                    </select>
                  </label>
                  {(() => {
                    const platformAxis = platformAxes.find((candidate) =>
                      candidate.id === variantMapping[axis.code]?.attributeId);
                    if (!platformAxis) return <p className="text-xs leading-5 text-[var(--garden-muted)]">
                      未映射的来源规格不会提交到 SHEIN；先选平台规格轴，再逐项确认规格值。
                    </p>;
                    return axis.values.map((value) => <label key={value.valueId} className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="w-28 shrink-0 text-[var(--garden-muted)]">{value.label}</span>
                      <select
                        value={variantMapping[axis.code]?.values?.[value.valueId] ?? ""}
                        onChange={(event) => setValueMapping(axis.code, value.valueId, event.target.value)}
                        className={`${inputClass} max-w-md`}
                      >
                        <option value="">未映射</option>
                        {platformAxis.role === "main"
                          ? <option value={customVariantValueToken}>自定义（填来源颜色：{value.label}）</option>
                          : null}
                        {platformAxis.options.map((option) => <option key={option.id} value={option.id}>
                          {option.label}{option.groupLabel ? ` · ${option.groupLabel}` : ""}
                        </option>)}
                      </select>
                      <span className="text-[var(--garden-muted)]">平台值 ID {variantMapping[axis.code]?.values?.[value.valueId] || "—"}</span>
                    </label>);
                  })()}
                </div>
              </div>;
            })}
          </div> : <p className="text-sm text-[var(--garden-muted)]">没有可用规格。</p>}
        </DraftSection>

        <DraftSection id="media" index="04" title="媒体信息" description="SKC 对应图片按颜色分组：每组对应 SHEIN“主规格图”的一行，图片按顺序填入“细节图”。按住图片拖到目标位置即可排序，也可移除不需要的图片；每组至少保留一张。">
          {selectedImageGroups.length ? <SkcImageEditor
            groups={selectedImageGroups}
            onMove={(skcId, fromIndex, toIndex) => setSelectedImageGroups((current) =>
              reorderSkcImage(current, skcId, fromIndex, toIndex))}
            onRemove={(skcId, sourceResourceId) => setSelectedImageGroups((current) =>
              removeSkcImage(current, skcId, sourceResourceId))}
          /> : <p className="text-sm text-[var(--garden-muted)]">没有可发布的 SKC 图片，请先在采集商品里确认规格图片。</p>}
        </DraftSection>

        <DraftSection
          id="pricing"
          index="05"
          title="售价与库存"
          description="这一组售价和库存应用到每一行参与发布的规格；售价按店铺币种填写。"
        >
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <label className="block text-sm font-medium">售价
              <input name="unifiedPrice" inputMode="decimal" defaultValue={unifiedPrice} className={inputClass} />
            </label>
            <label className="block text-sm font-medium">库存
              <input name="unifiedInventory" type="number" min="0" step="1" defaultValue={unifiedInventory} className={inputClass} />
            </label>
          </div>
        </DraftSection>

        <DraftSection id="package" index="06" title="包装信息" description="长宽高与重量来自 1688 采集，发布时按同一组数值填入每个 SKU 的包装字段。">
          <SourcePackageBody info={sourcePackage} weightFieldIds={packageWeightFieldIds(platformProduct, fieldSchema)} />
        </DraftSection>

        <DraftSection id="source" index="07" title="来源证据" description="仅用于核对来源事实；只有精确匹配成功的值会提交到 SHEIN。">
          {sourceEvidence ? <SourceEvidence evidence={sourceEvidence} /> : <p className="text-sm text-[var(--garden-muted)]">尚未读取到 1688 来源参数。</p>}
        </DraftSection>
      </div>

      <div className="sticky bottom-0 z-10 mt-10 border-t border-[var(--garden-border)] bg-[var(--background)] py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-[var(--garden-muted)]">已选择 <span className="font-semibold text-[var(--garden-plum)]">{enabledSkuIds.size}</span> 个可采购组合</p>
          <button className={primaryButtonClass}>保存发布草稿</button>
        </div>
      </div>
    </form>;
}

function SkcImageEditor({ groups, onMove, onRemove }: {
  groups: SkcImageGroup[];
  onMove: (skcId: string, fromIndex: number, toIndex: number) => void;
  onRemove: (skcId: string, sourceResourceId: string) => void;
}) {
  const [dragging, setDragging] = useState<{ skcId: string; index: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<{ skcId: string; index: number } | null>(null);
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

  return <div className="space-y-4">
    {groups.map((group) => <article key={group.skcId} className="rounded-2xl border border-[var(--garden-border)] bg-[var(--garden-surface)] p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h4 className="text-sm font-semibold">{group.label}</h4>
          <p className="garden-caption text-[var(--garden-muted)]">SKC {group.skcId}</p>
        </div>
        <p className="text-xs text-[var(--garden-muted)]">共 {group.images.length} 张</p>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        {group.images.map((image, index) => {
          const isDragging = dragging?.skcId === group.skcId && dragging.index === index;
          const isDropTarget = dropTarget?.skcId === group.skcId && dropTarget.index === index;
          return <figure
            key={image.sourceResourceId}
            draggable
            data-skc-id={group.skcId}
            data-image-index={index}
            data-source-resource-id={image.sourceResourceId}
            onDragStart={(event) => startDragging(event, group.skcId, index)}
            onDragOver={(event) => dragOver(event, group.skcId, index)}
            onDrop={(event) => dropImage(event, group.skcId, index)}
            onDragEnd={finishDragging}
            className={`relative min-w-0 cursor-grab overflow-hidden rounded-xl border bg-[var(--garden-surface)] transition active:cursor-grabbing ${
              isDropTarget ? "border-[var(--garden-rose)] outline outline-2 outline-offset-2 outline-[var(--garden-rose)]" : "border-[var(--garden-border)]"
            } ${isDragging ? "scale-[0.98] opacity-45" : "opacity-100"}`}
          >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={image.src} alt={`${group.label} SKC 图片 ${index + 1}`} className="aspect-square w-full object-cover" />
          <span className="absolute left-1.5 top-1.5 rounded-full bg-[var(--garden-plum)]/70 px-2 py-0.5 text-[10px] font-medium text-white">上传顺序 {index + 1}</span>
          <figcaption className="flex items-center justify-between gap-1 border-t border-[var(--garden-border)] px-2 py-1.5">
            <span className="select-none text-[11px] font-medium text-[var(--garden-muted)]" aria-hidden="true">⠿ 按住拖动</span>
            <button type="button" aria-label={`移除 ${group.label} 图片 ${index + 1}`} disabled={group.images.length === 1} onClick={() => onRemove(group.skcId, image.sourceResourceId)} className={imageActionClass}>移除</button>
          </figcaption>
        </figure>})}
      </div>
    </article>)}
  </div>;
}

function SourceEvidence({ evidence }: { evidence: SourcePublishingEvidence }) {
  const visibleAttributes = evidence.attributes.filter((attribute) => attribute.name !== "货号").slice(0, 8);
  const remaining = evidence.attributes.filter((attribute) => attribute.name !== "货号").slice(8);
  const rows = (attributes: SourcePublishingEvidence["attributes"]) => attributes.map((attribute, index) =>
    <div key={`${attribute.name}:${index}`} className={definitionRowClass}>
      <dt className={definitionLabelClass}>{attribute.name}</dt>
      <dd className={definitionValueClass}>{attribute.value}</dd>
    </div>);

  return <>
    <dl className={definitionListClass}>
      <div className={definitionRowClass}>
        <dt className={definitionLabelClass}>1688 来源类目</dt>
        <dd className={definitionValueClass}>{evidence.categoryLabel ?? "未识别"}</dd>
      </div>
      <div className={definitionRowClass}>
        <dt className={definitionLabelClass}>1688 来源参数</dt>
        <dd className={definitionValueClass}>共 {evidence.attributes.length} 项，仅精确匹配成功的值会提交到 SHEIN</dd>
      </div>
      {rows(visibleAttributes)}
    </dl>
    {remaining.length ? <details className="rounded-2xl border border-[var(--garden-border)] bg-[var(--garden-surface)] px-4 py-3 text-sm sm:px-5">
      <summary className="cursor-pointer font-medium text-[var(--garden-plum)]">查看其余 {remaining.length} 项参数</summary>
      <dl className="mt-2 divide-y divide-[var(--garden-border)]">{rows(remaining)}</dl>
    </details> : null}
  </>;
}

// SHEIN 的包装信息按同一组商品级数值填入每个 SKU；采集缺失时用默认件重尺，重量允许人工改。
// 默认值与发布服务 package-field-defaults.ts 保持一致，改动时两处一起改。
const defaultDimensionsCm = [25, 15, 10] as const;
const defaultWeightGrams = 500;

// 与发布服务的草稿默认值保持一致；旧草稿里逐 SKU 的随机库存不当作默认值。
const defaultSkuPrice = "99";
const defaultSkuInventory = 0;

function SourcePackageBody({ info, weightFieldIds }: {
  info: SourcePackageInfo | undefined;
  weightFieldIds: string[];
}) {
  const dimensions = info?.dimensionsCm;
  const [length, width, height] = dimensions
    ? [dimensions.length, dimensions.width, dimensions.height]
    : defaultDimensionsCm;
  const volumeCubicCm = info?.volumeCubicCm ?? length * width * height;
  // 采集缺失时用的是系统默认件重尺；人工改过的重量以草稿里的值为准。
  const weightIsDefault = info?.weightGrams === undefined || info?.weightSource === "generated";
  const dimensionsAreDefault = !dimensions || info?.dimensionsSource === "generated";

  return <>
    {weightFieldIds.map((fieldId) => <input key={fieldId} type="hidden" name="packageWeightFieldId" value={fieldId} />)}
    <input type="hidden" name="packageLength" value={length} />
    <input type="hidden" name="packageWidth" value={width} />
    <input type="hidden" name="packageHeight" value={height} />
    <input type="hidden" name="packageDimensionsSource" value={dimensionsAreDefault ? "generated" : "collected_product"} />
    <dl className={definitionListClass}>
      <div className={definitionRowClass}>
        <dt className={definitionLabelClass}>长 × 宽 × 高</dt>
        <dd className={definitionValueClass}>{length} × {width} × {height} cm{dimensionsAreDefault ? <PackageDefaultTag /> : null}</dd>
      </div>
      <div className={definitionRowClass}>
        <dt className={definitionLabelClass}>含包装重量</dt>
        <dd className={definitionValueClass}>
          <input
            name="packageWeight"
            type="number"
            min="1"
            step="1"
            defaultValue={info?.weightGrams ?? defaultWeightGrams}
            className={packageWeightInputClass}
          /> g{weightIsDefault ? <PackageDefaultTag /> : null}
        </dd>
      </div>
      <div className={definitionRowClass}>
        <dt className={definitionLabelClass}>商品体积</dt>
        <dd className={definitionValueClass}>{volumeCubicCm} cm³{info?.volumeCubicCm === undefined ? <PackageDefaultTag /> : null}</dd>
      </div>
    </dl>
  </>;
}

function PackageDefaultTag() {
  return <span className="ml-2 rounded-full bg-[var(--garden-cream)] px-2 py-0.5 text-[10px] font-normal text-[var(--garden-muted)]">系统默认</span>;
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

function DraftField({ label, name, defaultValue, required, type = "text", min, step }: {
  label: string;
  name: string;
  defaultValue: string;
  required?: boolean;
  type?: "text" | "number";
  min?: string;
  step?: string;
}) {
  return <label className="block text-sm font-medium">{label}
    <input name={name} type={type} min={min} step={step} defaultValue={defaultValue} required={required} className={inputClass} />
  </label>;
}

/**
 * 章节容器：编号 + 标题 + 说明 + 章节级动作，正文不再套卡片，只有重复出现的
 * 条目（属性、SKC 图片）用卡片分隔。
 */
function DraftSection({ id, index, title, description, action, children }: {
  id: string;
  index: string;
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return <section id={id} className="scroll-mt-28 border-t border-[var(--garden-border)] pt-7 first:border-t-0 first:pt-0">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0 max-w-3xl">
        <p className="garden-caption font-medium text-[var(--garden-rose)]">{index}</p>
        <h3 className="mt-2 text-xl font-semibold sm:text-2xl">{title}</h3>
        {description ? <p className="mt-2 text-sm leading-6 text-[var(--garden-muted)]">{description}</p> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
    <div className="mt-5 space-y-4">{children}</div>
  </section>;
}

const inputClass = "mt-2 block min-h-10 w-full rounded-xl border border-[var(--garden-border-strong)] bg-[var(--garden-surface)] px-3 py-2.5 text-sm text-[var(--garden-plum)] outline-none focus:border-[var(--garden-rose)] focus:ring-2 focus:ring-[var(--garden-rose)]/15";
const primaryButtonClass = "whitespace-nowrap rounded-full bg-[var(--garden-rose)] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[var(--garden-rose-hover)] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50";
const secondaryButtonClass = "rounded-full border border-[var(--garden-border-strong)] bg-[var(--garden-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--garden-plum)] transition-colors hover:border-[var(--garden-rose)] disabled:cursor-not-allowed disabled:opacity-50";
const ghostButtonClass = "rounded-full border border-[var(--garden-rose)] px-3 py-1.5 text-xs font-semibold text-[var(--garden-rose)] transition-colors hover:bg-[var(--garden-cream)] disabled:cursor-not-allowed disabled:opacity-50";
const imageActionClass = "rounded-lg border border-[var(--garden-border)] px-1.5 py-1 text-[11px] font-medium text-[var(--garden-rose)] transition-colors hover:border-[var(--garden-rose)] disabled:cursor-not-allowed disabled:opacity-40";
const definitionListClass = "divide-y divide-[var(--garden-border)] overflow-hidden rounded-2xl border border-[var(--garden-border)] bg-[var(--garden-surface)]";
const definitionRowClass = "grid gap-1 px-4 py-3 sm:grid-cols-[minmax(8rem,.4fr)_minmax(0,1fr)] sm:items-baseline sm:gap-6 sm:px-5";
const definitionLabelClass = "text-xs text-[var(--garden-muted)]";
const definitionValueClass = "min-w-0 break-words text-sm font-medium text-[var(--garden-plum)]";
const packageWeightInputClass = "inline-block w-28 rounded-xl border border-[var(--garden-border-strong)] bg-[var(--garden-surface)] px-3 py-1.5 text-sm font-medium text-[var(--garden-plum)] outline-none focus:border-[var(--garden-rose)]";
