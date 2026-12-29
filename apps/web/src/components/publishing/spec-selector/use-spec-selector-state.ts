"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RuleDrivenFieldRule } from "../../rule-driven-dynamic-fields";
import type { DraftChecklistItem } from "../../platform-draft-reference-panel";
import {
  type AxisValueSelection,
  type CategoryResolution,
  type FieldSchema,
  type PlatformProductSpecSelectorProps,
  type VariantMappingState,
  buildAxisValueSelection,
  candidateLabel,
  customVariantValueToken,
  defaultDimensionsCm,
  defaultSkuInventory,
  defaultSkuPrice,
  defaultWeightGrams,
  enabledSkuIdsFromAxisSelection,
  invertAxisValueSelection,
  maxTitleLength,
  sheinMaxSkcGalleryMedia,
  toggleAxisValueSelection,
  unifiedSkuField,
  variantMappingFromAxes,
} from "./spec-selector-helpers";

export function useSpecSelectorState({
  platformProduct,
  variants,
  sourceEvidence,
  sourcePackage,
  imageGroups = [],
}: Pick<PlatformProductSpecSelectorProps, "platformProduct" | "variants" | "sourceEvidence" | "sourcePackage" | "imageGroups">) {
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
          ...(attributeId === current[axisCode]?.attributeId && current[axisCode]?.customLabels
            ? { customLabels: current[axisCode].customLabels }
            : {}),
        },
      };
    });
  };

  const setValueMapping = (axisCode: string, valueId: string, platformValueId: string) => {
    setIsDirty(true);
    setVariantMapping((current) => {
      const existingAxis = current[axisCode];
      const existingCustomLabels = existingAxis?.customLabels ?? {};
      const sourceLabel = variants.axes
        .find((item) => item.code === axisCode)
        ?.values.find((item) => item.valueId === valueId)?.label ?? "";
      const nextCustomLabels = platformValueId === customVariantValueToken
        && !Object.hasOwn(existingCustomLabels, valueId)
        ? { ...existingCustomLabels, [valueId]: sourceLabel }
        : existingCustomLabels;
      return {
        ...current,
        [axisCode]: {
          attributeId: existingAxis?.attributeId ?? "",
          values: { ...existingAxis?.values, [valueId]: platformValueId },
          customLabels: nextCustomLabels,
        },
      };
    });
  };

  const setCustomValueLabel = (axisCode: string, valueId: string, label: string) => {
    setIsDirty(true);
    setVariantMapping((current) => {
      const existingAxis = current[axisCode];
      return {
        ...current,
        [axisCode]: {
          attributeId: existingAxis?.attributeId ?? "",
          values: { ...existingAxis?.values, [valueId]: customVariantValueToken },
          customLabels: { ...existingAxis?.customLabels, [valueId]: label },
        },
      };
    });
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


  const handleCategoryIdChange = useCallback((nextCategoryId: string) => {
    fieldSchemaRequest.current?.abort();
    fieldSchemaRequest.current = new AbortController();
    setCategoryId(nextCategoryId);
    setFieldSchema(null);
    setLoadingSchema(false);
    setFillingAttributes(false);
    setSchemaError("");
    setSchemaNotice("");
    setIsDirty(true);
  }, []);

  return {
    skus,
    titleValue, setTitleValue,
    descriptionValue, setDescriptionValue,
    searchKeywordsText, setSearchKeywordsText,
    keywordsCopied, setKeywordsCopied,
    categoryId, setCategoryId,
    fieldSchema, setFieldSchema,
    schemaError, setSchemaError,
    schemaNotice, setSchemaNotice,
    loadingSchema, setLoadingSchema,
    resolution, setResolution,
    resolving,
    resolutionError,
    localCategoryCount,
    catalogSyncedAt,
    showReferenceDrawer, setShowReferenceDrawer,
    showCategoryOptions, setShowCategoryOptions,
    isDirty, setIsDirty,
    showPublishDialog, setShowPublishDialog,
    enabledSkuIds,
    selectedAxisValues,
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
    priceValue, setPriceValue,
    inventoryValue, setInventoryValue,
    weightValue, setWeightValue,
    dimensions, setDimensions,
    dimensionsSource, setDimensionsSource,
    setAxisMapping,
    setValueMapping,
    setCustomValueLabel,
    toggleAxisValue,
    invertAxisValues,
    axisValueSelected,
    fillingAttributes, setFillingAttributes,
    schemaRenderSeq,
    setRevisionOverride,
    currentRevisionId,
    handleCategoryIdChange,
    requestFieldSchema,
    loadFieldSchema,
    fillAttributesWithAi,
    identifyCategory,
    adoptCandidate,
    attributeIssueCount,
    fieldRules,
    isSkcEnabled,
    titleCharCount,
    titleOverLimit,
    copyGeneration,
    hasAiReview,
    weightNumber,
    weightIsDefault,
    dimensionsAreDefault,
    dimensionsOrderValid,
    volumeCubicCm,
    checklist,
    sectionIssueCount,
    canOpenPublish,
    trimmedCategoryId,
    matchedCategoryLabel,
    sourceAttributeCount,
  };
}

export type SpecSelectorState = ReturnType<typeof useSpecSelectorState>;
