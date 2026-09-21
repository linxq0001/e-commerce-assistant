import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { productMediaDir } from "@commerce/service-runtime";
import { CollectionRequestError } from "./collection-store.js";
import { recordCollectionOperation } from "./operation-log.js";

export function listDuplicateHints(
  database: DatabaseSync,
  options: { limit?: number; offset?: number; targetHintId?: string } = {},
) {
  const rows = database
    .prepare(`
      SELECT sp.source_product_id AS sourceProductId, sp.platform,
        sp.standard_category_id AS standardCategoryId,
        sp.title_text AS title,
        (SELECT sha256 FROM collected_resources resource
         WHERE resource.source_product_id = sp.source_product_id
           AND resource.kind = 'image' AND resource.role = 'main'
         ORDER BY resource.resource_id LIMIT 1) AS mainMediaSha256,
        (SELECT resource_ref FROM collected_resources resource
         WHERE resource.source_product_id = sp.source_product_id
           AND resource.kind = 'image' AND resource.role = 'main'
         ORDER BY resource.resource_id LIMIT 1) AS mainMediaResourceRef
      FROM source_products sp
      WHERE sp.archived = 0
      ORDER BY sp.source_product_id
    `)
    .all() as Array<{
    sourceProductId: string;
    platform: string;
    standardCategoryId: string | null;
    title: string;
    mainMediaSha256: string | null;
    mainMediaResourceRef: string | null;
  }>;
  const products = rows.map((row) => ({
    ...row,
    category: row.standardCategoryId ?? "uncategorized",
    tokens: titleTokens(row.title),
  }));
  const decisions = new Map(
    (database
      .prepare("SELECT hint_id AS hintId, decision FROM duplicate_hint_decisions")
      .all() as Array<{ hintId: string; decision: string }>).map((row) => [
      row.hintId,
      row.decision,
    ]),
  );
  const candidatePairs = new Set<string>();
  const limit = Math.max(1, Math.min(options.limit ?? 100, 100));
  const offset = Math.max(0, Math.min(options.offset ?? 0, 10_000));
  const maximumPairs = options.targetHintId
    ? 50_000
    : Math.min(50_000, Math.max(100, (offset + limit + 1) * 10));
  const mediaIndex = groupProductIndexes(products, (product) =>
    product.mainMediaSha256
      ? `${product.category}:media:${product.mainMediaSha256}`
      : [],
  );
  const titleIndex = groupProductIndexes(products, (product) =>
    [...product.tokens].map((token) => `${product.category}:token:${token}`),
  );
  addCrossPlatformPairs(candidatePairs, mediaIndex, products, maximumPairs);
  addCrossPlatformPairs(candidatePairs, titleIndex, products, maximumPairs, 200);
  const hints = [];
  for (const pair of candidatePairs) {
      const [leftIndex, rightIndex] = pair.split(":").map(Number) as [number, number];
      const left = products[leftIndex]!;
      const right = products[rightIndex]!;
      const evidence: Array<Record<string, unknown>> = [];
      if (left.mainMediaSha256 === right.mainMediaSha256) {
        evidence.push({ signal: "identical_original_media", sha256: left.mainMediaSha256 });
      }
      const similarity = titleSimilarity(
        left.title,
        right.title,
      );
      if (similarity >= 0.6) {
        evidence.push({ signal: "similar_source_title", score: similarity });
      }
      if (!evidence.length) continue;
      const hintId = stableHintId(left.sourceProductId, right.sourceProductId);
      if (options.targetHintId && hintId !== options.targetHintId) continue;
      hints.push({
        hintId,
        sourceProductIds: [left.sourceProductId, right.sourceProductId],
        products: [left, right].map((product) => ({
          sourceProductId: product.sourceProductId,
          platform: product.platform,
          title: product.title,
          mediaResourceRef: product.mainMediaResourceRef ?? undefined,
        })),
        evidence,
        decision: decisions.get(hintId) ?? "pending",
      });
      if (options.targetHintId || hints.length >= offset + limit) break;
  }
  return options.targetHintId ? hints : hints.slice(offset, offset + limit);
}

export function decideDuplicateHint(
  database: DatabaseSync,
  hintId: string,
  decision: unknown,
  now: Date,
) {
  if (decision !== "ignored" && decision !== "reviewed") {
    throw new CollectionRequestError(
      "invalid_request",
      "Duplicate hint decision must be ignored or reviewed.",
      400,
    );
  }
  if (!listDuplicateHints(database, { targetHintId: hintId }).length) {
    throw new CollectionRequestError("not_found", "The duplicate hint does not exist.", 404);
  }
  database
    .prepare(`
      INSERT INTO duplicate_hint_decisions (hint_id, decision, decided_at)
      VALUES (?, ?, ?)
      ON CONFLICT(hint_id) DO UPDATE
      SET decision = excluded.decision, decided_at = excluded.decided_at
    `)
    .run(hintId, decision, now.toISOString());
  recordCollectionOperation(
    database,
    "duplicate_hint_decided",
    "duplicate_hint",
    hintId,
    { decision },
    now,
  );
}

function addCrossPlatformPairs<T extends { platform: string }>(
  pairs: Set<string>,
  index: Map<string, number[]>,
  products: T[],
  maximumPairs: number,
  maximumGroupSize = Number.POSITIVE_INFINITY,
): void {
  for (const group of index.values()) {
    if (group.length > maximumGroupSize) continue;
    const byPlatform = new Map<string, number[]>();
    for (const productIndex of group) {
      const platform = products[productIndex]!.platform;
      const platformIndexes = byPlatform.get(platform) ?? [];
      platformIndexes.push(productIndex);
      byPlatform.set(platform, platformIndexes);
    }
    const platformGroups = [...byPlatform.values()];
    for (let leftPlatform = 0; leftPlatform < platformGroups.length; leftPlatform += 1) {
      for (let rightPlatform = leftPlatform + 1; rightPlatform < platformGroups.length; rightPlatform += 1) {
        for (const leftIndex of platformGroups[leftPlatform]!) {
          for (const rightIndex of platformGroups[rightPlatform]!) {
            const [first, second] = leftIndex < rightIndex
              ? [leftIndex, rightIndex]
              : [rightIndex, leftIndex];
            pairs.add(`${first}:${second}`);
            if (pairs.size >= maximumPairs) return;
          }
        }
      }
    }
  }
}

export function archiveSharedProduct(database: DatabaseSync, sourceProductId: string) {
  const archived = (
    database
      .prepare("UPDATE source_products SET archived = 1 WHERE source_product_id = ?")
      .run(sourceProductId).changes === 1
  );
  if (archived) {
    recordCollectionOperation(
      database,
      "shared_product_archived",
      "source_product",
      sourceProductId,
      {},
    );
  }
  return archived;
}

// 物理删除共享商品：连同资源、证据和磁盘文件一起移除，并保留删除操作记录。
export function deleteSharedProducts(
  database: DatabaseSync,
  dataDir: string,
  sourceProductIds: string[],
  now: Date = new Date(),
): { deleted: string[]; missing: string[] } {
  const deleted: string[] = [];
  const missing: string[] = [];
  const findProduct = database.prepare(
    "SELECT 1 FROM source_products WHERE source_product_id = ?",
  );
  const deleteResources = database.prepare(
    "DELETE FROM collected_resources WHERE source_product_id = ?",
  );
  const deleteEvidence = database.prepare(
    "DELETE FROM collected_evidence WHERE source_product_id = ?",
  );
  const deleteProduct = database.prepare(
    "DELETE FROM source_products WHERE source_product_id = ?",
  );
  database.exec("BEGIN IMMEDIATE;");
  try {
    for (const sourceProductId of [...new Set(sourceProductIds)]) {
      if (!findProduct.get(sourceProductId)) {
        missing.push(sourceProductId);
        continue;
      }
      deleteResources.run(sourceProductId);
      deleteEvidence.run(sourceProductId);
      deleteProduct.run(sourceProductId);
      deleted.push(sourceProductId);
    }
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  for (const sourceProductId of deleted) {
    rmSync(join(productMediaDir(dataDir), "resources", sourceProductId), {
      recursive: true,
      force: true,
    });
    recordCollectionOperation(
      database,
      "shared_product_deleted",
      "source_product",
      sourceProductId,
      {},
      now,
    );
  }
  return { deleted, missing };
}

function titleSimilarity(left: string, right: string): number {
  const leftTokens = titleTokens(left);
  const rightTokens = titleTokens(right);
  const intersection = [...leftTokens].filter((token) => rightTokens.has(token)).length;
  const union = new Set([...leftTokens, ...rightTokens]).size;
  return union ? Number((intersection / union).toFixed(3)) : 0;
}

function titleTokens(value: string): Set<string> {
  return new Set(value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

function groupProductIndexes<T>(
  products: T[],
  keysFor: (product: T) => string | string[],
): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  products.forEach((product, index) => {
    const keys = keysFor(product);
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      const group = groups.get(key) ?? [];
      group.push(index);
      groups.set(key, group);
    }
  });
  return groups;
}

function stableHintId(left: string, right: string): string {
  return createHash("sha256").update([left, right].sort().join(":"))
    .digest("hex").slice(0, 24);
}
