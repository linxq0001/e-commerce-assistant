import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  type AsyncDatabaseQueryable,
  type AsyncServiceDatabase,
  productMediaDir,
} from "@commerce/service-runtime";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { backfillPublicationProductCodes } from "./publication-lifecycle.js";

interface BackupManifest {
  schemaVersion: "1.0.0";
  service: "publishing-service";
  createdAt: string;
  files: Array<{ path: string; sha256: string; byteSize: number }>;
}

const businessTables = [
  "target_stores",
  "target_store_idempotency",
  "platform_rule_versions",
  "store_category_mappings",
  "claim_idempotency",
  "platform_products",
  "platform_product_revisions",
  "platform_product_idempotency",
  "platform_draft_publication_idempotency",
  "platform_draft_batch_publications",
  "placement_tasks",
  "publishing_drafts",
  "store_media",
  "draft_revisions",
  "publication_attempts",
  "publication_step_evidence",
  "publication_observations",
  "ai_suggestions",
  "publishing_operations",
] as const;
const firstListingTables = ["first_listing_stores", "first_listing_runs"] as const;

export class PublishingBackupError extends Error {
  constructor(
    readonly code: "invalid_backup_package" | "restore_target_not_empty",
    message: string,
    readonly status: 409 | 422,
  ) {
    super(message);
  }
}

export async function createPublishingBackup(
  database: AsyncServiceDatabase,
  dataDir: string,
  now: Date,
): Promise<Uint8Array> {
  // 备份里带的是店铺上传图片，按媒体根目录读取。
  const mediaDir = productMediaDir(dataDir, "publishing");
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  for (const table of [...businessTables, ...firstListingTables]) {
    tables[table] = await database.query(`SELECT * FROM ${table}`);
  }
  const files: Record<string, Uint8Array> = {
    "database.json": strToU8(JSON.stringify({ tables })),
    "config/non-sensitive.json": strToU8(JSON.stringify({
      service: "publishing-service",
      collectedProductSource: "collection-service",
    })),
  };
  for (const path of await referencedAssetPaths(database)) {
    files[path] = readFileSync(join(mediaDir, path));
  }
  const manifest: BackupManifest = {
    schemaVersion: "1.0.0",
    service: "publishing-service",
    createdAt: now.toISOString(),
    files: Object.entries(files).map(([path, body]) => ({
      path,
      sha256: sha256(body),
      byteSize: body.byteLength,
    })),
  };
  return zipSync({ "manifest.json": strToU8(JSON.stringify(manifest)), ...files });
}

export async function restorePublishingBackup(
  database: AsyncServiceDatabase,
  dataDir: string,
  archive: Uint8Array,
): Promise<void> {
  const countRow = await database.queryOne<{ count: number | string }>(`
    SELECT (SELECT COUNT(*) FROM placement_tasks) +
      (SELECT COUNT(*) FROM target_stores) AS count
  `);
  const existing = Number(countRow?.count ?? 0);
  if (existing > 0) {
    throw new PublishingBackupError(
      "restore_target_not_empty",
      "Restore is only allowed into an empty publishing data set.",
      409,
    );
  }
  const files = validateArchive(archive);
  const mediaDir = productMediaDir(dataDir, "publishing");
  const writtenAssets: string[] = [];
  try {
    const tables = parseDatabasePayload(files["database.json"]!);
    const referencedAssets = new Set<string>();
    for (const row of tables.store_media ?? []) {
      const storagePath = row.storage_path;
      if (typeof storagePath === "string" && storagePath.startsWith("store-media/")) {
        assertAssetPath(storagePath);
        referencedAssets.add(storagePath);
      }
    }
    for (const path of referencedAssets) {
      const body = files[path];
      if (!body) throw invalidBackup(`Backup is missing ${path}.`);
      const finalPath = join(mediaDir, path);
      if (existsSync(finalPath)) {
        const existingBody = readFileSync(finalPath);
        if (existingBody.byteLength !== body.byteLength || sha256(existingBody) !== sha256(body)) {
          throw invalidBackup(`Existing asset conflicts with ${path}.`);
        }
      } else {
        mkdirSync(dirname(finalPath), { recursive: true });
        const temporaryPath = join(mediaDir, "staging", randomUUID());
        mkdirSync(dirname(temporaryPath), { recursive: true });
        writeFileSync(temporaryPath, body);
        renameSync(temporaryPath, finalPath);
        writtenAssets.push(finalPath);
      }
    }
    await database.transaction(async (tx) => {
      const availableFirstListingTables = firstListingTables.filter((table) => Array.isArray(tables[table]));
      for (const table of [...businessTables, ...availableFirstListingTables]) {
        await insertTableRows(tx, table, tables[table]!);
      }
      await tx.exec(`
        UPDATE target_stores SET connection_status = 'needs_login',
          lease_owner = NULL, lease_expires_at = NULL;
        UPDATE publication_attempts
          SET status = 'queued'
          WHERE status IN ('queued', 'filling');
        UPDATE publication_attempts
          SET status = 'result_unknown'
          WHERE status = 'submitting';
      `);
      // 旧备份可能没有货号列，恢复后立刻补齐，发布历史和资格判断才不会失去身份。
      await backfillPublicationProductCodes(tx);
    });
  } catch (error) {
    for (const path of writtenAssets) rmSync(path, { force: true });
    if (error instanceof PublishingBackupError) throw error;
    throw invalidBackup(error instanceof Error ? error.message : "Backup package is invalid.");
  }
}

function parseDatabasePayload(raw: Uint8Array): Record<string, Array<Record<string, unknown>>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(strFromU8(raw));
  } catch (error) {
    throw invalidBackup(error instanceof Error ? error.message : "Backup database JSON is invalid.");
  }
  if (!parsed || typeof parsed !== "object" || !("tables" in parsed)) {
    throw invalidBackup("Backup database payload is invalid.");
  }
  const tables = (parsed as { tables?: unknown }).tables;
  if (!tables || typeof tables !== "object") {
    throw invalidBackup("Backup database tables are invalid.");
  }
  for (const table of businessTables) {
    if (!Array.isArray((tables as Record<string, unknown>)[table])) {
      throw invalidBackup(`Backup database is missing ${table}.`);
    }
  }
  return tables as Record<string, Array<Record<string, unknown>>>;
}

async function referencedAssetPaths(database: AsyncDatabaseQueryable): Promise<string[]> {
  const rows = await database.query<{ storagePath: string }>(`
    SELECT storage_path AS "storagePath" FROM store_media ORDER BY storage_path
  `);
  const storeAssets = rows
    // Collected images are owned by collection-service and referenced by an
    // absolute local path. Only publishing-owned uploads belong in this ZIP.
    .filter(({ storagePath }) => storagePath.startsWith("store-media/"))
    .map(({ storagePath }) => {
      assertAssetPath(storagePath);
      return storagePath;
    });
  return [...new Set(storeAssets)];
}

function validateArchive(archive: Uint8Array): Record<string, Uint8Array> {
  let files: Record<string, Uint8Array>;
  let manifest: BackupManifest;
  try {
    files = unzipSync(archive);
    const body = files["manifest.json"];
    if (!body) throw new Error("manifest.json is missing.");
    manifest = JSON.parse(strFromU8(body)) as BackupManifest;
  } catch (error) {
    throw invalidBackup(error instanceof Error ? error.message : "ZIP archive is invalid.");
  }
  if (manifest.schemaVersion !== "1.0.0" || manifest.service !== "publishing-service" ||
    !Array.isArray(manifest.files)) {
    throw invalidBackup("Backup manifest is incompatible.");
  }
  const declared = new Set<string>();
  for (const file of manifest.files) {
    if (!file || typeof file.path !== "string" || file.path.includes("..") ||
      file.path.startsWith("/") || file.path === "manifest.json" || declared.has(file.path)) {
      throw invalidBackup("Backup manifest contains an unsafe or duplicate path.");
    }
    declared.add(file.path);
    const body = files[file.path];
    if (!body || body.byteLength !== file.byteSize || sha256(body) !== file.sha256) {
      throw invalidBackup(`Integrity check failed for ${file.path}.`);
    }
  }
  if (!declared.has("database.json") || !declared.has("config/non-sensitive.json")) {
    throw invalidBackup("Backup database or configuration is missing.");
  }
  if (Object.keys(files).some((path) => path !== "manifest.json" && !declared.has(path))) {
    throw invalidBackup("Backup contains an undeclared file.");
  }
  return files;
}

async function tableColumns(
  database: AsyncDatabaseQueryable,
  table: string,
): Promise<string[]> {
  const rows = await database.query<{ name: string }>(
    `SELECT column_name AS name
     FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = $1
     ORDER BY ordinal_position`,
    [table],
  );
  return rows.map(({ name }) => name);
}

async function insertTableRows(
  destination: AsyncDatabaseQueryable,
  table: string,
  rows: Array<Record<string, unknown>>,
): Promise<void> {
  if (rows.length === 0) return;
  const destinationColumns = await tableColumns(destination, table);
  if (!destinationColumns.length) {
    throw invalidBackup(`Backup table ${table} is incompatible.`);
  }
  const placeholders = destinationColumns.map((_, index) => `$${index + 1}`).join(", ");
  const insertSql = `INSERT INTO ${table} (${destinationColumns.join(", ")}) VALUES (${placeholders})`;
  for (const row of rows) {
    await destination.execute(
      insertSql,
      destinationColumns.map((name) => row[name] ?? null),
    );
  }
}

function assertAssetPath(path: string): void {
  if (!/^(?:store-media)\/[a-zA-Z0-9-]+\/[a-zA-Z0-9._/-]+$/.test(path) ||
    path.includes("..")) {
    throw invalidBackup(`Unsafe asset path: ${path}`);
  }
}

function invalidBackup(message: string) {
  return new PublishingBackupError("invalid_backup_package", message, 422);
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}
