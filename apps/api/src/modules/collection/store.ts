import { createHash, randomUUID } from "node:crypto";
import {
  addColumnIfMissing,
  type SchemaDatabase,
  type SchemaQueryable,
} from "../../db/schema-db.js";
import { AppError } from "../../middleware/errors.js";
import { migrateOperationLog, recordCollectionOperation } from "./operation-log.js";
import { extractPackageParameters } from "./package-parameters.js";
import type { SourcePlatform } from "./types.js";
import { normalizeSourceUrl, type NormalizedSourceUrl } from "./url.js";

export type CollectionItemStatus =
  | "queued"
  | "collecting"
  | "needs_login"
  | "succeeded"
  | "duplicate"
  | "failed"
  | "interrupted"
  | "cancelled";

export type CollectionErrorCode =
  | "invalid_request"
  | "unsupported_source_url"
  | "unsupported_source_platform"
  | "idempotency_key_required"
  | "idempotency_key_reused"
  | "not_found"
  | "item_not_retryable";

export class CollectionRequestError extends AppError {
  constructor(
    code: CollectionErrorCode,
    message: string,
    status: 400 | 404 | 409 | 422,
  ) {
    super({
      status,
      code,
      title: code
        .split("_")
        .map((part) => (part[0] ? part[0].toUpperCase() + part.slice(1) : ""))
        .join(" "),
      detail: message,
      retryable: false,
    });
    this.name = "CollectionRequestError";
  }
}

export async function migrateCollectionStore(database: SchemaDatabase): Promise<void> {
  await database.exec(`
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
    );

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
    );

    CREATE INDEX IF NOT EXISTS collection_items_work_idx
      ON collection_items(status, platform, created_at);

    CREATE TABLE IF NOT EXISTS duplicate_hint_decisions (
      hint_id TEXT PRIMARY KEY,
      decision TEXT NOT NULL,
      decided_at TEXT NOT NULL
    );
  `);
  await migrateCollectedProductTables(database);
  await backfillCollectedPackageParameters(database);
  await migrateOperationLog(database);
  await database.exec(`
    CREATE TABLE IF NOT EXISTS collection_1688_detail_cache (
      product_id TEXT PRIMARY KEY,
      detail_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS collection_1688_image_search_cache (
      image_url TEXT PRIMARY KEY,
      candidates_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
  `);
  await database.exec(`
    UPDATE collection_items
    SET status = 'interrupted', error_code = 'process_interrupted',
      error_detail = 'The collection process stopped before this item completed.',
      updated_at = CURRENT_TIMESTAMP
    WHERE status = 'collecting';

    UPDATE collection_batches
    SET discovery_status = 'queued', status = 'interrupted',
      updated_at = CURRENT_TIMESTAMP
    WHERE discovery_status = 'discovering';

    UPDATE collection_batches
    SET status = CASE
      WHEN EXISTS (
        SELECT 1 FROM collection_items i
        WHERE i.batch_id = collection_batches.batch_id AND i.status IN ('succeeded', 'duplicate')
      ) AND NOT EXISTS (
        SELECT 1 FROM collection_items i
        WHERE i.batch_id = collection_batches.batch_id AND i.status IN ('failed', 'interrupted', 'cancelled')
      ) THEN 'succeeded'
      ELSE 'failed'
    END,
    updated_at = CURRENT_TIMESTAMP
    WHERE kind = 'details'
      AND status = 'queued'
      AND NOT EXISTS (
        SELECT 1 FROM collection_items i
        WHERE i.batch_id = collection_batches.batch_id AND i.status IN ('queued', 'collecting', 'needs_login')
      );
  `);
}

async function migrateCollectedProductTables(database: SchemaDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS source_products (
      source_product_id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      platform_product_id TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      submitted_url TEXT NOT NULL,
      parser_version TEXT NOT NULL,
      source_category_json TEXT,
      standard_category_id TEXT,
      title_language TEXT NOT NULL,
      title_text TEXT NOT NULL,
      attributes_json TEXT NOT NULL,
      variant_axes_json TEXT NOT NULL,
      skus_json TEXT NOT NULL,
      purchase_price_json TEXT,
      package_json TEXT,
      quality_issues_json TEXT NOT NULL,
      collected_at TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(platform, platform_product_id)
    );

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
    );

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
    );

    CREATE INDEX IF NOT EXISTS source_products_pool_idx
      ON source_products(archived, created_at DESC);
    CREATE INDEX IF NOT EXISTS source_products_category_idx
      ON source_products(standard_category_id, archived, created_at DESC);
  `);
  await addColumnIfMissing(database, "source_products", "package_json", "TEXT");
}

async function backfillCollectedPackageParameters(database: SchemaDatabase): Promise<void> {
  const rows = await database.query<{ sourceProductId: string; attributesJson: string }>(`
    SELECT source_product_id AS "sourceProductId", attributes_json AS "attributesJson"
    FROM source_products WHERE package_json IS NULL
  `);
  if (!rows.length) return;
  for (const row of rows) {
    const parameters = extractPackageParameters(
      JSON.parse(row.attributesJson) as Array<{ name: string; value: string }>,
    );
    if (parameters) {
      await database.execute(
        "UPDATE source_products SET package_json = $1 WHERE source_product_id = $2",
        [JSON.stringify(parameters), row.sourceProductId],
      );
    }
  }
}

export async function createCollectionBatch(
  database: SchemaDatabase,
  body: unknown,
  idempotencyKey: string,
  now: Date,
): Promise<{
  batchId: string;
  idempotent: boolean;
  queuedPlatforms: SourcePlatform[];
}> {
  const parsed = parseBatchRequest(body);
  const requestJson = JSON.stringify(parsed);
  const requestSha256 = sha256(requestJson);
  const existing = await database.queryOne<{ batchId: string; requestSha256: string }>(
    `
      SELECT batch_id AS "batchId", request_sha256 AS "requestSha256"
      FROM collection_batches WHERE idempotency_key = $1
    `,
    [idempotencyKey],
  );
  if (existing) {
    if (existing.requestSha256 !== requestSha256) {
      throw new CollectionRequestError(
        "idempotency_key_reused",
        "This idempotency key was used for a different collection request.",
        409,
      );
    }
    return { batchId: existing.batchId, idempotent: true, queuedPlatforms: [] };
  }

  const batchId = randomUUID();
  const timestamp = now.toISOString();
  const queuedPlatforms = new Set<SourcePlatform>();

  await database.transaction(async (tx) => {
    if (parsed.kind === "list") {
      await tx.execute(
        `
          INSERT INTO collection_batches (
            batch_id, kind, platform, status, idempotency_key, request_sha256,
            list_url, discovery_status, created_at, updated_at
          ) VALUES ($1, 'list', $2, 'queued', $3, $4, $5, 'queued', $6, $7)
        `,
        [
          batchId,
          parsed.url.platform,
          idempotencyKey,
          requestSha256,
          parsed.url.canonicalUrl,
          timestamp,
          timestamp,
        ],
      );
      queuedPlatforms.add(parsed.url.platform);
    } else {
      await tx.execute(
        `
          INSERT INTO collection_batches (
            batch_id, kind, status, idempotency_key, request_sha256,
            created_at, updated_at
          ) VALUES ($1, 'details', 'queued', $2, $3, $4, $5)
        `,
        [batchId, idempotencyKey, requestSha256, timestamp, timestamp],
      );
      for (const input of parsed.urls) {
        if (input.url) {
          const insertedStatus = await insertCollectionItem(
            tx,
            batchId,
            input.original,
            input.url,
            timestamp,
            { ...(parsed.force ? { force: true } : {}) },
          );
          if (insertedStatus === "queued") {
            queuedPlatforms.add(input.url.platform);
          }
        } else {
          await tx.execute(
            `
              INSERT INTO collection_items (
                item_id, batch_id, platform, submitted_url, canonical_url,
                status, error_code, error_detail, created_at, updated_at
              ) VALUES ($1, $2, 'unsupported', $3, $4, 'failed',
                'unsupported_source_url', 'The submitted URL is not a supported product detail URL.', $5, $6)
            `,
            [randomUUID(), batchId, input.original, input.original, timestamp, timestamp],
          );
        }
      }
    }
  });
  await recordCollectionOperation(
    database,
    "collection_batch_created",
    "collection_batch",
    batchId,
    { kind: parsed.kind },
    now,
  );
  return { batchId, idempotent: false, queuedPlatforms: [...queuedPlatforms] };
}

export async function insertCollectionItem(
  database: SchemaQueryable,
  batchId: string,
  submittedUrl: string,
  url: NormalizedSourceUrl,
  timestamp: string,
  options?: { force?: boolean },
): Promise<"queued" | "duplicate" | "skipped"> {
  const existing = url.productId
    ? await database.queryOne<{ sourceProductId: string }>(
        `
          SELECT source_product_id AS "sourceProductId"
          FROM source_products
          WHERE platform = $1 AND platform_product_id = $2
        `,
        [url.platform, url.productId],
      )
    : undefined;
  const status = existing && !options?.force ? "duplicate" : "queued";
  const result = await database.execute(
    `
      INSERT INTO collection_items (
        item_id, batch_id, platform, submitted_url, canonical_url,
        platform_product_id, status, source_product_id, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT(batch_id, canonical_url) DO NOTHING
    `,
    [
      randomUUID(),
      batchId,
      url.platform,
      submittedUrl,
      url.canonicalUrl,
      url.productId ?? null,
      status,
      existing?.sourceProductId ?? null,
      timestamp,
      timestamp,
    ],
  );
  return result.rowCount === 1 ? status : "skipped";
}

export async function getCollectionBatch(database: SchemaDatabase, batchId: string) {
  const batch = await database.queryOne(
    `
      SELECT batch_id AS "batchId", kind, status, discovered_count AS "discoveredCount",
        capped, discovery_status AS "discoveryStatus", created_at AS "createdAt",
        discovery_error_code AS "discoveryErrorCode",
        discovery_error_detail AS "discoveryErrorDetail", updated_at AS "updatedAt"
      FROM collection_batches WHERE batch_id = $1
    `,
    [batchId],
  );
  if (!batch) return undefined;
  const items = await database.query(
    `
      SELECT item_id AS "itemId", platform, submitted_url AS "submittedUrl",
        canonical_url AS "canonicalUrl", platform_product_id AS "productId",
        status, retry_count AS "retryCount", error_code AS "errorCode",
        error_detail AS "errorDetail", source_product_id AS "sourceProductId"
      FROM collection_items WHERE batch_id = $1 ORDER BY created_at, ctid
    `,
    [batchId],
  );
  return formatCollectionBatch(batch, items);
}

export async function getCollectionBatches(database: SchemaDatabase, batchIds: string[]) {
  if (!batchIds.length) return [];
  const [batches, items] = await Promise.all([
    database.query(
      `
        SELECT batch_id AS "batchId", kind, status, discovered_count AS "discoveredCount",
          capped, discovery_status AS "discoveryStatus", created_at AS "createdAt",
          discovery_error_code AS "discoveryErrorCode", discovery_error_detail AS "discoveryErrorDetail",
          updated_at AS "updatedAt"
        FROM collection_batches WHERE batch_id = ANY($1::text[])
      `,
      [batchIds],
    ),
    database.query(
      `
        SELECT batch_id AS "batchId", item_id AS "itemId", platform, submitted_url AS "submittedUrl",
          canonical_url AS "canonicalUrl", platform_product_id AS "productId",
          status, retry_count AS "retryCount", error_code AS "errorCode",
          error_detail AS "errorDetail", source_product_id AS "sourceProductId"
        FROM collection_items WHERE batch_id = ANY($1::text[])
        ORDER BY batch_id, created_at, ctid
      `,
      [batchIds],
    ),
  ]);
  const itemsByBatch = new Map<string, Record<string, unknown>[]>();
  for (const { batchId, ...item } of items) {
    const group = itemsByBatch.get(batchId as string) ?? [];
    group.push(item);
    itemsByBatch.set(batchId as string, group);
  }
  const byId = new Map(batches.map((batch) => [batch.batchId as string, batch]));
  return batchIds.flatMap((id) => {
    const batch = byId.get(id);
    return batch ? [formatCollectionBatch(batch, itemsByBatch.get(id) ?? [])] : [];
  });
}

function formatCollectionBatch(
  batch: Record<string, unknown>,
  items: Record<string, unknown>[],
) {
  const counts: Record<CollectionItemStatus, number> = {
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
    counts[item.status as CollectionItemStatus] += 1;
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

export async function listCollectionBatches(database: SchemaDatabase, limit = 20) {
  const ids = await database.query<{ batchId: string }>(
    `
      SELECT batch_id AS "batchId" FROM collection_batches
      ORDER BY created_at DESC, ctid DESC LIMIT $1
    `,
    [limit],
  );
  return await Promise.all(ids.map(({ batchId }) => getCollectionBatch(database, batchId)));
}

export async function retryCollectionItem(
  database: SchemaDatabase,
  itemId: string,
  now: Date,
): Promise<{ batchId: string; platform: SourcePlatform }> {
  const existing = await database.queryOne<{ batchId: string; platform: string; status: string }>(
    `SELECT batch_id AS "batchId", platform, status FROM collection_items WHERE item_id = $1`,
    [itemId],
  );
  if (!existing) {
    throw new CollectionRequestError("not_found", "The collection item does not exist.", 404);
  }
  const result = await database.execute(
    `
      UPDATE collection_items
      SET status = 'queued', retry_count = retry_count + 1,
        error_code = NULL, error_detail = NULL, updated_at = $1
      WHERE item_id = $2 AND status IN ('failed', 'interrupted', 'needs_login')
    `,
    [now.toISOString(), itemId],
  );
  if (result.rowCount === 0) {
    throw new CollectionRequestError(
      "item_not_retryable",
      "Only failed, interrupted, or login-blocked items can be retried.",
      409,
    );
  }
  await recordCollectionOperation(
    database,
    "collection_item_retried",
    "collection_item",
    itemId,
    {},
    now,
  );
  return { batchId: existing.batchId, platform: existing.platform as SourcePlatform };
}

export async function cancelCollectionItem(
  database: SchemaDatabase,
  itemId: string,
  now: Date,
): Promise<void> {
  const result = await database.execute(
    `
      UPDATE collection_items SET status = 'cancelled', updated_at = $1
      WHERE item_id = $2 AND status = 'queued'
    `,
    [now.toISOString(), itemId],
  );
  if (result.rowCount === 0) {
    const found = await database.queryOne(
      "SELECT 1 FROM collection_items WHERE item_id = $1",
      [itemId],
    );
    throw new CollectionRequestError(
      found ? "item_not_retryable" : "not_found",
      found
        ? "Only a queued collection item can be cancelled."
        : "The collection item does not exist.",
      found ? 409 : 404,
    );
  }
  await recordCollectionOperation(
    database,
    "collection_item_cancelled",
    "collection_item",
    itemId,
    {},
    now,
  );
}

function parseBatchRequest(body: unknown):
  | {
      kind: "details";
      urls: Array<{ original: string; url?: NormalizedSourceUrl }>;
      force?: boolean;
    }
  | { kind: "list"; url: NormalizedSourceUrl } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new CollectionRequestError("invalid_request", "Provide a JSON collection request.", 400);
  }
  const request = body as { urls?: unknown; listUrl?: unknown; force?: unknown };
  if (Array.isArray(request.urls) && request.listUrl === undefined) {
    if (request.force !== undefined && typeof request.force !== "boolean") {
      throw new CollectionRequestError("invalid_request", "force must be a boolean.", 400);
    }
    if (request.urls.length === 0 || request.urls.length > 100) {
      throw new CollectionRequestError(
        "invalid_request",
        "Provide between 1 and 100 product URLs.",
        400,
      );
    }
    const urls = request.urls.map((input) => {
      if (typeof input !== "string") {
        throw new CollectionRequestError("invalid_request", "Every product URL must be a string.", 400);
      }
      const url = normalizeSourceUrl(input, "detail");
      return { original: input, ...(url ? { url } : {}) };
    });
    return { kind: "details", urls, ...(request.force ? { force: true } : {}) };
  }
  if (typeof request.listUrl === "string" && request.urls === undefined) {
    const url = normalizeSourceUrl(request.listUrl, "list");
    if (!url) {
      throw new CollectionRequestError(
        "unsupported_source_url",
        `Unsupported list URL: ${request.listUrl}`,
        422,
      );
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
  if (counts.failed) {
    return counts.succeeded || counts.duplicate ? "completed_with_errors" : "failed";
  }
  if (counts.cancelled === itemCount && itemCount > 0) return "cancelled";
  if (counts.cancelled) {
    return counts.succeeded || counts.duplicate ? "completed_with_errors" : "cancelled";
  }
  if (itemCount > 0) return "succeeded";
  if (discoveryStatus === "failed") return "failed";
  return discoveryStatus === "completed" ? "succeeded" : "queued";
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
