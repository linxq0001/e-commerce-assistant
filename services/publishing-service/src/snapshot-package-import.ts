import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { Ajv2020 } from "ajv/dist/2020.js";
import { strFromU8, unzipSync } from "fflate";
import { addSqliteColumnIfMissing, inspectImage } from "@commerce/service-runtime";
import packageSchemaJson from "../../../docs/schemas/product-snapshot-package.v1.schema.json" with { type: "json" };
import snapshotSchemaJson from "../../../docs/schemas/product-snapshot.v1.schema.json" with { type: "json" };

interface SnapshotAsset {
  assetRef: string;
  kind: "original-media" | "raw-evidence";
  sha256: string;
  byteSize: number;
  mimeType: string;
}

interface ProductSnapshotPackage {
  schemaVersion: "1.0.0";
  packageId: string;
  snapshot: {
    schemaVersion: "1.0.0";
    snapshotId: string;
    source: { platform: string; productId: string };
    media: Array<{
      assetRef: string;
      mimeType: string;
      sha256: string;
      byteSize: number;
      width: number;
      height: number;
    }>;
    evidence: {
      rawDocuments: Array<{ assetRef: string; sha256: string }>;
    };
  };
  assets: SnapshotAsset[];
  createdAt: string;
}

export interface ImportedProduct {
  importedProductId: string;
  schemaVersion: string;
  source: { platform: string; productId: string };
  mediaCount: number;
  verification: "verified";
  assets: SnapshotAsset[];
}

export interface ImportedAsset {
  body: Uint8Array;
  mimeType: string;
}

export class PackageImportError extends Error {
  constructor(
    readonly code: "invalid_snapshot_package" | "idempotency_key_reused" | "package_id_conflict",
    message: string,
    readonly status: 409 | 422,
  ) {
    super(message);
  }
}

const require = createRequire(import.meta.url);
const addFormats = require("ajv-formats") as (validator: Ajv2020) => void;
const packageValidator = createPackageValidator();

export function migrateSnapshotImports(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS imported_products (
      imported_product_id TEXT PRIMARY KEY,
      package_id TEXT NOT NULL UNIQUE,
      package_sha256 TEXT NOT NULL,
      source_platform TEXT NOT NULL,
      source_product_id TEXT NOT NULL,
      schema_version TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      assets_json TEXT NOT NULL,
      storage_directory TEXT NOT NULL UNIQUE,
      superseded_by_imported_product_id TEXT,
      imported_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS import_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      package_sha256 TEXT NOT NULL,
      imported_product_id TEXT NOT NULL REFERENCES imported_products(imported_product_id)
    ) STRICT;
  `);
  addSqliteColumnIfMissing(
    database,
    "imported_products",
    "superseded_by_imported_product_id",
    "TEXT",
  );
}

export function importSnapshotPackage(
  database: DatabaseSync,
  dataDir: string,
  archive: Uint8Array,
  idempotencyKey: string,
): { importedProductId: string; idempotent: boolean } {
  const packageSha256 = sha256(archive);
  const { manifest, files } = validatePackage(archive);
  const stagingDirectory = join(dataDir, "staging", randomUUID());
  const storageDirectory = randomUUID();
  const finalDirectory = join(dataDir, "imports", storageDirectory);

  let committed = false;
  try {
    writeStagedAssets(stagingDirectory, manifest.assets, files);
    database.exec("BEGIN IMMEDIATE;");
    const existingIdempotency = database
      .prepare(
        "SELECT package_sha256 AS packageSha256, imported_product_id AS importedProductId FROM import_idempotency WHERE idempotency_key = ?",
      )
      .get(idempotencyKey) as
      | { packageSha256: string; importedProductId: string }
      | undefined;
    if (existingIdempotency) {
      database.exec("ROLLBACK;");
      rmSync(stagingDirectory, { recursive: true, force: true });
      if (existingIdempotency.packageSha256 !== packageSha256) {
        throw new PackageImportError(
          "idempotency_key_reused",
          "This idempotency key was already used for a different package.",
          409,
        );
      }
      return {
        importedProductId: existingIdempotency.importedProductId,
        idempotent: true,
      };
    }

    const existingPackage = database
      .prepare(
        "SELECT package_sha256 AS packageSha256, imported_product_id AS importedProductId FROM imported_products WHERE package_id = ?",
      )
      .get(manifest.packageId) as
      | { packageSha256: string; importedProductId: string }
      | undefined;
    if (existingPackage) {
      database.exec("ROLLBACK;");
      rmSync(stagingDirectory, { recursive: true, force: true });
      if (existingPackage.packageSha256 !== packageSha256) {
        throw new PackageImportError(
          "package_id_conflict",
          "This package ID already belongs to a different package.",
          409,
        );
      }
      return {
        importedProductId: existingPackage.importedProductId,
        idempotent: true,
      };
    }

    mkdirSync(join(dataDir, "imports"), { recursive: true });
    renameSync(stagingDirectory, finalDirectory);
    database
      .prepare(`
        INSERT INTO imported_products (
          imported_product_id, package_id, package_sha256, source_platform,
          source_product_id, schema_version, snapshot_json, assets_json,
          storage_directory, imported_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        manifest.snapshot.snapshotId,
        manifest.packageId,
        packageSha256,
        manifest.snapshot.source.platform,
        manifest.snapshot.source.productId,
        manifest.schemaVersion,
        JSON.stringify(manifest.snapshot),
        JSON.stringify(manifest.assets),
        storageDirectory,
        new Date().toISOString(),
      );
    database
      .prepare(
        "INSERT INTO import_idempotency (idempotency_key, package_sha256, imported_product_id) VALUES (?, ?, ?)",
      )
      .run(idempotencyKey, packageSha256, manifest.snapshot.snapshotId);
    markReplacedSourceDrafts(
      database,
      manifest.snapshot.snapshotId,
      manifest.snapshot.source.platform,
      manifest.snapshot.source.productId,
    );
    database.exec("COMMIT;");
    committed = true;
    return { importedProductId: manifest.snapshot.snapshotId, idempotent: false };
  } catch (error) {
    if (!committed) {
      try {
        database.exec("ROLLBACK;");
      } catch {
        // The transaction can already be rolled back by an idempotency path.
      }
      rmSync(stagingDirectory, { recursive: true, force: true });
      if (existsSync(finalDirectory)) {
        rmSync(finalDirectory, { recursive: true, force: true });
      }
    }
    throw error;
  }
}

export function listImportedProducts(database: DatabaseSync): ImportedProduct[] {
  const rows = database
    .prepare(`
      SELECT imported_product_id AS importedProductId, schema_version AS schemaVersion,
        source_platform AS sourcePlatform, source_product_id AS sourceProductId,
        snapshot_json AS snapshotJson, assets_json AS assetsJson
      FROM imported_products
      ORDER BY imported_at DESC
    `)
    .all() as Array<{
    importedProductId: string;
    schemaVersion: string;
    sourcePlatform: string;
    sourceProductId: string;
    snapshotJson: string;
    assetsJson: string;
  }>;
  return rows.map(toImportedProduct);
}

export function getImportedProduct(
  database: DatabaseSync,
  importedProductId: string,
): ImportedProduct | undefined {
  const row = database
    .prepare(`
      SELECT imported_product_id AS importedProductId, schema_version AS schemaVersion,
        source_platform AS sourcePlatform, source_product_id AS sourceProductId,
        snapshot_json AS snapshotJson, assets_json AS assetsJson
      FROM imported_products WHERE imported_product_id = ?
    `)
    .get(importedProductId) as
    | {
        importedProductId: string;
        schemaVersion: string;
        sourcePlatform: string;
        sourceProductId: string;
        snapshotJson: string;
        assetsJson: string;
      }
    | undefined;
  return row ? toImportedProduct(row) : undefined;
}

export function readImportedAsset(
  database: DatabaseSync,
  dataDir: string,
  importedProductId: string,
  assetRef: string,
): ImportedAsset | undefined {
  const row = database
    .prepare(`
      SELECT assets_json AS assetsJson, storage_directory AS storageDirectory
      FROM imported_products WHERE imported_product_id = ?
    `)
    .get(importedProductId) as
    | { assetsJson: string; storageDirectory: string }
    | undefined;
  if (!row) {
    return undefined;
  }

  const asset = (JSON.parse(row.assetsJson) as SnapshotAsset[]).find(
    (candidate) => candidate.assetRef === assetRef,
  );
  if (!asset) {
    return undefined;
  }
  return {
    body: readFileSync(join(dataDir, "imports", row.storageDirectory, asset.assetRef)),
    mimeType: asset.mimeType,
  };
}

function createPackageValidator() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  ajv.addSchema(snapshotSchemaJson);
  return ajv.compile(packageSchemaJson);
}

function validatePackage(archive: Uint8Array): {
  manifest: ProductSnapshotPackage;
  files: Record<string, Uint8Array>;
} {
  let files: Record<string, Uint8Array>;
  let manifest: unknown;
  try {
    files = unzipSync(archive);
    const manifestFile = files["manifest.json"];
    if (!manifestFile) {
      throw new Error("manifest.json is missing.");
    }
    manifest = JSON.parse(strFromU8(manifestFile));
  } catch (error) {
    throw invalidPackage(error instanceof Error ? error.message : "Invalid ZIP.");
  }

  if (!packageValidator(manifest)) {
    throw invalidPackage("The package manifest does not match ProductSnapshotPackageV1.");
  }

  const typedManifest = manifest as unknown as ProductSnapshotPackage;
  const expectedAssets = new Map<string, {
    kind: SnapshotAsset["kind"];
    mimeType?: string;
    width?: number;
    height?: number;
  }>();
  for (const media of typedManifest.snapshot.media) {
    if (expectedAssets.has(media.assetRef)) {
      throw invalidPackage("The snapshot references the same asset more than once.");
    }
    expectedAssets.set(media.assetRef, {
      kind: "original-media",
      mimeType: media.mimeType,
      width: media.width,
      height: media.height,
    });
  }
  for (const evidence of typedManifest.snapshot.evidence.rawDocuments) {
    if (expectedAssets.has(evidence.assetRef)) {
      throw invalidPackage("The snapshot references the same asset more than once.");
    }
    expectedAssets.set(evidence.assetRef, { kind: "raw-evidence" });
  }

  const declaredReferences = new Set<string>();
  for (const asset of typedManifest.assets) {
    if (declaredReferences.has(asset.assetRef)) {
      throw invalidPackage("The package declares the same asset reference more than once.");
    }
    declaredReferences.add(asset.assetRef);
    const expected = expectedAssets.get(asset.assetRef);
    if (!expected || expected.kind !== asset.kind || expected.mimeType !== undefined && expected.mimeType !== asset.mimeType) {
      throw invalidPackage("The package asset manifest does not match the snapshot references.");
    }
    const file = files[asset.assetRef];
    if (!file) {
      throw invalidPackage(`The package is missing ${asset.assetRef}.`);
    }
    if (file.byteLength !== asset.byteSize || sha256(file) !== asset.sha256) {
      throw invalidPackage(`The asset integrity check failed for ${asset.assetRef}.`);
    }
    if (asset.kind === "original-media") {
      try {
        const image = inspectImage(file, asset.mimeType);
        if (image.width !== expected.width || image.height !== expected.height) {
          throw new Error("dimensions mismatch");
        }
      } catch {
        throw invalidPackage(`The media metadata check failed for ${asset.assetRef}.`);
      }
    }
  }

  if (declaredReferences.size !== expectedAssets.size) {
    throw invalidPackage("The package does not declare every snapshot asset.");
  }
  for (const entry of Object.keys(files)) {
    if (entry !== "manifest.json" && !declaredReferences.has(entry)) {
      throw invalidPackage("The package contains an undeclared asset.");
    }
  }

  return { manifest: typedManifest, files };
}

function writeStagedAssets(
  stagingDirectory: string,
  assets: SnapshotAsset[],
  files: Record<string, Uint8Array>,
): void {
  for (const asset of assets) {
    const destination = join(stagingDirectory, asset.assetRef);
    mkdirSync(destination.slice(0, destination.lastIndexOf("/")), {
      recursive: true,
    });
    writeFileSync(destination, files[asset.assetRef]!);
  }
}

function toImportedProduct(row: {
  importedProductId: string;
  schemaVersion: string;
  sourcePlatform: string;
  sourceProductId: string;
  snapshotJson: string;
  assetsJson: string;
}): ImportedProduct {
  const snapshot = JSON.parse(row.snapshotJson) as {
    media: unknown[];
  };
  return {
    importedProductId: row.importedProductId,
    schemaVersion: row.schemaVersion,
    source: { platform: row.sourcePlatform, productId: row.sourceProductId },
    mediaCount: snapshot.media.length,
    verification: "verified",
    assets: JSON.parse(row.assetsJson) as SnapshotAsset[],
  };
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function markReplacedSourceDrafts(
  database: DatabaseSync,
  importedProductId: string,
  sourcePlatform: string,
  sourceProductId: string,
): void {
  database.prepare(`
    UPDATE imported_products SET superseded_by_imported_product_id = ?
    WHERE source_platform = ? AND source_product_id = ?
      AND imported_product_id <> ?
      AND superseded_by_imported_product_id IS NULL
  `).run(importedProductId, sourcePlatform, sourceProductId, importedProductId);
  const hasDrafts = database.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'publishing_drafts'
  `).get();
  if (!hasDrafts) return;
  database.prepare(`
    UPDATE publishing_drafts SET status = 'source_replaced'
    WHERE draft_id IN (
      SELECT d.draft_id FROM publishing_drafts d
      JOIN placement_tasks t ON t.task_id = d.task_id
      JOIN imported_products p ON p.imported_product_id = t.imported_product_id
      WHERE p.superseded_by_imported_product_id = ?
        AND NOT EXISTS (
          SELECT 1 FROM publication_attempts a
          WHERE a.draft_id = d.draft_id AND a.status = 'published'
        )
    )
  `).run(importedProductId);
}


function invalidPackage(message: string): PackageImportError {
  return new PackageImportError("invalid_snapshot_package", message, 422);
}
