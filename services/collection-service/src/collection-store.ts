import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { normalizeSourceUrl, type NormalizedSourceUrl } from "./collection-url.js";
import { migrateOperationLog, recordCollectionOperation } from "./operation-log.js";
import { extractPackageParameters } from "./package-parameters.js";

export type CollectionItemStatus =
  | "queued"
  | "collecting"
  | "needs_login"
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
      discovery_error_code TEXT,
      discovery_error_detail TEXT,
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
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(batch_id, canonical_url)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS collection_items_work_idx
      ON collection_items(status, platform, created_at);

    CREATE TABLE IF NOT EXISTS duplicate_hint_decisions (
      hint_id TEXT PRIMARY KEY,
      decision TEXT NOT NULL,
      decided_at TEXT NOT NULL
    ) STRICT;
  `);
  migrateCollectedProductTables(database);
  backfillCollectedPackageParameters(database);
  migrateOperationLog(database);
  database.exec(`
    UPDATE collection_items
    SET status = 'interrupted', error_code = 'process_interrupted',
      error_detail = 'The collection process stopped before this item completed.',
      updated_at = CURRENT_TIMESTAMP
    WHERE status = 'collecting';

    UPDATE collection_batches
    SET discovery_status = 'queued', status = 'interrupted',
      updated_at = CURRENT_TIMESTAMP
    WHERE discovery_status = 'discovering';
  `);
}

function migrateCollectedProductTables(database: DatabaseSync): void {
  const existingColumns = database.prepare(
    "PRAGMA table_info(source_products)",
  ).all() as Array<{ name: string }>;
  if (
    existingColumns.length > 0 &&
    !existingColumns.some(({ name }) => name === "canonical_url")
  ) {
    throw new Error(
      "The collection data directory uses an unsupported product schema. " +
        "Start collection-service with a new COLLECTION_DATA_DIR.",
    );
  }

  database.exec(`
    CREATE TABLE IF NOT EXISTS source_products (
      source_product_id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      platform_product_id TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      submitted_url TEXT NOT NULL,
      parser_version TEXT NOT NULL,
      source_category_json TEXT
        CHECK (source_category_json IS NULL OR json_valid(source_category_json)),
      standard_category_id TEXT,
      title_language TEXT NOT NULL,
      title_text TEXT NOT NULL,
      attributes_json TEXT NOT NULL CHECK (json_valid(attributes_json)),
      variant_axes_json TEXT NOT NULL CHECK (json_valid(variant_axes_json)),
      skus_json TEXT NOT NULL CHECK (json_valid(skus_json)),
      purchase_price_json TEXT
        CHECK (purchase_price_json IS NULL OR json_valid(purchase_price_json)),
      package_json TEXT
        CHECK (package_json IS NULL OR json_valid(package_json)),
      quality_issues_json TEXT NOT NULL CHECK (json_valid(quality_issues_json)),
      collected_at TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(platform, platform_product_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS collected_resources (
      source_product_id TEXT NOT NULL
        REFERENCES source_products(source_product_id) ON DELETE CASCADE,
      resource_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
      role TEXT,
      skc_id TEXT,
      source_url TEXT NOT NULL,
      resource_ref TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
      width INTEGER CHECK (width IS NULL OR width > 0),
      height INTEGER CHECK (height IS NULL OR height > 0),
      PRIMARY KEY (source_product_id, resource_id),
      UNIQUE (source_product_id, resource_ref)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS collected_evidence (
      source_product_id TEXT NOT NULL
        REFERENCES source_products(source_product_id) ON DELETE CASCADE,
      evidence_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (
        kind IN ('html', 'json', 'network-response', 'binary')
      ),
      source_url TEXT NOT NULL,
      evidence_ref TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
      PRIMARY KEY (source_product_id, evidence_id),
      UNIQUE (source_product_id, evidence_ref)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS source_products_pool_idx
      ON source_products(archived, created_at DESC);
    CREATE INDEX IF NOT EXISTS source_products_category_idx
      ON source_products(standard_category_id, archived, created_at DESC);
  `);
  const productColumns = database.prepare(
    "PRAGMA table_info(source_products)",
  ).all() as Array<{ name: string }>;
  if (!productColumns.some(({ name }) => name === "package_json")) {
    database.exec("ALTER TABLE source_products ADD COLUMN package_json TEXT;");
  }
}

// 包装参数是从已保存的来源属性整理出的派生数据，历史采集商品无需重新采集。
function backfillCollectedPackageParameters(database: DatabaseSync): void {
  const rows = database.prepare(`
    SELECT source_product_id AS sourceProductId, attributes_json AS attributesJson
    FROM source_products WHERE package_json IS NULL
  `).all() as Array<{ sourceProductId: string; attributesJson: string }>;
  if (!rows.length) return;
  const update = database.prepare(
    "UPDATE source_products SET package_json = ? WHERE source_product_id = ?",
  );
  for (const row of rows) {
    const parameters = extractPackageParameters(JSON.parse(row.attributesJson));
    if (parameters) update.run(JSON.stringify(parameters), row.sourceProductId);
  }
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
  const existing = url.productId
    ? database.prepare(`
        SELECT source_product_id AS sourceProductId
        FROM source_products
        WHERE platform = ? AND platform_product_id = ?
      `).get(url.platform, url.productId) as { sourceProductId: string } | undefined
    : undefined;
  const result = database
    .prepare(`
      INSERT OR IGNORE INTO collection_items (
        item_id, batch_id, platform, submitted_url, canonical_url,
        platform_product_id, status, source_product_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      randomUUID(),
      batchId,
      url.platform,
      submittedUrl,
      url.canonicalUrl,
      url.productId ?? null,
      existing ? "duplicate" : "queued",
      existing?.sourceProductId ?? null,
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
        discovery_error_code AS discoveryErrorCode,
        discovery_error_detail AS discoveryErrorDetail, updated_at AS updatedAt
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
  if (counts.interrupted) return "interrupted";
  if (counts.failed) return counts.succeeded || counts.duplicate ? "completed_with_errors" : "failed";
  if (counts.cancelled === itemCount && itemCount > 0) return "cancelled";
  if (counts.cancelled) return counts.succeeded || counts.duplicate ? "completed_with_errors" : "cancelled";
  if (itemCount > 0) return "succeeded";
  if (discoveryStatus === "failed") return "failed";
  return discoveryStatus === "completed" ? "succeeded" : "queued";
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
