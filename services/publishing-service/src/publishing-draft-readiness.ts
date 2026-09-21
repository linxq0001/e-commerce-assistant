import type { DatabaseSync } from "node:sqlite";
import { PublishingRequestError } from "./target-store.js";

export interface DraftContent {
  title?: { value?: unknown; source?: unknown };
  description?: { value?: unknown; source?: unknown };
  dynamicFields?: Record<string, { value?: unknown; source?: unknown; evidenceRef?: unknown }>;
  skus?: Array<{
    sourceSkuId?: unknown;
    storeSku?: unknown;
    enabled?: unknown;
    inventory?: unknown;
    price?: { confirmed?: unknown; amount?: unknown } | null;
    selections?: Array<{ axisCode?: unknown; valueId?: unknown }>;
  }>;
  defaults?: Record<string, unknown>;
  media?: Array<{
    assetRef?: unknown;
    sourceAssetRef?: unknown;
    sourceResourceId?: unknown;
    sourceRole?: unknown;
    colorValueId?: unknown;
    width?: number;
    height?: number;
  }>;
  variantAxes?: Array<{
    axisCode?: unknown;
    platformAttributeId?: unknown;
    values?: Array<{
      valueId?: unknown;
      platformValueId?: unknown;
      platformValueLabel?: unknown;
      platformValueSource?: unknown;
    }>;
  }>;
  [key: string]: unknown;
}

interface RuleContent {
  fields?: Array<{
    id: string;
    label?: string;
    labelEn?: string;
    control?: string;
    required: boolean;
    requirement?: "required" | "recommended" | "optional";
    options?: string[];
    conditions?: Array<{ fieldId: string; equals: string }>;
    constraints?: {
      minLength?: number; maxLength?: number;
      minimum?: number; maximum?: number; step?: number; pattern?: string;
      ratioTotal?: number; maximumSelections?: number;
    };
  }>;
  media?: { minimumWidth?: number; minimumHeight?: number; maximumCount?: number };
}

export function prepareDraftContent(
  database: DatabaseSync,
  draftId: string,
  value: unknown,
): DraftContent {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PublishingRequestError("invalid_request", "Draft content is required.", 400);
  }
  const content = structuredClone(value as DraftContent);
  const store = database.prepare(`
    SELECT store.defaults_json AS defaultsJson
    FROM publishing_drafts draft
    JOIN placement_tasks task ON task.task_id = draft.task_id
    JOIN target_stores store ON store.store_id = task.store_id
    WHERE draft.draft_id = ?
  `).get(draftId) as { defaultsJson: string };
  content.defaults = JSON.parse(store.defaultsJson) as Record<string, unknown>;
  const storedMedia = database.prepare(`
    SELECT source_asset_ref AS sourceAssetRef, storage_path AS assetRef, width, height
    FROM store_media WHERE draft_id = ?
  `).all(draftId) as Array<{
    sourceAssetRef: string;
    assetRef: string;
    width: number;
    height: number;
  }>;
  const mediaByPath = new Map(storedMedia.map((media) => [media.assetRef, media]));
  const mediaBySource = new Map(storedMedia.map((media) => [media.sourceAssetRef, media]));
  content.media = (content.media ?? []).map((media) => {
    const stored = mediaByPath.get(String(media.assetRef ?? ""))
      ?? mediaBySource.get(String(media.sourceAssetRef ?? ""));
    if (!stored) {
      throw new PublishingRequestError(
        "invalid_media",
        "A selected image no longer belongs to this draft. Choose the image again.",
        422,
      );
    }
    return {
      ...media,
      assetRef: stored.assetRef,
      width: stored.width,
      height: stored.height,
    };
  });
  return content;
}

export function evaluateDraftStatus(
  database: DatabaseSync,
  draftId: string,
  content: DraftContent,
  rules: RuleContent,
): "ready" | "needs_input" {
  return evaluateDraftIssues(database, draftId, content, rules).length ? "needs_input" : "ready";
}

export function evaluateDraftIssues(
  database: DatabaseSync,
  draftId: string,
  content: DraftContent,
  rules: RuleContent,
): string[] {
  const issues: string[] = [];
  if (!content.title?.value) issues.push("title:required");
  if (!content.description?.value) issues.push("description:required");
  // 店铺没有授权品牌时平台不下发品牌字段，草稿就不需要品牌：
  // 只有平台字段方案里确实有品牌字段时，才要求草稿使用平台的无品牌值。
  if ((rules.fields ?? []).some((field) => field.id === "brand")
    && content.dynamicFields?.brand?.value !== "no-brand") {
    issues.push("field:brand:no-brand-required");
  }
  for (const field of rules.fields ?? []) {
    const conditionsMet = (field.conditions ?? []).every(({ fieldId, equals }) =>
      content.dynamicFields?.[fieldId]?.value === equals);
    if (field.required && conditionsMet && !hasFieldValue(content.dynamicFields?.[field.id]?.value)) {
      issues.push(`field:${field.id}:required`);
      continue;
    }
    const value = content.dynamicFields?.[field.id]?.value;
    const optionIds = fieldOptionIds(value);
    if (hasFieldValue(value) && field.options?.length &&
      (!optionIds.length || optionIds.some((optionId) => !field.options!.includes(optionId)))) {
      issues.push(`field:${field.id}:option`);
    }
    if (value !== undefined && value !== null && value !== "") {
      const text = String(value);
      const numeric = Number(value);
      const constraints = field.constraints ?? {};
      if (constraints.minLength !== undefined && text.length < constraints.minLength) issues.push(`field:${field.id}:min-length`);
      if (constraints.maxLength !== undefined && text.length > constraints.maxLength) issues.push(`field:${field.id}:max-length`);
      if (constraints.minimum !== undefined && (!Number.isFinite(numeric) || numeric < constraints.minimum)) issues.push(`field:${field.id}:minimum`);
      if (constraints.maximum !== undefined && (!Number.isFinite(numeric) || numeric > constraints.maximum)) issues.push(`field:${field.id}:maximum`);
      if (constraints.step !== undefined && Number.isFinite(numeric) && numeric % constraints.step !== 0) issues.push(`field:${field.id}:step`);
      if (constraints.pattern) {
        try { if (!new RegExp(constraints.pattern).test(text)) issues.push(`field:${field.id}:pattern`); }
        catch { issues.push(`field:${field.id}:pattern-invalid`); }
      }
      if (constraints.maximumSelections !== undefined && optionIds.length > constraints.maximumSelections) {
        issues.push(`field:${field.id}:maximum-selections`);
      }
      if (constraints.ratioTotal !== undefined && ratioTotal(value) !== constraints.ratioTotal) {
        issues.push(`field:${field.id}:ratio-total`);
      }
    }
  }
  const enabled = content.skus?.filter((sku) => sku.enabled) ?? [];
  if (!enabled.length || enabled.some((sku) =>
    !sku.storeSku || !Number.isInteger(sku.inventory) || Number(sku.inventory) < 0 ||
    !sku.price?.confirmed || !isPositiveMoney(sku.price.amount))) issues.push("skus:incomplete");
  const axes = content.variantAxes ?? [];
  if (axes.some((axis) => !axis.axisCode || !axis.platformAttributeId ||
    !axis.values?.length || axis.values.some((value) => !value.valueId || !variantValueIsResolved(value)))) {
    issues.push("variants:incomplete");
  }
  if (axes.length && !skuSelectionsAreComplete(enabled, axes)) issues.push("variants:sku-selections");
  issues.push(...evaluateComplianceIssues(content.dynamicFields, rules));
  const defaults = content.defaults ?? {};
  // SHEIN 半托管发布页把上架站点和币种固定为美国站/USD，只在供应表里按 SKU 选仓库；
  // 发货地、物流模板、服务模板在该页并不出现，所以只把店铺真正要选的仓库和币种当作必填。
  if (!defaults.currency || !defaults.warehouse) issues.push("defaults:incomplete");
  const media = content.media ?? [];
  if (!media.length || media.some((asset) =>
    (asset.width ?? 0) < (rules.media?.minimumWidth ?? 1) ||
    (asset.height ?? 0) < (rules.media?.minimumHeight ?? 1))) issues.push("media:dimensions");
  if (rules.media?.maximumCount !== undefined && media.length > rules.media.maximumCount) issues.push("media:maximum-count");
  if (!storeSkusAreUnique(database, draftId, content)) issues.push("skus:not-unique");
  return [...new Set(issues)];
}

/** 规格值要么映射到平台枚举 ID，要么是平台主规格允许的自定义值（带要填入页面的文本）。 */
function variantValueIsResolved(value: {
  platformValueId?: unknown; platformValueLabel?: unknown; platformValueSource?: unknown;
}): boolean {
  if (typeof value.platformValueId === "string" && value.platformValueId) return true;
  return value.platformValueSource === "custom"
    && typeof value.platformValueLabel === "string" && value.platformValueLabel.trim().length > 0;
}

function skuSelectionsAreComplete(
  skus: NonNullable<DraftContent["skus"]>,
  axes: NonNullable<DraftContent["variantAxes"]>,
): boolean {
  const requiredAxes = new Set(axes.map((axis) => String(axis.axisCode)));
  const combinations = new Set<string>();
  for (const sku of skus) {
    const selections = sku.selections ?? [];
    const selected = new Map(selections.map((selection) => [
      String(selection.axisCode ?? ""),
      String(selection.valueId ?? ""),
    ]));
    if (selected.size !== requiredAxes.size ||
      [...requiredAxes].some((axisCode) => !selected.get(axisCode))) return false;
    const combination = [...requiredAxes].sort().map((axisCode) => `${axisCode}:${selected.get(axisCode)}`).join("|");
    if (combinations.has(combination)) return false;
    combinations.add(combination);
  }
  return true;
}

export function enforceSubmittedSkuLock(
  database: DatabaseSync,
  draftId: string,
  previous: unknown,
  next: DraftContent,
): void {
  if (!database.prepare(`
    SELECT 1 FROM publication_attempts WHERE draft_id = ? AND submitted_at IS NOT NULL LIMIT 1
  `).get(draftId)) return;
  if (JSON.stringify(skuIdentity(previous)) !== JSON.stringify(skuIdentity(next))) {
    throw new PublishingRequestError(
      "submitted_sku_locked",
      "Store SKU identities are locked after the first submission.",
      409,
    );
  }
}

function isPositiveMoney(value: unknown): boolean {
  if (typeof value !== "string" && typeof value !== "number") return false;
  const normalized = String(value);
  return /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(normalized) && Number(normalized) > 0;
}

function hasFieldValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "" &&
    (!Array.isArray(value) || value.length > 0);
}

function fieldOptionIds(value: unknown): string[] {
  if (!Array.isArray(value)) return hasFieldValue(value) ? [String(value)] : [];
  return value.flatMap((item) => {
    if (typeof item === "string" || typeof item === "number") return [String(item)];
    if (item && typeof item === "object" && "optionId" in item) {
      const optionId = (item as { optionId?: unknown }).optionId;
      return typeof optionId === "string" || typeof optionId === "number" ? [String(optionId)] : [];
    }
    return [];
  });
}

function ratioTotal(value: unknown): number | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const ratios = value.map((item) => item && typeof item === "object" && "ratio" in item
    ? Number((item as { ratio?: unknown }).ratio)
    : NaN);
  return ratios.every(Number.isFinite) ? ratios.reduce((total, ratio) => total + ratio, 0) : undefined;
}

export function evaluateComplianceIssues(
  fields: DraftContent["dynamicFields"],
  rules: RuleContent,
): string[] {
  return Object.entries(fields ?? {}).flatMap(([fieldId, field]) => {
    const rule = (rules.fields ?? []).find((candidate) => candidate.id === fieldId);
    return isComplianceField(fieldId, rule?.label, rule?.labelEn) && hasFieldValue(field.value) &&
      field.source !== "manual" && field.source !== "platform_rule" &&
      !(field.source === "collected_product" && typeof field.evidenceRef === "string" && field.evidenceRef)
      ? [`field:${fieldId}:compliance-source`]
      : [];
  });
}

function isComplianceField(fieldId: string, label?: string, labelEn?: string): boolean {
  return /material|certif|brand|origin|responsible|ean|upc|barcode|材质|危险品|产地|认证|品牌/i
    .test(`${fieldId} ${label ?? ""} ${labelEn ?? ""}`);
}

function storeSkusAreUnique(
  database: DatabaseSync,
  draftId: string,
  content: DraftContent,
): boolean {
  const storeSkus = (content.skus ?? []).map(({ storeSku }) => String(storeSku ?? ""));
  if (storeSkus.some((storeSku) => !storeSku) || new Set(storeSkus).size !== storeSkus.length) {
    return false;
  }
  const store = database.prepare(`
    SELECT task.store_id AS storeId FROM publishing_drafts draft
    JOIN placement_tasks task ON task.task_id = draft.task_id
    WHERE draft.draft_id = ?
  `).get(draftId) as { storeId: string };
  const conflict = database.prepare(`
    SELECT 1 FROM publishing_drafts other_draft
    JOIN placement_tasks other_task ON other_task.task_id = other_draft.task_id
    JOIN draft_revisions revision ON revision.revision_id = other_draft.current_revision_id
    JOIN json_each(revision.content_json, '$.skus') sku
    WHERE other_task.store_id = ? AND other_draft.draft_id <> ?
      AND json_extract(sku.value, '$.storeSku') = ?
    LIMIT 1
  `);
  return storeSkus.every((storeSku) => !conflict.get(store.storeId, draftId, storeSku));
}

function skuIdentity(content: unknown): Array<{ sourceSkuId: string; storeSku: string }> {
  const skus = (content as { skus?: unknown })?.skus;
  if (!Array.isArray(skus)) return [];
  return skus.map((sku) => ({
    sourceSkuId: String((sku as { sourceSkuId?: unknown }).sourceSkuId ?? ""),
    storeSku: String((sku as { storeSku?: unknown }).storeSku ?? ""),
  }));
}
