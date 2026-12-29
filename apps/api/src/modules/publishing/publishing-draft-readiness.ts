import { type SchemaDatabase } from "../../db/schema-db.js";
import { PublishingRequestError } from "./target-store.js";

export interface DraftContent {
  title?: { value?: unknown; source?: unknown };
  description?: { value?: unknown; source?: unknown };
  dynamicFields?: Record<string, { value?: unknown; source?: unknown; evidenceRef?: unknown; confidence?: unknown }>;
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
    restoreAfterPads?: boolean;
    assetRef?: unknown;
    sourceAssetRef?: unknown;
    sourceResourceId?: unknown;
    sourceRole?: unknown;
    colorValueId?: unknown;
    width?: number;
    height?: number;
  }>;
  mediaClassification?: { colorAxisCode?: unknown };
  variantAxes?: Array<{
    axisCode?: unknown;
    sourceName?: unknown;
    platformAttributeId?: unknown;
    platformAttributeLabel?: unknown;
    values?: Array<{
      valueId?: unknown;
      platformValueId?: unknown;
      platformValueLabel?: unknown;
      platformValueSource?: unknown;
      sourceLabel?: unknown;
    }>;
  }>;
  [key: string]: unknown;
}

export interface RuleContent {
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

export function sheinAiReviewMode(storeId?: string): "auto" | "manual" {
  const configuredStores = (value: string | undefined) => value?.split(",").map((id) => id.trim());
  if (storeId && configuredStores(process.env.SHEIN_MANUAL_REVIEW_STORE_IDS)?.includes(storeId)) return "manual";
  if (storeId && configuredStores(process.env.SHEIN_AUTO_REVIEW_STORE_IDS)?.includes(storeId)) return "auto";
  return process.env.SHEIN_AI_REVIEW_MODE === "manual" ? "manual" : "auto";
}

export function evaluateSheinAiReviewIssues(
  content: Pick<import("./platform-products.js").PlatformProductContent,
    "categoryResolution" | "categoryId" | "title" | "description">,
  generation: import("./platform-products.js").PlatformCopyGeneration | undefined,
  mode: "auto" | "manual",
): string[] {
  const issues: string[] = [];
  const category = content.categoryResolution;
  if (category && (category.confidence === "low" || category.confidence === "none")) {
    issues.push("category:ai-review");
  }
  const status = generation?.status;
  const hasAiCopy = content.title.source === "ai_suggestion" || content.description.source === "ai_suggestion";
  const systemAccepted = mode === "auto" && (status === "auto_confirmed" || generation?.qualityPassed === true);
  if ((hasAiCopy || (status === "pending_confirmation" && generation?.reason))
    && status !== "confirmed" && status !== "manual_confirmed" && !systemAccepted) {
    issues.push("copy:ai-pending");
  }
  return issues;
}

type DynamicFieldRecord = NonNullable<DraftContent["dynamicFields"]>;

export function isEligibleAutoConfirmAiAttribute(
  field: { value?: unknown; confidence?: unknown },
  rule: NonNullable<RuleContent["fields"]>[number],
): boolean {
  const optionIds = fieldOptionIds(field.value);
  return (field.confidence === "high" || field.confidence === "medium")
    && optionIds.length > 0 && optionIds.every((id) => rule.options?.includes(id))
    && !isComplianceField(rule.id, rule.label, rule.labelEn);
}

/** 在 auto 模式下把存量草稿中符合条件的高/中置信度 AI 候选属性投影为系统已自动确认，保留未通过项供前端展示。 */
export function applyAutoConfirmedAiAttributes<T extends DynamicFieldRecord>(
  fields: T | undefined,
  rules: RuleContent,
  mode: "auto" | "manual",
): T {
  const resolved = { ...fields } as T;
  if (mode !== "auto") return resolved;
  for (const rule of rules.fields ?? []) {
    const field = resolved[rule.id];
    if (!field || field.source !== "ai_suggestion") continue;
    if (isEligibleAutoConfirmAiAttribute(field, rule)) {
      (resolved as DynamicFieldRecord)[rule.id] = { ...field, source: "auto_confirmed" };
    }
  }
  return resolved;
}

export function evaluateSheinAiAttributes(
  fields: DraftContent["dynamicFields"],
  rules: RuleContent,
  mode: "auto" | "manual",
): { fields: NonNullable<DraftContent["dynamicFields"]>; issues: string[] } {
  const resolved = { ...fields };
  const issues: string[] = [];
  for (const rule of rules.fields ?? []) {
    const field = resolved[rule.id];
    if (!field || (field.source !== "ai_suggestion" && field.source !== "auto_confirmed")) continue;
    const required = rule.required && (rule.conditions ?? []).every(({ fieldId, equals }) =>
      resolved[fieldId]?.value === equals);
    if (mode === "manual") {
      issues.push(`field:${rule.id}:ai-review`);
      continue;
    }
    if (isEligibleAutoConfirmAiAttribute(field, rule)) {
      resolved[rule.id] = { ...field, source: "auto_confirmed" };
    } else {
      delete resolved[rule.id];
      if (required) issues.push(`field:${rule.id}:ai-review`);
    }
  }
  return { fields: resolved, issues };
}

export function evaluateRequiredAiDraftFields(
  fields: DraftContent["dynamicFields"],
  rules: RuleContent,
): string[] {
  return (rules.fields ?? []).flatMap((field) => {
    if (!field.required || !(field.conditions ?? []).every(({ fieldId, equals }) =>
      fields?.[fieldId]?.value === equals)) return [];
    const value = fields?.[field.id]?.value;
    if (!hasFieldValue(value)) return [`field:${field.id}:required`];
    const ids = fieldOptionIds(value);
    return field.options?.length && (!ids.length || ids.some((id) => !field.options!.includes(id)))
      ? [`field:${field.id}:option`] : [];
  });
}

export async function prepareDraftContent(
  database: SchemaDatabase,
  draftId: string,
  value: unknown,
): Promise<DraftContent> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PublishingRequestError("invalid_request", "Draft content is required.", 400);
  }
  const content = structuredClone(value as DraftContent);
  const store = await database.queryOne<{ defaultsJson: string }>(`
    SELECT store.defaults_json AS "defaultsJson"
    FROM publishing_drafts draft
    JOIN placement_tasks task ON task.task_id = draft.task_id
    JOIN target_stores store ON store.store_id = task.store_id
    WHERE draft.draft_id = $1
  `, [draftId]);
  if (!store) {
    throw new PublishingRequestError("not_found", "The publishing draft does not exist.", 404);
  }
  content.defaults = JSON.parse(store.defaultsJson) as Record<string, unknown>;
  const storedMedia = await database.query<{
    sourceAssetRef: string;
    assetRef: string;
    width: number;
    height: number;
  }>(`
    SELECT source_asset_ref AS "sourceAssetRef", storage_path AS "assetRef", width, height
    FROM store_media WHERE draft_id = $1
  `, [draftId]);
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

export async function evaluateDraftStatus(
  database: SchemaDatabase,
  draftId: string,
  content: DraftContent,
  rules: RuleContent,
): Promise<"ready" | "needs_input"> {
  return (await evaluateDraftIssues(database, draftId, content, rules)).length ? "needs_input" : "ready";
}

export type StoreSkuOwnersByStore = Map<string, Map<string, Set<string>>>;

export async function loadStoreSkuOwners(
  database: SchemaDatabase,
  storeIds: readonly string[],
): Promise<StoreSkuOwnersByStore> {
  const ownersByStore: StoreSkuOwnersByStore = new Map();
  if (!storeIds.length) return ownersByStore;
  const rows = await database.query<{ storeId: string; draftId: string; storeSku: string }>(`
    SELECT other_task.store_id AS "storeId", other_draft.draft_id AS "draftId", (sku ->> 'storeSku') AS "storeSku"
    FROM publishing_drafts other_draft
    JOIN placement_tasks other_task ON other_task.task_id = other_draft.task_id
    JOIN draft_revisions revision ON revision.revision_id = other_draft.current_revision_id
    JOIN jsonb_array_elements(revision.content_json::jsonb -> 'skus') AS sku ON true
    WHERE other_task.store_id = ANY($1::text[])
      AND COALESCE(sku ->> 'storeSku', '') <> ''
  `, [[...new Set(storeIds)]]);
  for (const row of rows) {
    let skuMap = ownersByStore.get(row.storeId);
    if (!skuMap) {
      skuMap = new Map();
      ownersByStore.set(row.storeId, skuMap);
    }
    let drafts = skuMap.get(row.storeSku);
    if (!drafts) {
      drafts = new Set();
      skuMap.set(row.storeSku, drafts);
    }
    drafts.add(row.draftId);
  }
  return ownersByStore;
}

export async function evaluateDraftIssues(
  database: SchemaDatabase,
  draftId: string,
  content: DraftContent,
  rules: RuleContent,
  prefetched?: { storeId: string; ownersByStore: StoreSkuOwnersByStore },
): Promise<string[]> {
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
  if (rules.media?.maximumCount !== undefined && exceedsColorLimit(media, rules.media.maximumCount)) {
    issues.push("media:maximum-count");
  }
  if (!await storeSkusAreUnique(database, draftId, content, prefetched)) issues.push("skus:not-unique");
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

export async function enforceSubmittedSkuLock(
  database: SchemaDatabase,
  draftId: string,
  previous: unknown,
  next: DraftContent,
): Promise<void> {
  if (!await database.queryOne(`
    SELECT 1 FROM publication_attempts WHERE draft_id = $1 AND submitted_at IS NOT NULL LIMIT 1
  `, [draftId])) return;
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
      field.source !== "manual" && field.source !== "manual_confirmed" && field.source !== "platform_rule" &&
      !(field.source === "collected_product" && typeof field.evidenceRef === "string" && field.evidenceRef)
      ? [`field:${fieldId}:compliance-source`]
      : [];
  });
}

export function isComplianceField(fieldId: string, label?: string, labelEn?: string): boolean {
  return /certif|brand|origin|responsible|ean|upc|barcode|危险品|产地|认证|品牌/i
    .test(`${fieldId} ${label ?? ""} ${labelEn ?? ""}`);
}

async function storeSkusAreUnique(
  database: SchemaDatabase,
  draftId: string,
  content: DraftContent,
  prefetched?: { storeId: string; ownersByStore: StoreSkuOwnersByStore },
): Promise<boolean> {
  const storeSkus = (content.skus ?? []).map(({ storeSku }) => String(storeSku ?? ""));
  if (storeSkus.some((storeSku) => !storeSku) || new Set(storeSkus).size !== storeSkus.length) {
    return false;
  }
  if (!storeSkus.length) return true;
  if (prefetched) {
    const skuMap = prefetched.ownersByStore.get(prefetched.storeId);
    if (!skuMap) return true;
    for (const storeSku of storeSkus) {
      const owners = skuMap.get(storeSku);
      if (owners && (owners.size > 1 || (owners.size === 1 && !owners.has(draftId)))) {
        return false;
      }
    }
    return true;
  }
  const store = await database.queryOne<{ storeId: string }>(`
    SELECT task.store_id AS "storeId" FROM publishing_drafts draft
    JOIN placement_tasks task ON task.task_id = draft.task_id
    WHERE draft.draft_id = $1
  `, [draftId]);
  if (!store) return false;
  const conflict = await database.queryOne(`
    SELECT 1 FROM publishing_drafts other_draft
    JOIN placement_tasks other_task ON other_task.task_id = other_draft.task_id
    JOIN draft_revisions revision ON revision.revision_id = other_draft.current_revision_id
    JOIN jsonb_array_elements(revision.content_json::jsonb -> 'skus') AS sku ON true
    WHERE other_task.store_id = $1 AND other_draft.draft_id <> $2
      AND (sku ->> 'storeSku') = ANY($3::text[])
    LIMIT 1
  `, [store.storeId, draftId, storeSkus]);
  return !conflict;
}

function skuIdentity(content: unknown): Array<{ sourceSkuId: string; storeSku: string }> {
  const skus = (content as { skus?: unknown })?.skus;
  if (!Array.isArray(skus)) return [];
  return skus.map((sku) => ({
    sourceSkuId: String((sku as { sourceSkuId?: unknown }).sourceSkuId ?? ""),
    storeSku: String((sku as { storeSku?: unknown }).storeSku ?? ""),
  }));
}

export function isGalleryMediaRole(role: unknown): boolean {
  const normalized = String(role ?? "").trim().toLowerCase();
  return normalized !== "swatch" && normalized !== "square";
}

/** 计算发布草稿当前启用的 SKC（颜色分组）数量，用于校验店铺可发布 SKC 额度。 */
export function countDraftSkcs(
  content: DraftContent,
  fallbackAxes?: Array<{ code?: string; name?: string }>,
): number {
  const activeSkus = (content.skus ?? []).filter((sku) => sku.enabled !== false);
  if (!activeSkus.length) return 1;

  const isColorName = (text: string) => /颜色|color|colour/i.test(text);
  const classifiedColorAxis = typeof content.mediaClassification?.colorAxisCode === "string"
    ? content.mediaClassification.colorAxisCode
    : "";
  const colorAxis = classifiedColorAxis
    || String(
      content.variantAxes?.find((axis) =>
        String(axis.platformAttributeId ?? "") === "27"
        || axis.axisCode === "color"
        || isColorName(String(axis.platformAttributeLabel ?? axis.sourceName ?? axis.axisCode ?? "")))?.axisCode
      ?? fallbackAxes?.find((axis) => axis.code === "color" || isColorName(axis.name ?? axis.code ?? ""))?.code
      ?? content.variantAxes?.[0]?.axisCode
      ?? fallbackAxes?.[0]?.code
      ?? "",
    );

  const colors = new Set<string>();
  for (const sku of activeSkus) {
    const selections = sku.selections ?? [];
    const match = colorAxis
      ? selections.find((sel) => String(sel.axisCode ?? "") === colorAxis)?.valueId
      : selections[0]?.valueId;
    if (typeof match === "string" && match) colors.add(match);
  }
  return Math.max(1, colors.size);
}

export function exceedsColorLimit(media: NonNullable<DraftContent["media"]>, limit: number) {
  const counts = new Map<unknown, number>();
  for (const m of media) {
    if (m.restoreAfterPads || !isGalleryMediaRole(m.sourceRole)) continue;
    const n = (counts.get(m.colorValueId) ?? 0) + 1;
    if (n > limit) return true;
    counts.set(m.colorValueId, n);
  }
  return false;
}

/** 预检问题里的动态字段中文名来自店铺规则，回传界面后不必再显示原始字段 ID。 */
export function issueFieldLabels(rules: RuleContent, issues: string[]) {
  return Object.fromEntries((rules.fields ?? []).flatMap((field) =>
    field.label && issues.some((issue) => issue.startsWith(`field:${field.id}:`))
      ? [[field.id, field.label] as const]
      : []));
}
