import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "@commerce/service-runtime";
import type { SheinPublishQuota } from "./shein-openapi.js";

/** 默认发布额度缓存 TTL：15 分钟（处于 10~15 分钟目标窗口内）。 */
export const DEFAULT_PUBLISH_QUOTA_TTL_MS = 15 * 60_000;

export type CachedStorePublishQuota = SheinPublishQuota & {
  storeId: string;
  limitCount: number | null;
  remainingCount: number | null;
  quotaDate: string;
  fetchedAt: string;
  cached: boolean;
};

export function publishQuotaTtlMs(): number {
  const parsed = Number(process.env.STORE_PUBLISH_QUOTA_TTL_MS);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : DEFAULT_PUBLISH_QUOTA_TTL_MS;
}

/** 按 SHEIN 站点额度重置日（UTC+8 自然日）计算当日日期键 YYYY-MM-DD。 */
export function publishQuotaDateFor(now: Date): string {
  return new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

export async function migrateStorePublishQuotas(database: AsyncServiceDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS store_publish_quotas (
      store_id TEXT PRIMARY KEY REFERENCES stores(store_id) ON DELETE CASCADE,
      is_controlled INTEGER NOT NULL CHECK (is_controlled IN (0, 1)),
      limit_count INTEGER,
      used_count INTEGER,
      remaining_count INTEGER,
      quota_date TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    );
  `);
}

function projectQuotaRow(
  row: {
    storeId: string;
    isControlled: number;
    limitCount: number | null;
    usedCount: number | null;
    remainingCount: number | null;
    quotaDate: string;
    fetchedAt: string;
  },
  cached: boolean,
): CachedStorePublishQuota {
  return {
    storeId: row.storeId,
    isControlled: row.isControlled === 1,
    totalQuota: row.limitCount,
    availableQuota: row.remainingCount,
    limitCount: row.limitCount,
    usedCount: row.usedCount,
    remainingCount: row.remainingCount,
    quotaDate: row.quotaDate,
    fetchedAt: row.fetchedAt,
    cached,
  };
}

/**
 * 读取尚未过期的当日发布额度快照；跨自然日或超出 TTL 返回 null。
 */
export async function readValidPublishQuotaCache(
  database: AsyncDatabaseQueryable,
  storeId: string,
  now: Date,
  ttlMs = publishQuotaTtlMs(),
): Promise<CachedStorePublishQuota | null> {
  const row = await database.queryOne<{
    storeId: string;
    isControlled: number;
    limitCount: number | null;
    usedCount: number | null;
    remainingCount: number | null;
    quotaDate: string;
    fetchedAt: string;
  }>(`
    SELECT store_id AS "storeId",
      is_controlled AS "isControlled",
      limit_count AS "limitCount",
      used_count AS "usedCount",
      remaining_count AS "remainingCount",
      quota_date AS "quotaDate",
      fetched_at AS "fetchedAt"
    FROM store_publish_quotas
    WHERE store_id = $1
  `, [storeId]);
  if (!row) return null;
  if (row.quotaDate !== publishQuotaDateFor(now)) return null;
  const fetchedMs = Date.parse(row.fetchedAt);
  if (!Number.isFinite(fetchedMs) || fetchedMs + ttlMs <= now.getTime()) return null;
  return projectQuotaRow(row, true);
}

export async function upsertStorePublishQuota(
  database: AsyncDatabaseQueryable,
  storeId: string,
  quota: SheinPublishQuota,
  now: Date,
): Promise<CachedStorePublishQuota> {
  const quotaDate = publishQuotaDateFor(now);
  const fetchedAt = now.toISOString();
  await database.execute(`
    INSERT INTO store_publish_quotas (
      store_id, is_controlled, limit_count, used_count, remaining_count, quota_date, fetched_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (store_id) DO UPDATE SET
      is_controlled = excluded.is_controlled,
      limit_count = excluded.limit_count,
      used_count = excluded.used_count,
      remaining_count = excluded.remaining_count,
      quota_date = excluded.quota_date,
      fetched_at = excluded.fetched_at
  `, [
    storeId,
    quota.isControlled ? 1 : 0,
    quota.totalQuota,
    quota.usedCount,
    quota.availableQuota,
    quotaDate,
    fetchedAt,
  ]);
  return {
    storeId,
    isControlled: quota.isControlled,
    totalQuota: quota.totalQuota,
    availableQuota: quota.availableQuota,
    limitCount: quota.totalQuota,
    usedCount: quota.usedCount,
    remainingCount: quota.availableQuota,
    quotaDate,
    fetchedAt,
    cached: false,
  };
}

export async function resolveStorePublishQuota(
  database: AsyncDatabaseQueryable,
  storeId: string,
  fetchLive: () => Promise<SheinPublishQuota>,
  now: Date,
  options: { forceRefresh?: boolean; ttlMs?: number } = {},
): Promise<CachedStorePublishQuota> {
  if (!options.forceRefresh) {
    const cached = await readValidPublishQuotaCache(database, storeId, now, options.ttlMs);
    if (cached) return cached;
  }
  const live = await fetchLive();
  return upsertStorePublishQuota(database, storeId, live, now);
}

/**
 * 写穿乐观扣减：店铺成功创建 SPU / 进入待核价后，本地缓存直接 +1 usedCount / -1 remainingCount。
 */
export async function consumeStorePublishQuota(
  database: AsyncDatabaseQueryable,
  storeId: string,
  now: Date,
): Promise<CachedStorePublishQuota | null> {
  const quotaDate = publishQuotaDateFor(now);
  await database.execute(`
    UPDATE store_publish_quotas
    SET used_count = CASE WHEN used_count IS NOT NULL THEN used_count + 1 ELSE NULL END,
        remaining_count = CASE WHEN remaining_count IS NOT NULL THEN GREATEST(0, remaining_count - 1) ELSE NULL END
    WHERE store_id = $1 AND quota_date = $2 AND is_controlled = 1
  `, [storeId, quotaDate]);
  const row = await database.queryOne<{
    storeId: string;
    isControlled: number;
    limitCount: number | null;
    usedCount: number | null;
    remainingCount: number | null;
    quotaDate: string;
    fetchedAt: string;
  }>(`
    SELECT store_id AS "storeId",
      is_controlled AS "isControlled",
      limit_count AS "limitCount",
      used_count AS "usedCount",
      remaining_count AS "remainingCount",
      quota_date AS "quotaDate",
      fetched_at AS "fetchedAt"
    FROM store_publish_quotas
    WHERE store_id = $1 AND quota_date = $2
  `, [storeId, quotaDate]);
  return row ? projectQuotaRow(row, true) : null;
}

/** 判断 SHEIN 异常是否为发布额度已满/超限，命中后立即回源纠偏。 */
export function isSheinQuotaExceededError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /额度.*(已满|不足|超限|用完|上限)|发布.*上限|超出.*额度|publish\s*quota|quota\s*(exceed|limit|full|exhausted|insufficient)/i.test(message);
}

/**
 * 后台静默同步：对未命中当日有效缓存的 OpenAPI 店铺补充刷新发布额度。
 */
export async function syncStaleStorePublishQuotas(
  database: AsyncServiceDatabase,
  fetchForStore: (storeId: string) => Promise<SheinPublishQuota | null>,
  now: Date,
  ttlMs = publishQuotaTtlMs(),
): Promise<number> {
  const quotaDate = publishQuotaDateFor(now);
  const staleBefore = new Date(now.getTime() - ttlMs).toISOString();
  const staleStores = await database.query<{ storeId: string }>(`
    SELECT s.store_id AS "storeId"
    FROM stores s
    JOIN store_openapi_credentials c ON c.store_id = s.store_id
    LEFT JOIN store_publish_quotas q ON q.store_id = s.store_id
    WHERE s.connection_status = 'connected'
      AND (q.store_id IS NULL OR q.quota_date <> $1 OR q.fetched_at <= $2)
    ORDER BY COALESCE(q.fetched_at, ''), s.store_id
    LIMIT 20
  `, [quotaDate, staleBefore]);
  if (!staleStores.length) return 0;

  let synced = 0;
  const concurrency = Math.min(4, staleStores.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (cursor < staleStores.length) {
      const target = staleStores[cursor++]!;
      try {
        const quota = await fetchForStore(target.storeId);
        if (!quota) continue;
        await upsertStorePublishQuota(database, target.storeId, quota, now);
        synced += 1;
      } catch {
        // 后台静默巡检单店失败不影响其他店铺同步。
      }
    }
  }));
  return synced;
}
