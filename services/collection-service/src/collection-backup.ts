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
import { isPostgresDatabase } from "@commerce/service-runtime/service-database";
import { productMediaDir } from "@commerce/service-runtime";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { pinnedCloakBrowser } from "./browser-session.js";
import { migrateCollectionStore } from "./collection-store.js";

interface BackupManifest {
  schemaVersion: "2.0.0";
  service: "collection-service";
  createdAt: string;
  files: Array<{ path: string; sha256: string; byteSize: number }>;
}

export class CollectionBackupError extends Error {
  constructor(
    readonly code: "invalid_backup_package" | "restore_target_not_empty",
    message: string,
    readonly status: 409 | 422,
  ) {
    super(message);
  }
}

export async function createCollectionBackup(
  database: DatabaseSync,
  dataDir: string,
  now: Date,
): Promise<Uint8Array> {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "collection-backup-"));
  const databasePath = join(temporaryDirectory, "database.sqlite");
  // 备份里带的是商品图片/视频/证据，按媒体根目录读取。
  const mediaDir = productMediaDir(dataDir);
  try {
    if (isPostgresDatabase(database)) {
      const snapshot = new DatabaseSync(databasePath);
      try {
        migrateCollectionStore(snapshot);
        for (const table of backupTables) copyTable(database, snapshot, table);
      } finally {
        snapshot.close();
      }
    } else {
      await backup(database, databasePath);
    }
    const files: Record<string, Uint8Array> = {
      "database.sqlite": readFileSync(databasePath),
      "config/non-sensitive.json": strToU8(
        JSON.stringify({
          service: "collection-service",
          storageSchemaVersion: 2,
          cloakBrowser: pinnedCloakBrowser,
        }),
      ),
    };
    const assets = database
      .prepare(`
        SELECT storage_path AS storagePath FROM collected_resources
        UNION
        SELECT storage_path AS storagePath FROM collected_evidence
        ORDER BY 1
      `)
      .all() as Array<{ storagePath: string }>;
    for (const { storagePath } of assets) {
      assertAssetPath(storagePath);
      files[storagePath] = readFileSync(join(mediaDir, storagePath));
    }
    const manifest: BackupManifest = {
      schemaVersion: "2.0.0",
      service: "collection-service",
      createdAt: now.toISOString(),
      files: Object.entries(files).map(([path, body]) => ({
        path,
        sha256: sha256(body),
        byteSize: body.byteLength,
      })),
    };
    return zipSync({
      "manifest.json": strToU8(JSON.stringify(manifest)),
      ...files,
    });
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

export function restoreCollectionBackup(
  database: DatabaseSync,
  dataDir: string,
  archive: Uint8Array,
): void {
  if (
    Number(
      database.prepare("SELECT COUNT(*) AS count FROM source_products").get()!["count"],
    ) > 0 ||
    Number(
      database.prepare("SELECT COUNT(*) AS count FROM collection_batches").get()!["count"],
    ) > 0
  ) {
    throw new CollectionBackupError(
      "restore_target_not_empty",
      "Restore is only allowed into an empty collection data set.",
      409,
    );
  }

  const files = validateArchive(archive);
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "collection-restore-"));
  const sourceDatabasePath = join(temporaryDirectory, "database.sqlite");
  const mediaDir = productMediaDir(dataDir);
  const writtenAssets: string[] = [];
  let source: DatabaseSync | undefined;
  try {
    writeFileSync(sourceDatabasePath, files["database.sqlite"]!);
    source = new DatabaseSync(sourceDatabasePath, { readOnly: true });
    const integrity = source.prepare("PRAGMA integrity_check").get() as {
      integrity_check: string;
    };
    if (integrity.integrity_check !== "ok") {
      throw invalidBackup("The backup database failed its integrity check.");
    }
    validateBackupTables(source);
    const referencedAssets = source
      .prepare(`
        SELECT storage_path AS storagePath FROM collected_resources
        UNION
        SELECT storage_path AS storagePath FROM collected_evidence
      `)
      .all() as Array<{ storagePath: string }>;
    for (const { storagePath } of referencedAssets) {
      assertAssetPath(storagePath);
      const body = files[storagePath];
      if (!body) throw invalidBackup(`The backup is missing ${storagePath}.`);
      const finalPath = join(mediaDir, storagePath);
      if (!existsSync(finalPath)) {
        mkdirSync(join(mediaDir, "staging"), { recursive: true });
        mkdirSync(dirname(finalPath), { recursive: true });
        const temporaryPath = join(mediaDir, "staging", randomUUID());
        writeFileSync(temporaryPath, body);
        renameSync(temporaryPath, finalPath);
        writtenAssets.push(finalPath);
      }
    }

    database.exec("BEGIN IMMEDIATE;");
    try {
      for (const table of backupTables) {
        copyTable(source, database, table);
      }
      database.exec(`
        UPDATE collection_connections
        SET status = 'needs_login', last_verified_at = NULL,
          lease_owner = NULL, lease_expires_at = NULL;
      `);
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  } catch (error) {
    for (const path of writtenAssets) rmSync(path, { force: true });
    if (error instanceof CollectionBackupError) throw error;
    throw invalidBackup(
      error instanceof Error ? error.message : "The backup package is invalid.",
    );
  } finally {
    source?.close();
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function validateArchive(archive: Uint8Array): Record<string, Uint8Array> {
  let files: Record<string, Uint8Array>;
  let manifest: BackupManifest;
  try {
    files = unzipSync(archive);
    const manifestFile = files["manifest.json"];
    if (!manifestFile) throw new Error("manifest.json is missing.");
    manifest = JSON.parse(strFromU8(manifestFile)) as BackupManifest;
  } catch (error) {
    throw invalidBackup(error instanceof Error ? error.message : "The ZIP archive is invalid.");
  }
  if (
    manifest.schemaVersion !== "2.0.0" ||
    manifest.service !== "collection-service" ||
    !Array.isArray(manifest.files)
  ) {
    throw invalidBackup("The backup manifest version or service is incompatible.");
  }
  const declared = new Set<string>();
  for (const file of manifest.files) {
    if (
      !file ||
      typeof file.path !== "string" ||
      file.path === "manifest.json" ||
      file.path.includes("..") ||
      file.path.startsWith("/") ||
      declared.has(file.path)
    ) {
      throw invalidBackup("The backup manifest contains an unsafe or duplicate path.");
    }
    declared.add(file.path);
    const body = files[file.path];
    if (!body || body.byteLength !== file.byteSize || sha256(body) !== file.sha256) {
      throw invalidBackup(`The integrity check failed for ${file.path}.`);
    }
  }
  for (const path of Object.keys(files)) {
    if (path !== "manifest.json" && !declared.has(path)) {
      throw invalidBackup(`The backup contains undeclared file ${path}.`);
    }
  }
  if (!declared.has("database.sqlite") || !declared.has("config/non-sensitive.json")) {
    throw invalidBackup("The backup database or non-sensitive configuration is missing.");
  }
  return files;
}

function validateBackupTables(database: DatabaseSync) {
  for (const table of backupTables) {
    if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) {
      throw invalidBackup(`The backup database is missing table ${table}.`);
    }
  }
}

const backupTables = [
  "collection_batches",
  "source_products",
  "collected_resources",
  "collected_evidence",
  "collection_items",
  "duplicate_hint_decisions",
  "collection_operations",
] as const;

function copyTable(source: DatabaseSync, destination: DatabaseSync, table: string) {
  const columns = source.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
  }>;
  const destinationColumns = new Set(
    (destination.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
      (column) => column.name,
    ),
  );
  if (!columns.length || columns.some((column) => !destinationColumns.has(column.name))) {
    throw invalidBackup(`The backup table ${table} is incompatible.`);
  }
  const names = columns.map((column) => column.name);
  const insert = destination.prepare(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  );
  const rows = source.prepare(`SELECT * FROM ${table}`).all() as Array<
    Record<string, SQLOutputValue>
  >;
  for (const row of rows) insert.run(...names.map((name) => row[name] ?? null));
}

function assertAssetPath(path: string) {
  const currentLayout = /^resources\/[a-f0-9-]+\/skc\/[A-Za-z0-9._-]+\/(?:images|videos)\/[a-f0-9]{64}\.(?:jpg|png|webp|mp4|webm)$/;
  const currentEvidenceLayout = /^resources\/[a-f0-9-]+\/evidence\/[a-f0-9]{64}\.(?:html|json|bin)$/;
  if (!currentLayout.test(path) && !currentEvidenceLayout.test(path)) {
    throw invalidBackup(`Unsafe asset path: ${path}`);
  }
}

function invalidBackup(message: string) {
  return new CollectionBackupError("invalid_backup_package", message, 422);
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}
