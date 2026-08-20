import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { CollectionRequestError } from "./collection-store.js";
import { recordCollectionOperation } from "./operation-log.js";

export function createCorrectiveCollection(
  database: DatabaseSync,
  sourceProductId: string,
  reason: unknown,
  idempotencyKey: string,
  now: Date,
): { batchId: string; idempotent: boolean } {
  if (typeof reason !== "string" || !reason.trim()) {
    throw new CollectionRequestError(
      "invalid_request",
      "A non-empty correction reason is required.",
      400,
    );
  }
  const product = database
    .prepare(`
      SELECT sp.platform, sp.platform_product_id AS productId,
        sp.active_snapshot_id AS activeSnapshotId, ps.snapshot_json AS snapshotJson
      FROM source_products sp
      JOIN product_snapshots ps ON ps.snapshot_id = sp.active_snapshot_id
      WHERE sp.source_product_id = ?
    `)
    .get(sourceProductId) as
    | {
        platform: string;
        productId: string;
        activeSnapshotId: string;
        snapshotJson: string;
      }
    | undefined;
  if (!product) {
    throw new CollectionRequestError("not_found", "The shared product does not exist.", 404);
  }
  const requestSha256 = createHash("sha256")
    .update(JSON.stringify({ sourceProductId, reason: reason.trim() }))
    .digest("hex");
  const existing = database
    .prepare(`
      SELECT batch_id AS batchId, request_sha256 AS requestSha256
      FROM collection_batches WHERE idempotency_key = ?
    `)
    .get(idempotencyKey) as
    | { batchId: string; requestSha256: string }
    | undefined;
  if (existing) {
    if (existing.requestSha256 !== requestSha256) {
      throw new CollectionRequestError(
        "idempotency_key_reused",
        "This idempotency key was used for a different correction.",
        409,
      );
    }
    return { batchId: existing.batchId, idempotent: true };
  }
  const inFlight = database
    .prepare(`
      SELECT 1 FROM collection_items
      WHERE correction_source_product_id = ?
        AND status NOT IN ('succeeded', 'duplicate', 'cancelled')
    `)
    .get(sourceProductId);
  if (inFlight) {
    throw new CollectionRequestError(
      "invalid_request",
      "A corrective collection is already in progress for this product.",
      409,
    );
  }
  const snapshot = JSON.parse(product.snapshotJson);
  const batchId = randomUUID();
  const itemId = randomUUID();
  const timestamp = now.toISOString();
  database.exec("BEGIN IMMEDIATE;");
  try {
    database
      .prepare(`
        INSERT INTO collection_batches (
          batch_id, kind, platform, status, idempotency_key, request_sha256,
          created_at, updated_at
        ) VALUES (?, 'correction', ?, 'queued', ?, ?, ?, ?)
      `)
      .run(
        batchId,
        product.platform,
        idempotencyKey,
        requestSha256,
        timestamp,
        timestamp,
      );
    database
      .prepare(`
        INSERT INTO collection_items (
          item_id, batch_id, platform, submitted_url, canonical_url,
          platform_product_id, status, correction_source_product_id,
          correction_reason, supersedes_snapshot_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
      `)
      .run(
        itemId,
        batchId,
        product.platform,
        snapshot.source.canonicalUrl,
        snapshot.source.canonicalUrl,
        product.productId,
        sourceProductId,
        reason.trim(),
        product.activeSnapshotId,
        timestamp,
        timestamp,
      );
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  recordCollectionOperation(
    database,
    "corrective_collection_requested",
    "source_product",
    sourceProductId,
    { batchId, reason: reason.trim() },
    now,
  );
  return { batchId, idempotent: false };
}

export function listSnapshotHistory(
  database: DatabaseSync,
  sourceProductId: string,
) {
  return database
    .prepare(`
      SELECT snapshot_id AS snapshotId, supersedes_snapshot_id AS supersedesSnapshotId,
        correction_reason AS correctionReason, created_at AS capturedAt
      FROM product_snapshots WHERE source_product_id = ?
      ORDER BY created_at DESC, rowid DESC
    `)
    .all(sourceProductId);
}

export function compareSnapshots(
  database: DatabaseSync,
  sourceProductId: string,
  fromSnapshotId: string,
  toSnapshotId: string,
) {
  const rows = database
    .prepare(`
      SELECT snapshot_id AS snapshotId, snapshot_json AS snapshotJson
      FROM product_snapshots
      WHERE source_product_id = ? AND snapshot_id IN (?, ?)
    `)
    .all(sourceProductId, fromSnapshotId, toSnapshotId) as Array<{
    snapshotId: string;
    snapshotJson: string;
  }>;
  if (rows.length !== 2) return undefined;
  const snapshots = new Map(rows.map((row) => [row.snapshotId, JSON.parse(row.snapshotJson)]));
  const from = snapshots.get(fromSnapshotId);
  const to = snapshots.get(toSnapshotId);
  const sections = [
    "content",
    "standardCategoryId",
    "jewelry",
    "variants",
    "purchasePrice",
    "media",
    "qualityIssues",
  ];
  return {
    fromSnapshotId,
    toSnapshotId,
    changedSections: sections.filter(
      (section) => JSON.stringify(from?.[section]) !== JSON.stringify(to?.[section]),
    ),
    from,
    to,
  };
}

export function listDuplicateHints(
  database: DatabaseSync,
  options: { limit?: number; offset?: number; targetHintId?: string } = {},
) {
  const rows = database
    .prepare(`
      SELECT sp.source_product_id AS sourceProductId, sp.platform,
        ps.snapshot_json AS snapshotJson,
        (SELECT sha256 FROM snapshot_assets sa
         WHERE sa.snapshot_id = sp.active_snapshot_id AND sa.kind = 'original-media'
         ORDER BY asset_ref LIMIT 1) AS mainMediaSha256
      FROM source_products sp
      JOIN product_snapshots ps ON ps.snapshot_id = sp.active_snapshot_id
      WHERE sp.archived = 0
      ORDER BY sp.source_product_id
    `)
    .all() as Array<{
    sourceProductId: string;
    platform: string;
    snapshotJson: string;
    mainMediaSha256: string | null;
  }>;
  const products = rows.map((row) => {
    const snapshot = JSON.parse(row.snapshotJson);
    return {
      ...row,
      snapshot,
      category: snapshot.standardCategoryId as string,
      title: snapshot.content.sourceTitle.text as string,
      tokens: titleTokens(snapshot.content.sourceTitle.text),
    };
  });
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
          mediaAssetRef: product.snapshot.media[0]?.assetRef as string | undefined,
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
