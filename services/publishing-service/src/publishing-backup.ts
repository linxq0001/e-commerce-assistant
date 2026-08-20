import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { backup, DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

interface BackupManifest {
  schemaVersion: "1.0.0";
  service: "publishing-service";
  createdAt: string;
  files: Array<{ path: string; sha256: string; byteSize: number }>;
}

const businessTables = [
  "imported_products",
  "import_idempotency",
  "target_stores",
  "target_store_idempotency",
  "platform_rule_versions",
  "store_category_mappings",
  "claim_idempotency",
  "placement_tasks",
  "publishing_drafts",
  "store_media",
  "draft_revisions",
  "publication_attempts",
  "publication_observations",
  "ai_suggestions",
  "publishing_operations",
] as const;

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
  database: DatabaseSync,
  dataDir: string,
  now: Date,
): Promise<Uint8Array> {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "publishing-backup-"));
  const databasePath = join(temporaryDirectory, "database.sqlite");
  try {
    await backup(database, databasePath);
    const files: Record<string, Uint8Array> = {
      "database.sqlite": readFileSync(databasePath),
      "config/non-sensitive.json": strToU8(JSON.stringify({
        service: "publishing-service",
        snapshotSchemaVersion: "1.0.0",
      })),
    };
    for (const path of referencedAssetPaths(database)) {
      files[path] = readFileSync(join(dataDir, path));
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
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

export function restorePublishingBackup(
  database: DatabaseSync,
  dataDir: string,
  archive: Uint8Array,
): void {
  const existing = Number(database.prepare(`
    SELECT (SELECT COUNT(*) FROM imported_products) +
      (SELECT COUNT(*) FROM target_stores) AS count
  `).get()!["count"]);
  if (existing > 0) {
    throw new PublishingBackupError(
      "restore_target_not_empty",
      "Restore is only allowed into an empty publishing data set.",
      409,
    );
  }
  const files = validateArchive(archive);
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "publishing-restore-"));
  const sourcePath = join(temporaryDirectory, "database.sqlite");
  const writtenAssets: string[] = [];
  let source: DatabaseSync | undefined;
  try {
    writeFileSync(sourcePath, files["database.sqlite"]!);
    source = new DatabaseSync(sourcePath, { readOnly: true });
    const integrity = source.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    if (integrity.integrity_check !== "ok") throw invalidBackup("Backup database integrity failed.");
    for (const table of businessTables) {
      if (!source.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) {
        throw invalidBackup(`Backup database is missing ${table}.`);
      }
    }
    for (const path of referencedAssetPaths(source)) {
      const body = files[path];
      if (!body) throw invalidBackup(`Backup is missing ${path}.`);
      const finalPath = join(dataDir, path);
      if (existsSync(finalPath)) {
        const existingBody = readFileSync(finalPath);
        if (existingBody.byteLength !== body.byteLength || sha256(existingBody) !== sha256(body)) {
          throw invalidBackup(`Existing asset conflicts with ${path}.`);
        }
      } else {
        mkdirSync(dirname(finalPath), { recursive: true });
        const temporaryPath = join(dataDir, "staging", randomUUID());
        mkdirSync(dirname(temporaryPath), { recursive: true });
        writeFileSync(temporaryPath, body);
        renameSync(temporaryPath, finalPath);
        writtenAssets.push(finalPath);
      }
    }
    database.exec("BEGIN IMMEDIATE;");
    try {
      for (const table of businessTables) copyTable(source, database, table);
      database.exec(`
        UPDATE target_stores SET connection_status = 'needs_login',
          lease_owner = NULL, lease_expires_at = NULL;
        UPDATE publication_attempts
          SET status = 'queued'
          WHERE status IN ('queued', 'filling');
        UPDATE publication_attempts
          SET status = 'result_unknown'
          WHERE status = 'submitting';
      `);
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  } catch (error) {
    for (const path of writtenAssets) rmSync(path, { force: true });
    if (error instanceof PublishingBackupError) throw error;
    throw invalidBackup(error instanceof Error ? error.message : "Backup package is invalid.");
  } finally {
    source?.close();
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function referencedAssetPaths(database: DatabaseSync): string[] {
  const rows = database.prepare(`
    SELECT storage_directory AS storageDirectory, assets_json AS assetsJson
    FROM imported_products ORDER BY imported_product_id
  `).all() as Array<{ storageDirectory: string; assetsJson: string }>;
  const importedAssets = rows.flatMap(({ storageDirectory, assetsJson }) =>
    (JSON.parse(assetsJson) as Array<{ assetRef: string }>).map(({ assetRef }) => {
      const path = `imports/${storageDirectory}/${assetRef}`;
      assertAssetPath(path);
      return path;
    }));
  const storeAssets = (database.prepare(`
    SELECT storage_path AS storagePath FROM store_media ORDER BY storage_path
  `).all() as Array<{ storagePath: string }>).map(({ storagePath }) => {
    assertAssetPath(storagePath);
    return storagePath;
  });
  return [...new Set([...importedAssets, ...storeAssets])];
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
  if (!declared.has("database.sqlite") || !declared.has("config/non-sensitive.json")) {
    throw invalidBackup("Backup database or configuration is missing.");
  }
  if (Object.keys(files).some((path) => path !== "manifest.json" && !declared.has(path))) {
    throw invalidBackup("Backup contains an undeclared file.");
  }
  return files;
}

function copyTable(source: DatabaseSync, destination: DatabaseSync, table: string): void {
  const columns = source.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  const destinationColumns = new Set(
    (destination.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(({ name }) => name),
  );
  if (!columns.length || columns.some(({ name }) => !destinationColumns.has(name))) {
    throw invalidBackup(`Backup table ${table} is incompatible.`);
  }
  const names = columns.map(({ name }) => name);
  const insert = destination.prepare(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  );
  const rows = source.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, SQLOutputValue>>;
  for (const row of rows) insert.run(...names.map((name) => row[name] ?? null));
}

function assertAssetPath(path: string): void {
  if (!/^(?:imports|store-media)\/[a-zA-Z0-9-]+\/[a-zA-Z0-9._/-]+$/.test(path) ||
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
