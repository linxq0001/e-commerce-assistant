import type { DatabaseSync } from "node:sqlite";
import { PublishingRequestError } from "./target-store.js";

export interface DraftContent {
  title?: { value?: unknown; source?: unknown };
  description?: { value?: unknown; source?: unknown };
  dynamicFields?: Record<string, { value?: unknown; source?: unknown }>;
  skus?: Array<{
    sourceSkuId?: unknown;
    storeSku?: unknown;
    enabled?: unknown;
    inventory?: unknown;
    price?: { confirmed?: unknown; amount?: unknown } | null;
  }>;
  defaults?: Record<string, unknown>;
  media?: Array<{
    assetRef?: unknown;
    sourceAssetRef?: unknown;
    width?: number;
    height?: number;
    role?: unknown;
    skcId?: unknown;
    mappingSource?: unknown;
  }>;
  [key: string]: unknown;
}

interface RuleContent {
  fields?: Array<{
    id: string;
    required: boolean;
    options?: string[];
    conditions?: Array<{ fieldId: string; equals: string }>;
  }>;
  media?: { minimumWidth?: number; minimumHeight?: number };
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
  const mediaByPath = new Map((database.prepare(`
    SELECT storage_path AS assetRef, source_asset_ref AS sourceAssetRef, width, height
    FROM store_media WHERE draft_id = ?
  `).all(draftId) as Array<{ assetRef: string; sourceAssetRef: string; width: number; height: number }>)
    .map((media) => [media.assetRef, media]));
  content.media = (content.media ?? []).map((media) => {
    const stored = mediaByPath.get(String(media.assetRef ?? ""));
    if (!stored) return { assetRef: "invalid", width: 0, height: 0 };
    return {
      ...stored,
      ...(typeof media.role === "string" || media.role === null ? { role: media.role } : {}),
      ...(typeof media.skcId === "string" || media.skcId === null ? { skcId: media.skcId } : {}),
      ...(media.mappingSource === "source" || media.mappingSource === "path" || media.mappingSource === "manual" || media.mappingSource === "unassigned"
        ? { mappingSource: media.mappingSource }
        : {}),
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
  if (!content.title?.value || !content.description?.value) return "needs_input";
  if (content.dynamicFields?.brand?.value !== "no-brand") return "needs_input";
  for (const field of rules.fields ?? []) {
    const conditionsMet = (field.conditions ?? []).every(({ fieldId, equals }) =>
      content.dynamicFields?.[fieldId]?.value === equals);
    if (field.required && conditionsMet && !content.dynamicFields?.[field.id]?.value) {
      return "needs_input";
    }
    const value = content.dynamicFields?.[field.id]?.value;
    if (value && field.options?.length && !field.options.includes(String(value))) {
      return "needs_input";
    }
  }
  const enabled = content.skus?.filter((sku) => sku.enabled) ?? [];
  if (!enabled.length || enabled.some((sku) =>
    !sku.storeSku || !Number.isInteger(sku.inventory) || Number(sku.inventory) < 0 ||
    !sku.price?.confirmed || !isPositiveMoney(sku.price.amount))) return "needs_input";
  for (const [fieldId, field] of Object.entries(content.dynamicFields ?? {})) {
    if (isComplianceField(fieldId) && field.value &&
      field.source !== "manual" && field.source !== "snapshot_evidence" &&
      field.source !== "platform_rule") return "needs_input";
  }
  const defaults = content.defaults ?? {};
  if (["shipFrom", "warehouse", "currency", "logisticsTemplate", "serviceTemplate"]
    .some((key) => !defaults[key])) return "needs_input";
  const media = content.media ?? [];
  if (!media.length || media.some((asset) =>
    (asset.width ?? 0) < (rules.media?.minimumWidth ?? 1) ||
    (asset.height ?? 0) < (rules.media?.minimumHeight ?? 1))) return "needs_input";
  return storeSkusAreUnique(database, draftId, content) ? "ready" : "needs_input";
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

function isComplianceField(fieldId: string): boolean {
  return /material|certif|brand|origin|responsible|ean|upc|barcode/i.test(fieldId);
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
