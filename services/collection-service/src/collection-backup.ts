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
  productMediaDir,
  type AsyncDatabaseQueryable,
  type AsyncServiceDatabase,
} from "@commerce/service-runtime";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { pinnedCloakBrowser } from "./browser-session.js";

interface BackupManifest {
  schemaVersion: "2.0.0";
  service: "collection-service";
  createdAt: string;
  files: Array<{ path: string; sha256: string; byteSize: number }>;
}

interface BackupDatabasePayload {
  tables: Record<string, Array<Record<string, unknown>>>;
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
  database: AsyncServiceDatabase,
  dataDir: string,
  now: Date,
): Promise<Uint8Array> {
  // 备份里带的是商品图片/视频/证据，按媒体根目录读取。
  const mediaDir = productMediaDir(dataDir);
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  for (const table of backupTables) {
    tables[table] = await database.query(`SELECT * FROM ${table}`);
  }
  const files: Record<string, Uint8Array> = {
    "database.json": strToU8(JSON.stringify({ tables })),
    "config/non-sensitive.json": strToU8(
      JSON.stringify({
        service: "collection-service",
        storageSchemaVersion: 2,
        cloakBrowser: pinnedCloakBrowser,
      }),
    ),
  };
  const assets = await database.query<{ storagePath: string }>(`
    SELECT storage_path AS "storagePath" FROM collected_resources
    UNION
    SELECT storage_path AS "storagePath" FROM collected_evidence
    ORDER BY 1
  `);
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
}

export async function restoreCollectionBackup(
  database: AsyncServiceDatabase,
  dataDir: string,
  archive: Uint8Array,
): Promise<void> {
  const productCount = (await database.queryOne<{ count: number | string }>(
    "SELECT COUNT(*) AS count FROM source_products",
  ))!;
  const batchCount = (await database.queryOne<{ count: number | string }>(
    "SELECT COUNT(*) AS count FROM collection_batches",
  ))!;
  if (Number(productCount.count) > 0 || Number(batchCount.count) > 0) {
    throw new CollectionBackupError(
      "restore_target_not_empty",
      "Restore is only allowed into an empty collection data set.",
      409,
    );
  }

  const files = validateArchive(archive);
  const mediaDir = productMediaDir(dataDir);
  const writtenAssets: string[] = [];
  try {
    const payload = parseDatabasePayload(files["database.json"]!);
    const referencedAssets = new Set<string>();
    for (const table of ["collected_resources", "collected_evidence"] as const) {
      for (const row of payload.tables[table] ?? []) {
        if (typeof row.storage_path === "string" && row.storage_path.length > 0) {
          referencedAssets.add(row.storage_path);
        }
      }
    }
    for (const storagePath of referencedAssets) {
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

    await database.transaction(async (tx) => {
      for (const table of backupTables) {
        await insertTableRows(tx, table, payload.tables[table]!);
      }
      await tx.execute(`
        UPDATE collection_connections
        SET status = 'needs_login', last_verified_at = NULL,
          lease_owner = NULL, lease_expires_at = NULL
      `);
    });
  } catch (error) {
    for (const path of writtenAssets) rmSync(path, { force: true });
    if (error instanceof CollectionBackupError) throw error;
    throw invalidBackup(
      error instanceof Error ? error.message : "The backup package is invalid.",
    );
  }
}

function parseDatabasePayload(raw: Uint8Array): BackupDatabasePayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(strFromU8(raw));
  } catch (error) {
    throw invalidBackup(error instanceof Error ? error.message : "The backup database JSON is invalid.");
  }
  if (!parsed || typeof parsed !== "object" || !("tables" in parsed)) {
    throw invalidBackup("The backup database payload is invalid.");
  }
  const tables = (parsed as { tables?: unknown }).tables;
  if (!tables || typeof tables !== "object") {
    throw invalidBackup("The backup database tables are invalid.");
  }
  for (const table of backupTables) {
    if (!Array.isArray((tables as Record<string, unknown>)[table])) {
      throw invalidBackup(`The backup database is missing table ${table}.`);
    }
  }
  return { tables: tables as Record<string, Array<Record<string, unknown>>> };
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
  if (!declared.has("database.json") || !declared.has("config/non-sensitive.json")) {
    throw invalidBackup("The backup database or non-sensitive configuration is missing.");
  }
  return files;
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

async function tableColumnNames(
  database: AsyncDatabaseQueryable,
  table: string,
): Promise<string[]> {
  return (await database.query<{ name: string }>(
    `
      SELECT column_name AS name
      FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = $1
      ORDER BY ordinal_position
    `,
    [table],
  )).map((column) => column.name);
}

async function insertTableRows(
  destination: AsyncDatabaseQueryable,
  table: string,
  rows: Array<Record<string, unknown>>,
): Promise<void> {
  if (rows.length === 0) return;
  const destinationColumns = await tableColumnNames(destination, table);
  if (!destinationColumns.length) {
    throw invalidBackup(`The backup table ${table} is incompatible.`);
  }
  const placeholders = destinationColumns.map((_, index) => `$${index + 1}`).join(", ");
  const insertSql = `INSERT INTO ${table} (${destinationColumns.join(", ")}) VALUES (${placeholders})`;
  for (const row of rows) {
    await destination.execute(insertSql, destinationColumns.map((name) => row[name] ?? null));
  }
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
