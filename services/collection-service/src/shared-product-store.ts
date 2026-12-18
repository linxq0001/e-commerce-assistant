import { standardCategories } from "./standard-categories.js";
import { join } from "node:path";
import { productMediaDir, type AsyncServiceDatabase } from "@commerce/service-runtime";
import type { SourcePlatform } from "./browser-session.js";
import type { CollectedProduct } from "./collected-product-store.js";

interface SourceProductRow extends Record<string, unknown> {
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

interface CollectedResourceRow extends Record<string, unknown> {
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

interface CollectedEvidenceRow extends Record<string, unknown> {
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
  source_product_id AS "sourceProductId", platform,
  platform_product_id AS "platformProductId", canonical_url AS "canonicalUrl",
  submitted_url AS "submittedUrl", parser_version AS "parserVersion",
  source_category_json AS "sourceCategoryJson",
  standard_category_id AS "standardCategoryId",
  title_language AS "titleLanguage", title_text AS "titleText",
  attributes_json AS "attributesJson", variant_axes_json AS "variantAxesJson",
  skus_json AS "skusJson", purchase_price_json AS "purchasePriceJson",
  package_json AS "packageJson",
  quality_issues_json AS "qualityIssuesJson", collected_at AS "collectedAt",
  archived
`;

export async function listSharedProducts(
  database: AsyncServiceDatabase,
  filters: {
    poolView?: boolean;
    platform?: string | null;
    platformProductId?: string | null;
    standardCategoryId?: string | null;
    qualityIssue?: string | null;
    archived?: string | null;
    limit?: number;
    offset?: number;
  } = {},
) {
  const conditions: string[] = [];
  const values: Array<string | number> = [];
  if (filters.platform) {
    values.push(filters.platform);
    conditions.push(`platform = $${values.length}`);
  }
  if (filters.platformProductId != null) {
    values.push(filters.platformProductId);
    conditions.push(`platform_product_id = $${values.length}`);
  }
  if (filters.standardCategoryId) {
    values.push(filters.standardCategoryId);
    const exactParam = values.length;
    values.push(`${filters.standardCategoryId}.%`);
    const prefixParam = values.length;
    conditions.push(`(standard_category_id = $${exactParam} OR standard_category_id LIKE $${prefixParam})`);
  }
  if (filters.qualityIssue) {
    values.push(filters.qualityIssue);
    conditions.push(`EXISTS (
      SELECT 1 FROM jsonb_array_elements(quality_issues_json::jsonb) AS issue
      WHERE issue ->> 'code' = $${values.length}
    )`);
  }
  if (filters.archived === "true" || filters.archived === "false") {
    values.push(filters.archived === "true" ? 1 : 0);
    conditions.push(`archived = $${values.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const limitParam = values.length + 1;
  const offsetParam = values.length + 2;
  const rowOrder = "ctid";
  const rows = await database.query<SourceProductRow>(
    `
      SELECT ${productColumns}
      FROM source_products
      ${where}
      ORDER BY created_at DESC, ${rowOrder} DESC
      LIMIT $${limitParam} OFFSET $${offsetParam}
    `,
    [...values, filters.limit ?? 100, filters.offset ?? 0],
  );
  if (!rows.length) return [];
  const grouped = await readResources(database, rows.map(row => row.sourceProductId));
  return rows.map(row => toSharedProduct(row, grouped.get(row.sourceProductId) ?? [], filters.poolView));
}

export async function getSharedProduct(
  database: AsyncServiceDatabase,
  dataDir: string,
  sourceProductId: string,
) {
  const row = await database.queryOne<SourceProductRow>(
    `
      SELECT ${productColumns}
      FROM source_products WHERE source_product_id = $1
    `,
    [sourceProductId],
  );
  if (!row) return undefined;
  const grouped = await readResources(database, [sourceProductId]);
  const resources = (grouped.get(sourceProductId) ?? []).map(resource => ({
    ...resource,
    localPath: join(productMediaDir(dataDir), resource.storagePath),
  }));
  const evidence = await database.query<CollectedEvidenceRow>(
    `
      SELECT evidence_id AS "evidenceId", kind, source_url AS "sourceUrl",
        evidence_ref AS "evidenceRef", storage_path AS "storagePath",
        mime_type AS "mimeType", sha256, byte_size AS "byteSize"
      FROM collected_evidence WHERE source_product_id = $1
      ORDER BY evidence_id
    `,
    [sourceProductId],
  );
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

export async function getSharedProductResource(
  database: AsyncServiceDatabase,
  sourceProductId: string,
  resourceRef: string,
) {
  return await database.queryOne<{ storagePath: string; mimeType: string; kind: "image" | "video" }>(
    `
      SELECT storage_path AS "storagePath", mime_type AS "mimeType", kind
      FROM collected_resources
      WHERE source_product_id = $1 AND resource_ref = $2
    `,
    [sourceProductId, resourceRef],
  );
}

function toSharedProduct(row: SourceProductRow, files: CollectedResourceRow[], poolView = false) {
  const product = decodeProduct(row);
  const images = files.filter(({ kind }) => kind === "image");
  const videos = files.filter(({ kind }) => kind === "video");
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
    media: poolView && images[0] ? { resourceRef: images[0].resourceRef, width: images[0].width, height: images[0].height } : images[0] ?? null,
    resources: poolView ? [] : files,
    qualityIssues: poolView ? [] : product.qualityIssues,
    attributes: product.attributes,
    ...(poolView ? { standardCategoryLabel: standardCategories.find(c => c.id === product.standardCategoryId)?.label } : { skus: product.variants.skus }),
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

async function readResources(database: AsyncServiceDatabase, ids: string[]) {
  const files = await database.query<CollectedResourceRow & { sourceProductId: string }>(
    `
      SELECT source_product_id AS "sourceProductId", resource_id AS "resourceId", kind, role, skc_id AS "skcId",
        source_url AS "sourceUrl", resource_ref AS "resourceRef",
        storage_path AS "storagePath", mime_type AS "mimeType", sha256,
        byte_size AS "byteSize", width, height
      FROM collected_resources WHERE source_product_id IN (${ids.map((_, i) => `$${i + 1}`).join(", ")})
      ORDER BY source_product_id, kind, skc_id, resource_id
    `,
    ids,
  );
  const grouped = new Map<string, CollectedResourceRow[]>();
  for (const { sourceProductId, ...resource } of files) {
    const items = grouped.get(sourceProductId) ?? [];
    items.push(resource);
    grouped.set(sourceProductId, items);
  }
  return grouped;
}
