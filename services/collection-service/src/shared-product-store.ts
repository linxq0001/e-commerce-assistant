import type { DatabaseSync } from "node:sqlite";

interface SharedProductRow {
  sourceProductId: string;
  archived: number;
  activeSnapshotId: string;
  snapshotJson: string;
}

interface SnapshotAssetRow {
  assetRef: string;
  kind: "original-media" | "raw-evidence";
  sha256: string;
  byteSize: number;
  mimeType: string;
  storagePath: string;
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
    ) as unknown as SharedProductRow[];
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
    .get(sourceProductId) as SharedProductRow | undefined;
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
  return row ? packageData(database, row) : undefined;
}

export function getSnapshotPackageData(database: DatabaseSync, snapshotId: string) {
  const row = database
    .prepare(`
      SELECT snapshot_id AS snapshotId, snapshot_json AS snapshotJson,
        supersedes_snapshot_id AS supersedesSnapshotId
      FROM product_snapshots WHERE snapshot_id = ?
    `)
    .get(snapshotId) as
    | { snapshotId: string; snapshotJson: string; supersedesSnapshotId: string | null }
    | undefined;
  return row ? packageData(database, row) : undefined;
}

function packageData(
  database: DatabaseSync,
  row: { snapshotId: string; snapshotJson: string; supersedesSnapshotId: string | null },
) {
  const assets = database
    .prepare(`
      SELECT asset_ref AS assetRef, kind, sha256, byte_size AS byteSize,
        mime_type AS mimeType, storage_path AS storagePath
      FROM snapshot_assets WHERE snapshot_id = ? ORDER BY asset_ref
    `)
    .all(row.snapshotId) as unknown as SnapshotAssetRow[];
  return {
    snapshotId: row.snapshotId,
    snapshot: JSON.parse(row.snapshotJson),
    supersedesSnapshotId: row.supersedesSnapshotId,
    assets,
  };
}

function toSharedProduct(row: SharedProductRow) {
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
