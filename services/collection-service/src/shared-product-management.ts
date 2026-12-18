import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { productMediaDir, type AsyncServiceDatabase } from "@commerce/service-runtime";
import { CollectionRequestError } from "./collection-store.js";
import { recordCollectionOperation } from "./operation-log.js";

export async function listDuplicateHints(
  database: AsyncServiceDatabase,
  options: { limit?: number; offset?: number; targetHintId?: string } = {},
) {
  const rows = await database.query<{
    sourceProductId: string;
    platform: string;
    standardCategoryId: string | null;
    title: string;
    mainMediaSha256: string | null;
    mainMediaResourceRef: string | null;
  }>(`
    SELECT sp.source_product_id AS "sourceProductId", sp.platform,
      sp.standard_category_id AS "standardCategoryId",
      sp.title_text AS title,
      (SELECT sha256 FROM collected_resources resource
       WHERE resource.source_product_id = sp.source_product_id
         AND resource.kind = 'image' AND resource.role = 'main'
       ORDER BY resource.resource_id LIMIT 1) AS "mainMediaSha256",
      (SELECT resource_ref FROM collected_resources resource
       WHERE resource.source_product_id = sp.source_product_id
         AND resource.kind = 'image' AND resource.role = 'main'
       ORDER BY resource.resource_id LIMIT 1) AS "mainMediaResourceRef"
    FROM source_products sp
    WHERE sp.archived = 0
    ORDER BY sp.source_product_id
  `);
  const products = rows.map((row) => ({
    ...row,
    category: row.standardCategoryId ?? "uncategorized",
    tokens: titleTokens(row.title),
  }));
  const decisions = new Map(
    (await database.query<{ hintId: string; decision: string }>(
      `SELECT hint_id AS "hintId", decision FROM duplicate_hint_decisions`,
    )).map((row) => [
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

export async function decideDuplicateHint(
  database: AsyncServiceDatabase,
  hintId: string,
  decision: unknown,
  now: Date,
): Promise<void> {
  if (decision !== "ignored" && decision !== "reviewed") {
    throw new CollectionRequestError(
      "invalid_request",
      "Duplicate hint decision must be ignored or reviewed.",
      400,
    );
  }
  if (!(await listDuplicateHints(database, { targetHintId: hintId })).length) {
    throw new CollectionRequestError("not_found", "The duplicate hint does not exist.", 404);
  }
  await database.execute(
    `
      INSERT INTO duplicate_hint_decisions (hint_id, decision, decided_at)
      VALUES ($1, $2, $3)
      ON CONFLICT(hint_id) DO UPDATE
      SET decision = excluded.decision, decided_at = excluded.decided_at
    `,
    [hintId, decision, now.toISOString()],
  );
  await recordCollectionOperation(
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

export async function archiveSharedProduct(database: AsyncServiceDatabase, sourceProductId: string): Promise<boolean> {
  const archived = (
    await database.execute(
      "UPDATE source_products SET archived = 1 WHERE source_product_id = $1",
      [sourceProductId],
    )
  ).rowCount === 1;
  if (archived) {
    await recordCollectionOperation(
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
export async function deleteSharedProducts(
  database: AsyncServiceDatabase,
  dataDir: string,
  sourceProductIds: string[],
  now: Date = new Date(),
): Promise<{ deleted: string[]; missing: string[] }> {
  const deleted: string[] = [];
  const missing: string[] = [];
  await database.transaction(async (tx) => {
    for (const sourceProductId of [...new Set(sourceProductIds)]) {
      if (!(await tx.queryOne(
        "SELECT 1 FROM source_products WHERE source_product_id = $1",
        [sourceProductId],
      ))) {
        missing.push(sourceProductId);
        continue;
      }
      await tx.execute("DELETE FROM collected_resources WHERE source_product_id = $1", [sourceProductId]);
      await tx.execute("DELETE FROM collected_evidence WHERE source_product_id = $1", [sourceProductId]);
      await tx.execute("DELETE FROM source_products WHERE source_product_id = $1", [sourceProductId]);
      deleted.push(sourceProductId);
    }
  });
  for (const sourceProductId of deleted) {
    rmSync(join(productMediaDir(dataDir), "resources", sourceProductId), {
      recursive: true,
      force: true,
    });
    await recordCollectionOperation(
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
