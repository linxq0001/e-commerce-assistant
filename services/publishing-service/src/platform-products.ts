import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { hashJson } from "./json-hash.js";
import { readCollectedProduct, type CollectedProduct, type CollectionServiceConnection } from "./collection-service-import.js";
import { claimCollectedProducts } from "./publishing-claims.js";
import { getDraft, saveDraftRevision } from "./publishing-drafts.js";
import { PublishingRequestError } from "./target-store.js";

type PlatformProductContent = {
  title: { value: string; source: string };
  description: { value: string; source: string };
  sourceTitle: string;
  skus: Array<{ sourceSkuId: string; name: string; nameSource: string; enabled: boolean }>;
  media: Array<{
    assetRef: string;
    sourceAssetRef: string;
    width: number;
    height: number;
    role: string | null;
    skcId: string | null;
    mappingSource: "source" | "path" | "manual" | "unassigned";
  }>;
};

export async function claimPlatformProducts(
  database: DatabaseSync,
  body: unknown,
  idempotencyKey: string,
  now: Date,
  collectionService: CollectionServiceConnection | undefined,
) {
  const input = body as { sourceProductIds?: unknown; platform?: unknown };
  if (!Array.isArray(input.sourceProductIds) || !input.sourceProductIds.length || input.sourceProductIds.length > 1_000 ||
    typeof input.platform !== "string" || !input.platform || input.platform.includes("/")) {
    throw new PublishingRequestError("invalid_request", "Provide source product IDs and a target platform.", 400);
  }
  const sourceProductIds = [...new Set(input.sourceProductIds)];
  const platform = String(input.platform);
  if (sourceProductIds.some((id) => typeof id !== "string" || !id || id.includes("/"))) {
    throw new PublishingRequestError("invalid_request", "Every source product ID is required.", 400);
  }
  const requestHash = hashJson({ sourceProductIds, platform: input.platform });
  const replay = database.prepare(`SELECT request_hash AS requestHash, response_json AS responseJson
    FROM platform_product_idempotency WHERE idempotency_key = ?`).get(idempotencyKey) as
    | { requestHash: string; responseJson: string } | undefined;
  if (replay) {
    if (replay.requestHash !== requestHash) throw new PublishingRequestError("idempotency_key_reused", "The idempotency key was reused.", 409);
    return { ...JSON.parse(replay.responseJson), idempotent: true };
  }
  const products = await Promise.all(sourceProductIds.map(async (sourceProductId) => ({
    sourceProductId,
    product: await readCollectedProduct(collectionService, sourceProductId),
  })));
  database.exec("BEGIN IMMEDIATE;");
  try {
    const items = products.map(({ sourceProductId, product }) => claimOne(database, sourceProductId, platform, product, now));
    const response = { items };
    database.prepare(`INSERT INTO platform_product_idempotency (idempotency_key, request_hash, response_json)
      VALUES (?, ?, ?)`).run(idempotencyKey, requestHash, JSON.stringify(response));
    database.exec("COMMIT;");
    return { ...response, idempotent: false };
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
}

export function listPlatformProducts(database: DatabaseSync, platform?: string | null) {
  const rows = database.prepare(`
    SELECT p.platform_product_id AS platformProductId, p.source_product_id AS sourceProductId,
      p.platform, p.created_at AS createdAt, r.revision_id AS revisionId, r.version,
      r.content_hash AS contentHash, r.content_json AS contentJson, r.created_at AS revisionCreatedAt
    FROM platform_products p
    JOIN platform_product_revisions r ON r.revision_id = p.current_revision_id
    ${platform ? "WHERE p.platform = ?" : ""}
    ORDER BY p.created_at DESC, p.rowid DESC
  `).all(...(platform ? [platform] : [])) as Array<Record<string, unknown>>;
  return rows.map(({ contentJson, ...row }) => ({ ...row, content: JSON.parse(String(contentJson)) }));
}

export function getPlatformProduct(database: DatabaseSync, platformProductId: string) {
  const [product] = listPlatformProductsById(database, platformProductId);
  if (!product) throw new PublishingRequestError("not_found", "The platform product does not exist.", 404);
  return product;
}

export function savePlatformProductRevision(database: DatabaseSync, platformProductId: string, body: unknown, now: Date) {
  const current = getPlatformProduct(database, platformProductId) as { version: number; content: PlatformProductContent };
  const content = normalizeContent(body, current.content);
  const revisionId = randomUUID();
  database.exec("BEGIN IMMEDIATE;");
  try {
    database.prepare(`INSERT INTO platform_product_revisions (
      revision_id, platform_product_id, version, content_hash, content_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)`).run(
      revisionId, platformProductId, Number(current.version) + 1,
      hashJson(content), JSON.stringify(content), now.toISOString(),
    );
    database.prepare("UPDATE platform_products SET current_revision_id = ? WHERE platform_product_id = ?")
      .run(revisionId, platformProductId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  return getPlatformProduct(database, platformProductId);
}

export async function dispatchPlatformProduct(
  database: DatabaseSync,
  platformProductId: string,
  body: unknown,
  idempotencyKey: string,
  now: Date,
  randomInventory: () => number,
  dataDir: string,
  collectionService: CollectionServiceConnection | undefined,
) {
  const input = body as { storeId?: unknown; categoryId?: unknown };
  if (typeof input.storeId !== "string" || !input.storeId) {
    throw new PublishingRequestError("invalid_request", "Target store ID is required.", 400);
  }
  const platformProduct = getPlatformProduct(database, platformProductId) as {
    sourceProductId: string; platform: string; revisionId: string; content: PlatformProductContent;
  };
  const store = database.prepare("SELECT platform FROM target_stores WHERE store_id = ?").get(input.storeId) as { platform: string } | undefined;
  if (!store) throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
  if (store.platform !== platformProduct.platform) {
    throw new PublishingRequestError("platform_mismatch", "A platform product can only be dispatched to a store on the same platform.", 409);
  }
  const result = await claimCollectedProducts(database, {
    targets: [{ sourceProductId: platformProduct.sourceProductId, storeId: input.storeId,
      ...(typeof input.categoryId === "string" && input.categoryId ? { categoryId: input.categoryId } : {}) }],
  }, idempotencyKey, now, randomInventory, dataDir, collectionService);
  const item = result.items[0] as { ok: boolean; taskId?: string; draftId?: string; code?: string; detail?: string };
  if (!item.ok || !item.taskId) return result;
  database.prepare(`UPDATE placement_tasks SET platform_product_id = ?, platform_product_revision_id = ? WHERE task_id = ?`)
    .run(platformProductId, platformProduct.revisionId, item.taskId);
  if (item.draftId) applyPlatformContentToDraft(database, item.draftId, platformProduct.content, now);
  return { ...result, platformProductId };
}

function claimOne(database: DatabaseSync, sourceProductId: string, platform: string, product: CollectedProduct, now: Date) {
  const existing = database.prepare(`SELECT platform_product_id AS platformProductId FROM platform_products
    WHERE source_product_id = ? AND platform = ?`).get(sourceProductId, platform) as { platformProductId: string } | undefined;
  if (existing) return { ...getPlatformProduct(database, existing.platformProductId), existing: true };
  const platformProductId = randomUUID();
  const revisionId = randomUUID();
  const content = initialContent(product);
  database.prepare(`INSERT INTO platform_products (
    platform_product_id, source_product_id, platform, current_revision_id, created_at
  ) VALUES (?, ?, ?, ?, ?)`).run(platformProductId, sourceProductId, platform, revisionId, now.toISOString());
  database.prepare(`INSERT INTO platform_product_revisions (
    revision_id, platform_product_id, version, content_hash, content_json, created_at
  ) VALUES (?, ?, 1, ?, ?, ?)`).run(revisionId, platformProductId, hashJson(content), JSON.stringify(content), now.toISOString());
  return { ...getPlatformProduct(database, platformProductId), existing: false };
}

function listPlatformProductsById(database: DatabaseSync, platformProductId: string) {
  return database.prepare(`
    SELECT p.platform_product_id AS platformProductId, p.source_product_id AS sourceProductId,
      p.platform, p.created_at AS createdAt, r.revision_id AS revisionId, r.version,
      r.content_hash AS contentHash, r.content_json AS contentJson, r.created_at AS revisionCreatedAt
    FROM platform_products p JOIN platform_product_revisions r ON r.revision_id = p.current_revision_id
    WHERE p.platform_product_id = ?
  `).all(platformProductId).map((row: Record<string, unknown>) => {
    const { contentJson, ...rest } = row;
    return { ...rest, content: JSON.parse(String(contentJson)) };
  });
}

function initialContent(product: CollectedProduct): PlatformProductContent {
  return {
    title: { value: product.title.text, source: "collected_product" },
    description: { value: "", source: "collected_product" },
    sourceTitle: product.title.text,
    skus: product.variants.skus.map((sku) => ({ sourceSkuId: sku.sourceSkuId, name: "", nameSource: "collected_product", enabled: sku.enabled })),
    media: product.resources.filter((resource) => resource.kind === "image").map((resource) => {
      const mapping = sourceMediaMapping(resource.skcId, resource.resourceRef);
      return {
        assetRef: resource.localPath,
        sourceAssetRef: resource.resourceRef,
        width: resource.width ?? 0,
        height: resource.height ?? 0,
        role: resource.role,
        ...mapping,
      };
    }),
  };
}

function normalizeContent(value: unknown, current: PlatformProductContent): PlatformProductContent {
  const candidate = value as Partial<PlatformProductContent> & {
    mediaAssignments?: Array<{ sourceAssetRef?: unknown; skcId?: unknown }>;
  };
  const field = (name: "title" | "description") => {
    const next = candidate[name];
    if (!next || typeof next.value !== "string") return current[name];
    return { value: next.value.trim(), source: "manual" };
  };
  const skuChanges = new Map((Array.isArray(candidate.skus) ? candidate.skus : []).flatMap((sku) => {
    if (!sku || typeof sku.sourceSkuId !== "string") return [];
    return [[sku.sourceSkuId, sku]] as const;
  }));
  const mediaAssignments = new Map((Array.isArray(candidate.mediaAssignments) ? candidate.mediaAssignments : []).flatMap((assignment) => {
    if (!assignment || typeof assignment.sourceAssetRef !== "string") return [];
    const skcId = typeof assignment.skcId === "string" && assignment.skcId.trim() && assignment.skcId !== "unassigned"
      ? assignment.skcId.trim()
      : null;
    return [[assignment.sourceAssetRef, skcId]] as const;
  }));
  return {
    ...current,
    title: field("title"), description: field("description"),
    skus: current.skus.map((sku) => {
      const next = skuChanges.get(sku.sourceSkuId) as Partial<PlatformProductContent["skus"][number]> | undefined;
      return next ? { ...sku, ...(typeof next.name === "string" ? { name: next.name } : {}), ...(typeof next.enabled === "boolean" ? { enabled: next.enabled } : {}), nameSource: "manual" } : sku;
    }),
    media: current.media.map((media) => {
      const mapped = media.mappingSource ? media : { ...media, ...sourceMediaMapping(null, media.sourceAssetRef) };
      if (!mediaAssignments.has(media.sourceAssetRef)) return mapped;
      return { ...mapped, skcId: mediaAssignments.get(media.sourceAssetRef)!, mappingSource: "manual" };
    }),
  };
}

function sourceMediaMapping(skcId: string | null, resourceRef: string) {
  if (skcId?.trim() && skcId !== "unassigned") return { skcId, mappingSource: "source" as const };
  const pathSkcId = /^skc\/([^/]+)\/(?:images|videos)\//.exec(resourceRef)?.[1];
  if (pathSkcId && pathSkcId !== "unassigned") return { skcId: pathSkcId, mappingSource: "path" as const };
  return { skcId: null, mappingSource: "unassigned" as const };
}

function applyPlatformContentToDraft(database: DatabaseSync, draftId: string, content: PlatformProductContent, now: Date) {
  const draft = getDraft(database, draftId);
  const current = draft.revision.content as Record<string, unknown>;
  const skuBySourceId = new Map(content.skus.map((sku) => [sku.sourceSkuId, sku]));
  saveDraftRevision(database, draftId, {
    ...current,
    title: content.title,
    description: content.description,
    sourceTitle: content.sourceTitle,
    media: content.media,
    skus: Array.isArray(current.skus) ? current.skus.map((sku) => {
      const poolSku = sku && typeof sku === "object" ? skuBySourceId.get((sku as { sourceSkuId?: string }).sourceSkuId ?? "") : undefined;
      return poolSku ? { ...(sku as Record<string, unknown>), name: poolSku.name, nameSource: poolSku.nameSource, enabled: poolSku.enabled } : sku;
    }) : current.skus,
  }, now);
}
