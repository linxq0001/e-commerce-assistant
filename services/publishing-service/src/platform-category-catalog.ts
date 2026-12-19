import { randomUUID } from "node:crypto";
import type { AsyncServiceDatabase } from "@commerce/service-runtime";
import { hashJson } from "./json-hash.js";
import type {
  PlatformCategoryCatalog,
  PublishingAdapters,
  TargetPlatform,
} from "./publishing-browser.js";
import {
  isStoreOpenApiReady,
  PublishingRequestError,
  targetStoreProfileDirectory,
  withTargetStoreProfile,
} from "./target-store.js";
import type { StoreServiceClient } from "./store-service-client.js";

/** 类目目录在本地保留多久后需要在下次匹配前刷新一次。 */
export const CATEGORY_CATALOG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** 单次同步内允许的最大读取轮数，读不完整时再读一轮并合并。 */
export const CATALOG_SYNC_ATTEMPTS = 3;

export type CatalogCategory = PlatformCategoryCatalog["categories"][number];

export interface LocalPlatformCategoryCatalog {
  platform: string;
  categories: CatalogCategory[];
  syncedAt?: string;
  sourceStoreId?: string;
  parserVersion?: string;
  /** 最近一次读取被展开轮次或节点上限截断。 */
  truncated?: boolean;
  /** 最近一次读取到的节点数量。 */
  nodeCount?: number;
  /** 最近一次读取的来源：页面内存数据、DOM 展开或两者合并。 */
  readSource?: string;
}

/**
 * 读取本地保存的平台类目目录。类目匹配只依赖这张表，不再打开平台页面。
 * 每次读取都会把新看到的节点合并进来，因此分几次才能展开完整的类目树也能逐步补齐。
 */
export async function localPlatformCategoryCatalog(
  database: AsyncServiceDatabase,
  platform: string,
): Promise<LocalPlatformCategoryCatalog> {
  const orderColumn = "ctid";
  const rows = await database.query<{
    categoryId: string; label: string; pathJson: string; leaf: number;
  }>(`
    SELECT category_id AS "categoryId", label, path_json AS "pathJson", leaf
    FROM platform_category_catalog_entries
    WHERE platform = $1
    ORDER BY ${orderColumn}
  `, [platform]);
  const sync = await database.queryOne<{
    fetchedAt: string; sourceStoreId: string; parserVersion: string; categoriesJson: string;
  }>(`
    SELECT fetched_at AS "fetchedAt", source_store_id AS "sourceStoreId",
      parser_version AS "parserVersion", categories_json AS "categoriesJson"
    FROM platform_category_catalogs
    WHERE platform = $1
    ORDER BY fetched_at DESC, ${orderColumn} DESC LIMIT 1
  `, [platform]);
  const lastRead = sync ? readReadMetadata(sync.categoriesJson) : undefined;
  return {
    platform,
    categories: rows.map((row) => ({
      id: row.categoryId,
      label: row.label,
      leaf: row.leaf === 1,
      path: JSON.parse(row.pathJson) as Array<{ id?: string; label: string }>,
    })),
    ...(sync ? {
      syncedAt: sync.fetchedAt,
      sourceStoreId: sync.sourceStoreId,
      parserVersion: sync.parserVersion,
    } : {}),
    ...(lastRead?.truncated !== undefined ? { truncated: lastRead.truncated } : {}),
    ...(lastRead?.nodeCount !== undefined ? { nodeCount: lastRead.nodeCount } : {}),
    ...(lastRead?.source !== undefined ? { readSource: lastRead.source } : {}),
  };
}

export function catalogIsStale(
  catalog: LocalPlatformCategoryCatalog,
  now: Date,
  maximumAgeMs = CATEGORY_CATALOG_MAX_AGE_MS,
): boolean {
  if (!catalog.categories.length || !catalog.syncedAt) return true;
  return now.getTime() - new Date(catalog.syncedAt).getTime() > maximumAgeMs;
}

/**
 * 保证本地类目目录可用：本地已有且未过期就直接用，否则打开一次平台发布页读取，
 * 合并进本地表后返回。显式 refresh 时忽略新鲜度强制重读。
 */
export async function ensurePlatformCategoryCatalog(
  database: AsyncServiceDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  platform: TargetPlatform,
  now: Date,
  options: { refresh?: boolean; storeId?: string; maximumAgeMs?: number; storeService?: StoreServiceClient } = {},
): Promise<LocalPlatformCategoryCatalog> {
  const local = await localPlatformCategoryCatalog(database, platform);
  if (!options.refresh
    && !catalogIsStale(local, now, options.maximumAgeMs ?? CATEGORY_CATALOG_MAX_AGE_MS)) {
    return local;
  }
  return syncPlatformCategoryCatalog(database, dataDir, adapters, platform, now, options);
}

/** 打开平台发布页读取一次类目树，并把结果合并进本地类目目录。 */
export async function syncPlatformCategoryCatalog(
  database: AsyncServiceDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  platform: TargetPlatform,
  now: Date,
  options: { storeId?: string; storeService?: StoreServiceClient } = {},
): Promise<LocalPlatformCategoryCatalog> {
  const store = options.storeId
    ? await database.queryOne<{ storeId: string; platform: TargetPlatform; platformStoreId: string }>(`
      SELECT store_id AS "storeId", platform, platform_store_id AS "platformStoreId"
      FROM target_stores WHERE store_id = $1 AND platform = $2
    `, [options.storeId, platform])
    : await database.queryOne<{ storeId: string; platform: TargetPlatform; platformStoreId: string }>(`
      SELECT store_id AS "storeId", platform, platform_store_id AS "platformStoreId"
      FROM target_stores
      WHERE platform = $1 AND connection_status = 'connected'
      ORDER BY created_at, store_id LIMIT 1
    `, [platform]);
  if (!store) {
    throw new PublishingRequestError(
      "store_connection_required",
      "Connect one store on this platform before reading the category catalog.",
      409,
    );
  }
  const readCategoryCatalog = adapters[platform].readCategoryCatalog;
  if (!readCategoryCatalog) {
    throw new PublishingRequestError(
      "category_catalog_unsupported",
      "This platform adapter cannot read the category catalog.",
      409,
    );
  }
  const skipLease = await isStoreOpenApiReady(options.storeService, store.storeId);
  const runCatalogRead = () =>
    readCategoryCatalog({
      storeId: store.storeId,
      platformStoreId: store.platformStoreId,
      profileDirectory: targetStoreProfileDirectory(
        dataDir, store.platform, store.platformStoreId, store.storeId,
      ),
      maxPages: 2,
    });
  const readOnce = () => skipLease
    ? runCatalogRead()
    : withTargetStoreProfile(database, store.storeId, now, runCatalogRead);
  // 一次调用内最多读 3 轮：类目树没读全时再读一次并合并，尽量一次同步就拿到完整目录。
  let read = await readOnce();
  if (!Array.isArray(read.categories) || !read.categories.length) {
    throw new PublishingRequestError(
      "category_catalog_unavailable",
      "The platform category catalog could not be read from the publishing page.",
      409,
    );
  }
  let merged = await mergeCatalogEntries(database, platform, read.categories, now);
  for (let attempt = 1; attempt < CATALOG_SYNC_ATTEMPTS && read.truncated === true; attempt += 1) {
    read = await readOnce();
    if (!read.categories.length) continue;
    merged = await mergeCatalogEntries(database, platform, read.categories, now);
  }
  const snapshot = {
    categories: merged,
    nodeCount: read.nodeCount ?? read.categories.length,
    ...(read.truncated !== undefined ? { truncated: read.truncated } : {}),
    ...(read.source ? { source: read.source } : {}),
  };
  const contentHash = hashJson(snapshot);
  const previous = await database.queryOne<{ catalogVersionId: string }>(`
    SELECT catalog_version_id AS "catalogVersionId" FROM platform_category_catalogs
    WHERE platform = $1 AND content_hash = $2 AND parser_version = $3
    ORDER BY fetched_at DESC LIMIT 1
  `, [platform, contentHash, read.parserVersion]);
  const catalogVersionId = previous?.catalogVersionId ?? randomUUID();
  if (previous) {
    await database.execute(`
      UPDATE platform_category_catalogs SET fetched_at = $1, source_store_id = $2 WHERE catalog_version_id = $3
    `, [now.toISOString(), store.storeId, catalogVersionId]);
  } else {
    await database.execute(`
      INSERT INTO platform_category_catalogs (
        catalog_version_id, platform, source_store_id, parser_version,
        content_hash, categories_json, fetched_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    `, [
      catalogVersionId, platform, store.storeId, read.parserVersion,
      contentHash, JSON.stringify(snapshot), now.toISOString(),
    ]);
  }
  return {
    platform,
    categories: merged,
    syncedAt: now.toISOString(),
    sourceStoreId: store.storeId,
    parserVersion: read.parserVersion,
    ...(read.truncated !== undefined ? { truncated: read.truncated } : {}),
    nodeCount: read.nodeCount ?? read.categories.length,
    ...(read.source ? { readSource: read.source } : {}),
  };
}

/** 合并本次读到的节点：保留已有节点，路径取更完整的一份，只要见过子节点就不再当作末级。 */
async function mergeCatalogEntries(
  database: AsyncServiceDatabase,
  platform: string,
  incoming: CatalogCategory[],
  now: Date,
): Promise<CatalogCategory[]> {
  const existing = new Map<string, CatalogCategory>();
  for (const category of (await localPlatformCategoryCatalog(database, platform)).categories) {
    existing.set(category.id, category);
  }
  const timestamp = now.toISOString();
  await database.transaction(async (tx) => {
    for (const category of incoming) {
      const previous = existing.get(category.id);
      const path = pickDeeperPath(previous?.path, category.path);
      // 只要任意一次读取看到过子节点，就认为它不是末级；避免展开不完整时把父级当成叶子。
      const leaf = previous?.leaf === false ? false : category.leaf !== false;
      const merged: CatalogCategory = {
        id: category.id,
        label: category.label,
        leaf,
        ...(path?.length ? { path } : {}),
      };
      existing.set(category.id, merged);
      await tx.execute(`
        INSERT INTO platform_category_catalog_entries (
          platform, category_id, label, path_json, leaf, first_seen_at, last_seen_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT(platform, category_id) DO UPDATE SET
          label = excluded.label,
          path_json = excluded.path_json,
          leaf = excluded.leaf,
          last_seen_at = excluded.last_seen_at
      `, [
        platform, merged.id, merged.label, JSON.stringify(merged.path ?? []),
        merged.leaf === false ? 0 : 1, timestamp, timestamp,
      ]);
    }
  });
  return [...existing.values()];
}

function pickDeeperPath(
  previous: CatalogCategory["path"],
  next: CatalogCategory["path"],
): CatalogCategory["path"] {
  if (!previous?.length) return next;
  if (!next?.length) return previous;
  return next.length >= previous.length ? next : previous;
}

function readReadMetadata(categoriesJson: string): {
  truncated?: boolean;
  nodeCount?: number;
  source?: string;
} | undefined {
  try {
    const stored = JSON.parse(categoriesJson) as {
      truncated?: unknown; nodeCount?: unknown; source?: unknown;
    };
    return {
      ...(typeof stored.truncated === "boolean" ? { truncated: stored.truncated } : {}),
      ...(typeof stored.nodeCount === "number" && Number.isFinite(stored.nodeCount)
        ? { nodeCount: stored.nodeCount }
        : {}),
      ...(typeof stored.source === "string" && stored.source ? { source: stored.source } : {}),
    };
  } catch {
    return undefined;
  }
}
