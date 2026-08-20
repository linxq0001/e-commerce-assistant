import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { normalizeSourceUrl, type NormalizedSourceUrl } from "./collection-url.js";
import { migrateOperationLog, recordCollectionOperation } from "./operation-log.js";

export type CollectionItemStatus =
  | "queued"
  | "collecting"
  | "needs_login"
  | "needs_category"
  | "succeeded"
  | "duplicate"
  | "failed"
  | "interrupted"
  | "cancelled";

export class CollectionRequestError extends Error {
  constructor(
    readonly code:
      | "invalid_request"
      | "unsupported_source_url"
      | "idempotency_key_reused"
      | "not_found"
      | "item_not_retryable",
    message: string,
    readonly status: 400 | 404 | 409 | 422,
  ) {
    super(message);
  }
}

export function migrateCollectionStore(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS collection_batches (
      batch_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      platform TEXT,
      status TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_sha256 TEXT NOT NULL,
      list_url TEXT,
      discovery_status TEXT,
      discovery_cursor TEXT,
      discovered_count INTEGER NOT NULL DEFAULT 0,
      capped INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS collection_items (
      item_id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL REFERENCES collection_batches(batch_id),
      platform TEXT NOT NULL,
      submitted_url TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      platform_product_id TEXT,
      status TEXT NOT NULL,
      retry_count INTEGER NOT NULL DEFAULT 0,
      error_code TEXT,
      error_detail TEXT,
      source_product_id TEXT,
      correction_source_product_id TEXT,
      correction_reason TEXT,
      supersedes_snapshot_id TEXT,
      standard_category_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(batch_id, canonical_url)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS source_products (
      source_product_id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      platform_product_id TEXT NOT NULL,
      active_snapshot_id TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(platform, platform_product_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS product_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      source_product_id TEXT NOT NULL REFERENCES source_products(source_product_id),
      snapshot_json TEXT NOT NULL,
      supersedes_snapshot_id TEXT,
      correction_reason TEXT,
      created_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS snapshot_assets (
      snapshot_id TEXT NOT NULL REFERENCES product_snapshots(snapshot_id),
      asset_ref TEXT NOT NULL,
      kind TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      byte_size INTEGER NOT NULL,
      mime_type TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      PRIMARY KEY(snapshot_id, asset_ref)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS source_products_pool_idx
      ON source_products(archived, created_at DESC);
    CREATE INDEX IF NOT EXISTS collection_items_work_idx
      ON collection_items(status, platform, created_at);

    CREATE TABLE IF NOT EXISTS duplicate_hint_decisions (
      hint_id TEXT PRIMARY KEY,
      decision TEXT NOT NULL,
      decided_at TEXT NOT NULL
    ) STRICT;
  `);
  ensureColumn(database, "collection_items", "correction_source_product_id", "TEXT");
  ensureColumn(database, "collection_items", "correction_reason", "TEXT");
  ensureColumn(database, "collection_items", "supersedes_snapshot_id", "TEXT");
  ensureColumn(database, "collection_items", "standard_category_id", "TEXT");
  migrateOperationLog(database);
  database.exec(`
    UPDATE collection_items
    SET status = 'interrupted', error_code = 'process_interrupted',
      error_detail = 'The collection process stopped before this item completed.',
      updated_at = CURRENT_TIMESTAMP
    WHERE status = 'collecting';
  `);
}

export function createCollectionBatch(
  database: DatabaseSync,
  body: unknown,
  idempotencyKey: string,
  now: Date,
): { batchId: string; idempotent: boolean } {
  const parsed = parseBatchRequest(body);
  const requestJson = JSON.stringify(parsed);
  const requestSha256 = sha256(requestJson);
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
        "This idempotency key was used for a different collection request.",
        409,
      );
    }
    return { batchId: existing.batchId, idempotent: true };
  }

  const batchId = randomUUID();
  const timestamp = now.toISOString();
  database.exec("BEGIN IMMEDIATE;");
  try {
    if (parsed.kind === "list") {
      database
        .prepare(`
          INSERT INTO collection_batches (
            batch_id, kind, platform, status, idempotency_key, request_sha256,
            list_url, discovery_status, created_at, updated_at
          ) VALUES (?, 'list', ?, 'queued', ?, ?, ?, 'queued', ?, ?)
        `)
        .run(
          batchId,
          parsed.url.platform,
          idempotencyKey,
          requestSha256,
          parsed.url.canonicalUrl,
          timestamp,
          timestamp,
        );
    } else {
      database
        .prepare(`
          INSERT INTO collection_batches (
            batch_id, kind, status, idempotency_key, request_sha256,
            created_at, updated_at
          ) VALUES (?, 'details', 'queued', ?, ?, ?, ?)
        `)
        .run(batchId, idempotencyKey, requestSha256, timestamp, timestamp);
      for (const input of parsed.urls) {
        if (input.url) {
          insertCollectionItem(database, batchId, input.original, input.url, timestamp);
        } else {
          database
            .prepare(`
              INSERT INTO collection_items (
                item_id, batch_id, platform, submitted_url, canonical_url,
                status, error_code, error_detail, created_at, updated_at
              ) VALUES (?, ?, 'unsupported', ?, ?, 'failed',
                'unsupported_source_url', 'The submitted URL is not a supported product detail URL.', ?, ?)
            `)
            .run(randomUUID(), batchId, input.original, input.original, timestamp, timestamp);
        }
      }
    }
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  recordCollectionOperation(
    database,
    "collection_batch_created",
    "collection_batch",
    batchId,
    { kind: parsed.kind },
    now,
  );
  return { batchId, idempotent: false };
}

export function insertCollectionItem(
  database: DatabaseSync,
  batchId: string,
  submittedUrl: string,
  url: NormalizedSourceUrl,
  timestamp: string,
): boolean {
  const result = database
    .prepare(`
      INSERT OR IGNORE INTO collection_items (
        item_id, batch_id, platform, submitted_url, canonical_url,
        platform_product_id, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)
    `)
    .run(
      randomUUID(),
      batchId,
      url.platform,
      submittedUrl,
      url.canonicalUrl,
      url.productId ?? null,
      timestamp,
      timestamp,
    );
  return result.changes === 1;
}

export function getCollectionBatch(database: DatabaseSync, batchId: string) {
  const batch = database
    .prepare(`
      SELECT batch_id AS batchId, kind, status, discovered_count AS discoveredCount,
        capped, discovery_status AS discoveryStatus, created_at AS createdAt,
        updated_at AS updatedAt
      FROM collection_batches WHERE batch_id = ?
    `)
    .get(batchId) as Record<string, unknown> | undefined;
  if (!batch) return undefined;
  const items = database
    .prepare(`
      SELECT item_id AS itemId, platform, submitted_url AS submittedUrl,
        canonical_url AS canonicalUrl, platform_product_id AS productId,
        status, retry_count AS retryCount, error_code AS errorCode,
        error_detail AS errorDetail, source_product_id AS sourceProductId
      FROM collection_items WHERE batch_id = ? ORDER BY created_at, rowid
    `)
    .all(batchId) as Array<Record<string, unknown>>;
  const counts = {
    queued: 0,
    collecting: 0,
    needs_login: 0,
    needs_category: 0,
    succeeded: 0,
    duplicate: 0,
    failed: 0,
    interrupted: 0,
    cancelled: 0,
  };
  for (const item of items) {
    counts[item.status as keyof typeof counts] += 1;
  }
  const status = deriveBatchStatus(
    batch.discoveryStatus as string | null,
    counts,
    items.length,
  );
  if (batch.status !== status) {
    database
      .prepare("UPDATE collection_batches SET status = ? WHERE batch_id = ?")
      .run(status, batchId);
  }
  return {
    ...batch,
    capped: Boolean(batch.capped),
    status,
    counts,
    items,
  };
}

export function listCollectionBatches(database: DatabaseSync, limit = 20) {
  const ids = database
    .prepare(`
      SELECT batch_id AS batchId FROM collection_batches
      ORDER BY created_at DESC, rowid DESC LIMIT ?
    `)
    .all(limit) as Array<{ batchId: string }>;
  return ids.map(({ batchId }) => getCollectionBatch(database, batchId));
}

export function retryCollectionItem(
  database: DatabaseSync,
  itemId: string,
  now: Date,
): void {
  const result = database
    .prepare(`
      UPDATE collection_items
      SET status = 'queued', retry_count = retry_count + 1,
        error_code = NULL, error_detail = NULL, updated_at = ?
      WHERE item_id = ? AND status IN ('failed', 'interrupted', 'needs_login')
    `)
    .run(now.toISOString(), itemId);
  if (result.changes === 0) {
    const found = database
      .prepare("SELECT 1 FROM collection_items WHERE item_id = ?")
      .get(itemId);
    throw new CollectionRequestError(
      found ? "item_not_retryable" : "not_found",
      found ? "Only failed, interrupted, or login-blocked items can be retried." : "The collection item does not exist.",
      found ? 409 : 404,
    );
  }
  recordCollectionOperation(database, "collection_item_retried", "collection_item", itemId, {}, now);
}

export function cancelCollectionItem(
  database: DatabaseSync,
  itemId: string,
  now: Date,
): void {
  const result = database
    .prepare(`
      UPDATE collection_items SET status = 'cancelled', updated_at = ?
      WHERE item_id = ? AND status = 'queued'
    `)
    .run(now.toISOString(), itemId);
  if (result.changes === 0) {
    const found = database
      .prepare("SELECT 1 FROM collection_items WHERE item_id = ?")
      .get(itemId);
    throw new CollectionRequestError(
      found ? "item_not_retryable" : "not_found",
      found ? "Only a queued collection item can be cancelled." : "The collection item does not exist.",
      found ? 409 : 404,
    );
  }
  recordCollectionOperation(database, "collection_item_cancelled", "collection_item", itemId, {}, now);
}

export function confirmCollectionItemCategory(
  database: DatabaseSync,
  itemId: string,
  standardCategoryId: unknown,
  now: Date,
): void {
  const supported = [
    "adult-fashion-jewelry.necklace",
    "adult-fashion-jewelry.earring",
    "adult-fashion-jewelry.bracelet",
    "adult-fashion-jewelry.ring",
  ];
  if (typeof standardCategoryId !== "string" || !supported.includes(standardCategoryId)) {
    throw new CollectionRequestError(
      "invalid_request",
      "Choose a supported adult fashion jewelry category.",
      400,
    );
  }
  const result = database
    .prepare(`
      UPDATE collection_items SET standard_category_id = ?, status = 'queued',
        error_code = NULL, error_detail = NULL, updated_at = ?
      WHERE item_id = ? AND status = 'needs_category'
    `)
    .run(standardCategoryId, now.toISOString(), itemId);
  if (result.changes === 0) {
    throw new CollectionRequestError(
      database.prepare("SELECT 1 FROM collection_items WHERE item_id = ?").get(itemId)
        ? "item_not_retryable"
        : "not_found",
      "The collection item is not waiting for category confirmation.",
      database.prepare("SELECT 1 FROM collection_items WHERE item_id = ?").get(itemId)
        ? 409
        : 404,
    );
  }
  recordCollectionOperation(
    database,
    "standard_category_confirmed",
    "collection_item",
    itemId,
    { standardCategoryId },
    now,
  );
}

export function listSharedProducts(
  database: DatabaseSync,
  filters: {
    platform?: string | null;
    standardCategoryId?: string | null;
    qualityIssue?: string | null;
    archived?: string | null;
    limit?: number;
    offset?: number;
  } = {},
) {
  const rows = database
    .prepare(`
      SELECT sp.source_product_id AS sourceProductId, sp.archived,
        sp.active_snapshot_id AS activeSnapshotId, ps.snapshot_json AS snapshotJson
      FROM source_products sp
      JOIN product_snapshots ps ON ps.snapshot_id = sp.active_snapshot_id
      WHERE (? IS NULL OR sp.platform = ?)
        AND (? IS NULL OR json_extract(ps.snapshot_json, '$.standardCategoryId') = ?)
        AND (? IS NULL OR EXISTS (
          SELECT 1 FROM json_each(ps.snapshot_json, '$.qualityIssues') issue
          WHERE json_extract(issue.value, '$.code') = ?
        ))
        AND (? IS NULL OR sp.archived = ?)
      ORDER BY sp.created_at DESC, sp.rowid DESC
      LIMIT ? OFFSET ?
    `)
    .all(
      filters.platform ?? null,
      filters.platform ?? null,
      filters.standardCategoryId ?? null,
      filters.standardCategoryId ?? null,
      filters.qualityIssue ?? null,
      filters.qualityIssue ?? null,
      filters.archived ?? null,
      filters.archived === "true" ? 1 : filters.archived === "false" ? 0 : null,
      filters.limit ?? 100,
      filters.offset ?? 0,
    ) as Array<{
    sourceProductId: string;
    archived: number;
    activeSnapshotId: string;
    snapshotJson: string;
  }>;
  return rows.map((row) => toSharedProduct(row));
}

export function getSharedProduct(database: DatabaseSync, sourceProductId: string) {
  const row = database
    .prepare(`
      SELECT sp.source_product_id AS sourceProductId, sp.archived,
        sp.active_snapshot_id AS activeSnapshotId, ps.snapshot_json AS snapshotJson
      FROM source_products sp
      JOIN product_snapshots ps ON ps.snapshot_id = sp.active_snapshot_id
      WHERE sp.source_product_id = ?
    `)
    .get(sourceProductId) as
    | { sourceProductId: string; archived: number; activeSnapshotId: string; snapshotJson: string }
    | undefined;
  return row
    ? { ...toSharedProduct(row), snapshot: JSON.parse(row.snapshotJson) }
    : undefined;
}

export function getActiveSnapshotPackageData(
  database: DatabaseSync,
  sourceProductId: string,
) {
  const row = database
    .prepare(`
      SELECT sp.active_snapshot_id AS snapshotId, ps.snapshot_json AS snapshotJson,
        ps.supersedes_snapshot_id AS supersedesSnapshotId
      FROM source_products sp
      JOIN product_snapshots ps ON ps.snapshot_id = sp.active_snapshot_id
      WHERE sp.source_product_id = ?
    `)
    .get(sourceProductId) as
    | { snapshotId: string; snapshotJson: string; supersedesSnapshotId: string | null }
    | undefined;
  if (!row) return undefined;
  const assets = database
    .prepare(`
      SELECT asset_ref AS assetRef, kind, sha256, byte_size AS byteSize,
        mime_type AS mimeType, storage_path AS storagePath
      FROM snapshot_assets WHERE snapshot_id = ? ORDER BY asset_ref
    `)
    .all(row.snapshotId) as Array<{
    assetRef: string;
    kind: "original-media" | "raw-evidence";
    sha256: string;
    byteSize: number;
    mimeType: string;
    storagePath: string;
  }>;
  return {
    snapshotId: row.snapshotId,
    snapshot: JSON.parse(row.snapshotJson),
    supersedesSnapshotId: row.supersedesSnapshotId,
    assets,
  };
}

export function getSnapshotPackageData(
  database: DatabaseSync,
  snapshotId: string,
) {
  const row = database
    .prepare(`
      SELECT snapshot_id AS snapshotId, snapshot_json AS snapshotJson,
        supersedes_snapshot_id AS supersedesSnapshotId
      FROM product_snapshots WHERE snapshot_id = ?
    `)
    .get(snapshotId) as
    | { snapshotId: string; snapshotJson: string; supersedesSnapshotId: string | null }
    | undefined;
  if (!row) return undefined;
  const assets = database
    .prepare(`
      SELECT asset_ref AS assetRef, kind, sha256, byte_size AS byteSize,
        mime_type AS mimeType, storage_path AS storagePath
      FROM snapshot_assets WHERE snapshot_id = ? ORDER BY asset_ref
    `)
    .all(snapshotId) as Array<{
    assetRef: string;
    kind: "original-media" | "raw-evidence";
    sha256: string;
    byteSize: number;
    mimeType: string;
    storagePath: string;
  }>;
  return {
    snapshotId,
    snapshot: JSON.parse(row.snapshotJson),
    supersedesSnapshotId: row.supersedesSnapshotId,
    assets,
  };
}

function parseBatchRequest(body: unknown):
  | { kind: "details"; urls: Array<{ original: string; url?: NormalizedSourceUrl }> }
  | { kind: "list"; url: NormalizedSourceUrl } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new CollectionRequestError("invalid_request", "Provide a JSON collection request.", 400);
  }
  const request = body as { urls?: unknown; listUrl?: unknown };
  if (Array.isArray(request.urls) && request.listUrl === undefined) {
    if (request.urls.length === 0 || request.urls.length > 100) {
      throw new CollectionRequestError("invalid_request", "Provide between 1 and 100 product URLs.", 400);
    }
    const urls = request.urls.map((input) => {
      if (typeof input !== "string") {
        throw new CollectionRequestError("invalid_request", "Every product URL must be a string.", 400);
      }
      const url = normalizeSourceUrl(input, "detail");
      return { original: input, ...(url ? { url } : {}) };
    });
    return { kind: "details", urls };
  }
  if (typeof request.listUrl === "string" && request.urls === undefined) {
    const url = normalizeSourceUrl(request.listUrl, "list");
    if (!url) {
      throw new CollectionRequestError("unsupported_source_url", `Unsupported list URL: ${request.listUrl}`, 422);
    }
    return { kind: "list", url };
  }
  throw new CollectionRequestError("invalid_request", "Provide either urls or listUrl.", 400);
}

function deriveBatchStatus(
  discoveryStatus: string | null,
  counts: Record<CollectionItemStatus, number>,
  itemCount: number,
) {
  if (discoveryStatus === "queued" || discoveryStatus === "discovering") return "queued";
  if (counts.collecting || counts.queued) return "queued";
  if (counts.needs_login) return "needs_login";
  if (counts.needs_category) return "needs_category";
  if (counts.interrupted) return "interrupted";
  if (counts.failed) return counts.succeeded || counts.duplicate ? "completed_with_errors" : "failed";
  if (itemCount > 0) return "succeeded";
  return discoveryStatus === "failed" ? "failed" : "queued";
}

function toSharedProduct(row: {
  sourceProductId: string;
  archived: number;
  activeSnapshotId: string;
  snapshotJson: string;
}) {
  const snapshot = JSON.parse(row.snapshotJson);
  return {
    sourceProductId: row.sourceProductId,
    activeSnapshotId: row.activeSnapshotId,
    archived: Boolean(row.archived),
    source: snapshot.source,
    standardCategoryId: snapshot.standardCategoryId,
    title: snapshot.content.sourceTitle,
    purchasePrice: snapshot.purchasePrice ?? null,
    skuCount: snapshot.variants.skus.length,
    media: snapshot.media[0],
    qualityIssues: snapshot.qualityIssues,
  };
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function ensureColumn(
  database: DatabaseSync,
  table: string,
  column: string,
  type: string,
) {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
  }>;
  if (!columns.some((candidate) => candidate.name === column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}
