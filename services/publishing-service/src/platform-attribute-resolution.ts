import type { DatabaseSync } from "node:sqlite";
import { readCollectedProduct, type CollectionServiceConnection } from "./collection-service-import.js";
import { preparePlatformDraftFieldSchema } from "./platform-draft-publication.js";
import type { AiFieldChoiceInput, PlatformDraftAiBoundary } from "./platform-draft-ai.js";
import {
  getPlatformProduct,
  savePlatformProductRevision,
  type PlatformProductContent,
} from "./platform-products.js";
import type { PublishingAdapters } from "./publishing-browser.js";

const MAX_FIELDS_PER_REQUEST = 12;
const AUTO_FILL_CONFIDENCE = 0.6;

// AI 只在平台枚举范围内选择属性值，用于补齐来源证据缺失的必填字段。
// 没有枚举的自由文本字段保持留给人工，避免生成无法追溯的事实。
export async function fillMissingRequiredFieldsWithAi(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  collectionService: CollectionServiceConnection | undefined,
  platformProductId: string,
  now: Date,
  ai: PlatformDraftAiBoundary | undefined,
): Promise<{ filledFieldIds: string[] }> {
  if (!ai) return { filledFieldIds: [] };
  const draft = getPlatformProduct(database, platformProductId);
  const content = draft.content as PlatformProductContent;
  if (!content.categoryId) return { filledFieldIds: [] };
  const schema = await preparePlatformDraftFieldSchema(
    database, dataDir, adapters, platformProductId, undefined, now, collectionService,
  );
  const existingFields = schema.dynamicFields as PlatformProductContent["dynamicFields"];
  const fields = schema.fields.flatMap((field): AiFieldChoiceInput["fields"] => {
    if (!field.required || isPresent(existingFields[field.id])) return [];
    const options = (field.options ?? []).map((optionId) => ({
      optionId,
      label: field.optionLabels?.[optionId] ?? optionId,
    }));
    if (!options.length) return [];
    return [{
      id: field.id,
      label: field.label ?? field.id,
      ...(field.labelEn ? { labelEn: field.labelEn } : {}),
      control: field.control ?? "select",
      options,
    }];
  }).slice(0, MAX_FIELDS_PER_REQUEST);
  if (!fields.length) return { filledFieldIds: [] };

  const product = await readCollectedProduct(collectionService, draft.sourceProductId);
  let choices: Awaited<ReturnType<PlatformDraftAiBoundary["chooseFieldValues"]>>;
  try {
    choices = await ai.chooseFieldValues({
      evidence: {
        title: product.title.text,
        ...(product.standardCategoryId ? { standardCategoryId: product.standardCategoryId } : {}),
        ...(product.sourceCategory?.name ? { sourceCategoryName: product.sourceCategory.name } : {}),
        ...(product.sourceCategory?.path?.length
          ? { sourceCategoryPath: product.sourceCategory.path }
          : {}),
        ...(product.attributes?.length ? {
          sourceAttributeNames: product.attributes.map((attribute) => attribute.name),
          sourceAttributeValues: product.attributes.map((attribute) =>
            `${attribute.name}=${attribute.value}`),
        } : {}),
      },
      fields,
    });
  } catch {
    return { filledFieldIds: [] };
  }

  const dynamicFields: PlatformProductContent["dynamicFields"] = { ...existingFields };
  const filledFieldIds: string[] = [];
  for (const choice of choices) {
    const field = fields.find((candidate) => candidate.id === choice.fieldId);
    if (!field || (choice.confidence ?? 0) < AUTO_FILL_CONFIDENCE) continue;
    if (!field.options.some((option) => option.optionId === choice.optionId)) continue;
    dynamicFields[choice.fieldId] = {
      value: fieldValueFor(field.control, choice.optionId),
      source: "ai_suggestion",
      confidence: (choice.confidence ?? 0) >= 0.85 ? "high" : "medium",
      ...(choice.reason ? { reason: choice.reason } : {}),
    };
    filledFieldIds.push(choice.fieldId);
  }
  if (!filledFieldIds.length) return { filledFieldIds };
  savePlatformProductRevision(database, platformProductId, {
    ...content,
    categoryId: schema.categoryId,
    dynamicFields,
  }, now);
  return { filledFieldIds };
}

function fieldValueFor(control: string, optionId: string): unknown {
  if (control === "ratio-list") return [{ optionId, ratio: 100 }];
  if (control === "multi-select") return [optionId];
  return optionId;
}

function isPresent(value: { value?: unknown } | undefined): boolean {
  if (!value) return false;
  const fieldValue = value.value;
  if (fieldValue === undefined || fieldValue === null || fieldValue === "") return false;
  return !(Array.isArray(fieldValue) && fieldValue.length === 0);
}
