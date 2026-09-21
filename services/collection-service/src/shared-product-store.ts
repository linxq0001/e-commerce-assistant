import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { productMediaDir } from "@commerce/service-runtime";
import type { SourcePlatform } from "./browser-session.js";
import type { CollectedProduct } from "./collected-product-store.js";

interface SourceProductRow {
  sourceProductId: string;
  platform: SourcePlatform;
  platformProductId: string;
  canonicalUrl: string;
  submittedUrl: string;
  parserVersion: string;
  sourceCategoryJson: string | null;
  standardCategoryId: CollectedProduct["standardCategoryId"] | null;
  titleLanguage: string;
  titleText: string;
  attributesJson: string;
  variantAxesJson: string;
  skusJson: string;
  purchasePriceJson: string | null;
  packageJson: string | null;
  qualityIssuesJson: string;
  collectedAt: string;
  archived: number;
}

interface CollectedResourceRow {
  resourceId: string;
  kind: "image" | "video";
  role: string | null;
  skcId: string | null;
  sourceUrl: string;
  resourceRef: string;
  storagePath: string;
  mimeType: string;
  sha256: string;
  byteSize: number;
  width: number | null;
  height: number | null;
}

interface CollectedEvidenceRow {
  evidenceId: string;
  kind: "html" | "json" | "network-response" | "binary";
  sourceUrl: string;
  evidenceRef: string;
  storagePath: string;
  mimeType: string;
  sha256: string;
  byteSize: number;
}

const productColumns = `
  source_product_id AS sourceProductId, platform,
  platform_product_id AS platformProductId, canonical_url AS canonicalUrl,
  submitted_url AS submittedUrl, parser_version AS parserVersion,
  source_category_json AS sourceCategoryJson,
  standard_category_id AS standardCategoryId,
  title_language AS titleLanguage, title_text AS titleText,
  attributes_json AS attributesJson, variant_axes_json AS variantAxesJson,
  skus_json AS skusJson, purchase_price_json AS purchasePriceJson,
  package_json AS packageJson,
  quality_issues_json AS qualityIssuesJson, collected_at AS collectedAt,
  archived
`;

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
  const rows = database.prepare(`
    SELECT ${productColumns}
    FROM source_products
    WHERE (? IS NULL OR platform = ?)
      AND (? IS NULL OR standard_category_id = ? OR standard_category_id LIKE ? || '.%')
      AND (? IS NULL OR EXISTS (
        SELECT 1 FROM json_each(quality_issues_json) issue
        WHERE json_extract(issue.value, '$.code') = ?
      ))
      AND (? IS NULL OR archived = ?)
    ORDER BY created_at DESC, rowid DESC
    LIMIT ? OFFSET ?
  `).all(
    filters.platform ?? null,
    filters.platform ?? null,
    filters.standardCategoryId ?? null,
    filters.standardCategoryId ?? null,
    filters.standardCategoryId ?? null,
    filters.qualityIssue ?? null,
    filters.qualityIssue ?? null,
    filters.archived ?? null,
    filters.archived === "true" ? 1 : filters.archived === "false" ? 0 : null,
    filters.limit ?? 100,
    filters.offset ?? 0,
  ) as unknown as SourceProductRow[];
  return rows.map((row) => toSharedProduct(database, row));
}

export function getSharedProduct(
  database: DatabaseSync,
  dataDir: string,
  sourceProductId: string,
) {
  const row = database.prepare(`
    SELECT ${productColumns}
    FROM source_products WHERE source_product_id = ?
  `).get(sourceProductId) as SourceProductRow | undefined;
  if (!row) return undefined;
  const resources = readResources(database, sourceProductId).map((resource) => ({
    ...resource,
    localPath: join(productMediaDir(dataDir), resource.storagePath),
  }));
  const evidence = database.prepare(`
    SELECT evidence_id AS evidenceId, kind, source_url AS sourceUrl,
      evidence_ref AS evidenceRef, storage_path AS storagePath,
      mime_type AS mimeType, sha256, byte_size AS byteSize
    FROM collected_evidence WHERE source_product_id = ?
    ORDER BY evidence_id
  `).all(sourceProductId) as unknown as CollectedEvidenceRow[];
  const product = decodeProduct(row);
  return {
    sourceProductId: row.sourceProductId,
    archived: Boolean(row.archived),
    ...product,
    // 发布服务按顶层 sourceCategory 读取来源类目，这里同时保留 source 里的副本。
    ...(product.source.sourceCategory ? { sourceCategory: product.source.sourceCategory } : {}),
    resources,
    evidence,
  };
}

export function getSharedProductResource(
  database: DatabaseSync,
  sourceProductId: string,
  resourceRef: string,
) {
  return database.prepare(`
    SELECT storage_path AS storagePath, mime_type AS mimeType, kind
    FROM collected_resources
    WHERE source_product_id = ? AND resource_ref = ?
  `).get(sourceProductId, resourceRef) as
    | { storagePath: string; mimeType: string; kind: "image" | "video" }
    | undefined;
}

function toSharedProduct(database: DatabaseSync, row: SourceProductRow) {
  const product = decodeProduct(row);
  const resources = readResources(database, row.sourceProductId);
  const images = resources.filter(({ kind }) => kind === "image");
  const videos = resources.filter(({ kind }) => kind === "video");
  return {
    sourceProductId: row.sourceProductId,
    archived: Boolean(row.archived),
    source: product.source,
    standardCategoryId: product.standardCategoryId,
    title: product.title,
    purchasePrice: product.purchasePrice,
    package: product.package ?? null,
    skuCount: product.variants.skus.length,
    imageCount: images.length,
    videoCount: videos.length,
    media: images[0] ?? null,
    resources,
    qualityIssues: product.qualityIssues,
    attributes: product.attributes,
    skus: product.variants.skus,
    collectedAt: product.collectedAt,
  };
}

function decodeProduct(row: SourceProductRow): CollectedProduct {
  return {
    source: {
      platform: row.platform,
      productId: row.platformProductId,
      canonicalUrl: row.canonicalUrl,
      submittedUrl: row.submittedUrl,
      parserVersion: row.parserVersion,
      ...(row.sourceCategoryJson
        ? { sourceCategory: JSON.parse(row.sourceCategoryJson) }
        : {}),
    },
    ...(row.standardCategoryId
      ? { standardCategoryId: row.standardCategoryId }
      : {}),
    title: { language: row.titleLanguage, text: row.titleText },
    attributes: JSON.parse(row.attributesJson),
    variants: {
      axes: JSON.parse(row.variantAxesJson),
      skus: JSON.parse(row.skusJson),
    },
    purchasePrice: row.purchasePriceJson
      ? JSON.parse(row.purchasePriceJson)
      : null,
    ...(row.packageJson ? { package: JSON.parse(row.packageJson) } : {}),
    qualityIssues: JSON.parse(row.qualityIssuesJson),
    collectedAt: row.collectedAt,
  };
}

function readResources(database: DatabaseSync, sourceProductId: string) {
  return database.prepare(`
    SELECT resource_id AS resourceId, kind, role, skc_id AS skcId,
      source_url AS sourceUrl, resource_ref AS resourceRef,
      storage_path AS storagePath, mime_type AS mimeType, sha256,
      byte_size AS byteSize, width, height
    FROM collected_resources WHERE source_product_id = ?
    ORDER BY kind, skc_id, resource_id
  `).all(sourceProductId) as unknown as CollectedResourceRow[];
}
