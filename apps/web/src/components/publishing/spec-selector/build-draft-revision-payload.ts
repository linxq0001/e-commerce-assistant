import {
  readRuleDrivenDynamicFields,
  type DynamicFieldFormValue,
} from "@/lib/rule-driven-dynamic-field-form";

/**
 * 将发布草稿表单 `FormData` 转换为 `POST /api/publishing/platform-products/:id/revisions` 所需的 JSON 请求体。
 */
export function buildDraftRevisionPayload(form: FormData): Record<string, unknown> {
  const enabledSkuIds = new Set(form.getAll("enabledSkuId").map(String));
  const skuNames = form.getAll("skuName").map(String);
  const unifiedPrice = form.get("unifiedPrice");
  const unifiedInventory = nonNegativeWholeNumber(form.get("unifiedInventory"));
  const skus = form.getAll("skuSourceId").map((value, index) => ({
    sourceSkuId: String(value),
    name: skuNames[index] ?? "",
    enabled: enabledSkuIds.has(String(value)),
    ...(unifiedInventory === undefined ? {} : { inventory: unifiedInventory }),
    ...(unifiedPrice === null
      ? {}
      : {
          price: String(unifiedPrice).trim()
            ? { amount: String(unifiedPrice).trim(), confirmed: true }
            : null,
        }),
  }));

  const dynamicFields = readRuleDrivenDynamicFields(
    form,
    parseDynamicFields(String(form.get("dynamicFieldsJson") ?? "")),
  );
  // 包装信息区允许人工改重量：写进商品级包装数据，发布时按同一组数值填入每个 SKU。
  // 旧类目仍有同名的 SHEIN 包装重量字段时一并覆盖，避免两处显示不一致。
  const packageWeight = positiveNumber(form.get("packageWeight"));
  if (packageWeight !== undefined) {
    for (const fieldId of form.getAll("packageWeightFieldId").map(String)) {
      dynamicFields[fieldId] = { ...dynamicFields[fieldId], value: packageWeight, source: "manual" };
    }
  }
  // 长宽高随表单一并提交：采集值在保存时不能被系统默认值覆盖。
  const packageDimensions = packageDimensionsFromForm(form);
  const media = parseMediaSelection(form.get("mediaSelectionJson"));
  const variantAxes = parseVariantAxes(form.get("variantAxesJson"));
  const hasSearchKeywordsField = form.has("searchKeywordsText");
  const searchKeywords = hasSearchKeywordsField
    ? String(form.get("searchKeywordsText") ?? "")
        .split(/[\r\n,，]+/)
        .map((item) => item.trim())
        .filter(Boolean)
    : undefined;

  return {
    productCode: {
      value: String(form.get("productCode") ?? ""),
      source: String(form.get("productCodeSource") ?? "collected_product"),
    },
    title: { value: String(form.get("title") ?? "") },
    description: { value: String(form.get("description") ?? "") },
    ...(searchKeywords !== undefined ? { searchKeywords: { value: searchKeywords } } : {}),
    categoryId: String(form.get("categoryId") ?? ""),
    dynamicFields,
    ...(packageWeight === undefined
      ? {}
      : {
          package: {
            weightGrams: packageWeight,
            ...(packageDimensions
              ? {
                  dimensionsCm: packageDimensions.dimensionsCm,
                  dimensionsSource: packageDimensions.source,
                }
              : {}),
          },
        }),
    ...(media ? { media } : {}),
    ...(form.has("hasFirstListingPads")
      ? { firstListingPadResourceIds: form.getAll("firstListingPadResourceId").map(String) }
      : {}),
    ...(variantAxes ? { variantAxes } : {}),
    defaults: {
      shipFrom: String(form.get("shipFrom") ?? ""),
      warehouse: String(form.get("warehouse") ?? ""),
      currency: String(form.get("currency") ?? ""),
      logisticsTemplate: String(form.get("logisticsTemplate") ?? ""),
      serviceTemplate: String(form.get("serviceTemplate") ?? ""),
    },
    skus,
  };
}

function parseMediaSelection(
  value: FormDataEntryValue | null,
): Array<{ sourceResourceId: string; colorValueId?: string }> | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    return parsed.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const sourceResourceId = (item as { sourceResourceId?: unknown }).sourceResourceId;
      const rawColor = (item as { colorValueId?: unknown }).colorValueId;
      const colorValueId = typeof rawColor === "string" && rawColor.trim() ? rawColor.trim() : undefined;
      return typeof sourceResourceId === "string" && sourceResourceId.trim()
        ? [{ sourceResourceId: sourceResourceId.trim(), ...(colorValueId ? { colorValueId } : {}) }]
        : [];
    });
  } catch {
    return undefined;
  }
}

function parseVariantAxes(value: FormDataEntryValue | null): unknown[] | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) && parsed.length ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function parseDynamicFields(value: string): Record<string, DynamicFieldFormValue> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, DynamicFieldFormValue>)
      : {};
  } catch {
    return {};
  }
}

function positiveNumber(value: FormDataEntryValue | null): number | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function packageDimensionsFromForm(form: FormData) {
  const sides = ["packageLength", "packageWidth", "packageHeight"].map((field) =>
    positiveNumber(form.get(field)),
  );
  if (sides.some((side) => side === undefined)) return undefined;
  const [length, width, height] = sides as [number, number, number];
  const source = String(form.get("packageDimensionsSource") ?? "");
  return {
    dimensionsCm: { length, width, height },
    source: source === "generated" || source === "manual" ? source : "collected_product",
  };
}

function nonNegativeWholeNumber(value: FormDataEntryValue | null): number | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : undefined;
}
