import { createHash, randomUUID } from "node:crypto";
import {
  addColumnIfMissing,
  type SchemaDatabase,
  type SchemaQueryable,
} from "../../db/schema-db.js";
import type { ForwarderReceipt } from "./forwarder-ledger.js";
import type { OfficialOrderLine } from "./official-orders.js";
import {
  getThreeMonthSyncWindowStartIso,
  nextOrderSyncAt,
} from "./order-sync-schedule.js";

export type SettlementImportKind = "official_orders" | "forwarder_ledger";

export const settlementParserVersion = 8;
const parserVersionTag = `:parser-v${settlementParserVersion}`;

export interface SettlementImport {
  importId: string;
  kind: SettlementImportKind;
  fileName: string;
  contentSha256: string;
  rowCount: number;
  receivedLabel: string;
  storeId: string;
  storeName: string;
  forwarderCode: string;
  forwarderName: string;
  importedAt: string;
}

export interface OfficialOrderStore {
  storeId: string;
  storeName: string;
}

export interface RecordedImport {
  item: SettlementImport;
  idempotent: boolean;
}

export async function migrateSettlement(database: SchemaDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS settlement_imports (
      import_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      file_name TEXT NOT NULL,
      content_sha256 TEXT NOT NULL,
      row_count INTEGER NOT NULL,
      received_label TEXT NOT NULL DEFAULT '',
      store_id TEXT NOT NULL DEFAULT '',
      store_name TEXT NOT NULL DEFAULT '',
      forwarder_code TEXT NOT NULL DEFAULT '',
      forwarder_name TEXT NOT NULL DEFAULT '',
      imported_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS official_order_lines (
      line_id TEXT PRIMARY KEY,
      source_row INTEGER NOT NULL DEFAULT 0,
      order_number TEXT NOT NULL,
      order_status TEXT NOT NULL,
      order_created_at TEXT NOT NULL DEFAULT '',
      required_at TEXT NOT NULL DEFAULT '',
      product_name TEXT NOT NULL DEFAULT '',
      product_code TEXT NOT NULL DEFAULT '',
      spec TEXT NOT NULL DEFAULT '',
      size TEXT NOT NULL DEFAULT '',
      shein_sku TEXT NOT NULL DEFAULT '',
      skc TEXT NOT NULL DEFAULT '',
      product_id TEXT NOT NULL DEFAULT '',
      tracking_number TEXT NOT NULL DEFAULT '',
      package_code TEXT NOT NULL DEFAULT '',
      currency TEXT NOT NULL DEFAULT '',
      expected_income_usd REAL NOT NULL DEFAULT 0,
      consumption_tax_cny REAL NOT NULL DEFAULT 0,
      fulfillment_service_fee_cny REAL NOT NULL DEFAULT 0,
      stock_mark TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '',
      store_id TEXT NOT NULL DEFAULT '',
      store_name TEXT NOT NULL DEFAULT '',
      import_id TEXT NOT NULL,
      imported_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS official_order_lines_order_idx ON official_order_lines(order_number);
    CREATE INDEX IF NOT EXISTS official_order_lines_tracking_idx ON official_order_lines(tracking_number);
    CREATE INDEX IF NOT EXISTS official_order_lines_created_idx ON official_order_lines(order_created_at, order_number, line_id);
    CREATE TABLE IF NOT EXISTS order_sync_statuses (
      store_id TEXT PRIMARY KEY,
      store_name TEXT NOT NULL,
      status TEXT NOT NULL,
      last_success_at TEXT,
      next_sync_at TEXT NOT NULL,
      last_error TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS order_sync_runs (
      run_id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL,
      store_name TEXT NOT NULL,
      trigger_kind TEXT NOT NULL,
      status TEXT NOT NULL,
      window_from TEXT NOT NULL,
      window_to TEXT NOT NULL,
      order_count INTEGER NOT NULL DEFAULT 0,
      return_count INTEGER NOT NULL DEFAULT 0,
      error_detail TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS order_sync_runs_store_idx
      ON order_sync_runs(store_id, created_at);
    CREATE TABLE IF NOT EXISTS return_cases (
      return_id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL,
      store_name TEXT NOT NULL,
      return_number TEXT NOT NULL,
      order_number TEXT NOT NULL,
      status TEXT NOT NULL,
      reason TEXT NOT NULL,
      return_package_status TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      platform_updated_at TEXT NOT NULL,
      completed_at TEXT NOT NULL,
      currency TEXT NOT NULL,
      refund_amount REAL NOT NULL DEFAULT 0,
      carrier TEXT NOT NULL,
      tracking_number TEXT NOT NULL,
      synced_at TEXT NOT NULL,
      UNIQUE(store_id, return_number)
    );
    CREATE INDEX IF NOT EXISTS return_cases_order_idx ON return_cases(store_id, order_number);
    CREATE TABLE IF NOT EXISTS return_items (
      return_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      order_line_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      product_code TEXT NOT NULL,
      product_name TEXT NOT NULL,
      sku TEXT NOT NULL,
      spec TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      PRIMARY KEY(return_id, item_id)
    );
    CREATE TABLE IF NOT EXISTS forwarder_receipts (
      receipt_id TEXT PRIMARY KEY,
      import_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      received_on TEXT NOT NULL,
      received_label TEXT NOT NULL,
      source_row INTEGER NOT NULL DEFAULT 0,
      internal_order_id TEXT NOT NULL,
      online_order_number TEXT NOT NULL DEFAULT '',
      forwarder_product_code TEXT NOT NULL DEFAULT '',
      tracking_number TEXT NOT NULL DEFAULT '',
      shop_name TEXT NOT NULL DEFAULT '',
      declared_price_usd REAL NOT NULL DEFAULT 0,
      forwarder_code TEXT NOT NULL DEFAULT '',
      forwarder_name TEXT NOT NULL DEFAULT '',
      intl_freight_cny REAL NOT NULL DEFAULT 0,
      last_mile_cny REAL NOT NULL DEFAULT 0,
      operation_fee_cny REAL NOT NULL DEFAULT 0,
      packing_cny REAL NOT NULL DEFAULT 0,
      last_mile_freight_cny REAL NOT NULL DEFAULT 0,
      weight_kg REAL NOT NULL DEFAULT 0,
      imported_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS forwarder_receipts_order_idx ON forwarder_receipts(online_order_number);
    CREATE INDEX IF NOT EXISTS forwarder_receipts_tracking_idx ON forwarder_receipts(tracking_number);
  `);

  await addColumnIfMissing(database, "forwarder_receipts", "last_mile_freight_cny", "REAL NOT NULL DEFAULT 0");
  await addColumnIfMissing(database, "forwarder_receipts", "weight_kg", "REAL NOT NULL DEFAULT 0");
  await addColumnIfMissing(database, "forwarder_receipts", "forwarder_code", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing(database, "forwarder_receipts", "forwarder_name", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing(database, "forwarder_receipts", "operation_fee_cny", "REAL NOT NULL DEFAULT 0");
  await addColumnIfMissing(database, "official_order_lines", "source_row", "INTEGER NOT NULL DEFAULT 0");
  await addColumnIfMissing(database, "official_order_lines", "fulfillment_service_fee_cny", "REAL NOT NULL DEFAULT 0");
  await addColumnIfMissing(database, "official_order_lines", "store_id", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing(database, "official_order_lines", "store_name", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing(database, "official_order_lines", "platform_updated_at", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing(database, "official_order_lines", "source_kind", "TEXT NOT NULL DEFAULT 'import'");
  await addColumnIfMissing(database, "official_order_lines", "fulfillment_mode", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing(database, "official_order_lines", "signed_at", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing(database, "official_order_lines", "product_image_url", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing(database, "official_order_lines", "fulfillment_fee_usd", "REAL");
  await addColumnIfMissing(database, "official_order_lines", "shipping_subsidy_usd", "REAL");
  await addColumnIfMissing(database, "settlement_imports", "store_id", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing(database, "return_cases", "return_package_status", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing(database, "settlement_imports", "store_name", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing(database, "settlement_imports", "forwarder_code", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing(database, "settlement_imports", "forwarder_name", "TEXT NOT NULL DEFAULT ''");

  await database.exec(`
    UPDATE forwarder_receipts
      SET forwarder_code = 'honglian', forwarder_name = '弘联'
      WHERE forwarder_code = '' AND forwarder_name = '';
    UPDATE settlement_imports
      SET forwarder_code = 'honglian', forwarder_name = '弘联'
      WHERE kind = 'forwarder_ledger' AND forwarder_code = '' AND forwarder_name = '';
  `);

  const digestIndexColumns = (
    await database.query<{ name: string }>(`
      SELECT a.attname AS name
      FROM pg_class idx
      JOIN pg_index i ON i.indexrelid = idx.oid
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
      JOIN pg_namespace n ON n.oid = idx.relnamespace
      WHERE idx.relname = 'settlement_imports_digest_idx'
        AND n.nspname = current_schema()
      ORDER BY array_position(i.indkey, a.attnum)
    `)
  ).map(({ name }) => name);
  if (digestIndexColumns.join(",") !== "kind,content_sha256,store_id") {
    await database.exec(`
      DROP INDEX IF EXISTS settlement_imports_digest_idx;
      CREATE UNIQUE INDEX settlement_imports_digest_idx
        ON settlement_imports(kind, content_sha256, store_id);
    `);
  }

  const hasLegacySubsidy = Boolean(
    await database.queryOne(`
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'forwarder_receipts'
        AND column_name = 'shipping_subsidy_cny'
    `),
  );
  if (hasLegacySubsidy) {
    await database.execute(`
      UPDATE forwarder_receipts SET last_mile_freight_cny = shipping_subsidy_cny
      WHERE last_mile_freight_cny = 0 AND shipping_subsidy_cny <> 0
    `);
  }

  await database.exec(`
    DELETE FROM official_order_lines
    WHERE line_id IN (
      SELECT line_id FROM (
        SELECT
          line_id,
          ROW_NUMBER() OVER (
            PARTITION BY store_id, order_number, split_part(line_id, '|', 3)
            ORDER BY
              (fulfillment_fee_usd IS NOT NULL) DESC,
              imported_at DESC,
              platform_updated_at DESC,
              line_id DESC
          ) AS rn
        FROM official_order_lines
        WHERE split_part(line_id, '|', 3) <> ''
          AND line_id NOT LIKE '%#%'
      ) ranked
      WHERE rn > 1
    );
    UPDATE official_order_lines a
    SET line_id = a.store_id || '|' || a.order_number || '|' || split_part(a.line_id, '|', 3)
    WHERE a.source_kind = 'sync'
      AND split_part(a.line_id, '|', 3) <> ''
      AND a.line_id LIKE '%|%|%|%'
      AND a.line_id NOT LIKE '%#%'
      AND NOT EXISTS (
        SELECT 1 FROM official_order_lines b
        WHERE b.line_id = a.store_id || '|' || a.order_number || '|' || split_part(a.line_id, '|', 3)
      );
    CREATE TABLE IF NOT EXISTS store_online_products (
      store_id TEXT NOT NULL,
      skc TEXT NOT NULL,
      store_name TEXT NOT NULL DEFAULT '',
      spu TEXT NOT NULL DEFAULT '',
      product_code TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      image_url TEXT NOT NULL DEFAULT '',
      category_id TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '',
      shelf_status TEXT NOT NULL DEFAULT 'online',
      first_shelf_time TEXT,
      min_cost_usd REAL,
      total_inventory INTEGER NOT NULL DEFAULT 0,
      regular_size_count INTEGER NOT NULL DEFAULT 0,
      in_stock_regular_size_count INTEGER NOT NULL DEFAULT 0,
      out_of_stock_sizes_json TEXT NOT NULL DEFAULT '[]',
      skus_json TEXT NOT NULL DEFAULT '[]',
      synced_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (store_id, skc)
    );
    CREATE INDEX IF NOT EXISTS store_online_products_code_idx
      ON store_online_products(product_code);
    CREATE TABLE IF NOT EXISTS daily_product_metrics (
      date_us TEXT NOT NULL,
      store_id TEXT NOT NULL,
      skc TEXT NOT NULL,
      store_name TEXT NOT NULL DEFAULT '',
      spu TEXT NOT NULL DEFAULT '',
      product_code TEXT NOT NULL DEFAULT '',
      days_online INTEGER,
      orders_1d INTEGER NOT NULL DEFAULT 0,
      units_1d INTEGER NOT NULL DEFAULT 0,
      orders_7d INTEGER NOT NULL DEFAULT 0,
      units_7d INTEGER NOT NULL DEFAULT 0,
      orders_14d INTEGER NOT NULL DEFAULT 0,
      units_14d INTEGER NOT NULL DEFAULT 0,
      consecutive_sale_days INTEGER NOT NULL DEFAULT 0,
      net_income_usd_14d REAL NOT NULL DEFAULT 0,
      return_count_14d INTEGER NOT NULL DEFAULT 0,
      after_sale_rate_pct REAL NOT NULL DEFAULT 0,
      estimated_net_profit_cny_14d REAL,
      total_inventory INTEGER NOT NULL DEFAULT 0,
      regular_size_count INTEGER NOT NULL DEFAULT 0,
      in_stock_regular_size_count INTEGER NOT NULL DEFAULT 0,
      out_of_stock_sizes_json TEXT NOT NULL DEFAULT '[]',
      impressions_1d INTEGER,
      clicks_1d INTEGER,
      ctr_1d_pct REAL,
      add_to_cart_1d INTEGER,
      visitors_1d INTEGER,
      impressions_7d INTEGER,
      clicks_7d INTEGER,
      ctr_7d_pct REAL,
      add_to_cart_7d INTEGER,
      visitors_7d INTEGER,
      traffic_synced_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (date_us, store_id, skc)
    );
    CREATE INDEX IF NOT EXISTS daily_product_metrics_date_store_idx
      ON daily_product_metrics(date_us, store_id);
    CREATE TABLE IF NOT EXISTS product_catalog_sync_statuses (
      store_id TEXT PRIMARY KEY,
      store_name TEXT NOT NULL,
      status TEXT NOT NULL,
      last_success_at TEXT,
      next_sync_at TEXT NOT NULL,
      skc_count INTEGER NOT NULL DEFAULT 0,
      spu_count INTEGER NOT NULL DEFAULT 0,
      failed_spu_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS product_catalog_sync_runs (
      run_id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL,
      store_name TEXT NOT NULL,
      trigger_kind TEXT NOT NULL,
      status TEXT NOT NULL,
      skc_count INTEGER NOT NULL DEFAULT 0,
      spu_count INTEGER NOT NULL DEFAULT 0,
      failed_spu_count INTEGER NOT NULL DEFAULT 0,
      error_detail TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS product_catalog_sync_runs_store_idx
      ON product_catalog_sync_runs(store_id, created_at);
  `);
}

export function contentDigest(bytes: Uint8Array, parseScope = ""): string {
  return createHash("sha256").update(bytes).update(parserVersionTag).update(parseScope).digest("hex");
}

function importId(kind: SettlementImportKind, digest: string, storeId: string): string {
  return ["settlement_import", kind, storeId, digest].filter(Boolean).join(":");
}

async function findImport(
  database: SchemaQueryable,
  kind: SettlementImportKind,
  digest: string,
  storeId: string,
): Promise<SettlementImport | undefined> {
  return await database.queryOne<SettlementImport & Record<string, unknown>>(
    `
      SELECT import_id AS "importId", kind, file_name AS "fileName", content_sha256 AS "contentSha256",
        row_count AS "rowCount", received_label AS "receivedLabel", store_id AS "storeId",
        store_name AS "storeName", forwarder_code AS "forwarderCode", forwarder_name AS "forwarderName",
        imported_at AS "importedAt"
      FROM settlement_imports WHERE kind = $1 AND content_sha256 = $2 AND store_id = $3
    `,
    [kind, digest, storeId],
  );
}

async function insertImport(
  database: SchemaQueryable,
  kind: SettlementImportKind,
  fileName: string,
  digest: string,
  rowCount: number,
  receivedLabel: string,
  context: { storeId?: string; storeName?: string; forwarderCode?: string; forwarderName?: string },
  now: Date,
): Promise<SettlementImport> {
  const storeId = context.storeId ?? "";
  const item: SettlementImport = {
    importId: importId(kind, digest, storeId),
    kind,
    fileName,
    contentSha256: digest,
    rowCount,
    receivedLabel,
    storeId,
    storeName: context.storeName ?? "",
    forwarderCode: context.forwarderCode ?? "",
    forwarderName: context.forwarderName ?? "",
    importedAt: now.toISOString(),
  };
  await database.execute(
    `
      INSERT INTO settlement_imports
        (import_id, kind, file_name, content_sha256, row_count, received_label, store_id, store_name,
         forwarder_code, forwarder_name, imported_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    `,
    [
      item.importId,
      item.kind,
      item.fileName,
      item.contentSha256,
      item.rowCount,
      item.receivedLabel,
      item.storeId,
      item.storeName,
      item.forwarderCode,
      item.forwarderName,
      item.importedAt,
    ],
  );
  return item;
}

export async function importOfficialOrderLines(
  database: SchemaDatabase,
  store: OfficialOrderStore,
  lines: OfficialOrderLine[],
  fileName: string,
  digest: string,
  now: Date,
): Promise<RecordedImport> {
  return await database.transaction(async (tx) => {
    const existing = await findImport(tx, "official_orders", digest, store.storeId);
    if (existing) return { item: existing, idempotent: true };
    const item = await insertImport(
      tx,
      "official_orders",
      fileName,
      digest,
      lines.length,
      "",
      store,
      now,
    );
    if (store.storeName === "女鞋-001") {
      await tx.execute(
        `UPDATE official_order_lines SET store_id = $1, store_name = $2 WHERE store_id = ''`,
        [store.storeId, store.storeName],
      );
      await tx.execute(
        `UPDATE settlement_imports SET store_id = $1, store_name = $2 WHERE kind = 'official_orders' AND store_id = ''`,
        [store.storeId, store.storeName],
      );
    }
    const BATCH_SIZE = 500;
    const conflictClause = `
      ON CONFLICT(line_id) DO UPDATE SET
        source_row = excluded.source_row, order_status = excluded.order_status,
        order_created_at = excluded.order_created_at, required_at = excluded.required_at,
        product_name = excluded.product_name, product_code = excluded.product_code,
        spec = excluded.spec, size = excluded.size, shein_sku = excluded.shein_sku,
        skc = excluded.skc, product_id = excluded.product_id,
        tracking_number = excluded.tracking_number, package_code = excluded.package_code,
        currency = excluded.currency, expected_income_usd = excluded.expected_income_usd,
        consumption_tax_cny = excluded.consumption_tax_cny,
        fulfillment_service_fee_cny = excluded.fulfillment_service_fee_cny,
        fulfillment_fee_usd = COALESCE(excluded.fulfillment_fee_usd, official_order_lines.fulfillment_fee_usd),
        shipping_subsidy_usd = COALESCE(excluded.shipping_subsidy_usd, official_order_lines.shipping_subsidy_usd),
        stock_mark = excluded.stock_mark,
        fulfillment_mode = CASE WHEN excluded.fulfillment_mode <> ''
          THEN excluded.fulfillment_mode ELSE official_order_lines.fulfillment_mode END,
        signed_at = CASE WHEN excluded.signed_at <> ''
          THEN excluded.signed_at ELSE official_order_lines.signed_at END,
        product_image_url = CASE WHEN excluded.product_image_url <> ''
          THEN excluded.product_image_url ELSE official_order_lines.product_image_url END,
        state = excluded.state, city = excluded.city,
        store_name = excluded.store_name, import_id = excluded.import_id,
        imported_at = excluded.imported_at,
        platform_updated_at = CASE WHEN excluded.platform_updated_at <> ''
          THEN excluded.platform_updated_at ELSE official_order_lines.platform_updated_at END,
        source_kind = excluded.source_kind
    `;
    const COLS = 33;
    for (let offset = 0; offset < lines.length; offset += BATCH_SIZE) {
      const chunk = lines.slice(offset, offset + BATCH_SIZE);
      const values: unknown[] = [];
      const tuples: string[] = [];
      for (let i = 0; i < chunk.length; i += 1) {
        const line = chunk[i]!;
        const base = i * COLS;
        tuples.push(`(${Array.from({ length: COLS }, (_, c) => `$${base + c + 1}`).join(", ")})`);
        values.push(
          `${store.storeId}|${line.lineId}`,
          line.sourceRow,
          line.orderNumber,
          line.orderStatus,
          line.orderCreatedAt,
          line.requiredAt,
          line.productName,
          line.productCode,
          line.spec,
          line.size,
          line.sheinSku,
          line.skc,
          line.productId,
          line.trackingNumber,
          line.packageCode,
          line.currency,
          line.expectedIncomeUsd,
          line.consumptionTaxCny,
          line.fulfillmentServiceFeeCny,
          line.fulfillmentFeeUsd ?? null,
          line.shippingSubsidyUsd ?? null,
          line.stockMark,
          line.fulfillmentMode ?? "",
          line.signedAt ?? "",
          line.productImageUrl ?? "",
          line.state,
          line.city,
          store.storeId,
          store.storeName,
          item.importId,
          item.importedAt,
          "",
          "import",
        );
      }
      await tx.execute(
        `
          INSERT INTO official_order_lines
            (line_id, source_row, order_number, order_status, order_created_at, required_at, product_name, product_code,
             spec, size, shein_sku, skc, product_id, tracking_number, package_code, currency,
             expected_income_usd, consumption_tax_cny, fulfillment_service_fee_cny,
             fulfillment_fee_usd, shipping_subsidy_usd, stock_mark,
             fulfillment_mode, signed_at, product_image_url, state, city,
             store_id, store_name, import_id, imported_at, platform_updated_at, source_kind)
          VALUES ${tuples.join(", ")}
          ${conflictClause}
        `,
        values,
      );
    }
    return { item, idempotent: false };
  });
}

export async function importForwarderReceipts(
  database: SchemaDatabase,
  receipts: ForwarderReceipt[],
  fileName: string,
  receivedLabel: string,
  digest: string,
  now: Date,
): Promise<RecordedImport> {
  return await database.transaction(async (tx) => {
    const existing = await findImport(tx, "forwarder_ledger", digest, "");
    if (existing) return { item: existing, idempotent: true };
    const item = await insertImport(
      tx,
      "forwarder_ledger",
      fileName,
      digest,
      receipts.length,
      receivedLabel,
      {
        forwarderCode: receipts[0]?.forwarderCode ?? "",
        forwarderName: receipts[0]?.forwarderName ?? "",
      },
      now,
    );
    const BATCH_SIZE = 500;
    const COLS = 21;
    const conflictClause = `
      ON CONFLICT(receipt_id) DO UPDATE SET
        import_id = excluded.import_id,
        file_name = excluded.file_name,
        online_order_number = CASE
          WHEN excluded.online_order_number <> '' THEN excluded.online_order_number
          ELSE forwarder_receipts.online_order_number
        END,
        source_row = excluded.source_row,
        tracking_number = excluded.tracking_number,
        shop_name = excluded.shop_name,
        declared_price_usd = excluded.declared_price_usd,
        forwarder_code = excluded.forwarder_code,
        forwarder_name = excluded.forwarder_name,
        intl_freight_cny = excluded.intl_freight_cny,
        last_mile_cny = excluded.last_mile_cny,
        operation_fee_cny = excluded.operation_fee_cny,
        packing_cny = excluded.packing_cny,
        last_mile_freight_cny = excluded.last_mile_freight_cny,
        weight_kg = excluded.weight_kg,
        imported_at = excluded.imported_at
    `;
    for (let offset = 0; offset < receipts.length; offset += BATCH_SIZE) {
      const chunk = receipts.slice(offset, offset + BATCH_SIZE);
      const values: unknown[] = [];
      const tuples: string[] = [];
      for (let i = 0; i < chunk.length; i += 1) {
        const receipt = chunk[i]!;
        const base = i * COLS;
        tuples.push(`(${Array.from({ length: COLS }, (_, c) => `$${base + c + 1}`).join(", ")})`);
        values.push(
          receipt.receiptId,
          item.importId,
          fileName,
          receipt.receivedOn,
          receipt.receivedLabel,
          receipt.internalOrderId,
          receipt.onlineOrderNumber,
          receipt.sourceRow,
          receipt.forwarderProductCode,
          receipt.trackingNumber,
          receipt.shopName,
          receipt.declaredPriceUsd,
          receipt.forwarderCode,
          receipt.forwarderName,
          receipt.intlFreightCny,
          receipt.lastMileCny,
          receipt.operationFeeCny,
          receipt.packingCny,
          receipt.lastMileFreightCny,
          receipt.weightKg,
          item.importedAt,
        );
      }
      await tx.execute(
        `
          INSERT INTO forwarder_receipts
            (receipt_id, import_id, file_name, received_on, received_label, internal_order_id, online_order_number,
             source_row, forwarder_product_code, tracking_number, shop_name, declared_price_usd,
             forwarder_code, forwarder_name, intl_freight_cny, last_mile_cny, operation_fee_cny,
             packing_cny, last_mile_freight_cny, weight_kg, imported_at)
          VALUES ${tuples.join(", ")}
          ${conflictClause}
        `,
        values,
      );
    }
    return { item, idempotent: false };
  });
}

export interface OfficialOrderLineRow extends OfficialOrderLine {
  storeId: string;
  storeName: string;
  importId: string;
  importedAt: string;
}

export async function listOfficialOrderLines(
  database: SchemaDatabase,
): Promise<OfficialOrderLineRow[]> {
  return await database.query<OfficialOrderLineRow & Record<string, unknown>>(`
    SELECT line_id AS "lineId", order_number AS "orderNumber", order_status AS "orderStatus",
      source_row AS "sourceRow",
      order_created_at AS "orderCreatedAt", required_at AS "requiredAt", product_name AS "productName",
      product_code AS "productCode", spec, size, shein_sku AS "sheinSku", skc, product_id AS "productId",
      tracking_number AS "trackingNumber", package_code AS "packageCode", currency,
      expected_income_usd AS "expectedIncomeUsd", consumption_tax_cny AS "consumptionTaxCny",
      fulfillment_service_fee_cny AS "fulfillmentServiceFeeCny",
      fulfillment_fee_usd AS "fulfillmentFeeUsd",
      shipping_subsidy_usd AS "shippingSubsidyUsd",
      stock_mark AS "stockMark", fulfillment_mode AS "fulfillmentMode",
      signed_at AS "signedAt", product_image_url AS "productImageUrl",
      state, city, store_id AS "storeId", store_name AS "storeName",
      import_id AS "importId", imported_at AS "importedAt"
    FROM official_order_lines
    ORDER BY order_created_at, order_number, line_id
  `);
}

export interface ForwarderReceiptRow extends ForwarderReceipt {
  importId: string;
  fileName: string;
  importedAt: string;
}

export async function listForwarderReceipts(
  database: SchemaDatabase,
): Promise<ForwarderReceiptRow[]> {
  return await database.query<ForwarderReceiptRow & Record<string, unknown>>(`
    SELECT receipt_id AS "receiptId", import_id AS "importId", file_name AS "fileName",
      received_on AS "receivedOn", received_label AS "receivedLabel", internal_order_id AS "internalOrderId",
      source_row AS "sourceRow", online_order_number AS "onlineOrderNumber", forwarder_product_code AS "forwarderProductCode",
      tracking_number AS "trackingNumber", shop_name AS "shopName", declared_price_usd AS "declaredPriceUsd",
      forwarder_code AS "forwarderCode", forwarder_name AS "forwarderName",
      intl_freight_cny AS "intlFreightCny", last_mile_cny AS "lastMileCny",
      operation_fee_cny AS "operationFeeCny", packing_cny AS "packingCny",
      last_mile_freight_cny AS "lastMileFreightCny", weight_kg AS "weightKg", imported_at AS "importedAt"
    FROM forwarder_receipts
    ORDER BY received_on, file_name, source_row, receipt_id
  `);
}

export async function listSettlementImports(
  database: SchemaDatabase,
  limit: number,
): Promise<SettlementImport[]> {
  return await database.query<SettlementImport & Record<string, unknown>>(
    `
      SELECT import_id AS "importId", kind, file_name AS "fileName", content_sha256 AS "contentSha256",
        row_count AS "rowCount", received_label AS "receivedLabel", store_id AS "storeId", store_name AS "storeName",
        forwarder_code AS "forwarderCode", forwarder_name AS "forwarderName", imported_at AS "importedAt"
      FROM settlement_imports ORDER BY imported_at DESC, import_id DESC LIMIT $1
    `,
    [limit],
  );
}

export interface SyncedOrderLine extends OfficialOrderLine {
  updatedAt: string;
}

export interface SyncedReturnItem {
  itemId: string;
  orderLineId: string;
  productId: string;
  productCode: string;
  productName: string;
  sku: string;
  spec: string;
  quantity: number;
}

export interface SyncedReturnCase {
  returnId: string;
  returnNumber: string;
  orderNumber: string;
  status: string;
  returnPackageStatus?: string;
  reason: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string;
  currency: string;
  refundAmount: number;
  carrier: string;
  trackingNumber: string;
  items: SyncedReturnItem[];
}

export async function upsertSyncedOrders(
  database: SchemaDatabase,
  store: OfficialOrderStore,
  lines: SyncedOrderLine[],
  runId: string,
  now: Date,
): Promise<number> {
  if (lines.length === 0) return 0;
  const importedAt = now.toISOString();
  const BATCH_SIZE = 500;
  const COLS = 32;
  const conflictClause = `
    ON CONFLICT(line_id) DO UPDATE SET
      order_status = excluded.order_status, order_created_at = excluded.order_created_at,
      required_at = excluded.required_at, product_name = excluded.product_name,
      product_code = excluded.product_code, spec = excluded.spec, size = excluded.size,
      shein_sku = excluded.shein_sku, skc = excluded.skc, product_id = excluded.product_id,
      tracking_number = excluded.tracking_number, package_code = excluded.package_code,
      currency = excluded.currency, expected_income_usd = excluded.expected_income_usd,
      consumption_tax_cny = excluded.consumption_tax_cny,
      fulfillment_service_fee_cny = excluded.fulfillment_service_fee_cny,
      fulfillment_fee_usd = COALESCE(excluded.fulfillment_fee_usd, official_order_lines.fulfillment_fee_usd),
      shipping_subsidy_usd = COALESCE(excluded.shipping_subsidy_usd, official_order_lines.shipping_subsidy_usd),
      stock_mark = excluded.stock_mark,
      fulfillment_mode = CASE WHEN excluded.fulfillment_mode <> ''
        THEN excluded.fulfillment_mode ELSE official_order_lines.fulfillment_mode END,
      signed_at = CASE WHEN excluded.signed_at <> ''
        THEN excluded.signed_at ELSE official_order_lines.signed_at END,
      product_image_url = CASE WHEN excluded.product_image_url <> ''
        THEN excluded.product_image_url ELSE official_order_lines.product_image_url END,
      state = excluded.state, city = excluded.city,
      store_name = excluded.store_name, import_id = excluded.import_id,
      imported_at = excluded.imported_at, platform_updated_at = excluded.platform_updated_at,
      source_kind = 'sync'
  `;
  await database.transaction(async (tx) => {
    for (let offset = 0; offset < lines.length; offset += BATCH_SIZE) {
      const chunk = lines.slice(offset, offset + BATCH_SIZE);
      const legacyTargets = chunk
        .filter((line) => line.productId && !line.lineId.includes("#"))
        .map((line) => ({
          orderNumber: line.orderNumber,
          productId: line.productId,
          targetLineId: `${store.storeId}|${line.lineId}`,
        }));
      if (legacyTargets.length > 0) {
        const delValues: unknown[] = [store.storeId];
        const delTuples = legacyTargets.map((t, i) => {
          const base = i * 3 + 2;
          delValues.push(t.orderNumber, t.productId, t.targetLineId);
          return `($${base}::text, $${base + 1}::text, $${base + 2}::text)`;
        });
        await tx.execute(
          `
            DELETE FROM official_order_lines o
            USING (VALUES ${delTuples.join(", ")}) AS v(order_number, product_id, target_line_id)
            WHERE o.store_id = $1
              AND o.order_number = v.order_number
              AND split_part(o.line_id, '|', 3) = v.product_id
              AND o.line_id <> v.target_line_id
              AND o.line_id NOT LIKE '%#%'
          `,
          delValues,
        );
      }
      const values: unknown[] = [];
      const tuples: string[] = [];
      for (let i = 0; i < chunk.length; i += 1) {
        const line = chunk[i]!;
        const index = offset + i;
        const base = i * COLS;
        tuples.push(
          `(${Array.from({ length: COLS }, (_, c) => `$${base + c + 1}`).join(", ")}, 'sync')`,
        );
        values.push(
          `${store.storeId}|${line.lineId}`,
          index,
          line.orderNumber,
          line.orderStatus,
          line.orderCreatedAt,
          line.requiredAt,
          line.productName,
          line.productCode,
          line.spec,
          line.size,
          line.sheinSku,
          line.skc,
          line.productId,
          line.trackingNumber,
          line.packageCode,
          line.currency,
          line.expectedIncomeUsd,
          line.consumptionTaxCny,
          line.fulfillmentServiceFeeCny,
          line.fulfillmentFeeUsd ?? null,
          line.shippingSubsidyUsd ?? null,
          line.stockMark,
          line.fulfillmentMode ?? "",
          line.signedAt ?? "",
          line.productImageUrl ?? "",
          line.state,
          line.city,
          store.storeId,
          store.storeName,
          runId,
          importedAt,
          line.updatedAt,
        );
      }
      await tx.execute(
        `
          INSERT INTO official_order_lines
            (line_id, source_row, order_number, order_status, order_created_at, required_at, product_name, product_code,
             spec, size, shein_sku, skc, product_id, tracking_number, package_code, currency,
             expected_income_usd, consumption_tax_cny, fulfillment_service_fee_cny,
             fulfillment_fee_usd, shipping_subsidy_usd, stock_mark,
             fulfillment_mode, signed_at, product_image_url, state, city,
             store_id, store_name, import_id, imported_at, platform_updated_at, source_kind)
          VALUES ${tuples.join(", ")}
          ${conflictClause}
        `,
        values,
      );
    }
  });
  return lines.length;
}

export async function upsertSyncedReturns(
  database: SchemaDatabase,
  store: OfficialOrderStore,
  returns: SyncedReturnCase[],
  now: Date,
): Promise<number> {
  if (returns.length === 0) return 0;
  const upsertCaseSql = `
    INSERT INTO return_cases
      (return_id, store_id, store_name, return_number, order_number, status, reason, return_package_status,
       created_at, platform_updated_at, completed_at, currency, refund_amount,
       carrier, tracking_number, synced_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
    ON CONFLICT(return_id) DO UPDATE SET
      store_name = excluded.store_name, order_number = excluded.order_number,
      status = excluded.status, reason = excluded.reason,
      return_package_status = excluded.return_package_status,
      platform_updated_at = excluded.platform_updated_at, completed_at = excluded.completed_at,
      currency = excluded.currency, refund_amount = excluded.refund_amount,
      carrier = excluded.carrier, tracking_number = excluded.tracking_number,
      synced_at = excluded.synced_at
  `;
  const upsertItemSql = `
    INSERT INTO return_items
      (return_id, item_id, order_line_id, product_id, product_code, product_name, sku, spec, quantity)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    ON CONFLICT(return_id, item_id) DO UPDATE SET
      order_line_id = excluded.order_line_id, product_id = excluded.product_id,
      product_code = excluded.product_code, product_name = excluded.product_name,
      sku = excluded.sku, spec = excluded.spec, quantity = excluded.quantity
  `;
  const syncedAt = now.toISOString();
  await database.transaction(async (tx) => {
    for (const item of returns) {
      const returnId = `${store.storeId}|${item.returnId}`;
      await tx.execute(upsertCaseSql, [
        returnId,
        store.storeId,
        store.storeName,
        item.returnNumber,
        item.orderNumber,
        item.status,
        item.reason,
        item.returnPackageStatus ?? "",
        item.createdAt,
        item.updatedAt,
        item.completedAt,
        item.currency,
        item.refundAmount,
        item.carrier,
        item.trackingNumber,
        syncedAt,
      ]);
      for (const line of item.items) {
        await tx.execute(upsertItemSql, [
          returnId,
          line.itemId,
          line.orderLineId,
          line.productId,
          line.productCode,
          line.productName,
          line.sku,
          line.spec,
          line.quantity,
        ]);
      }
    }
  });
  return returns.length;
}

export async function listReturnCases(database: SchemaDatabase, storeId?: string) {
  const cases = await database.query<Record<string, unknown> & { returnId: string }>(
    storeId === undefined
      ? `
          SELECT return_id AS "returnId", store_id AS "storeId", store_name AS "storeName",
            return_number AS "returnNumber", order_number AS "orderNumber", status, reason,
            return_package_status AS "returnPackageStatus",
            created_at AS "createdAt", platform_updated_at AS "updatedAt", completed_at AS "completedAt",
            currency, refund_amount AS "refundAmount", carrier, tracking_number AS "trackingNumber",
            synced_at AS "syncedAt"
          FROM return_cases
          ORDER BY platform_updated_at DESC, return_id DESC
        `
      : `
          SELECT return_id AS "returnId", store_id AS "storeId", store_name AS "storeName",
            return_number AS "returnNumber", order_number AS "orderNumber", status, reason,
            return_package_status AS "returnPackageStatus",
            created_at AS "createdAt", platform_updated_at AS "updatedAt", completed_at AS "completedAt",
            currency, refund_amount AS "refundAmount", carrier, tracking_number AS "trackingNumber",
            synced_at AS "syncedAt"
          FROM return_cases WHERE store_id = $1
          ORDER BY platform_updated_at DESC, return_id DESC
        `,
    storeId === undefined ? [] : [storeId],
  );
  if (cases.length === 0) return [];
  const returnIds = cases.map((item) => item.returnId);
  const itemRows = await database.query<Record<string, unknown> & { returnId: string }>(
    `
      SELECT return_id AS "returnId", item_id AS "itemId", order_line_id AS "orderLineId",
        product_id AS "productId", product_code AS "productCode", product_name AS "productName",
        sku, spec, quantity
      FROM return_items
      WHERE return_id = ANY($1::text[])
      ORDER BY return_id, item_id
    `,
    [returnIds],
  );
  const itemsByReturnId = new Map<string, Array<Record<string, unknown>>>();
  for (const { returnId, ...item } of itemRows) {
    const list = itemsByReturnId.get(returnId);
    if (list) list.push(item);
    else itemsByReturnId.set(returnId, [item]);
  }
  return cases.map((item) => ({
    ...item,
    items: itemsByReturnId.get(item.returnId) ?? [],
  }));
}

export type OrderSyncRunStatus = "queued" | "running" | "completed" | "needs_login" | "failed";

export async function ensureOrderSyncStatus(
  database: SchemaQueryable,
  store: OfficialOrderStore,
  now: Date,
): Promise<void> {
  await database.execute(
    `
      INSERT INTO order_sync_statuses
        (store_id, store_name, status, next_sync_at, updated_at)
      VALUES ($1, $2, 'due', $3, $4)
      ON CONFLICT(store_id) DO UPDATE SET store_name = excluded.store_name,
        next_sync_at = excluded.next_sync_at
      WHERE order_sync_statuses.store_name <> excluded.store_name
        OR order_sync_statuses.next_sync_at <> excluded.next_sync_at
    `,
    [store.storeId, store.storeName, nextOrderSyncAt(now), now.toISOString()],
  );
}

export async function hasScheduledOrderSyncSince(
  database: SchemaDatabase,
  storeId: string,
  since: string,
): Promise<boolean> {
  return Boolean(
    await database.queryOne(
      `
        SELECT 1 FROM order_sync_runs
        WHERE store_id = $1 AND trigger_kind = 'scheduled' AND created_at >= $2
        LIMIT 1
      `,
      [storeId, since],
    ),
  );
}

export async function createOrderSyncRun(
  database: SchemaDatabase,
  store: OfficialOrderStore,
  trigger: "manual" | "scheduled",
  now: Date,
): Promise<{ runId: string; reused: boolean }> {
  return await database.transaction(async (tx) => {
    await ensureOrderSyncStatus(tx, store, now);
    const existing = await tx.queryOne<{ runId: string }>(
      `
        SELECT run_id AS "runId" FROM order_sync_runs
        WHERE store_id = $1 AND status IN ('queued', 'running')
        ORDER BY created_at LIMIT 1
      `,
      [store.storeId],
    );
    if (existing) return { runId: existing.runId, reused: true };
    const status = (await readOrderSyncStatus(tx, store.storeId))!;
    const to = now.toISOString();
    const threeMonthStartMs = Date.parse(getThreeMonthSyncWindowStartIso(now));
    const maxLookbackMs = Math.min(threeMonthStartMs, now.getTime() - 95 * 24 * 60 * 60_000);
    const overlapFromMs = status.lastSuccessAt
      ? Date.parse(status.lastSuccessAt) - 24 * 60 * 60_000
      : threeMonthStartMs;
    const nonterminalFrom = await earliestNonterminalTime(tx, store.storeId);
    const candidateTimes = [overlapFromMs];
    if (nonterminalFrom !== undefined) candidateTimes.push(nonterminalFrom);
    if (trigger === "scheduled") {
      // 每日 07:00 定时任务回溯当月 + 往前 2 个月，覆盖跨月签收时间更新与 3 个月内隔月售后单关联
      candidateTimes.push(threeMonthStartMs);
    }
    const requestedFrom = Math.min(...candidateTimes);
    const from = new Date(Math.max(maxLookbackMs, requestedFrom)).toISOString();
    const runId = randomUUID();
    await tx.execute(
      `
        INSERT INTO order_sync_runs
          (run_id, store_id, store_name, trigger_kind, status, window_from, window_to, created_at, updated_at)
        VALUES ($1, $2, $3, $4, 'queued', $5, $6, $7, $8)
      `,
      [runId, store.storeId, store.storeName, trigger, from, to, to, to],
    );
    await tx.execute(
      `UPDATE order_sync_statuses SET status = 'queued', last_error = NULL, updated_at = $1 WHERE store_id = $2`,
      [to, store.storeId],
    );
    return { runId, reused: false };
  });
}

export async function startOrderSyncRun(
  database: SchemaDatabase,
  runId: string,
  now: Date,
): Promise<boolean> {
  const timestamp = now.toISOString();
  return await database.transaction(async (tx) => {
    const result = await tx.execute(
      `
        UPDATE order_sync_runs SET status = 'running', started_at = $1, updated_at = $2
        WHERE run_id = $3 AND status = 'queued'
      `,
      [timestamp, timestamp, runId],
    );
    const changed = result.rowCount === 1;
    if (changed) {
      await tx.execute(
        `
          UPDATE order_sync_statuses SET status = 'running', updated_at = $1
          WHERE store_id = (SELECT store_id FROM order_sync_runs WHERE run_id = $2)
        `,
        [timestamp, runId],
      );
    }
    return changed;
  });
}

export async function updateOrderSyncProgress(
  database: SchemaDatabase,
  runId: string,
  counts: { orderCount: number; returnCount: number },
  now: Date,
): Promise<void> {
  await database.execute(
    `
      UPDATE order_sync_runs SET order_count = $1, return_count = $2, updated_at = $3
      WHERE run_id = $4 AND status = 'running'
    `,
    [counts.orderCount, counts.returnCount, now.toISOString(), runId],
  );
}

export async function finishOrderSyncRun(
  database: SchemaDatabase,
  runId: string,
  status: Exclude<OrderSyncRunStatus, "queued" | "running">,
  counts: { orderCount: number; returnCount: number },
  now: Date,
  error?: string,
): Promise<void> {
  const timestamp = now.toISOString();
  const next = nextOrderSyncAt(now);
  await database.transaction(async (tx) => {
    await tx.execute(
      `
        UPDATE order_sync_runs SET status = $1, order_count = $2, return_count = $3,
          error_detail = $4, completed_at = $5, updated_at = $6 WHERE run_id = $7
      `,
      [status, counts.orderCount, counts.returnCount, error ?? null, timestamp, timestamp, runId],
    );
    await tx.execute(
      `
        UPDATE order_sync_statuses SET status = $1,
          last_success_at = CASE WHEN $2 = 'completed' THEN $3 ELSE last_success_at END,
          next_sync_at = $4, last_error = $5, updated_at = $6
        WHERE store_id = (SELECT store_id FROM order_sync_runs WHERE run_id = $7)
      `,
      [status, status, timestamp, next, error ?? null, timestamp, runId],
    );
  });
}

export async function readOrderSyncStatus(database: SchemaQueryable, storeId: string) {
  return await database.queryOne<{
    storeId: string;
    storeName: string;
    status: string;
    lastSuccessAt: string | null;
    nextSyncAt: string;
    lastError: string | null;
    updatedAt: string;
  }>(
    `
      SELECT store_id AS "storeId", store_name AS "storeName", status,
        last_success_at AS "lastSuccessAt", next_sync_at AS "nextSyncAt",
        last_error AS "lastError", updated_at AS "updatedAt"
      FROM order_sync_statuses WHERE store_id = $1
    `,
    [storeId],
  );
}

export async function listOrderSyncStatuses(database: SchemaDatabase) {
  return await database.query(`
    SELECT store_id AS "storeId", store_name AS "storeName", status,
      last_success_at AS "lastSuccessAt", next_sync_at AS "nextSyncAt",
      last_error AS "lastError", updated_at AS "updatedAt"
    FROM order_sync_statuses ORDER BY store_name, store_id
  `);
}

export async function getOrderSyncRun(database: SchemaDatabase, runId: string) {
  return await database.queryOne(
    `
      SELECT run_id AS "runId", store_id AS "storeId", store_name AS "storeName",
        trigger_kind AS "trigger", status, window_from AS "windowFrom", window_to AS "windowTo",
        order_count AS "orderCount", return_count AS "returnCount", error_detail AS "errorDetail",
        created_at AS "createdAt", started_at AS "startedAt", completed_at AS "completedAt",
        updated_at AS "updatedAt"
      FROM order_sync_runs WHERE run_id = $1
    `,
    [runId],
  );
}

export async function listOrderSyncRuns(database: SchemaDatabase, limit = 50) {
  return await database.query(
    `
      SELECT run_id AS "runId", store_id AS "storeId", store_name AS "storeName",
        trigger_kind AS "trigger", status, window_from AS "windowFrom", window_to AS "windowTo",
        order_count AS "orderCount", return_count AS "returnCount", error_detail AS "errorDetail",
        created_at AS "createdAt", started_at AS "startedAt", completed_at AS "completedAt",
        updated_at AS "updatedAt"
      FROM order_sync_runs ORDER BY created_at DESC LIMIT $1
    `,
    [limit],
  );
}

async function earliestNonterminalTime(
  database: SchemaQueryable,
  storeId: string,
): Promise<number | undefined> {
  const order = await database.queryOne<{ value: string | null }>(
    `
      SELECT MIN(order_created_at) AS value FROM official_order_lines
      WHERE store_id = $1
        AND (
          (
            order_status NOT LIKE '%退款%'
            AND order_status NOT LIKE '%取消%'
            AND order_status NOT LIKE '%签收%'
            AND lower(order_status) NOT LIKE '%delivered%'
            AND lower(order_status) NOT LIKE '%cancelled%'
            AND lower(order_status) NOT LIKE '%refunded%'
          )
          OR (
            (order_status LIKE '%签收%' OR lower(order_status) LIKE '%delivered%')
            AND signed_at = ''
          )
          OR fulfillment_fee_usd IS NULL
          OR fulfillment_mode = ''
        )
    `,
    [storeId],
  );
  const returned = await database.queryOne<{ value: string | null }>(
    `
      SELECT MIN(created_at) AS value FROM return_cases
      WHERE store_id = $1
        AND status NOT LIKE '%完成%'
        AND status NOT LIKE '%关闭%'
        AND status NOT LIKE '%取消%'
        AND lower(status) NOT LIKE '%completed%'
        AND lower(status) NOT LIKE '%closed%'
        AND lower(status) NOT LIKE '%cancelled%'
    `,
    [storeId],
  );
  const times = [order?.value, returned?.value].flatMap((value) =>
    value && Number.isFinite(Date.parse(value)) ? [Date.parse(value)] : [],
  );
  return times.length ? Math.min(...times) : undefined;
}
