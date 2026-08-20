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
import type { DatabaseSync } from "node:sqlite";
import { Ajv2020 } from "ajv/dist/2020.js";
import type {
  CapturedMediaCandidate,
  CapturedProduct,
  SourcePlatform,
} from "./browser-session.js";
import snapshotSchemaJson from "../../../docs/schemas/product-snapshot.v1.schema.json" with { type: "json" };
import { recordCollectionOperation } from "./operation-log.js";

interface AssetRecord {
  assetRef: string;
  kind: "original-media" | "raw-evidence";
  sha256: string;
  byteSize: number;
  mimeType: string;
  storagePath: string;
}

export interface PersistSnapshotInput {
  itemId?: string;
  platform: SourcePlatform;
  submittedUrl: string;
  parserVersion: string;
  captured: CapturedProduct;
  now: Date;
  sourceProductId?: string;
  supersedesSnapshotId?: string;
  correctionReason?: string;
}

export class CaptureValidationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const require = createRequire(import.meta.url);
const addFormats = require("ajv-formats") as (validator: Ajv2020) => void;
const validator = createValidator();

export function persistCapturedSnapshot(
  database: DatabaseSync,
  dataDir: string,
  input: PersistSnapshotInput,
): { sourceProductId: string; snapshotId: string; duplicate: boolean } {
  validateCapturedProduct(input.captured);
  const existing = database
    .prepare(`
      SELECT source_product_id AS sourceProductId,
        active_snapshot_id AS activeSnapshotId
      FROM source_products WHERE platform = ? AND platform_product_id = ?
    `)
    .get(input.platform, input.captured.productId) as
    | { sourceProductId: string; activeSnapshotId: string }
    | undefined;
  if (existing && !input.supersedesSnapshotId) {
    return {
      sourceProductId: existing.sourceProductId,
      snapshotId: existing.activeSnapshotId,
      duplicate: true,
    };
  }

  const sourceProductId = input.sourceProductId ?? randomUUID();
  if (
    input.supersedesSnapshotId &&
    (!existing ||
      existing.sourceProductId !== sourceProductId ||
      existing.activeSnapshotId !== input.supersedesSnapshotId)
  ) {
    throw new CaptureValidationError(
      "corrective_snapshot_conflict",
      "The active snapshot changed before this corrective capture completed.",
    );
  }
  const snapshotId = randomUUID();
  const timestamp = input.now.toISOString();
  const selectedMedia = selectOriginalMedia(input.captured.mediaCandidates);
  const storedMedia = selectedMedia.map(({ media, candidateIndexes }, index) => {
    const hash = sha256(media.body);
    const extension = extensionForMime(media.mimeType);
    const assetRef = `media/${hash}.${extension}`;
    return {
      media,
      candidateIndexes,
      mediaId: `media-${index + 1}`,
      asset: storeAsset(dataDir, assetRef, "original-media", media.mimeType, media.body),
    };
  });
  const evidenceHash = sha256(input.captured.rawEvidence);
  const evidenceExtension = input.captured.rawEvidenceExtension ?? "json";
  const evidenceRef = `evidence/${evidenceHash}.${evidenceExtension}`;
  const evidenceAsset = storeAsset(
    dataDir,
    evidenceRef,
    "raw-evidence",
    input.captured.rawEvidenceMimeType ?? "application/json",
    input.captured.rawEvidence,
  );
  const mainMediaIds = storedMedia
    .filter(({ media }) => media.role === "main")
    .map(({ mediaId }) => mediaId);
  const mediaIdByCandidateIndex = new Map<number, string>();
  for (const { mediaId, candidateIndexes } of storedMedia) {
    for (const index of candidateIndexes) mediaIdByCandidateIndex.set(index, mediaId);
  }
  const qualityIssues = storedMedia
    .filter(({ media }) => media.width < 1_000 || media.height < 1_000)
    .map((_, index) => ({
      code: "original_media_low_resolution",
      severity: "warning",
      message: `Original media ${index + 1} is below target resolution requirements.`,
      paths: [`media.${index}`],
    }));
  const purchasePrice = selectPurchasePrice(input.captured, timestamp, "evidence-1");
  const itemType = input.captured.standardCategoryId!.split(".").at(-1)!;
  const sourceAttributes = input.captured.attributes.map((attribute) => ({
    ...(attribute.attributeId !== undefined
      ? { attributeId: attribute.attributeId }
      : {}),
    name: attribute.name,
    ...(attribute.valueId !== undefined ? { valueId: attribute.valueId } : {}),
    value: attribute.value,
    normalizedCode: normalizedAttributeCode(attribute.name),
  }));
  const normalizedAttributes = sourceAttributes
    .filter((attribute) => attribute.normalizedCode)
    .map((attribute) => ({
      code: attribute.normalizedCode,
      values: [{ label: attribute.value }],
      confidence: "deterministic",
      sourceRefs: [
        {
          ...(attribute.attributeId !== undefined
            ? { attributeId: attribute.attributeId }
            : {}),
          attributeName: attribute.name,
          ...(attribute.valueId !== undefined ? { valueId: attribute.valueId } : {}),
          value: attribute.value,
        },
      ],
    }));
  const snapshot = {
    schemaVersion: "1.0.0",
    snapshotId,
    source: {
      platform: input.platform,
      productId: input.captured.productId,
      canonicalUrl: input.captured.canonicalUrl,
      submittedUrl: input.submittedUrl,
      parserVersion: input.parserVersion,
      ...(input.captured.sourceCategory
        ? { sourceCategory: input.captured.sourceCategory }
        : {}),
    },
    standardCategoryId: input.captured.standardCategoryId,
    content: { sourceTitle: input.captured.title },
    media: storedMedia.map(({ media, mediaId, asset }) => ({
      mediaId,
      role: media.role,
      sourceUrl: media.url,
      assetRef: asset.assetRef,
      mimeType: media.mimeType,
      sha256: asset.sha256,
      width: media.width,
      height: media.height,
      byteSize: asset.byteSize,
      ...(media.width < 1_000 || media.height < 1_000
        ? { lowResolutionForTargets: ["shein-us-marketplace", "aliexpress-global"] }
        : {}),
    })),
    jewelry: { itemType, normalizedAttributes },
    variants: {
      axes: input.captured.variants.axes.map((axis) => ({
        code: normalizeVariantCode(axis.code),
        values: axis.values.map((value) => ({
          ...value,
          confidence: "deterministic",
        })),
      })),
      skus: input.captured.variants.skus.map((sku) => ({
        sourceSkuId: sku.sourceSkuId,
        enabled: sku.enabled,
        selections: sku.selections.map((selection) => ({
          ...selection,
          axisCode: normalizeVariantCode(selection.axisCode),
        })),
        mediaIds:
          sku.mediaCandidateIndexes
            ? [...new Set(sku.mediaCandidateIndexes.flatMap(
                (index) => mediaIdByCandidateIndex.get(index) ?? [],
              ))]
            : mainMediaIds,
      })),
    },
    ...(purchasePrice ? { purchasePrice } : {}),
    sourceAttributes,
    qualityIssues,
    evidence: {
      rawDocuments: [
        {
          evidenceId: "evidence-1",
          kind: input.captured.rawEvidenceKind ?? "json",
          assetRef: evidenceAsset.assetRef,
          sha256: evidenceAsset.sha256,
          sourceUrl: input.captured.canonicalUrl,
        },
      ],
    },
    capturedAt: timestamp,
  };
  if (!validator(snapshot)) {
    throw new CaptureValidationError(
      "snapshot_contract_invalid",
      "The source adapter output does not satisfy ProductSnapshotV1.",
    );
  }

  const assets = [...storedMedia.map(({ asset }) => asset), evidenceAsset];
  database.exec("BEGIN IMMEDIATE;");
  try {
    if (!existing) {
      database
        .prepare(`
          INSERT INTO source_products (
            source_product_id, platform, platform_product_id,
            active_snapshot_id, created_at
          ) VALUES (?, ?, ?, ?, ?)
        `)
        .run(
          sourceProductId,
          input.platform,
          input.captured.productId,
          snapshotId,
          timestamp,
        );
    }
    database
      .prepare(`
        INSERT INTO product_snapshots (
          snapshot_id, source_product_id, snapshot_json,
          supersedes_snapshot_id, correction_reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        snapshotId,
        sourceProductId,
        JSON.stringify(snapshot),
        input.supersedesSnapshotId ?? null,
        input.correctionReason ?? null,
        timestamp,
      );
    const insertAsset = database.prepare(`
      INSERT INTO snapshot_assets (
        snapshot_id, asset_ref, kind, sha256, byte_size, mime_type, storage_path
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const asset of assets) {
      insertAsset.run(
        snapshotId,
        asset.assetRef,
        asset.kind,
        asset.sha256,
        asset.byteSize,
        asset.mimeType,
        asset.storagePath,
      );
    }
    if (existing) {
      const switched = database
        .prepare(`
          UPDATE source_products SET active_snapshot_id = ?
          WHERE source_product_id = ? AND active_snapshot_id = ?
        `)
        .run(snapshotId, sourceProductId, input.supersedesSnapshotId ?? null);
      if (switched.changes !== 1) {
        throw new CaptureValidationError(
          "corrective_snapshot_conflict",
          "The active snapshot changed before this corrective capture completed.",
        );
      }
    }
    if (input.itemId) {
      database
        .prepare(`
          UPDATE collection_items
          SET platform_product_id = ?, canonical_url = ?, status = 'succeeded',
            source_product_id = ?, error_code = NULL, error_detail = NULL,
            updated_at = ? WHERE item_id = ?
        `)
        .run(
          input.captured.productId,
          input.captured.canonicalUrl,
          sourceProductId,
          timestamp,
          input.itemId,
        );
    }
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  recordCollectionOperation(
    database,
    input.supersedesSnapshotId ? "corrective_snapshot_captured" : "product_snapshot_captured",
    "product_snapshot",
    snapshotId,
    {
      sourceProductId,
      platform: input.platform,
      productId: input.captured.productId,
      supersedesSnapshotId: input.supersedesSnapshotId ?? null,
    },
    input.now,
  );
  return { sourceProductId, snapshotId, duplicate: false };
}

export function readSnapshotAsset(dataDir: string, storagePath: string): Uint8Array {
  return readFileSync(join(dataDir, storagePath));
}

function validateCapturedProduct(captured: CapturedProduct): void {
  if (!captured.title.text.trim()) {
    throw new CaptureValidationError("source_title_missing", "The source title is required.");
  }
  if (!captured.standardCategoryId) {
    throw new CaptureValidationError("standard_category_required", "Confirm a supported standard category before collection.");
  }
  if (!captured.variants.skus.some((sku) => sku.enabled && sku.sourceSkuId)) {
    throw new CaptureValidationError("sellable_sku_missing", "At least one identifiable sellable source SKU is required.");
  }
  if (!captured.mediaCandidates.some((media) => media.role === "main" && media.body.byteLength > 0)) {
    throw new CaptureValidationError("main_media_missing", "A verifiable main image is required.");
  }
}

function selectOriginalMedia(candidates: CapturedMediaCandidate[]) {
  const groups = new Map<
    string,
    { media: CapturedMediaCandidate; candidateIndexes: number[] }
  >();
  candidates.forEach((candidate, candidateIndex) => {
    const groupKey = candidate.logicalId ??
      (candidate.role === "main" ? "main" : `${candidate.role}:${candidate.url}`);
    const existing = groups.get(groupKey);
    if (!existing) {
      groups.set(groupKey, { media: candidate, candidateIndexes: [candidateIndex] });
      return;
    }
    existing.candidateIndexes.push(candidateIndex);
    if (candidate.width * candidate.height > existing.media.width * existing.media.height) {
      existing.media = candidate;
    }
  });
  return [...groups.values()].sort((left, right) =>
    left.media.role === "main" ? -1 : right.media.role === "main" ? 1 : 0,
  );
}

function selectPurchasePrice(
  captured: CapturedProduct,
  observedAt: string,
  evidenceRef: string,
) {
  const executable = captured.priceCandidates.filter((candidate) => candidate.executable);
  const nonDiscounted = executable.filter((candidate) => candidate.discounted === false);
  const candidates = nonDiscounted.length ? nonDiscounted : executable;
  if (!candidates.length) return undefined;
  const selected = candidates.reduce((highest, candidate) =>
    Number(candidate.amount) > Number(highest.amount) ? candidate : highest,
  );
  return {
    money: { amount: selected.amount, currency: selected.currency },
    basis: nonDiscounted.length ? "non_discounted_unit" : "highest_executable_unit",
    observedAt,
    evidenceRef,
  };
}

function storeAsset(
  dataDir: string,
  assetRef: string,
  kind: AssetRecord["kind"],
  mimeType: string,
  body: Uint8Array,
): AssetRecord {
  const hash = sha256(body);
  const storagePath = join("assets", hash.slice(0, 2), hash);
  const finalPath = join(dataDir, storagePath);
  if (!existsSync(finalPath)) {
    mkdirSync(join(dataDir, "staging"), { recursive: true });
    mkdirSync(join(dataDir, "assets", hash.slice(0, 2)), { recursive: true });
    const temporaryPath = join(dataDir, "staging", randomUUID());
    writeFileSync(temporaryPath, body);
    try {
      renameSync(temporaryPath, finalPath);
    } catch (error) {
      rmSync(temporaryPath, { force: true });
      if (!existsSync(finalPath)) throw error;
    }
  }
  return {
    assetRef,
    kind,
    sha256: hash,
    byteSize: body.byteLength,
    mimeType,
    storagePath,
  };
}

function normalizedAttributeCode(name: string): string | null {
  const normalized = name.toLowerCase();
  const mappings: Array<[RegExp, string]> = [
    [/material|材质/, "jewelry.material"],
    [/plating|镀层/, "jewelry.plating"],
    [/color|颜色/, "jewelry.color"],
    [/style|风格/, "jewelry.style"],
    [/shape|形状/, "jewelry.shape"],
    [/occasion|场合/, "jewelry.occasion"],
    [/closure|闭合/, "jewelry.closure"],
    [/size|尺寸/, "jewelry.size"],
    [/weight|重量/, "jewelry.weight"],
  ];
  return mappings.find(([pattern]) => pattern.test(normalized))?.[1] ?? null;
}

function normalizeVariantCode(code: string): string {
  const normalized = code
    .toLowerCase()
    .replace(/^variant\./, "")
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `variant.${normalized || "option"}`;
}

function extensionForMime(mimeType: string): string {
  return mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function createValidator() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  return ajv.compile(snapshotSchemaJson);
}
