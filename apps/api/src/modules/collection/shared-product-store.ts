import { join } from "node:path";
import type { SchemaDatabase } from "../../db/schema-db.js";
import type { CollectedProduct } from "./collected-product-store.js";
import { productMediaDir } from "./media-helpers.js";
import type { PackageParameters } from "./package-parameters.js";
import { standardCategories } from "./standard-categories.js";
import type { SourcePlatform } from "./types.js";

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
  database: SchemaDatabase,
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
    conditions.push(
      `(standard_category_id = $${exactParam} OR standard_category_id LIKE $${prefixParam})`,
    );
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
  const limit = filters.limit ?? 100;
  const offset = filters.offset ?? 0;
  if (filters.poolView) {
    return await listSharedProductsPoolView(database, where, values, limit, offset);
  }
  const limitParam = values.length + 1;
  const offsetParam = values.length + 2;
  const rows = await database.query<SourceProductRow>(
    `
      SELECT ${productColumns}
      FROM source_products
      ${where}
      ORDER BY created_at DESC, source_product_id DESC
      LIMIT $${limitParam} OFFSET $${offsetParam}
    `,
    [...values, limit, offset],
  );
  if (!rows.length) return [];
  const grouped = await readResources(
    database,
    rows.map((row) => row.sourceProductId),
  );
  return rows.map((row) => toSharedProduct(row, grouped.get(row.sourceProductId) ?? [], false));
}

async function listSharedProductsPoolView(
  database: SchemaDatabase,
  where: string,
  values: Array<string | number>,
  limit: number,
  offset: number,
) {
  const limitParam = values.length + 1;
  const offsetParam = values.length + 2;
  const rows = await database.query<{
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
    purchasePriceJson: string | null;
    packageJson: string | null;
    collectedAt: string;
    archived: number;
    skuCount: number | string;
    productCategoryAttr: string | null;
  }>(
    `
      SELECT
        source_product_id AS "sourceProductId",
        platform,
        platform_product_id AS "platformProductId",
        canonical_url AS "canonicalUrl",
        submitted_url AS "submittedUrl",
        parser_version AS "parserVersion",
        source_category_json AS "sourceCategoryJson",
        standard_category_id AS "standardCategoryId",
        title_language AS "titleLanguage",
        title_text AS "titleText",
        purchase_price_json AS "purchasePriceJson",
        package_json AS "packageJson",
        collected_at AS "collectedAt",
        archived,
        jsonb_array_length(skus_json::jsonb) AS "skuCount",
        (
          SELECT attr ->> 'value'
          FROM jsonb_array_elements(attributes_json::jsonb) AS attr
          WHERE attr ->> 'name' = '产品类别'
          LIMIT 1
        ) AS "productCategoryAttr"
      FROM source_products
      ${where}
      ORDER BY created_at DESC, source_product_id DESC
      LIMIT $${limitParam} OFFSET $${offsetParam}
    `,
    [...values, limit, offset],
  );
  if (!rows.length) return [];

  const ids = rows.map((row) => row.sourceProductId);
  const placeholders = ids.map((_, index) => `$${index + 1}`).join(", ");
  const [countsRows, firstImagesRows] = await Promise.all([
    database.query<{
      sourceProductId: string;
      imageCount: number | string;
      videoCount: number | string;
    }>(
      `
        SELECT
          source_product_id AS "sourceProductId",
          COUNT(*) FILTER (WHERE kind = 'image')::int AS "imageCount",
          COUNT(*) FILTER (WHERE kind = 'video')::int AS "videoCount"
        FROM collected_resources
        WHERE source_product_id IN (${placeholders})
        GROUP BY source_product_id
      `,
      ids,
    ),
    database.query<{
      sourceProductId: string;
      resourceRef: string;
      width: number | null;
      height: number | null;
    }>(
      `
        SELECT DISTINCT ON (source_product_id)
          source_product_id AS "sourceProductId",
          resource_ref AS "resourceRef",
          width,
          height
        FROM collected_resources
        WHERE source_product_id IN (${placeholders}) AND kind = 'image'
        ORDER BY source_product_id, skc_id, resource_id
      `,
      ids,
    ),
  ]);

  const countsById = new Map(countsRows.map((row) => [row.sourceProductId, row]));
  const imageById = new Map(firstImagesRows.map((row) => [row.sourceProductId, row]));

  return rows.map((row) => {
    const counts = countsById.get(row.sourceProductId);
    const firstImage = imageById.get(row.sourceProductId);
    return {
      sourceProductId: row.sourceProductId,
      archived: Boolean(row.archived),
      source: {
        platform: row.platform,
        productId: row.platformProductId,
        canonicalUrl: row.canonicalUrl,
        submittedUrl: row.submittedUrl,
        parserVersion: row.parserVersion,
        ...(row.sourceCategoryJson
          ? { sourceCategory: JSON.parse(row.sourceCategoryJson) as unknown }
          : {}),
      },
      ...(row.standardCategoryId ? { standardCategoryId: row.standardCategoryId } : {}),
      title: { language: row.titleLanguage, text: row.titleText },
      purchasePrice: row.purchasePriceJson ? (JSON.parse(row.purchasePriceJson) as unknown) : null,
      package: row.packageJson ? (JSON.parse(row.packageJson) as unknown) : null,
      skuCount: Number(row.skuCount ?? 0),
      imageCount: Number(counts?.imageCount ?? 0),
      videoCount: Number(counts?.videoCount ?? 0),
      media: firstImage
        ? {
            resourceRef: firstImage.resourceRef,
            width: firstImage.width,
            height: firstImage.height,
          }
        : null,
      resources: [],
      qualityIssues: [],
      attributes: row.productCategoryAttr
        ? [{ name: "产品类别", value: row.productCategoryAttr }]
        : [],
      standardCategoryLabel: standardCategories.find((c) => c.id === row.standardCategoryId)?.label,
      collectedAt: row.collectedAt,
    };
  });
}

export interface SharedProductSummaryRecord {
  sourceProductId: string;
  source: {
    platform: SourcePlatform;
    productId: string;
    canonicalUrl: string;
  };
  title: {
    text: string;
  };
  purchasePrice: CollectedProduct["purchasePrice"];
  mainImageResourceRef: string | null;
}

export async function listSharedProductSummaries(
  database: SchemaDatabase,
  sourceProductIds: string[],
): Promise<SharedProductSummaryRecord[]> {
  const uniqueIds = [...new Set(sourceProductIds.map((id) => id.trim()).filter(Boolean))];
  if (!uniqueIds.length) return [];

  const placeholders = uniqueIds.map((_, index) => `$${index + 1}`).join(", ");
  const [rows, imageRows] = await Promise.all([
    database.query<{
      sourceProductId: string;
      platform: SourcePlatform;
      platformProductId: string;
      canonicalUrl: string;
      titleText: string;
      purchasePriceJson: string | null;
    }>(
      `
        SELECT
          source_product_id AS "sourceProductId",
          platform,
          platform_product_id AS "platformProductId",
          canonical_url AS "canonicalUrl",
          title_text AS "titleText",
          purchase_price_json AS "purchasePriceJson"
        FROM source_products
        WHERE source_product_id IN (${placeholders})
      `,
      uniqueIds,
    ),
    database.query<{
      sourceProductId: string;
      resourceRef: string;
    }>(
      `
        SELECT DISTINCT ON (source_product_id)
          source_product_id AS "sourceProductId",
          resource_ref AS "resourceRef"
        FROM collected_resources
        WHERE source_product_id IN (${placeholders}) AND kind = 'image'
        ORDER BY source_product_id, CASE WHEN role = 'main' THEN 0 ELSE 1 END, resource_id
      `,
      uniqueIds,
    ),
  ]);

  const rowById = new Map(rows.map((row) => [row.sourceProductId, row]));
  const imageById = new Map(imageRows.map((row) => [row.sourceProductId, row.resourceRef]));

  const summaries: SharedProductSummaryRecord[] = [];
  for (const id of uniqueIds) {
    const row = rowById.get(id);
    if (!row) continue;
    summaries.push({
      sourceProductId: row.sourceProductId,
      source: {
        platform: row.platform,
        productId: row.platformProductId,
        canonicalUrl: row.canonicalUrl,
      },
      title: {
        text: row.titleText,
      },
      purchasePrice: row.purchasePriceJson
        ? (JSON.parse(row.purchasePriceJson) as CollectedProduct["purchasePrice"])
        : null,
      mainImageResourceRef: imageById.get(row.sourceProductId) ?? null,
    });
  }
  return summaries;
}

export async function getSharedProduct(
  database: SchemaDatabase,
  dataDir: string,
  sourceProductId: string,
) {
  const row = await database.queryOne<SourceProductRow>(
    `SELECT ${productColumns} FROM source_products WHERE source_product_id = $1`,
    [sourceProductId],
  );
  if (!row) return undefined;
  const grouped = await readResources(database, [sourceProductId]);
  const resources = (grouped.get(sourceProductId) ?? []).map((resource) => ({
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
    ...(product.source.sourceCategory ? { sourceCategory: product.source.sourceCategory } : {}),
    resources,
    evidence,
  };
}

export async function getSharedProductResource(
  database: SchemaDatabase,
  sourceProductId: string,
  resourceRef: string,
) {
  return await database.queryOne<{
    storagePath: string;
    mimeType: string;
    kind: "image" | "video";
    sourceUrl: string | null;
  }>(
    `
      SELECT storage_path AS "storagePath", mime_type AS "mimeType", kind, source_url AS "sourceUrl"
      FROM collected_resources
      WHERE source_product_id = $1 AND resource_ref = $2
    `,
    [sourceProductId, resourceRef],
  );
}

function toSharedProduct(
  row: SourceProductRow,
  files: CollectedResourceRow[],
  poolView = false,
) {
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
    media:
      poolView && images[0]
        ? {
            resourceRef: images[0].resourceRef,
            width: images[0].width,
            height: images[0].height,
          }
        : (images[0] ?? null),
    resources: poolView ? [] : files,
    qualityIssues: poolView ? [] : product.qualityIssues,
    attributes: product.attributes,
    ...(poolView
      ? {
          standardCategoryLabel: standardCategories.find(
            (c) => c.id === product.standardCategoryId,
          )?.label,
        }
      : { skus: product.variants.skus }),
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
        ? {
            sourceCategory: JSON.parse(row.sourceCategoryJson) as NonNullable<
              CollectedProduct["source"]["sourceCategory"]
            >,
          }
        : {}),
    },
    ...(row.standardCategoryId ? { standardCategoryId: row.standardCategoryId } : {}),
    title: { language: row.titleLanguage, text: row.titleText },
    attributes: JSON.parse(row.attributesJson) as CollectedProduct["attributes"],
    variants: {
      axes: JSON.parse(row.variantAxesJson) as CollectedProduct["variants"]["axes"],
      skus: JSON.parse(row.skusJson) as CollectedProduct["variants"]["skus"],
    },
    purchasePrice: row.purchasePriceJson
      ? (JSON.parse(row.purchasePriceJson) as CollectedProduct["purchasePrice"])
      : null,
    ...(row.packageJson
      ? { package: JSON.parse(row.packageJson) as PackageParameters }
      : {}),
    qualityIssues: JSON.parse(row.qualityIssuesJson) as CollectedProduct["qualityIssues"],
    collectedAt: row.collectedAt,
  };
}

async function readResources(database: SchemaDatabase, ids: string[]) {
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
