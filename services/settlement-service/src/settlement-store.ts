import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { addSqliteColumnIfMissing } from "@commerce/service-runtime";
import type { ForwarderReceipt } from "./forwarder-ledger.js";
import type { OfficialOrderLine } from "./official-orders.js";

export type SettlementImportKind = "official_orders" | "forwarder_ledger";

/**
 * 文件摘要里带上解析器版本：解析口径升级后，同一份文件会被重新解析并覆盖旧明细，
 * 否则按内容幂等会把升级前的数据永久留在库里。改动解析字段时同步加一。
 */
export const settlementParserVersion = 4;
const parserVersionTag = `:parser-v${settlementParserVersion}`;

export interface SettlementImport {
  importId: string;
  kind: SettlementImportKind;
  fileName: string;
  contentSha256: string;
  rowCount: number;
  receivedLabel: string;
  importedAt: string;
}

export interface RecordedImport {
  item: SettlementImport;
  idempotent: boolean;
}

export function migrateSettlement(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS settlement_imports (
      import_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      file_name TEXT NOT NULL,
      content_sha256 TEXT NOT NULL,
      row_count INTEGER NOT NULL,
      received_label TEXT NOT NULL DEFAULT '',
      imported_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS settlement_imports_digest_idx
      ON settlement_imports(kind, content_sha256);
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
      import_id TEXT NOT NULL,
      imported_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS official_order_lines_order_idx ON official_order_lines(order_number);
    CREATE INDEX IF NOT EXISTS official_order_lines_tracking_idx ON official_order_lines(tracking_number);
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
      intl_freight_cny REAL NOT NULL DEFAULT 0,
      last_mile_cny REAL NOT NULL DEFAULT 0,
      packing_cny REAL NOT NULL DEFAULT 0,
      last_mile_freight_cny REAL NOT NULL DEFAULT 0,
      weight_kg REAL NOT NULL DEFAULT 0,
      imported_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS forwarder_receipts_order_idx ON forwarder_receipts(online_order_number);
    CREATE INDEX IF NOT EXISTS forwarder_receipts_tracking_idx ON forwarder_receipts(tracking_number);
  `);
  // 早期版本把台账「运费运补」列存成 shipping_subsidy_cny；结算口径把它改成
  // 成本项后字段改名。老库把已有数值搬过来，新库根本没有这一列。
  addSqliteColumnIfMissing(database, "forwarder_receipts", "last_mile_freight_cny", "REAL NOT NULL DEFAULT 0");
  addSqliteColumnIfMissing(database, "forwarder_receipts", "weight_kg", "REAL NOT NULL DEFAULT 0");
  addSqliteColumnIfMissing(database, "official_order_lines", "source_row", "INTEGER NOT NULL DEFAULT 0");
  addSqliteColumnIfMissing(database, "official_order_lines", "fulfillment_service_fee_cny", "REAL NOT NULL DEFAULT 0");
  const columns = database.prepare("PRAGMA table_info(forwarder_receipts)").all() as Array<{ name: string }>;
  if (columns.some((column) => column.name === "shipping_subsidy_cny")) {
    database.prepare(`
      UPDATE forwarder_receipts SET last_mile_freight_cny = shipping_subsidy_cny
      WHERE last_mile_freight_cny = 0 AND shipping_subsidy_cny <> 0
    `).run();
  }
}

export function contentDigest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).update(parserVersionTag).digest("hex");
}

function importId(kind: SettlementImportKind, digest: string): string {
  return `settlement_import:${kind}:${digest}`;
}

function findImport(database: DatabaseSync, kind: SettlementImportKind, digest: string): SettlementImport | undefined {
  return database.prepare(`
    SELECT import_id AS importId, kind, file_name AS fileName, content_sha256 AS contentSha256,
      row_count AS rowCount, received_label AS receivedLabel, imported_at AS importedAt
    FROM settlement_imports WHERE kind = ? AND content_sha256 = ?
  `).get(kind, digest) as SettlementImport | undefined;
}

function insertImport(
  database: DatabaseSync,
  kind: SettlementImportKind,
  fileName: string,
  digest: string,
  rowCount: number,
  receivedLabel: string,
  now: Date,
): SettlementImport {
  const item: SettlementImport = {
    importId: importId(kind, digest),
    kind,
    fileName,
    contentSha256: digest,
    rowCount,
    receivedLabel,
    importedAt: now.toISOString(),
  };
  database.prepare(`
    INSERT INTO settlement_imports
      (import_id, kind, file_name, content_sha256, row_count, received_label, imported_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(item.importId, item.kind, item.fileName, item.contentSha256, item.rowCount, item.receivedLabel, item.importedAt);
  return item;
}

/**
 * 官方订单导出是平台侧某一时刻的完整快照，因此新导入整体替换旧明细；
 * 同一份文件重复导入只返回既有记录。
 */
export function importOfficialOrderLines(
  database: DatabaseSync,
  lines: OfficialOrderLine[],
  fileName: string,
  digest: string,
  now: Date,
): RecordedImport {
  const existing = findImport(database, "official_orders", digest);
  if (existing) return { item: existing, idempotent: true };
  const item = insertImport(database, "official_orders", fileName, digest, lines.length, "", now);
  database.prepare("DELETE FROM official_order_lines").run();
  const insert = database.prepare(`
    INSERT INTO official_order_lines
      (line_id, source_row, order_number, order_status, order_created_at, required_at, product_name, product_code,
       spec, size, shein_sku, skc, product_id, tracking_number, package_code, currency,
       expected_income_usd, consumption_tax_cny, fulfillment_service_fee_cny, stock_mark, state, city, import_id, imported_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const line of lines) {
    insert.run(
      line.lineId, line.sourceRow, line.orderNumber, line.orderStatus, line.orderCreatedAt, line.requiredAt,
      line.productName, line.productCode, line.spec, line.size, line.sheinSku, line.skc,
      line.productId, line.trackingNumber, line.packageCode, line.currency,
      line.expectedIncomeUsd, line.consumptionTaxCny, line.fulfillmentServiceFeeCny,
      line.stockMark, line.state, line.city,
      item.importId, item.importedAt,
    );
  }
  return { item, idempotent: false };
}

/**
 * 货代台账按日累积。收货记录以「货代内部订单号 + 货代商品编码 + 收货日期」为主键，
 * 同一份表被重发或重存都不会重复计费。
 */
export function importForwarderReceipts(
  database: DatabaseSync,
  receipts: ForwarderReceipt[],
  fileName: string,
  receivedLabel: string,
  digest: string,
  now: Date,
): RecordedImport {
  const existing = findImport(database, "forwarder_ledger", digest);
  if (existing) return { item: existing, idempotent: true };
  const item = insertImport(database, "forwarder_ledger", fileName, digest, receipts.length, receivedLabel, now);
  const insert = database.prepare(`
    INSERT INTO forwarder_receipts
      (receipt_id, import_id, file_name, received_on, received_label, internal_order_id, online_order_number,
       source_row, forwarder_product_code, tracking_number, shop_name, declared_price_usd, intl_freight_cny,
       last_mile_cny, packing_cny, last_mile_freight_cny, weight_kg, imported_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(receipt_id) DO UPDATE SET
      import_id = excluded.import_id,
      file_name = excluded.file_name,
      online_order_number = excluded.online_order_number,
      source_row = excluded.source_row,
      tracking_number = excluded.tracking_number,
      shop_name = excluded.shop_name,
      declared_price_usd = excluded.declared_price_usd,
      intl_freight_cny = excluded.intl_freight_cny,
      last_mile_cny = excluded.last_mile_cny,
      packing_cny = excluded.packing_cny,
      last_mile_freight_cny = excluded.last_mile_freight_cny,
      weight_kg = excluded.weight_kg,
      imported_at = excluded.imported_at
  `);
  for (const receipt of receipts) {
    insert.run(
      receipt.receiptId, item.importId, fileName, receipt.receivedOn, receipt.receivedLabel,
      receipt.internalOrderId, receipt.onlineOrderNumber, receipt.sourceRow, receipt.forwarderProductCode,
      receipt.trackingNumber, receipt.shopName, receipt.declaredPriceUsd, receipt.intlFreightCny,
      receipt.lastMileCny, receipt.packingCny, receipt.lastMileFreightCny, receipt.weightKg, item.importedAt,
    );
  }
  return { item, idempotent: false };
}

export interface OfficialOrderLineRow extends OfficialOrderLine {
  importId: string;
  importedAt: string;
}

export function listOfficialOrderLines(database: DatabaseSync): OfficialOrderLineRow[] {
  return database.prepare(`
    SELECT line_id AS lineId, order_number AS orderNumber, order_status AS orderStatus,
      source_row AS sourceRow,
      order_created_at AS orderCreatedAt, required_at AS requiredAt, product_name AS productName,
      product_code AS productCode, spec, size, shein_sku AS sheinSku, skc, product_id AS productId,
      tracking_number AS trackingNumber, package_code AS packageCode, currency,
      expected_income_usd AS expectedIncomeUsd, consumption_tax_cny AS consumptionTaxCny,
      fulfillment_service_fee_cny AS fulfillmentServiceFeeCny,
      stock_mark AS stockMark, state, city, import_id AS importId, imported_at AS importedAt
    FROM official_order_lines
    ORDER BY order_created_at, order_number, line_id
  `).all() as unknown as OfficialOrderLineRow[];
}

export interface ForwarderReceiptRow extends ForwarderReceipt {
  importId: string;
  fileName: string;
  importedAt: string;
}

export function listForwarderReceipts(database: DatabaseSync): ForwarderReceiptRow[] {
  return database.prepare(`
    SELECT receipt_id AS receiptId, import_id AS importId, file_name AS fileName,
      received_on AS receivedOn, received_label AS receivedLabel, internal_order_id AS internalOrderId,
      source_row AS sourceRow, online_order_number AS onlineOrderNumber, forwarder_product_code AS forwarderProductCode,
      tracking_number AS trackingNumber, shop_name AS shopName, declared_price_usd AS declaredPriceUsd,
      intl_freight_cny AS intlFreightCny, last_mile_cny AS lastMileCny, packing_cny AS packingCny,
      last_mile_freight_cny AS lastMileFreightCny, weight_kg AS weightKg, imported_at AS importedAt
    FROM forwarder_receipts
    ORDER BY received_on, file_name, source_row, receipt_id
  `).all() as unknown as ForwarderReceiptRow[];
}

export function listSettlementImports(database: DatabaseSync, limit: number): SettlementImport[] {
  return database.prepare(`
    SELECT import_id AS importId, kind, file_name AS fileName, content_sha256 AS contentSha256,
      row_count AS rowCount, received_label AS receivedLabel, imported_at AS importedAt
    FROM settlement_imports ORDER BY imported_at DESC, import_id DESC LIMIT ?
  `).all(limit) as unknown as SettlementImport[];
}
