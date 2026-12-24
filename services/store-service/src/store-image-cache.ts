import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "@commerce/service-runtime";

/** 区分色块图（80×80）与普通展示图（主图/细节图/方块图），避免不同规格混用同一 URL。 */
export type ImageCacheBucket = "gallery" | "swatch";

export function imageCacheBucketForType(imageType: number): ImageCacheBucket {
  return imageType === 6 ? "swatch" : "gallery";
}

export async function migrateStoreImageCache(database: AsyncServiceDatabase): Promise<void> {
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

const MAX_INLINE_MEDIA_BYTES = 8 * 1024 * 1024;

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
    const buffer = await readFile(trimmed);
    return createHash("sha256").update(buffer).digest("hex");
  } catch {
    return null;
  }
}

export async function buildInlineMediaPayload(
  tasks: Array<{ assetRef: string; receiptKey: string }>,
  mediaReceipts: Record<string, string> | undefined,
  batchSize: number,
): Promise<{ inlineMedia: Record<string, string>; inlineImageHashes: Record<string, string> }> {
  const inlineMedia: Record<string, string> = {};
  const inlineImageHashes: Record<string, string> = {};
  const localTasks = tasks.filter((task) => task.assetRef && !/^https?:\/\//i.test(task.assetRef));
  const uniqueRefs = [...new Set(localTasks.map((task) => task.assetRef))];
  const buffers = new Map<string, Buffer>();
  await Promise.all(uniqueRefs.map(async (assetRef) => {
    try {
      const buffer = await readFile(assetRef);
      buffers.set(assetRef, buffer);
      inlineImageHashes[assetRef] = createHash("sha256").update(buffer).digest("hex");
    } catch {
      // Unreadable files stay omitted so the cloud step reports the exact failing task.
    }
  }));
  const limit = Math.max(1, Math.min(8, Math.trunc(batchSize)));
  let totalBytes = 0;
  let selectedCount = 0;
  for (const task of localTasks) {
    if (mediaReceipts?.[task.receiptKey]) continue;
    if (inlineMedia[task.assetRef]) continue;
    const buffer = buffers.get(task.assetRef);
    if (!buffer) continue;
    if (selectedCount >= limit) break;
    if (selectedCount > 0 && totalBytes + buffer.length > MAX_INLINE_MEDIA_BYTES) break;
    inlineMedia[task.assetRef] = buffer.toString("base64");
    totalBytes += buffer.length;
    selectedCount += 1;
  }
  return { inlineMedia, inlineImageHashes };
}

export async function lookupStoreImageUrls(
  database: AsyncDatabaseQueryable,
  storeId: string,
  entries: Array<{ imageHash: string; imageType: number }>,
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  if (!entries.length) return resolved;
  const uniqueHashes = [...new Set(entries.map((entry) => entry.imageHash))];
  const placeholders = uniqueHashes.map((_, index) => `$${index + 2}`).join(", ");
  const rows = await database.query<{ imageHash: string; cacheBucket: string; imageUrl: string }>(`
    SELECT image_hash AS "imageHash", cache_bucket AS "cacheBucket", image_url AS "imageUrl"
    FROM store_uploaded_images
    WHERE store_id = $1 AND image_hash IN (${placeholders})
  `, [storeId, ...uniqueHashes]);
  for (const row of rows) {
    resolved.set(`${row.cacheBucket}:${row.imageHash}`, row.imageUrl);
  }
  return resolved;
}

export async function saveStoreImageUrls(
  database: AsyncDatabaseQueryable,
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
    deduped.set(`${cacheBucket}:${entry.imageHash}`, { imageHash: entry.imageHash, cacheBucket, imageUrl: url });
  }
  const timestamp = now.toISOString();
  for (const item of deduped.values()) {
    await database.execute(`
      INSERT INTO store_uploaded_images (store_id, image_hash, cache_bucket, image_url, created_at)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (store_id, image_hash, cache_bucket) DO UPDATE SET
        image_url = excluded.image_url,
        created_at = excluded.created_at
    `, [storeId, item.imageHash, item.cacheBucket, item.imageUrl, timestamp]);
  }
}
