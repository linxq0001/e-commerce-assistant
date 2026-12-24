import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { productMediaDir, type AsyncServiceDatabase } from "@commerce/service-runtime";
import type {
  CapturedMediaCandidate,
  CapturedProduct,
  CapturedVideoCandidate,
  SourcePlatform,
} from "./browser-session.js";
import type { PackageParameters } from "./package-parameters.js";
import { recordCollectionOperation } from "./operation-log.js";

export class CollectionValidationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export interface PersistCollectedProductInput {
  itemId?: string;
  platform: SourcePlatform;
  submittedUrl: string;
  parserVersion: string;
  captured: CapturedProduct;
  now: Date;
  replaceSourceProductId?: string;
}

export interface CollectedProduct {
  source: {
    platform: SourcePlatform;
    productId: string;
    canonicalUrl: string;
    submittedUrl: string;
    parserVersion: string;
    sourceCategory?: NonNullable<CapturedProduct["sourceCategory"]>;
  };
  standardCategoryId?: NonNullable<CapturedProduct["standardCategoryId"]>;
  title: CapturedProduct["title"];
  attributes: CapturedProduct["attributes"];
  variants: {
    axes: CapturedProduct["variants"]["axes"];
    skus: Array<{
      sourceSkuId: string;
      enabled: boolean;
      selections: CapturedProduct["variants"]["skus"][number]["selections"];
      imageResourceIds: string[];
      package?: PackageParameters;
    }>;
  };
  purchasePrice: {
    money: { amount: string; currency: string };
    basis: "non_discounted_unit" | "highest_executable_unit";
    observedAt: string;
  } | null;
  package?: PackageParameters;
  qualityIssues: Array<{
    code: "original_media_low_resolution";
    severity: "warning";
    message: string;
    resourceId: string;
  }>;
  collectedAt: string;
}

interface StoredResource {
  resourceId: string;
  kind: "image" | "video";
  role: CapturedMediaCandidate["role"] | null;
  skcId: string | null;
  sourceUrl: string;
  resourceRef: string;
  storagePath: string;
  mimeType: string;
  sha256: string;
  byteSize: number;
  width: number | null;
  height: number | null;
  candidateIndexes: number[];
}

interface StoredEvidence {
  evidenceId: string;
  kind: "html" | "json" | "network-response" | "binary";
  sourceUrl: string;
  evidenceRef: string;
  storagePath: string;
  mimeType: string;
  sha256: string;
  byteSize: number;
}

export async function persistCollectedProduct(
  database: AsyncServiceDatabase,
  dataDir: string,
  input: PersistCollectedProductInput,
): Promise<{ sourceProductId: string; duplicate: boolean }> {
  validateCapturedProduct(input.captured);
  const existing = await database.queryOne<{ sourceProductId: string }>(
    `
      SELECT source_product_id AS "sourceProductId"
      FROM source_products WHERE platform = $1 AND platform_product_id = $2
    `,
    [input.platform, input.captured.productId],
  );
  if (existing && !input.replaceSourceProductId) {
    return { sourceProductId: existing.sourceProductId, duplicate: true };
  }
  if (input.replaceSourceProductId && existing?.sourceProductId !== input.replaceSourceProductId) {
    throw new CollectionValidationError(
      "corrective_collection_conflict",
      "The collected product changed before recollection completed.",
    );
  }

  const sourceProductId = input.replaceSourceProductId ?? randomUUID();
  // 商品图片和视频落在媒体根目录；浏览器 Profile 等运行状态仍留在服务数据目录。
  const mediaDir = productMediaDir(dataDir);
  const images = selectOriginalImages(input.captured.mediaCandidates).map(
    ({ media, candidateIndexes }, index) => storeImage(
      mediaDir, sourceProductId, media, candidateIndexes, index,
    ),
  );
  const videos = selectVideos(input.captured.videoCandidates ?? []).map(
    (video, index) => storeVideo(mediaDir, sourceProductId, video, index),
  );
  const resources = [...images, ...videos];
  const evidence = storeEvidence(mediaDir, sourceProductId, input.captured);
  const timestamp = input.now.toISOString();
  const imageIdByCandidateIndex = new Map<number, string>();
  for (const image of images) {
    for (const index of image.candidateIndexes) imageIdByCandidateIndex.set(index, image.resourceId);
  }
  const product: CollectedProduct = {
    source: {
      platform: input.platform,
      productId: input.captured.productId,
      canonicalUrl: input.captured.canonicalUrl,
      submittedUrl: input.submittedUrl,
      parserVersion: input.parserVersion,
      ...(input.captured.sourceCategory ? { sourceCategory: input.captured.sourceCategory } : {}),
    },
    ...(input.captured.standardCategoryId
      ? { standardCategoryId: input.captured.standardCategoryId }
      : {}),
    title: input.captured.title,
    attributes: input.captured.attributes,
    variants: {
      axes: input.captured.variants.axes,
      skus: input.captured.variants.skus.map((sku) => ({
        sourceSkuId: sku.sourceSkuId,
        enabled: sku.enabled,
        selections: sku.selections,
        ...(sku.package ? { package: sku.package } : {}),
        imageResourceIds: sku.mediaCandidateIndexes
          ? [...new Set(sku.mediaCandidateIndexes.flatMap(
              (index) => imageIdByCandidateIndex.get(index) ?? [],
            ))]
          : [],
      })),
    },
    purchasePrice: selectPurchasePrice(input.captured, timestamp),
    ...(input.captured.package ? { package: input.captured.package } : {}),
    qualityIssues: images.flatMap((image, index) =>
      (image.width ?? 0) < 1_000 || (image.height ?? 0) < 1_000
        ? [{
            code: "original_media_low_resolution",
            severity: "warning",
            message: `Original image ${index + 1} is below target resolution requirements.`,
            resourceId: image.resourceId,
          }]
        : []),
    collectedAt: timestamp,
  };
  const previousPaths = input.replaceSourceProductId
    ? (await database.query<{ storagePath: string }>(
        `
          SELECT storage_path AS "storagePath" FROM collected_resources
          WHERE source_product_id = $1
          UNION ALL
          SELECT storage_path AS "storagePath" FROM collected_evidence
          WHERE source_product_id = $2
        `,
        [sourceProductId, sourceProductId],
      )).map(({ storagePath }) => storagePath)
    : [];

  await database.transaction(async (tx) => {
    if (existing) {
      await tx.execute(
        `
          UPDATE source_products SET
            canonical_url = $1, submitted_url = $2, parser_version = $3,
            source_category_json = $4, standard_category_id = $5,
            title_language = $6, title_text = $7, attributes_json = $8,
            variant_axes_json = $9, skus_json = $10, purchase_price_json = $11,
            package_json = $12, quality_issues_json = $13, collected_at = $14, updated_at = $15
          WHERE source_product_id = $16
        `,
        [...productValues(product), timestamp, sourceProductId],
      );
      await tx.execute("DELETE FROM collected_resources WHERE source_product_id = $1", [sourceProductId]);
      await tx.execute("DELETE FROM collected_evidence WHERE source_product_id = $1", [sourceProductId]);
    } else {
      await tx.execute(
        `
          INSERT INTO source_products (
            source_product_id, platform, platform_product_id, canonical_url,
            submitted_url, parser_version, source_category_json,
            standard_category_id, title_language, title_text, attributes_json,
            variant_axes_json, skus_json, purchase_price_json,
            package_json, quality_issues_json, collected_at, archived, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 0, $18, $19)
        `,
        [
          sourceProductId, input.platform, input.captured.productId,
          ...productValues(product), timestamp, timestamp,
        ],
      );
    }
    const insertResourceSql = `
      INSERT INTO collected_resources (
        source_product_id, resource_id, kind, role, skc_id, source_url,
        resource_ref, storage_path, mime_type, sha256, byte_size, width, height
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
    `;
    for (const resource of resources) {
      await tx.execute(insertResourceSql, [
        sourceProductId, resource.resourceId, resource.kind, resource.role,
        resource.skcId, resource.sourceUrl, resource.resourceRef,
        resource.storagePath, resource.mimeType, resource.sha256,
        resource.byteSize, resource.width, resource.height,
      ]);
    }
    await tx.execute(
      `
        INSERT INTO collected_evidence (
          source_product_id, evidence_id, kind, source_url, evidence_ref,
          storage_path, mime_type, sha256, byte_size
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `,
      [
        sourceProductId, evidence.evidenceId, evidence.kind, evidence.sourceUrl,
        evidence.evidenceRef, evidence.storagePath, evidence.mimeType,
        evidence.sha256, evidence.byteSize,
      ],
    );
    if (input.itemId) {
      await tx.execute(
        `
          UPDATE collection_items
          SET platform_product_id = $1, canonical_url = $2, status = 'succeeded',
            source_product_id = $3, error_code = NULL, error_detail = NULL,
            updated_at = $4 WHERE item_id = $5
        `,
        [
          input.captured.productId, input.captured.canonicalUrl,
          sourceProductId, timestamp, input.itemId,
        ],
      );
    }
  });

  const currentPaths = new Set([
    ...resources.map(({ storagePath }) => storagePath),
    evidence.storagePath,
  ]);
  for (const storagePath of previousPaths) {
    if (!currentPaths.has(storagePath)) rmSync(join(mediaDir, storagePath), { force: true });
  }
  await recordCollectionOperation(
    database,
    existing ? "product_recollected" : "product_collected",
    "source_product",
    sourceProductId,
    {
      platform: input.platform,
      productId: input.captured.productId,
      imageCount: images.length,
      videoCount: videos.length,
    },
    input.now,
  );
  if (process.env.COLLECTION_SERVICE_REMOTE_DB_URL?.trim()) {
    const files = [...currentPaths].map((storagePath) => ({
      storagePath,
      body: readFileSync(join(mediaDir, storagePath)),
    }));
    await syncCollectedMediaToRemote(files);
  }
  return { sourceProductId, duplicate: false };
}

function productValues(product: CollectedProduct) {
  return [
    product.source.canonicalUrl,
    product.source.submittedUrl,
    product.source.parserVersion,
    product.source.sourceCategory
      ? JSON.stringify(product.source.sourceCategory)
      : null,
    product.standardCategoryId ?? null,
    product.title.language,
    product.title.text,
    JSON.stringify(product.attributes),
    JSON.stringify(product.variants.axes),
    JSON.stringify(product.variants.skus),
    product.purchasePrice ? JSON.stringify(product.purchasePrice) : null,
    product.package ? JSON.stringify(product.package) : null,
    JSON.stringify(product.qualityIssues),
    product.collectedAt,
  ];
}

export function writeCollectedMediaBlob(
  dataDir: string,
  storagePath: string,
  body: Uint8Array,
): { storagePath: string; byteSize: number } {
  const trimmed = storagePath.trim();
  if (!trimmed || trimmed.includes("\\") || trimmed.startsWith("/") || !trimmed.startsWith("resources/")) {
    throw new CollectionValidationError("invalid_storage_path", "Invalid media storage path.");
  }
  const mediaDir = resolve(productMediaDir(dataDir));
  const finalPath = resolve(mediaDir, trimmed);
  if (!finalPath.startsWith(mediaDir + sep)) {
    throw new CollectionValidationError("invalid_storage_path", "Invalid media storage path.");
  }
  if (!existsSync(finalPath)) {
    mkdirSync(dirname(finalPath), { recursive: true });
    const temporaryPath = join(mediaDir, "staging", randomUUID());
    mkdirSync(dirname(temporaryPath), { recursive: true });
    writeFileSync(temporaryPath, body);
    try {
      renameSync(temporaryPath, finalPath);
    } catch (error) {
      rmSync(temporaryPath, { force: true });
      if (!existsSync(finalPath)) throw error;
    }
  }
  return { storagePath: trimmed, byteSize: body.byteLength };
}

export async function syncCollectedMediaToRemote(
  files: Array<{ storagePath: string; body: Uint8Array }>,
  options: {
    baseUrl?: string;
    token?: string;
    internalToken?: string;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<number> {
  if (files.length === 0) return 0;
  const resolvedBaseUrl = options.baseUrl?.trim()
    || process.env.COLLECTION_SERVICE_REMOTE_DB_URL?.trim()
    || "";
  if (!resolvedBaseUrl) return 0;

  const endpoint = `${resolvedBaseUrl.replace(/\/+$/, "")}/v1/internal/media-cache`;
  const token = options.token ?? process.env.COLLECTION_SERVICE_TOKEN?.trim() ?? "";
  const internalToken = options.internalToken ?? process.env.INTERNAL_API_TOKEN?.trim() ?? "";
  const fetchImpl = options.fetchImpl ?? fetch;

  const maxBatchBytes = 12 * 1024 * 1024;
  let uploaded = 0;
  let batch: Array<{ storagePath: string; base64: string }> = [];
  let batchBytes = 0;

  const flush = async () => {
    if (batch.length === 0) return;
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        ...(internalToken ? { "x-internal-token": internalToken } : {}),
        "content-type": "application/json",
      },
      body: JSON.stringify({ items: batch }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new CollectionValidationError(
        "remote_media_sync_failed",
        `Failed to upload collected media to server (${response.status}): ${detail.slice(0, 200)}`,
      );
    }
    uploaded += batch.length;
    batch = [];
    batchBytes = 0;
  };

  for (const file of files) {
    if (batch.length >= 20 || (batch.length > 0 && batchBytes + file.body.byteLength > maxBatchBytes)) {
      await flush();
    }
    batch.push({
      storagePath: file.storagePath,
      base64: Buffer.from(file.body).toString("base64"),
    });
    batchBytes += file.body.byteLength;
  }
  await flush();
  return uploaded;
}

export function readCollectedResource(dataDir: string, storagePath: string): Uint8Array {
  return readFileSync(join(productMediaDir(dataDir), storagePath));
}

export async function readOrFetchCollectedResource(
  dataDir: string,
  storagePath: string,
  sourceUrl?: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<Uint8Array> {
  try {
    return readCollectedResource(dataDir, storagePath);
  } catch (readError) {
    const trimmedUrl = sourceUrl?.trim();
    let parsedUrl: URL;
    try {
      if (!trimmedUrl) throw readError;
      parsedUrl = new URL(trimmedUrl);
    } catch {
      throw readError;
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw readError;
    }

    const response = await fetchImpl(parsedUrl.href, {
      signal: AbortSignal.timeout(15_000),
      headers: {
        "user-agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        accept: "image/*,video/*,*/*;q=0.8",
      },
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch collected resource (${response.status}).`);
    }
    const body = new Uint8Array(await response.arrayBuffer());
    if (body.byteLength === 0) {
      throw new Error("Fetched collected resource is empty.");
    }

    const mediaDir = resolve(productMediaDir(dataDir));
    const finalPath = resolve(mediaDir, storagePath);
    if (finalPath !== mediaDir && finalPath.startsWith(`${mediaDir}${sep}`) && !existsSync(finalPath)) {
      const temporaryPath = join(mediaDir, "staging", randomUUID());
      try {
        mkdirSync(dirname(finalPath), { recursive: true });
        mkdirSync(dirname(temporaryPath), { recursive: true });
        writeFileSync(temporaryPath, body);
        renameSync(temporaryPath, finalPath);
      } catch {
        rmSync(temporaryPath, { force: true });
      }
    }
    return body;
  }
}

function validateCapturedProduct(captured: CapturedProduct): void {
  if (!captured.title.text.trim()) {
    throw new CollectionValidationError("source_title_missing", "The source title is required.");
  }
  if (!captured.variants.skus.some((sku) => sku.enabled && sku.sourceSkuId)) {
    throw new CollectionValidationError(
      "sellable_sku_missing",
      "At least one identifiable sellable source SKU is required.",
    );
  }
  if (!captured.mediaCandidates.some(
    (media) => media.role === "main" && media.body.byteLength > 0,
  )) {
    throw new CollectionValidationError("main_media_missing", "A verifiable main image is required.");
  }
}

function selectOriginalImages(candidates: CapturedMediaCandidate[]) {
  const groups = new Map<string, {
    media: CapturedMediaCandidate;
    candidateIndexes: number[];
  }>();
  candidates.forEach((candidate, candidateIndex) => {
    const groupKey = `${candidate.skcId ?? "unassigned"}:${sha256(candidate.body)}`;
    const existing = groups.get(groupKey);
    if (!existing) {
      groups.set(groupKey, { media: candidate, candidateIndexes: [candidateIndex] });
      return;
    }
    existing.candidateIndexes.push(candidateIndex);
    const candidateIsMain = candidate.role === "main";
    const existingIsMain = existing.media.role === "main";
    if ((candidateIsMain && !existingIsMain) ||
      candidate.width * candidate.height > existing.media.width * existing.media.height) {
      existing.media = candidate;
    }
  });
  return [...groups.values()].sort((left, right) =>
    left.media.role === "main" ? -1 : right.media.role === "main" ? 1 : 0,
  );
}

function selectVideos(videos: CapturedVideoCandidate[]): CapturedVideoCandidate[] {
  return [...new Map(videos.map((video) => [
    `${video.skcId ?? "unassigned"}:${sha256(video.body)}`,
    video,
  ])).values()];
}

function storeImage(
  mediaDir: string,
  sourceProductId: string,
  media: CapturedMediaCandidate,
  candidateIndexes: number[],
  index: number,
): StoredResource {
  const extension = media.mimeType === "image/png"
    ? "png"
    : media.mimeType === "image/webp" ? "webp" : "jpg";
  return storeResource(mediaDir, sourceProductId, {
    resourceId: `image-${index + 1}`,
    kind: "image",
    role: media.role,
    skcId: media.skcId ?? null,
    sourceUrl: media.url,
    mimeType: media.mimeType,
    body: media.body,
    extension,
    width: media.width,
    height: media.height,
    candidateIndexes,
  });
}

function storeVideo(
  mediaDir: string,
  sourceProductId: string,
  video: CapturedVideoCandidate,
  index: number,
): StoredResource {
  return storeResource(mediaDir, sourceProductId, {
    resourceId: `video-${index + 1}`,
    kind: "video",
    role: null,
    skcId: video.skcId ?? null,
    sourceUrl: video.url,
    mimeType: video.mimeType,
    body: video.body,
    extension: video.mimeType === "video/webm" ? "webm" : "mp4",
    width: null,
    height: null,
    candidateIndexes: [],
  });
}

function storeEvidence(
  mediaDir: string,
  sourceProductId: string,
  captured: CapturedProduct,
): StoredEvidence {
  const hash = sha256(captured.rawEvidence);
  const extension = evidenceExtension(captured.rawEvidenceExtension);
  const evidenceRef = `evidence/${hash}.${extension}`;
  const storagePath = `resources/${sourceProductId}/${evidenceRef}`;
  const finalPath = join(mediaDir, storagePath);
  if (!existsSync(finalPath)) {
    mkdirSync(dirname(finalPath), { recursive: true });
    // 暂存目录与最终文件必须同一卷，rename 才是原子的；媒体根目录搬到别的磁盘时也成立。
    const temporaryPath = join(mediaDir, "staging", randomUUID());
    mkdirSync(dirname(temporaryPath), { recursive: true });
    writeFileSync(temporaryPath, captured.rawEvidence);
    try {
      renameSync(temporaryPath, finalPath);
    } catch (error) {
      rmSync(temporaryPath, { force: true });
      if (!existsSync(finalPath)) throw error;
    }
  }
  return {
    evidenceId: "evidence-1",
    kind: captured.rawEvidenceKind ?? "binary",
    sourceUrl: captured.canonicalUrl,
    evidenceRef,
    storagePath,
    mimeType: captured.rawEvidenceMimeType ?? "application/octet-stream",
    sha256: hash,
    byteSize: captured.rawEvidence.byteLength,
  };
}

function evidenceExtension(extension: string | undefined): string {
  return extension && /^(?:html|json|bin)$/i.test(extension) ? extension.toLowerCase() : "bin";
}

function storeResource(
  mediaDir: string,
  sourceProductId: string,
  input: {
    resourceId: string;
    kind: "image" | "video";
    role: CapturedMediaCandidate["role"] | null;
    skcId: string | null;
    sourceUrl: string;
    mimeType: string;
    body: Uint8Array;
    extension: string;
    width: number | null;
    height: number | null;
    candidateIndexes: number[];
  },
): StoredResource {
  const hash = sha256(input.body);
  const skc = skcDirectory(input.skcId);
  const resourceRef = `skc/${skc}/${input.kind === "image" ? "images" : "videos"}/${hash}.${input.extension}`;
  const storagePath = `resources/${sourceProductId}/${resourceRef}`;
  const finalPath = join(mediaDir, storagePath);
  if (!existsSync(finalPath)) {
    mkdirSync(dirname(finalPath), { recursive: true });
    const temporaryPath = join(mediaDir, "staging", randomUUID());
    mkdirSync(dirname(temporaryPath), { recursive: true });
    writeFileSync(temporaryPath, input.body);
    try {
      renameSync(temporaryPath, finalPath);
    } catch (error) {
      rmSync(temporaryPath, { force: true });
      if (!existsSync(finalPath)) throw error;
    }
  }
  return {
    resourceId: input.resourceId,
    kind: input.kind,
    role: input.role,
    skcId: input.skcId,
    sourceUrl: input.sourceUrl,
    resourceRef,
    storagePath,
    mimeType: input.mimeType,
    sha256: hash,
    byteSize: input.body.byteLength,
    width: input.width,
    height: input.height,
    candidateIndexes: input.candidateIndexes,
  };
}

function skcDirectory(skcId: string | null): string {
  if (!skcId?.trim()) return "unassigned";
  const safe = skcId.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (safe && safe === skcId.trim() && safe.length <= 80) return safe;
  return `${safe.slice(0, 60) || "skc"}-${sha256(new TextEncoder().encode(skcId)).slice(0, 10)}`;
}

function selectPurchasePrice(
  captured: CapturedProduct,
  observedAt: string,
): CollectedProduct["purchasePrice"] {
  const executable = captured.priceCandidates.filter((candidate) => candidate.executable);
  const nonDiscounted = executable.filter((candidate) => candidate.discounted === false);
  const candidates = nonDiscounted.length ? nonDiscounted : executable;
  if (!candidates.length) return null;
  const selected = candidates.reduce((highest, candidate) =>
    Number(candidate.amount) > Number(highest.amount) ? candidate : highest,
  );
  return {
    money: { amount: selected.amount, currency: selected.currency },
    basis: nonDiscounted.length ? "non_discounted_unit" : "highest_executable_unit",
    observedAt,
  };
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}
