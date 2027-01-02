import { runDraftGeneration } from "./persisted-job.js";
import { type SchemaDatabase } from "../../db/schema-db.js";
import type { CollectedProduct, CollectionServiceConnection } from "./collection-service-import.js";
import { loadPlatformDraftFieldSchema } from "./platform-draft-publication.js";
import type { AiFieldChoice, AiFieldChoiceInput, PlatformDraftAiBoundary } from "./platform-draft-ai.js";
import {
  getPlatformProduct,
  savePlatformProductRevision,
  type PlatformProductContent,
} from "./platform-products.js";
import { isComplianceField, sheinAiReviewMode } from "./publishing-draft-readiness.js";
import type { PublishingAdapters } from "./publishing-browser.js";
import { PublishingRequestError, type StoreOpenApiLookup } from "./target-store.js";

const MAX_FIELDS_PER_REQUEST = 12;
const MAX_TOTAL_FIELDS = 24;
const AUTO_FILL_CONFIDENCE = 0.6;

export function eligibleAiAttributeConfidence(
  choice: AiFieldChoice,
  options: AiFieldChoiceInput["fields"][number]["options"],
): "high" | "medium" | undefined {
  const confidence = choice.confidence ?? 0;
  if (!Number.isFinite(confidence) || confidence < AUTO_FILL_CONFIDENCE || confidence > 1
    || !options.some((option) => option.optionId === choice.optionId)) return undefined;
  return confidence >= 0.85 ? "high" : "medium";
}

// AI 只在平台枚举范围内选择属性值，用于补齐来源证据缺失的必填、重要和部分普通字段。
// 没有枚举的自由文本字段保持留给人工，避免生成无法追溯的事实。
export async function fillMissingRequiredFieldsWithAi(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  collectionService: CollectionServiceConnection | undefined,
  platformProductId: string,
  now: Date,
  ai: PlatformDraftAiBoundary | undefined,
  options: { localOnly?: boolean; apiOnly?: boolean; categoryId?: string; storeService?: StoreOpenApiLookup; product?: CollectedProduct } = {},
): Promise<{
  filledFieldIds: string[];
  candidateCount: number;
  error?: string;
  schema?: ReturnType<Awaited<ReturnType<typeof loadPlatformDraftFieldSchema>>["describe"]>;
}> {
  if (!ai) {
    return {
      filledFieldIds: [],
      candidateCount: 0,
      error: "未配置 AI 服务，请检查环境变量中的 VISION_API_KEY / CATEGORY_AI_API_KEY。",
    };
  }
  return await runDraftGeneration(database, platformProductId, "attributes", () => fillAttributes(
    database, dataDir, adapters, collectionService, platformProductId, now, ai, options,
  )) ?? { filledFieldIds: [], candidateCount: 0 };
}

async function fillAttributes(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  collectionService: CollectionServiceConnection | undefined,
  platformProductId: string,
  now: Date,
  ai: PlatformDraftAiBoundary,
  options: NonNullable<Parameters<typeof fillMissingRequiredFieldsWithAi>[7]>,
) {
  const draft = await getPlatformProduct(database, platformProductId);
  const content = draft.content as PlatformProductContent;
  const targetCategoryId = options.categoryId?.trim() || content.categoryId?.trim();
  if (!targetCategoryId) return { filledFieldIds: [], candidateCount: 0 };
  const { product, describe } = await loadPlatformDraftFieldSchema(
    database, dataDir, adapters, draft, options.categoryId, now, collectionService, options,
  );
  const schema = describe(draft);
  const existingFields = schema.dynamicFields as PlatformProductContent["dynamicFields"];
  const priority = (field: (typeof schema.fields)[number]) => field.required ? 0 : field.requirement === "recommended" ? 1 : 2;
  const candidateFields = schema.fields
    .filter((field) => (priority(field) < 2 || schema.optionalAiFieldIds.includes(field.id))
      && !isPresent(existingFields[field.id]))
    .sort((left, right) => priority(left) - priority(right))
    .flatMap((field): AiFieldChoiceInput["fields"] => {
      const optionsList = (field.options ?? []).map((optionId) => ({
        optionId,
        label: field.optionLabels?.[optionId] ?? optionId,
      }));
      if (!optionsList.length) return [];
      return [{
        id: field.id,
        label: field.label ?? field.id,
        ...(field.labelEn ? { labelEn: field.labelEn } : {}),
        control: field.control ?? "select",
        options: optionsList,
      }];
    })
    .slice(0, MAX_TOTAL_FIELDS);
  if (!candidateFields.length) return { filledFieldIds: [], candidateCount: 0, schema };

  if (!product) throw new PublishingRequestError("collection_service_unavailable", "The collected product could not be read from the collection service.", 409);
  const imagePaths = pickAttributeImagePaths(product);
  const visualBrief = content.visualStyleTags
    ? {
        ...(content.visualStyleTags.productPositioning
          ? { productPositioning: content.visualStyleTags.productPositioning }
          : {}),
        ...(content.visualStyleTags.tags?.length ? { tags: content.visualStyleTags.tags } : {}),
        ...(content.visualStyleTags.silhouetteAndDetails?.length
          ? { silhouetteAndDetails: content.visualStyleTags.silhouetteAndDetails }
          : {}),
        ...(content.visualStyleTags.wearingOccasions?.length
          ? { wearingOccasions: content.visualStyleTags.wearingOccasions }
          : {}),
        ...(content.visualStyleTags.misleadingSourceTerms?.length
          ? { misleadingSourceTerms: content.visualStyleTags.misleadingSourceTerms }
          : {}),
      }
    : undefined;
  const titleParts = [product.title.text, content.title?.value].filter((t): t is string => Boolean(t?.trim()));
  const evidence = {
    title: [...new Set(titleParts)].join(" | "),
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
    ...(imagePaths.length ? { imagePaths } : {}),
    ...(visualBrief ? { visualBrief } : {}),
  };

  const batches: Array<AiFieldChoiceInput["fields"]> = [];
  for (let offset = 0; offset < candidateFields.length; offset += MAX_FIELDS_PER_REQUEST) {
    batches.push(candidateFields.slice(offset, offset + MAX_FIELDS_PER_REQUEST));
  }
  const batchErrors: string[] = [];
  const batchResults = await Promise.all(
    batches.map(async (batch) => {
      try {
        return await ai.chooseFieldValues({ evidence, fields: batch });
      } catch (error) {
        // 单批失败时保留已完成批次的结果，同时记录错误以便全部失败时向前端反馈。
        const message = error instanceof Error ? error.message : String(error);
        batchErrors.push(message);
        return [];
      }
    }),
  );
  const choices = batchResults.flat();

  const latest = await getPlatformProduct(database, platformProductId);
  if (latest.content.categoryId !== content.categoryId) {
    return { filledFieldIds: [], candidateCount: candidateFields.length };
  }
  const latestFields = latest.content.dynamicFields;
  const dynamicFields: PlatformProductContent["dynamicFields"] = { ...existingFields, ...latestFields };
  const filledFieldIds: string[] = [];
  for (const choice of choices) {
    const field = candidateFields.find((candidate) => candidate.id === choice.fieldId);
    if (!field) continue;
    const rule = schema.fields.find(({ id }) => id === choice.fieldId);
    const acceptedConfidence = eligibleAiAttributeConfidence(choice, field.options);
    const requiredCandidate = rule?.required && field.options.some(({ optionId }) => optionId === choice.optionId)
      && Number.isFinite(choice.confidence) && (choice.confidence ?? 0) >= 0
      && (choice.confidence ?? 0) < AUTO_FILL_CONFIDENCE;
    const confidence = acceptedConfidence ?? (requiredCandidate ? "low" : undefined);
    if (!confidence || isPresent(dynamicFields[choice.fieldId])) continue;
    const requiresEvidence = isComplianceField(choice.fieldId, rule?.label, rule?.labelEn);
    dynamicFields[choice.fieldId] = {
      value: fieldValueFor(field.control, choice.optionId),
      source: !acceptedConfidence || requiresEvidence || sheinAiReviewMode() === "manual"
        ? "ai_suggestion" : "auto_confirmed",
      confidence,
      ...(choice.reason ? { reason: choice.reason } : {}),
    };
    filledFieldIds.push(choice.fieldId);
  }
  const error = batchErrors.length === batches.length ? batchErrors[0] : undefined;
  if (!filledFieldIds.length) {
    return {
      filledFieldIds,
      candidateCount: candidateFields.length,
      schema: describe(latest),
      ...(error ? { error } : {}),
    };
  }
  // 只写回类目与合并后的属性，避免覆盖并发写入的英文文案或媒体分组。
  const saved = await savePlatformProductRevision(database, platformProductId, {
    baseRevisionId: latest.revisionId,
    categoryId: schema.categoryId,
    dynamicFields,
  }, now);
  return { filledFieldIds, candidateCount: candidateFields.length, schema: describe(saved) };
}

function pickAttributeImagePaths(
  product: CollectedProduct,
): string[] {
  const rank = (role: string | null): number => {
    if (role === "main") return 0;
    if (role === "sku") return 1;
    if (role === "detail") return 2;
    return 3;
  };
  const seen = new Set<string>();
  return [...product.resources]
    .filter((resource) => resource.kind === "image" && Boolean(resource.localPath))
    .sort((left, right) => rank(left.role) - rank(right.role))
    .map((resource) => resource.localPath)
    .filter((path) => {
      if (seen.has(path)) return false;
      seen.add(path);
      return true;
    })
    .slice(0, 2);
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
