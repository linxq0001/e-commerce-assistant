import { randomUUID } from "node:crypto";
import type { SchemaDatabase, SchemaQueryable } from "../../db/schema-db.js";
import type { OnlineCatalogSkc, OnlineCatalogSku } from "../store/types.js";
import { nextProductCatalogSyncAt } from "./order-sync-schedule.js";
import type { OfficialOrderStore } from "./store.js";

export interface StoreOnlineProductRow {
  storeId: string;
  skc: string;
  storeName: string;
  spu: string;
  productCode: string;
  title: string;
  imageUrl: string;
  categoryId: string;
  color: string;
  shelfStatus: "online" | "offline";
  firstShelfTime: string | null;
  minCostUsd: number | null;
  totalInventory: number;
  regularSizeCount: number;
  inStockRegularSizeCount: number;
  outOfStockSizes: string[];
  skus: OnlineCatalogSku[];
  syncedAt: string;
  updatedAt: string;
}

export interface DailyProductOpenApiMetricInput {
  dateUs: string;
  storeId: string;
  skc: string;
  storeName: string;
  spu: string;
  productCode: string;
  daysOnline: number | null;
  orders1d: number;
  units1d: number;
  orders7d: number;
  units7d: number;
  orders14d: number;
  units14d: number;
  consecutiveSaleDays: number;
  netIncomeUsd14d: number;
  returnCount14d: number;
  afterSaleRatePct: number;
  estimatedNetProfitCny14d: number | null;
  totalInventory: number;
  regularSizeCount: number;
  inStockRegularSizeCount: number;
  outOfStockSizes: string[];
}

export interface DailyProductTrafficItemInput {
  skc: string;
  spu?: string;
  productCode?: string;
  title?: string;
  imageUrl?: string;
  impressions1d: number | null;
  clicks1d: number | null;
  ctr1dPct: number | null;
  addToCart1d: number | null;
  visitors1d: number | null;
  impressions7d: number | null;
  clicks7d: number | null;
  ctr7dPct: number | null;
  addToCart7d: number | null;
  visitors7d: number | null;
}

export interface DailyProductMetricRow extends DailyProductOpenApiMetricInput {
  impressions1d: number | null;
  clicks1d: number | null;
  ctr1dPct: number | null;
  addToCart1d: number | null;
  visitors1d: number | null;
  impressions7d: number | null;
  clicks7d: number | null;
  ctr7dPct: number | null;
  addToCart7d: number | null;
  visitors7d: number | null;
  trafficSyncedAt: string | null;
  updatedAt: string;
}

export type ProductCatalogSyncRunStatus = "queued" | "running" | "completed" | "needs_login" | "failed";

export interface ProductCatalogSyncStatus {
  storeId: string;
  storeName: string;
  status: string;
  lastSuccessAt: string | null;
  nextSyncAt: string;
  skcCount: number;
  spuCount: number;
  failedSpuCount: number;
  lastError: string | null;
  updatedAt: string;
}

function parseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function intOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;
}

function mapOnlineProductRow(raw: Record<string, unknown>): StoreOnlineProductRow {
  return {
    storeId: String(raw.storeId ?? ""),
    skc: String(raw.skc ?? ""),
    storeName: String(raw.storeName ?? ""),
    spu: String(raw.spu ?? ""),
    productCode: String(raw.productCode ?? ""),
    title: String(raw.title ?? ""),
    imageUrl: String(raw.imageUrl ?? ""),
    categoryId: String(raw.categoryId ?? ""),
    color: String(raw.color ?? ""),
    shelfStatus: raw.shelfStatus === "offline" ? "offline" : "online",
    firstShelfTime: typeof raw.firstShelfTime === "string" && raw.firstShelfTime.trim()
      ? raw.firstShelfTime
      : null,
    minCostUsd: finiteOrNull(raw.minCostUsd),
    totalInventory: intOrZero(raw.totalInventory),
    regularSizeCount: intOrZero(raw.regularSizeCount),
    inStockRegularSizeCount: intOrZero(raw.inStockRegularSizeCount),
    outOfStockSizes: parseJsonArray<string>(raw.outOfStockSizesJson),
    skus: parseJsonArray<OnlineCatalogSku>(raw.skusJson),
    syncedAt: String(raw.syncedAt ?? ""),
    updatedAt: String(raw.updatedAt ?? ""),
  };
}

function mapDailyMetricRow(raw: Record<string, unknown>): DailyProductMetricRow {
  return {
    dateUs: String(raw.dateUs ?? ""),
    storeId: String(raw.storeId ?? ""),
    skc: String(raw.skc ?? ""),
    storeName: String(raw.storeName ?? ""),
    spu: String(raw.spu ?? ""),
    productCode: String(raw.productCode ?? ""),
    daysOnline: finiteOrNull(raw.daysOnline),
    orders1d: intOrZero(raw.orders1d),
    units1d: intOrZero(raw.units1d),
    orders7d: intOrZero(raw.orders7d),
    units7d: intOrZero(raw.units7d),
    orders14d: intOrZero(raw.orders14d),
    units14d: intOrZero(raw.units14d),
    consecutiveSaleDays: intOrZero(raw.consecutiveSaleDays),
    netIncomeUsd14d: typeof raw.netIncomeUsd14d === "number" && Number.isFinite(raw.netIncomeUsd14d)
      ? raw.netIncomeUsd14d
      : 0,
    returnCount14d: intOrZero(raw.returnCount14d),
    afterSaleRatePct: typeof raw.afterSaleRatePct === "number" && Number.isFinite(raw.afterSaleRatePct)
      ? raw.afterSaleRatePct
      : 0,
    estimatedNetProfitCny14d: finiteOrNull(raw.estimatedNetProfitCny14d),
    totalInventory: intOrZero(raw.totalInventory),
    regularSizeCount: intOrZero(raw.regularSizeCount),
    inStockRegularSizeCount: intOrZero(raw.inStockRegularSizeCount),
    outOfStockSizes: parseJsonArray<string>(raw.outOfStockSizesJson),
    impressions1d: finiteOrNull(raw.impressions1d),
    clicks1d: finiteOrNull(raw.clicks1d),
    ctr1dPct: finiteOrNull(raw.ctr1dPct),
    addToCart1d: finiteOrNull(raw.addToCart1d),
    visitors1d: finiteOrNull(raw.visitors1d),
    impressions7d: finiteOrNull(raw.impressions7d),
    clicks7d: finiteOrNull(raw.clicks7d),
    ctr7dPct: finiteOrNull(raw.ctr7dPct),
    addToCart7d: finiteOrNull(raw.addToCart7d),
    visitors7d: finiteOrNull(raw.visitors7d),
    trafficSyncedAt: typeof raw.trafficSyncedAt === "string" && raw.trafficSyncedAt.trim()
      ? raw.trafficSyncedAt
      : null,
    updatedAt: String(raw.updatedAt ?? ""),
  };
}

export async function replaceStoreOnlineProducts(
  database: SchemaDatabase,
  store: OfficialOrderStore,
  items: OnlineCatalogSkc[],
  options: { failedSpuCount?: number; now: Date },
): Promise<number> {
  const timestamp = options.now.toISOString();
  const failedSpuCount = options.failedSpuCount ?? 0;
  const upsertSql = `
    INSERT INTO store_online_products
      (store_id, skc, store_name, spu, product_code, title, image_url, category_id, color,
       shelf_status, first_shelf_time, min_cost_usd, total_inventory, regular_size_count,
       in_stock_regular_size_count, out_of_stock_sizes_json, skus_json, synced_at, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
    ON CONFLICT(store_id, skc) DO UPDATE SET
      store_name = excluded.store_name,
      spu = excluded.spu,
      product_code = CASE WHEN excluded.product_code <> '' THEN excluded.product_code ELSE store_online_products.product_code END,
      title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE store_online_products.title END,
      image_url = CASE WHEN excluded.image_url <> '' THEN excluded.image_url ELSE store_online_products.image_url END,
      category_id = CASE WHEN excluded.category_id <> '' THEN excluded.category_id ELSE store_online_products.category_id END,
      color = excluded.color,
      shelf_status = excluded.shelf_status,
      first_shelf_time = COALESCE(excluded.first_shelf_time, store_online_products.first_shelf_time),
      min_cost_usd = excluded.min_cost_usd,
      total_inventory = excluded.total_inventory,
      regular_size_count = excluded.regular_size_count,
      in_stock_regular_size_count = excluded.in_stock_regular_size_count,
      out_of_stock_sizes_json = excluded.out_of_stock_sizes_json,
      skus_json = excluded.skus_json,
      synced_at = excluded.synced_at,
      updated_at = excluded.updated_at
  `;

  await database.transaction(async (tx) => {
    const skcIds: string[] = [];
    for (const item of items) {
      const skc = item.skc.trim();
      if (!skc) continue;
      skcIds.push(skc);
      await tx.execute(upsertSql, [
        store.storeId,
        skc,
        store.storeName,
        item.spu,
        item.productCode,
        item.title,
        item.imageUrl,
        item.categoryId,
        item.color,
        item.shelfStatus,
        item.firstShelfTime,
        item.minCostUsd,
        Math.max(0, Math.round(item.totalInventory)),
        Math.max(0, Math.round(item.regularSizeCount)),
        Math.max(0, Math.round(item.inStockRegularSizeCount)),
        JSON.stringify(item.outOfStockSizes),
        JSON.stringify(item.skus),
        timestamp,
        timestamp,
      ]);
    }
    if (failedSpuCount === 0) {
      if (skcIds.length === 0) {
        await tx.execute(
          `UPDATE store_online_products SET shelf_status = 'offline', updated_at = $1 WHERE store_id = $2`,
          [timestamp, store.storeId],
        );
      } else {
        await tx.execute(
          `
            UPDATE store_online_products
            SET shelf_status = 'offline', updated_at = $1
            WHERE store_id = $2 AND shelf_status <> 'offline' AND NOT (skc = ANY($3::text[]))
          `,
          [timestamp, store.storeId, skcIds],
        );
      }
    }
  });

  return items.length;
}

/**
 * Upserts OpenAPI-derived daily product sales/inventory/profit snapshot fields.
 * CRITICAL: Never overwrites or clears traffic columns collected by Ziniao.
 */
export async function upsertDailyProductOpenApiMetrics(
  database: SchemaDatabase,
  rows: DailyProductOpenApiMetricInput[],
  now: Date,
): Promise<number> {
  if (rows.length === 0) return 0;
  const timestamp = now.toISOString();
  const sql = `
    INSERT INTO daily_product_metrics
      (date_us, store_id, skc, store_name, spu, product_code, days_online,
       orders_1d, units_1d, orders_7d, units_7d, orders_14d, units_14d,
       consecutive_sale_days, net_income_usd_14d, return_count_14d, after_sale_rate_pct,
       estimated_net_profit_cny_14d, total_inventory, regular_size_count,
       in_stock_regular_size_count, out_of_stock_sizes_json, updated_at)
    VALUES
      ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
    ON CONFLICT(date_us, store_id, skc) DO UPDATE SET
      store_name = excluded.store_name,
      spu = CASE WHEN excluded.spu <> '' THEN excluded.spu ELSE daily_product_metrics.spu END,
      product_code = CASE WHEN excluded.product_code <> '' THEN excluded.product_code ELSE daily_product_metrics.product_code END,
      days_online = excluded.days_online,
      orders_1d = excluded.orders_1d,
      units_1d = excluded.units_1d,
      orders_7d = excluded.orders_7d,
      units_7d = excluded.units_7d,
      orders_14d = excluded.orders_14d,
      units_14d = excluded.units_14d,
      consecutive_sale_days = excluded.consecutive_sale_days,
      net_income_usd_14d = excluded.net_income_usd_14d,
      return_count_14d = excluded.return_count_14d,
      after_sale_rate_pct = excluded.after_sale_rate_pct,
      estimated_net_profit_cny_14d = excluded.estimated_net_profit_cny_14d,
      total_inventory = excluded.total_inventory,
      regular_size_count = excluded.regular_size_count,
      in_stock_regular_size_count = excluded.in_stock_regular_size_count,
      out_of_stock_sizes_json = excluded.out_of_stock_sizes_json,
      updated_at = excluded.updated_at
  `;

  await database.transaction(async (tx) => {
    for (const row of rows) {
      await tx.execute(sql, [
        row.dateUs,
        row.storeId,
        row.skc,
        row.storeName,
        row.spu,
        row.productCode,
        row.daysOnline,
        row.orders1d,
        row.units1d,
        row.orders7d,
        row.units7d,
        row.orders14d,
        row.units14d,
        row.consecutiveSaleDays,
        row.netIncomeUsd14d,
        row.returnCount14d,
        row.afterSaleRatePct,
        row.estimatedNetProfitCny14d,
        row.totalInventory,
        row.regularSizeCount,
        row.inStockRegularSizeCount,
        JSON.stringify(row.outOfStockSizes),
        timestamp,
      ]);
    }
  });

  return rows.length;
}

/**
 * Idempotently writes Ziniao-collected traffic funnel fields for a store/day.
 * Preserves existing OpenAPI sales/inventory/profit columns when the row already exists.
 */
export async function upsertDailyProductTrafficMetrics(
  database: SchemaDatabase,
  input: {
    dateUs: string;
    storeId: string;
    storeName: string;
    items: DailyProductTrafficItemInput[];
    now: Date;
  },
): Promise<number> {
  if (input.items.length === 0) return 0;
  const timestamp = input.now.toISOString();
  const upsertSql = `
    INSERT INTO daily_product_metrics
      (date_us, store_id, skc, store_name, spu, product_code,
       impressions_1d, clicks_1d, ctr_1d_pct, add_to_cart_1d, visitors_1d,
       impressions_7d, clicks_7d, ctr_7d_pct, add_to_cart_7d, visitors_7d,
       traffic_synced_at, updated_at)
    VALUES
      ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
    ON CONFLICT(date_us, store_id, skc) DO UPDATE SET
      store_name = COALESCE(NULLIF(daily_product_metrics.store_name, ''), excluded.store_name),
      spu = COALESCE(NULLIF(daily_product_metrics.spu, ''), excluded.spu),
      product_code = COALESCE(NULLIF(daily_product_metrics.product_code, ''), excluded.product_code),
      impressions_1d = excluded.impressions_1d,
      clicks_1d = excluded.clicks_1d,
      ctr_1d_pct = excluded.ctr_1d_pct,
      add_to_cart_1d = excluded.add_to_cart_1d,
      visitors_1d = excluded.visitors_1d,
      impressions_7d = excluded.impressions_7d,
      clicks_7d = excluded.clicks_7d,
      ctr_7d_pct = excluded.ctr_7d_pct,
      add_to_cart_7d = excluded.add_to_cart_7d,
      visitors_7d = excluded.visitors_7d,
      traffic_synced_at = excluded.traffic_synced_at,
      updated_at = excluded.updated_at
  `;
  const backfillOnlineMetaSql = `
    UPDATE store_online_products
    SET
      title = CASE WHEN title = '' AND $1 <> '' THEN $1 ELSE title END,
      image_url = CASE WHEN image_url = '' AND $2 <> '' THEN $2 ELSE image_url END,
      product_code = CASE WHEN product_code = '' AND $3 <> '' THEN $3 ELSE product_code END
    WHERE store_id = $4 AND skc = $5
      AND ((title = '' AND $1 <> '') OR (image_url = '' AND $2 <> '') OR (product_code = '' AND $3 <> ''))
  `;

  let written = 0;
  await database.transaction(async (tx) => {
    for (const item of input.items) {
      const skc = item.skc.trim();
      if (!skc) continue;
      written += 1;
      await tx.execute(upsertSql, [
        input.dateUs,
        input.storeId,
        skc,
        input.storeName,
        item.spu?.trim() ?? "",
        item.productCode?.trim() ?? "",
        item.impressions1d,
        item.clicks1d,
        item.ctr1dPct,
        item.addToCart1d,
        item.visitors1d,
        item.impressions7d,
        item.clicks7d,
        item.ctr7dPct,
        item.addToCart7d,
        item.visitors7d,
        timestamp,
        timestamp,
      ]);
      const title = item.title?.trim() ?? "";
      const imageUrl = item.imageUrl?.trim() ?? "";
      const productCode = item.productCode?.trim() ?? "";
      if (title || imageUrl || productCode) {
        await tx.execute(backfillOnlineMetaSql, [title, imageUrl, productCode, input.storeId, skc]);
      }
    }
  });
  return written;
}

export async function listStoreOnlineProducts(
  database: SchemaDatabase,
  options: { storeId?: string; includeOffline?: boolean } = {},
): Promise<StoreOnlineProductRow[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.storeId) {
    params.push(options.storeId);
    conditions.push(`store_id = $${params.length}`);
  }
  if (!options.includeOffline) {
    conditions.push(`shelf_status = 'online'`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = await database.query<Record<string, unknown>>(
    `
      SELECT store_id AS "storeId", skc, store_name AS "storeName", spu,
        product_code AS "productCode", title, image_url AS "imageUrl",
        category_id AS "categoryId", color, shelf_status AS "shelfStatus",
        first_shelf_time AS "firstShelfTime", min_cost_usd AS "minCostUsd",
        total_inventory AS "totalInventory", regular_size_count AS "regularSizeCount",
        in_stock_regular_size_count AS "inStockRegularSizeCount",
        out_of_stock_sizes_json AS "outOfStockSizesJson", skus_json AS "skusJson",
        synced_at AS "syncedAt", updated_at AS "updatedAt"
      FROM store_online_products
      ${where}
      ORDER BY store_name, product_code, skc
    `,
    params,
  );
  return rows.map(mapOnlineProductRow);
}

export async function listDailyProductMetrics(
  database: SchemaDatabase,
  options: { dateUs?: string; storeId?: string } = {},
): Promise<DailyProductMetricRow[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.dateUs) {
    params.push(options.dateUs);
    conditions.push(`date_us = $${params.length}`);
  }
  if (options.storeId) {
    params.push(options.storeId);
    conditions.push(`store_id = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = await database.query<Record<string, unknown>>(
    `
      SELECT date_us AS "dateUs", store_id AS "storeId", skc, store_name AS "storeName", spu,
        product_code AS "productCode", days_online AS "daysOnline",
        orders_1d AS "orders1d", units_1d AS "units1d",
        orders_7d AS "orders7d", units_7d AS "units7d",
        orders_14d AS "orders14d", units_14d AS "units14d",
        consecutive_sale_days AS "consecutiveSaleDays",
        net_income_usd_14d AS "netIncomeUsd14d",
        return_count_14d AS "returnCount14d",
        after_sale_rate_pct AS "afterSaleRatePct",
        estimated_net_profit_cny_14d AS "estimatedNetProfitCny14d",
        total_inventory AS "totalInventory", regular_size_count AS "regularSizeCount",
        in_stock_regular_size_count AS "inStockRegularSizeCount",
        out_of_stock_sizes_json AS "outOfStockSizesJson",
        impressions_1d AS "impressions1d", clicks_1d AS "clicks1d",
        ctr_1d_pct AS "ctr1dPct", add_to_cart_1d AS "addToCart1d", visitors_1d AS "visitors1d",
        impressions_7d AS "impressions7d", clicks_7d AS "clicks7d",
        ctr_7d_pct AS "ctr7dPct", add_to_cart_7d AS "addToCart7d", visitors_7d AS "visitors7d",
        traffic_synced_at AS "trafficSyncedAt", updated_at AS "updatedAt"
      FROM daily_product_metrics
      ${where}
      ORDER BY date_us DESC, store_id, skc
    `,
    params,
  );
  return rows.map(mapDailyMetricRow);
}

export async function listProductOrderCoverage(database: SchemaDatabase, dateUs: string) {
  return database.query<{ storeId: string; windowFrom: string; windowTo: string }>(`
    SELECT store_id AS "storeId", window_from AS "windowFrom", window_to AS "windowTo"
    FROM order_sync_runs WHERE status = 'completed' AND window_to >= $1
  `, [dateUs]);
}

export async function listAvailableMetricDates(database: SchemaDatabase, limit = 30): Promise<string[]> {
  const rows = await database.query<{ dateUs: string }>(
    `SELECT DISTINCT date_us AS "dateUs" FROM daily_product_metrics ORDER BY date_us DESC LIMIT $1`,
    [limit],
  );
  return rows.map((row) => row.dateUs).filter(Boolean);
}

export async function ensureProductCatalogSyncStatus(
  database: SchemaQueryable,
  store: OfficialOrderStore,
  now: Date,
): Promise<void> {
  await database.execute(
    `
      INSERT INTO product_catalog_sync_statuses
        (store_id, store_name, status, next_sync_at, updated_at)
      VALUES ($1, $2, 'due', $3, $4)
      ON CONFLICT(store_id) DO UPDATE SET
        store_name = excluded.store_name,
        next_sync_at = excluded.next_sync_at
      WHERE product_catalog_sync_statuses.store_name <> excluded.store_name
        OR product_catalog_sync_statuses.next_sync_at <> excluded.next_sync_at
    `,
    [store.storeId, store.storeName, nextProductCatalogSyncAt(now), now.toISOString()],
  );
}

export async function hasScheduledProductCatalogSyncSince(
  database: SchemaDatabase,
  storeId: string,
  since: string,
): Promise<boolean> {
  return Boolean(
    await database.queryOne(
      `
        SELECT 1 FROM product_catalog_sync_runs
        WHERE store_id = $1 AND trigger_kind = 'scheduled' AND created_at >= $2
        LIMIT 1
      `,
      [storeId, since],
    ),
  );
}

export async function createProductCatalogSyncRun(
  database: SchemaDatabase,
  store: OfficialOrderStore,
  trigger: "manual" | "scheduled",
  now: Date,
): Promise<{ runId: string; reused: boolean }> {
  return await database.transaction(async (tx) => {
    await ensureProductCatalogSyncStatus(tx, store, now);
    const existing = await tx.queryOne<{ runId: string }>(
      `
        SELECT run_id AS "runId" FROM product_catalog_sync_runs
        WHERE store_id = $1 AND status IN ('queued', 'running')
        ORDER BY created_at LIMIT 1
      `,
      [store.storeId],
    );
    if (existing) return { runId: existing.runId, reused: true };
    const runId = randomUUID();
    const timestamp = now.toISOString();
    await tx.execute(
      `
        INSERT INTO product_catalog_sync_runs
          (run_id, store_id, store_name, trigger_kind, status, created_at, updated_at)
        VALUES ($1, $2, $3, $4, 'queued', $5, $6)
      `,
      [runId, store.storeId, store.storeName, trigger, timestamp, timestamp],
    );
    await tx.execute(
      `UPDATE product_catalog_sync_statuses SET status = 'queued', last_error = NULL, updated_at = $1 WHERE store_id = $2`,
      [timestamp, store.storeId],
    );
    return { runId, reused: false };
  });
}

export async function startProductCatalogSyncRun(
  database: SchemaDatabase,
  runId: string,
  now: Date,
): Promise<boolean> {
  const timestamp = now.toISOString();
  return await database.transaction(async (tx) => {
    const result = await tx.execute(
      `
        UPDATE product_catalog_sync_runs SET status = 'running', started_at = $1, updated_at = $2
        WHERE run_id = $3 AND status = 'queued'
      `,
      [timestamp, timestamp, runId],
    );
    const changed = result.rowCount === 1;
    if (changed) {
      await tx.execute(
        `
          UPDATE product_catalog_sync_statuses SET status = 'running', updated_at = $1
          WHERE store_id = (SELECT store_id FROM product_catalog_sync_runs WHERE run_id = $2)
        `,
        [timestamp, runId],
      );
    }
    return changed;
  });
}

export async function finishProductCatalogSyncRun(
  database: SchemaDatabase,
  runId: string,
  status: Exclude<ProductCatalogSyncRunStatus, "queued" | "running">,
  counts: { skcCount: number; spuCount: number; failedSpuCount: number },
  now: Date,
  error?: string,
): Promise<void> {
  const timestamp = now.toISOString();
  const next = nextProductCatalogSyncAt(now);
  await database.transaction(async (tx) => {
    await tx.execute(
      `
        UPDATE product_catalog_sync_runs
        SET status = $1, skc_count = $2, spu_count = $3, failed_spu_count = $4,
          error_detail = $5, completed_at = $6, updated_at = $7
        WHERE run_id = $8
      `,
      [status, counts.skcCount, counts.spuCount, counts.failedSpuCount, error ?? null, timestamp, timestamp, runId],
    );
    await tx.execute(
      `
        UPDATE product_catalog_sync_statuses
        SET status = $1,
          last_success_at = CASE WHEN $2 = 'completed' THEN $3 ELSE last_success_at END,
          next_sync_at = $4,
          skc_count = CASE WHEN $2 = 'completed' THEN $5 ELSE skc_count END,
          spu_count = CASE WHEN $2 = 'completed' THEN $6 ELSE spu_count END,
          failed_spu_count = CASE WHEN $2 = 'completed' THEN $7 ELSE failed_spu_count END,
          last_error = $8,
          updated_at = $9
        WHERE store_id = (SELECT store_id FROM product_catalog_sync_runs WHERE run_id = $10)
      `,
      [
        status,
        status,
        timestamp,
        next,
        counts.skcCount,
        counts.spuCount,
        counts.failedSpuCount,
        error ?? null,
        timestamp,
        runId,
      ],
    );
  });
}

export async function getProductCatalogSyncRun(database: SchemaDatabase, runId: string) {
  return await database.queryOne<{
    runId: string;
    storeId: string;
    storeName: string;
    trigger: string;
    status: string;
    skcCount: number;
    spuCount: number;
    failedSpuCount: number;
    errorDetail: string | null;
    createdAt: string;
  }>(
    `
      SELECT run_id AS "runId", store_id AS "storeId", store_name AS "storeName",
        trigger_kind AS "trigger", status, skc_count AS "skcCount",
        spu_count AS "spuCount", failed_spu_count AS "failedSpuCount",
        error_detail AS "errorDetail", created_at AS "createdAt"
      FROM product_catalog_sync_runs WHERE run_id = $1
    `,
    [runId],
  );
}

export async function listProductCatalogSyncStatuses(
  database: SchemaDatabase,
): Promise<ProductCatalogSyncStatus[]> {
  const rows = await database.query<Record<string, unknown>>(`
    SELECT store_id AS "storeId", store_name AS "storeName", status,
      last_success_at AS "lastSuccessAt", next_sync_at AS "nextSyncAt",
      skc_count AS "skcCount", spu_count AS "spuCount",
      failed_spu_count AS "failedSpuCount", last_error AS "lastError",
      updated_at AS "updatedAt"
    FROM product_catalog_sync_statuses ORDER BY store_name, store_id
  `);
  return rows.map((row) => ({
    storeId: String(row.storeId ?? ""),
    storeName: String(row.storeName ?? ""),
    status: String(row.status ?? ""),
    lastSuccessAt: typeof row.lastSuccessAt === "string" ? row.lastSuccessAt : null,
    nextSyncAt: String(row.nextSyncAt ?? ""),
    skcCount: intOrZero(row.skcCount),
    spuCount: intOrZero(row.spuCount),
    failedSpuCount: intOrZero(row.failedSpuCount),
    lastError: typeof row.lastError === "string" ? row.lastError : null,
    updatedAt: String(row.updatedAt ?? ""),
  }));
}

export interface OperationsCatalogQueryFilter {
  storeIds?: string[];
  shelfStatus?: "all" | "online" | "offline";
  q?: string;
  minPrice?: number;
  maxPrice?: number;
  minInventory?: number;
  maxInventory?: number;
  stockFilter?: "all" | "out_of_stock" | "has_stockout_size";
  page?: number;
  pageSize?: number;
}

export interface OperationsStoreStat {
  storeId: string;
  storeName: string;
  onlineCount: number;
  offlineCount: number;
  totalCount: number;
  lastSyncedAt: string | null;
}

export type OperationsProductPatch =
  | {
      kind: "shelf_change";
      storeId: string;
      skc: string;
      shelfStatus: "online" | "offline";
    }
  | {
      kind: "update_title";
      storeId: string;
      spu: string;
      title: string;
    }
  | {
      kind: "update_price";
      storeId: string;
      skc: string;
      skuPrices: Array<{ skuCode: string; costPrice: number }>;
    }
  | {
      kind: "update_inventory";
      storeId: string;
      skc: string;
      skuInventories: Array<{ skuCode: string; inventory: number }>;
    };

export async function queryOnlineProductsForOperations(
  database: SchemaDatabase,
  filter: OperationsCatalogQueryFilter = {},
): Promise<{
  items: StoreOnlineProductRow[];
  total: number;
  page: number;
  pageSize: number;
  storeStats: OperationsStoreStat[];
}> {
  const page = Math.max(1, Math.trunc(filter.page ?? 1));
  const pageSize = Math.min(200, Math.max(1, Math.trunc(filter.pageSize ?? 50)));
  const offset = (page - 1) * pageSize;

  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filter.storeIds && filter.storeIds.length > 0) {
    params.push(filter.storeIds);
    conditions.push(`store_id = ANY($${params.length}::text[])`);
  }
  const shelfStatus = filter.shelfStatus ?? "online";
  if (shelfStatus === "online" || shelfStatus === "offline") {
    params.push(shelfStatus);
    conditions.push(`shelf_status = $${params.length}`);
  }
  const keyword = filter.q?.trim();
  if (keyword) {
    params.push(`%${keyword}%`);
    const p = `$${params.length}`;
    conditions.push(
      `(product_code ILIKE ${p} OR skc ILIKE ${p} OR spu ILIKE ${p} OR title ILIKE ${p} OR color ILIKE ${p})`,
    );
  }
  if (filter.minPrice !== undefined && Number.isFinite(filter.minPrice)) {
    params.push(filter.minPrice);
    conditions.push(`min_cost_usd IS NOT NULL AND min_cost_usd >= $${params.length}`);
  }
  if (filter.maxPrice !== undefined && Number.isFinite(filter.maxPrice)) {
    params.push(filter.maxPrice);
    conditions.push(`min_cost_usd IS NOT NULL AND min_cost_usd <= $${params.length}`);
  }
  if (filter.minInventory !== undefined && Number.isFinite(filter.minInventory)) {
    params.push(Math.round(filter.minInventory));
    conditions.push(`total_inventory >= $${params.length}`);
  }
  if (filter.maxInventory !== undefined && Number.isFinite(filter.maxInventory)) {
    params.push(Math.round(filter.maxInventory));
    conditions.push(`total_inventory <= $${params.length}`);
  }
  if (filter.stockFilter === "out_of_stock") {
    conditions.push(`total_inventory <= 0`);
  } else if (filter.stockFilter === "has_stockout_size") {
    conditions.push(`out_of_stock_sizes_json <> '[]'`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const countRows = await database.query<{ total: string | number }>(
    `SELECT COUNT(*)::int AS total FROM store_online_products ${where}`,
    params,
  );
  const total = Number(countRows[0]?.total ?? 0);

  const listParams = [...params, pageSize, offset];
  const rows = await database.query<Record<string, unknown>>(
    `
      SELECT store_id AS "storeId", skc, store_name AS "storeName", spu,
        product_code AS "productCode", title, image_url AS "imageUrl",
        category_id AS "categoryId", color, shelf_status AS "shelfStatus",
        first_shelf_time AS "firstShelfTime", min_cost_usd AS "minCostUsd",
        total_inventory AS "totalInventory", regular_size_count AS "regularSizeCount",
        in_stock_regular_size_count AS "inStockRegularSizeCount",
        out_of_stock_sizes_json AS "outOfStockSizesJson", skus_json AS "skusJson",
        synced_at AS "syncedAt", updated_at AS "updatedAt"
      FROM store_online_products
      ${where}
      ORDER BY store_name ASC, product_code ASC, skc ASC
      LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
    `,
    listParams,
  );

  const statRows = await database.query<Record<string, unknown>>(`
    SELECT store_id AS "storeId",
      MAX(store_name) AS "storeName",
      COUNT(*) FILTER (WHERE shelf_status = 'online')::int AS "onlineCount",
      COUNT(*) FILTER (WHERE shelf_status = 'offline')::int AS "offlineCount",
      COUNT(*)::int AS "totalCount",
      MAX(synced_at) AS "lastSyncedAt"
    FROM store_online_products
    GROUP BY store_id
    ORDER BY MAX(store_name), store_id
  `);

  return {
    items: rows.map(mapOnlineProductRow),
    total,
    page,
    pageSize,
    storeStats: statRows.map((row) => ({
      storeId: String(row.storeId ?? ""),
      storeName: String(row.storeName ?? ""),
      onlineCount: intOrZero(row.onlineCount),
      offlineCount: intOrZero(row.offlineCount),
      totalCount: intOrZero(row.totalCount),
      lastSyncedAt: typeof row.lastSyncedAt === "string" && row.lastSyncedAt.trim()
        ? row.lastSyncedAt
        : null,
    })),
  };
}

export async function matchOnlineProductsByCodes(
  database: SchemaDatabase,
  input: { storeIds?: string[]; tokens: string[] },
): Promise<{
  items: StoreOnlineProductRow[];
  matchedTokens: string[];
  unmatchedTokens: string[];
}> {
  const cleaned = [...new Set(input.tokens.map((token) => token.trim()).filter(Boolean))];
  if (cleaned.length === 0) {
    return { items: [], matchedTokens: [], unmatchedTokens: [] };
  }
  const lowerTokens = cleaned.map((token) => token.toLowerCase());
  const params: unknown[] = [lowerTokens];
  const conditions = [
    `(LOWER(product_code) = ANY($1::text[]) OR LOWER(skc) = ANY($1::text[]) OR LOWER(spu) = ANY($1::text[]))`,
  ];
  if (input.storeIds && input.storeIds.length > 0) {
    params.push(input.storeIds);
    conditions.push(`store_id = ANY($${params.length}::text[])`);
  }
  const rows = await database.query<Record<string, unknown>>(
    `
      SELECT store_id AS "storeId", skc, store_name AS "storeName", spu,
        product_code AS "productCode", title, image_url AS "imageUrl",
        category_id AS "categoryId", color, shelf_status AS "shelfStatus",
        first_shelf_time AS "firstShelfTime", min_cost_usd AS "minCostUsd",
        total_inventory AS "totalInventory", regular_size_count AS "regularSizeCount",
        in_stock_regular_size_count AS "inStockRegularSizeCount",
        out_of_stock_sizes_json AS "outOfStockSizesJson", skus_json AS "skusJson",
        synced_at AS "syncedAt", updated_at AS "updatedAt"
      FROM store_online_products
      WHERE ${conditions.join(" AND ")}
      ORDER BY store_name ASC, product_code ASC, skc ASC
    `,
    params,
  );
  const items = rows.map(mapOnlineProductRow);
  const matchedSet = new Set<string>();
  for (const item of items) {
    if (item.productCode) matchedSet.add(item.productCode.toLowerCase());
    if (item.skc) matchedSet.add(item.skc.toLowerCase());
    if (item.spu) matchedSet.add(item.spu.toLowerCase());
  }
  const matchedTokens = cleaned.filter((token) => matchedSet.has(token.toLowerCase()));
  const unmatchedTokens = cleaned.filter((token) => !matchedSet.has(token.toLowerCase()));
  return { items, matchedTokens, unmatchedTokens };
}

export async function patchOnlineProductAfterOperation(
  database: SchemaDatabase,
  patch: OperationsProductPatch,
  now: Date,
): Promise<void> {
  const updatedAt = now.toISOString();
  if (patch.kind === "shelf_change") {
    await database.execute(
      `UPDATE store_online_products SET shelf_status = $1, updated_at = $2 WHERE store_id = $3 AND skc = $4`,
      [patch.shelfStatus, updatedAt, patch.storeId, patch.skc],
    );
    return;
  }
  if (patch.kind === "update_title") {
    await database.execute(
      `UPDATE store_online_products SET title = $1, updated_at = $2 WHERE store_id = $3 AND spu = $4`,
      [patch.title, updatedAt, patch.storeId, patch.spu],
    );
    return;
  }

  const rows = await database.query<Record<string, unknown>>(
    `
      SELECT skus_json AS "skusJson", min_cost_usd AS "minCostUsd"
      FROM store_online_products
      WHERE store_id = $1 AND skc = $2
    `,
    [patch.storeId, patch.skc],
  );
  const row = rows[0];
  if (!row) return;
  const skus = parseJsonArray<OnlineCatalogSku>(row.skusJson);

  if (patch.kind === "update_price") {
    const priceBySku = new Map(
      patch.skuPrices.map((entry) => [entry.skuCode, Number(entry.costPrice.toFixed(2))]),
    );
    const updatedSkus = skus.map((sku) => {
      const next = priceBySku.get(sku.skuCode);
      return next !== undefined ? { ...sku, costPrice: next, currency: "USD" } : sku;
    });
    const usdPrices = updatedSkus
      .filter((sku) => (!sku.currency || sku.currency.toUpperCase() === "USD") && typeof sku.costPrice === "number")
      .map((sku) => sku.costPrice as number);
    const minCostUsd = usdPrices.length > 0 ? Math.min(...usdPrices) : finiteOrNull(row.minCostUsd);
    await database.execute(
      `UPDATE store_online_products SET skus_json = $1, min_cost_usd = $2, updated_at = $3 WHERE store_id = $4 AND skc = $5`,
      [JSON.stringify(updatedSkus), minCostUsd, updatedAt, patch.storeId, patch.skc],
    );
    return;
  }

  const invBySku = new Map(
    patch.skuInventories.map((entry) => [entry.skuCode, Math.max(0, Math.round(entry.inventory))]),
  );
  const updatedSkus = skus.map((sku) => {
    const next = invBySku.get(sku.skuCode);
    return next !== undefined ? { ...sku, inventory: next } : sku;
  });
  let totalInventory = 0;
  for (const sku of updatedSkus) {
    if (typeof sku.inventory === "number" && Number.isFinite(sku.inventory)) {
      totalInventory += Math.max(0, Math.round(sku.inventory));
    }
  }
  const regularSkus = updatedSkus.filter((sku) => sku.isRegularSize);
  const sizeBasis = regularSkus.length > 0 ? regularSkus : updatedSkus;
  const stockBySize = new Map<string, number | null>();
  for (const sku of sizeBasis) {
    const sizeKey = (sku.size || "DEFAULT").toUpperCase();
    const prev = stockBySize.get(sizeKey);
    const inv = typeof sku.inventory === "number" && Number.isFinite(sku.inventory) ? sku.inventory : null;
    stockBySize.set(sizeKey, prev === null || inv === null ? null : (prev ?? 0) + inv);
  }
  let inStockRegularSizeCount = 0;
  const outOfStockSizes: string[] = [];
  for (const [size, inv] of stockBySize.entries()) {
    if (inv === null) continue;
    if (inv > 0) inStockRegularSizeCount += 1;
    else outOfStockSizes.push(size);
  }
  outOfStockSizes.sort((a, b) => a.localeCompare(b));
  await database.execute(
    `UPDATE store_online_products
     SET skus_json = $1,
         total_inventory = $2,
         in_stock_regular_size_count = $3,
         out_of_stock_sizes_json = $4,
         updated_at = $5
     WHERE store_id = $6 AND skc = $7`,
    [
      JSON.stringify(updatedSkus),
      totalInventory,
      inStockRegularSizeCount,
      JSON.stringify(outOfStockSizes),
      updatedAt,
      patch.storeId,
      patch.skc,
    ],
  );
}
