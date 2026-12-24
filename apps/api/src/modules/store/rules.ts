import type { StoreCategoryCatalog, StorePlatformRuleSet } from "./types.js";

export function normalizeCategoryCatalog(
  value: Record<string, unknown>,
  parserVersion: string,
): StoreCategoryCatalog {
  const seen = new Set<string>();
  const categories = Array.isArray(value.categories)
    ? value.categories.flatMap((entry) => {
      const item = record(entry);
      const id = stringValue(item.id);
      const label = stringValue(item.label);
      if (!id || !label || seen.has(id)) return [];
      seen.add(id);
      const path = Array.isArray(item.path)
        ? item.path.flatMap((segmentEntry) => {
          const segment = record(segmentEntry);
          const segmentLabel = stringValue(segment.label);
          const segmentId = stringValue(segment.id);
          return segmentLabel ? [{ ...(segmentId ? { id: segmentId } : {}), label: segmentLabel }] : [];
        })
        : [];
      return [
        {
          id,
          label,
          ...(typeof item.leaf === "boolean" ? { leaf: item.leaf } : {}),
          ...(path.length ? { path } : {}),
        },
      ];
    })
    : [];
  const readSource = stringValue(value.source);
  return {
    parserVersion,
    ...(typeof value.truncated === "boolean" ? { truncated: value.truncated } : {}),
    ...(typeof value.nodeCount === "number" && Number.isFinite(value.nodeCount)
      ? { nodeCount: value.nodeCount }
      : {}),
    ...(readSource ? { source: readSource } : {}),
    categories,
  };
}

/**
 * 当前自动化支持的目标平台类目范围：SHEIN 美国站女鞋与女装。
 */
export function isSupportedPublicationCategory(categoryId: string, label: string): boolean {
  const text = `${categoryId} ${label}`;
  if (/women-shoes|women-apparel/i.test(text)) return true;
  const womenSignal = /女士|女装|女款|women/i.test(text);
  if (!womenSignal) return false;
  const shoeSignal = /鞋|靴|shoe|boot|sandal|flat|loafer|heel|slipper|sneaker|footwear/i.test(text);
  const apparelSignal =
    /装|裙|衬衫|衬衣|卫衣|毛衣|针织|西服|外套|夹克|皮衣|大衣|羽绒|棉服|风衣|裤|t恤|上衣|背心|吊带|睡衣|家居服|浴袍|泳衣|泳装|比基尼|连体衣|dress|skirt|blouse|shirt|hoodie|sweater|sweatshirt|jacket|coat|pants|trousers|jeans|shorts|jumpsuit|romper|pajama|swimsuit|bikini|apparel|clothing/i.test(
      text,
    );
  return shoeSignal || apparelSignal;
}

export function normalizeSheinRuleSet(
  value: Record<string, unknown>,
  parserVersion: string,
): StorePlatformRuleSet {
  const categories = Array.isArray(value.categories)
    ? value.categories.flatMap((entry) => {
      const item = record(entry);
      const id = stringValue(item.id);
      const label = stringValue(item.label);
      const path = Array.isArray(item.path)
        ? item.path.flatMap((segmentEntry) => {
          const segment = record(segmentEntry);
          const segmentLabel = stringValue(segment.label);
          const segmentId = stringValue(segment.id);
          return segmentLabel ? [{ ...(segmentId ? { id: segmentId } : {}), label: segmentLabel }] : [];
        })
        : [];
      return id && label ? [{ id, label, ...(path.length ? { path } : {}) }] : [];
    })
    : [];
  const rawTitle = record(value.title);
  const titleMode = stringValue(rawTitle.mode);
  const titleLanguage = stringValue(rawTitle.language);
  const titleMaxLength = finiteNumber(rawTitle.maxLength);
  const title =
    (titleMode === "legacy" || titleMode === "structured") && titleLanguage
      ? {
        mode: titleMode as "legacy" | "structured",
        language: titleLanguage,
        ...(titleMaxLength !== undefined && titleMaxLength > 0 ? { maxLength: titleMaxLength } : {}),
      }
      : undefined;
  const controls = new Set([
    "text",
    "textarea",
    "select",
    "multi-select",
    "ratio-list",
    "radio",
    "checkbox",
    "number",
  ]);
  const requirements = new Set(["required", "recommended", "optional"]);
  const fields = Array.isArray(value.fields)
    ? value.fields.flatMap((entry) => {
      const item = record(entry);
      const id = stringValue(item.id);
      const label = stringValue(item.label);
      if (!id || !label) return [];
      const labelEn = stringValue(item.labelEn);
      const control = stringValue(item.control);
      const rawRequirement = stringValue(item.requirement);
      const requirement = requirements.has(rawRequirement ?? "")
        ? (rawRequirement as "required" | "recommended" | "optional")
        : undefined;
      const options = Array.isArray(item.options)
        ? item.options.flatMap((option) => stringValue(option) ?? [])
        : [];
      const rawLabels = record(item.optionLabels);
      const optionLabels = Object.fromEntries(
        options.flatMap((option) => {
          const optionLabel = stringValue(rawLabels[option]);
          return optionLabel ? [[option, optionLabel]] : [];
        }),
      );
      const rawConstraints = record(item.constraints);
      const numberConstraint = (key: string) => finiteNumber(rawConstraints[key]);
      const minLength = numberConstraint("minLength");
      const maxLength = numberConstraint("maxLength");
      const minimum = numberConstraint("minimum");
      const maximum = numberConstraint("maximum");
      const step = numberConstraint("step");
      const ratioTotal = numberConstraint("ratioTotal");
      const maximumSelections = numberConstraint("maximumSelections");
      const pattern = stringValue(rawConstraints.pattern);
      const constraints = {
        ...(minLength !== undefined ? { minLength } : {}),
        ...(maxLength !== undefined ? { maxLength } : {}),
        ...(minimum !== undefined ? { minimum } : {}),
        ...(maximum !== undefined ? { maximum } : {}),
        ...(step !== undefined ? { step } : {}),
        ...(ratioTotal !== undefined ? { ratioTotal } : {}),
        ...(maximumSelections !== undefined ? { maximumSelections } : {}),
        ...(pattern ? { pattern } : {}),
      };
      const conditions = Array.isArray(item.conditions)
        ? item.conditions.flatMap((condEntry) => {
          const condition = record(condEntry);
          const fieldId = stringValue(condition.fieldId);
          const equals = stringValue(condition.equals);
          return fieldId && equals ? [{ fieldId, equals }] : [];
        })
        : [];
      return [
        {
          id,
          label,
          ...(labelEn ? { labelEn } : {}),
          ...(control && controls.has(control)
            ? {
              control: control as NonNullable<StorePlatformRuleSet["fields"][number]["control"]>,
            }
            : {}),
          required: requirement ? requirement === "required" : item.required === true,
          ...(requirement ? { requirement } : {}),
          ...(options.length ? { options } : {}),
          ...(Object.keys(optionLabels).length ? { optionLabels } : {}),
          ...(conditions.length ? { conditions } : {}),
          ...(Object.keys(constraints).length ? { constraints } : {}),
        },
      ];
    })
    : [];
  const variantAxes = Array.isArray(value.variantAxes)
    ? value.variantAxes.flatMap((entry) => {
      const axis = record(entry);
      const id = stringValue(axis.id);
      const label = stringValue(axis.label);
      if (!id || !label || !Array.isArray(axis.options)) return [];
      const labelEn = stringValue(axis.labelEn);
      const role = stringValue(axis.role);
      const axisRole = role === "main" || role === "other" ? (role as "main" | "other") : undefined;
      const rawRequirement = stringValue(axis.requirement);
      const requirement = requirements.has(rawRequirement ?? "")
        ? (rawRequirement as "required" | "recommended" | "optional")
        : undefined;
      const options = axis.options.flatMap((optEntry) => {
        const option = record(optEntry);
        const optionId = stringValue(option.id);
        const optionLabel = stringValue(option.label);
        const optionLabelEn = stringValue(option.labelEn);
        const groupId = stringValue(option.groupId);
        const groupLabel = stringValue(option.groupLabel);
        return optionId && optionLabel
          ? [
            {
              id: optionId,
              label: optionLabel,
              ...(optionLabelEn ? { labelEn: optionLabelEn } : {}),
              ...(groupId ? { groupId } : {}),
              ...(groupLabel ? { groupLabel } : {}),
            },
          ]
          : [];
      });
      return [
        {
          id,
          label,
          ...(labelEn ? { labelEn } : {}),
          ...(axisRole ? { role: axisRole } : {}),
          ...(requirement ? { requirement } : {}),
          ...(typeof axis.supportsImages === "boolean" ? { supportsImages: axis.supportsImages } : {}),
          options,
        },
      ];
    })
    : [];
  const rawMedia = record(value.media);
  const media = Object.fromEntries(
    ["minimumWidth", "minimumHeight", "maximumCount"].flatMap((key) =>
      typeof rawMedia[key] === "number" && Number.isFinite(rawMedia[key]) && rawMedia[key] > 0
        ? [[key, rawMedia[key]]]
        : [],
    ),
  );
  const variantAxisLimit = finiteNumber(value.variantAxisLimit);
  return {
    parserVersion,
    categories,
    ...(title ? { title } : {}),
    fields,
    ...(variantAxes.length ? { variantAxes } : {}),
    ...(variantAxisLimit !== undefined && variantAxisLimit > 0 ? { variantAxisLimit } : {}),
    ...(Object.keys(media).length ? { media } : {}),
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
