import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { productMediaDir } from "./media-helpers.js";

export interface CachedAssetMeta {
  storagePath: string;
  mimeType: string;
  kind: "image" | "video";
  sourceUrl: string | null;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * 轻量异步并发信号量：支持客户端断开时通过 AbortSignal 立刻取消排队，
 * 避免图片回源或 sharp 缩略图生成占满 libuv 线程池和上游连接。
 */
export class AsyncSemaphore {
  private active = 0;
  private readonly waiters: Array<{
    resolve: () => void;
    reject: (reason: unknown) => void;
    cleanup?: () => void;
  }> = [];

  constructor(private readonly maxConcurrency: number) {}

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    await this.acquire(signal);
    try {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const entry: {
        resolve: () => void;
        reject: (reason: unknown) => void;
        cleanup?: () => void;
      } = { resolve, reject };

      if (signal) {
        const onAbort = () => {
          const index = this.waiters.indexOf(entry);
          if (index !== -1) this.waiters.splice(index, 1);
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        entry.cleanup = () => signal.removeEventListener("abort", onAbort);
      }

      this.waiters.push(entry);
    });
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) {
      next.cleanup?.();
      next.resolve();
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }
}

// 限制同时回源 1688/外部图床的并发数，避免占满出站连接
export const remoteAssetFetchSemaphore = new AsyncSemaphore(4);

// 限制同时执行 sharp 缩略图编码的并发数，保留 libuv 线程池给数据库与业务 I/O
export const thumbnailBuildSemaphore = new AsyncSemaphore(2);

const ASSET_META_CACHE_TTL_MS = 5 * 60_000;
const ASSET_META_CACHE_MAX_SIZE = 5_000;

const assetMetaCache = new Map<string, CacheEntry<CachedAssetMeta>>();
const inflightThumbnails = new Map<string, Promise<Uint8Array>>();

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError";
}

export async function getCachedAssetMeta(
  key: string,
  loader: () => Promise<CachedAssetMeta | undefined>,
): Promise<CachedAssetMeta | undefined> {
  const now = Date.now();
  const cached = assetMetaCache.get(key);
  if (cached && cached.expiresAt > now) {
    // 刷新 LRU 顺序
    assetMetaCache.delete(key);
    assetMetaCache.set(key, cached);
    return cached.value;
  }
  if (cached) {
    assetMetaCache.delete(key);
  }
  const loaded = await loader();
  if (loaded) {
    if (assetMetaCache.size >= ASSET_META_CACHE_MAX_SIZE) {
      const oldestKey = assetMetaCache.keys().next().value;
      if (oldestKey !== undefined) assetMetaCache.delete(oldestKey);
    }
    assetMetaCache.set(key, { value: loaded, expiresAt: now + ASSET_META_CACHE_TTL_MS });
  }
  return loaded;
}

export function invalidateAssetMetaForProduct(sourceProductId: string): void {
  const prefix = `${sourceProductId}\0`;
  for (const key of assetMetaCache.keys()) {
    if (key.startsWith(prefix)) assetMetaCache.delete(key);
  }
}

export function clearAssetDeliveryCachesForTests(): void {
  assetMetaCache.clear();
  inflightThumbnails.clear();
}

export async function readOrBuildThumbnailAsync(
  mediaDir: string,
  storagePath: string,
  body: Uint8Array,
  width: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const clampedWidth = Math.max(32, Math.min(800, Math.round(width)));
  const cacheKey = createHash("sha256").update(`${storagePath}:${clampedWidth}`).digest("hex");
  const cachePath = join(productMediaDir(mediaDir), ".thumbs", String(clampedWidth), `${cacheKey}.webp`);

  try {
    return new Uint8Array(await readFile(cachePath));
  } catch {
    // Cache miss or unreadable cache file: rebuild below.
  }

  const inflightKey = `${cachePath}`;
  const existing = inflightThumbnails.get(inflightKey);
  if (existing) {
    return await raceWithAbort(existing, signal);
  }

  const task = thumbnailBuildSemaphore.run(async () => {
    const thumb = new Uint8Array(
      await sharp(body)
        .rotate()
        .resize({ width: clampedWidth, height: clampedWidth, fit: "cover", withoutEnlargement: true })
        .webp({ quality: 75 })
        .toBuffer(),
    );
    const tempPath = `${cachePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(cachePath), { recursive: true });
      await writeFile(tempPath, thumb);
      await rename(tempPath, cachePath);
    } catch {
      await rm(tempPath, { force: true }).catch(() => undefined);
    }
    return thumb;
  }, signal);

  inflightThumbnails.set(inflightKey, task);
  try {
    return await task;
  } finally {
    if (inflightThumbnails.get(inflightKey) === task) {
      inflightThumbnails.delete(inflightKey);
    }
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
