import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { SchemaDatabase, SchemaQueryable } from "../../db/schema-db.js";

/** 区分色块图（80×80）与普通展示图（主图/细节图/方块图），避免不同规格混用同一 URL。 */
export type ImageCacheBucket = "gallery" | "swatch";

export function imageCacheBucketForType(imageType: number): ImageCacheBucket {
  return imageType === 6 ? "swatch" : "gallery";
}

export async function migrateStoreImageCache(database: SchemaDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS store_uploaded_images (
      store_id TEXT NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
      image_hash TEXT NOT NULL,
      cache_bucket TEXT NOT NULL CHECK (cache_bucket IN ('gallery', 'swatch')),
      image_url TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (store_id, image_hash, cache_bucket)
    );
  `);
}

export function resolveLocalMediaPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed) || existsSync(trimmed)) return trimmed;

  const productMediaRoot = process.env.PRODUCT_MEDIA_DIR?.trim();
  if (productMediaRoot) {
    const legacyMatch =
      /(?:^|\/)(?:product\/1688|product-1688|data\/collection-service-v2)\/(.+)$/.exec(trimmed)
      ?? /(?:^|\/)((?:resources|publishing)\/.+)$/.exec(trimmed);
    if (legacyMatch?.[1]) {
      const candidate = join(productMediaRoot, legacyMatch[1]);
      if (existsSync(candidate)) return candidate;
    }
  }

  const mediaDataRoot = process.env.MEDIA_DATA_DIR?.trim();
  if (mediaDataRoot) {
    const mediaMatch = /(?:^|\/)data\/media\/(.+)$/.exec(trimmed);
    if (mediaMatch?.[1]) {
      const candidate = join(mediaDataRoot, mediaMatch[1]);
      if (existsSync(candidate)) return candidate;
    }
  }

  return trimmed;
}

export async function computeTaskImageHash(
  assetRef: string,
  inlineMedia?: Record<string, string>,
  inlineImageHashes?: Record<string, string>,
): Promise<string | null> {
  const trimmed = assetRef.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    return createHash("sha256").update(`url:${trimmed}`).digest("hex");
  }
  const providedHash = inlineImageHashes?.[trimmed]?.trim();
  if (providedHash) return providedHash;
  const inlineBase64 = inlineMedia?.[trimmed]?.trim();
  if (inlineBase64) {
    const buffer = Buffer.from(inlineBase64, "base64");
    return createHash("sha256").update(buffer).digest("hex");
  }
  try {
    const buffer = await readFile(resolveLocalMediaPath(trimmed));
    return createHash("sha256").update(buffer).digest("hex");
  } catch {
    return null;
  }
}

export async function lookupStoreImageUrls(
  database: SchemaQueryable,
  storeId: string,
  entries: Array<{ imageHash: string; imageType: number }>,
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  if (!entries.length) return resolved;
  const uniqueHashes = [...new Set(entries.map((entry) => entry.imageHash))];
  const placeholders = uniqueHashes.map((_, index) => `$${index + 2}`).join(", ");
  const rows = await database.query<{ imageHash: string; cacheBucket: string; imageUrl: string }>(
    `
      SELECT image_hash AS "imageHash", cache_bucket AS "cacheBucket", image_url AS "imageUrl"
      FROM store_uploaded_images
      WHERE store_id = $1 AND image_hash IN (${placeholders})
    `,
    [storeId, ...uniqueHashes],
  );
  for (const row of rows) {
    resolved.set(`${row.cacheBucket}:${row.imageHash}`, row.imageUrl);
  }
  return resolved;
}

export async function saveStoreImageUrls(
  database: SchemaQueryable,
  storeId: string,
  entries: Array<{ imageHash: string; imageType: number; imageUrl: string }>,
  now: Date,
): Promise<void> {
  if (!entries.length) return;
  const deduped = new Map<string, { imageHash: string; cacheBucket: ImageCacheBucket; imageUrl: string }>();
  for (const entry of entries) {
    const url = entry.imageUrl.trim();
    if (!entry.imageHash || !url) continue;
    const cacheBucket = imageCacheBucketForType(entry.imageType);
    deduped.set(`${cacheBucket}:${entry.imageHash}`, {
      imageHash: entry.imageHash,
      cacheBucket,
      imageUrl: url,
    });
  }
  const timestamp = now.toISOString();
  for (const item of deduped.values()) {
    await database.execute(
      `
        INSERT INTO store_uploaded_images (store_id, image_hash, cache_bucket, image_url, created_at)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (store_id, image_hash, cache_bucket) DO UPDATE SET
          image_url = excluded.image_url,
          created_at = excluded.created_at
      `,
      [storeId, item.imageHash, item.cacheBucket, item.imageUrl, timestamp],
    );
  }
}
