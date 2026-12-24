import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "pg";
import { readFirstWorksheetRows } from "../../services/settlement-service/src/xlsx.js";
import { parseOfficialOrderRows } from "../../services/settlement-service/src/official-orders.js";
import { parseForwarderLedgerRows, requireForwarderLedger } from "../../services/settlement-service/src/forwarder-ledger.js";
import {
  contentDigest,
  importForwarderReceipts,
  importOfficialOrderLines,
  listForwarderReceipts,
  listOfficialOrderLines,
  listSettlementImports,
  migrateSettlement,
} from "../../services/settlement-service/src/settlement-store.js";
import { buildOrderProfitReport } from "../../services/settlement-service/src/order-profit.js";
import type { SelectionPricing } from "../../services/settlement-service/src/selection-pricing.js";

const officialPath = process.argv[2]!;
const ledgerDirectory = process.argv[3]!;

const database = new DatabaseSync(":memory:");
database.exec("PRAGMA foreign_keys = ON;");
migrateSettlement(database);
const now = () => new Date("2026-09-19T21:00:00Z");
const primaryStore = { storeId: "store-1", storeName: "女鞋-001" };

const officialBytes = readFileSync(officialPath);
const officialLines = parseOfficialOrderRows(readFirstWorksheetRows(officialBytes));
const officialResult = importOfficialOrderLines(database, primaryStore, officialLines, "official.xlsx", contentDigest(officialBytes), now());
console.log("官方订单导入:", officialResult.item.rowCount, "行");
console.log("重复导入幂等:", importOfficialOrderLines(database, primaryStore, officialLines, "official.xlsx", contentDigest(officialBytes), now()).idempotent);

let ledgerRows = 0;
for (const name of readdirSync(ledgerDirectory).filter((entry) => entry.includes("林小姐") && entry.endsWith(".xlsx")).sort()) {
  const bytes = readFileSync(join(ledgerDirectory, name));
  const parsed = requireForwarderLedger(parseForwarderLedgerRows(readFirstWorksheetRows(bytes), name));
  const result = importForwarderReceipts(database, parsed.receipts, name, parsed.receivedLabel, contentDigest(bytes), now());
  ledgerRows += result.item.rowCount;
  console.log(`货代台账 ${name}: ${result.item.rowCount} 行 (${parsed.receivedLabel})`);
}
console.log("货代台账合计:", ledgerRows, "行");

const client = new Client({ connectionString: process.env.SELECTION_SERVICE_DATABASE_URL });
await client.connect();
const selectionRows = await client.query(
  "select product_code, supplier_price_cny, shipping_cost_cny, weight_kg from product_selections",
);
await client.end();
const selections: SelectionPricing[] = selectionRows.rows.map((row) => ({
  productCode: String(row.product_code),
  category: "",
  decision: "selected",
  supplierPriceCny: Number(row.supplier_price_cny),
  shippingCostCny: Number(row.shipping_cost_cny),
  weightKg: Number(row.weight_kg),
}));
console.log("选品记录:", selections.length, "条");

const report = buildOrderProfitReport({
  officialLines: listOfficialOrderLines(database),
  receipts: listForwarderReceipts(database),
  selections,
  imports: listSettlementImports(database, 100),
});

console.log("\n=== 汇总 ===");
console.log(JSON.stringify(report.summary, null, 1));
console.log("\n=== 按收货日 ===");
for (const day of report.byReceivedDay) {
  console.log(`${day.receivedLabel}\t包裹${day.packageCount}\t件${day.lineCount}\t货代支出 ${day.forwarderCostCny}\t收益 ${day.profitCny}`);
}
console.log("\n=== 按货号 ===");
for (const item of report.byProductCode) {
  console.log(`${item.productCode}\t${item.lineCount}件\t收入 ${item.incomeCny}\t支出 ${item.forwarderCostCny}\t成本 ${item.productCostCny}\t收益 ${item.profitCny}`);
}
console.log("\n=== 前 3 行明细 ===");
for (const row of report.received.slice(0, 3)) {
  console.log(JSON.stringify({
    日期: row.receivedLabel, 订单: row.orderNumber, 货号: row.productCode, 规格: row.spec,
    支出: row.forwarderCostCny, 采购价: row.supplierPriceCny, 成本: row.totalCostCny,
    收益: row.profitCny, 来源: row.priceSource,
  }));
}
console.log("\n缺少选品价格的行:", report.summary.missingPriceLineCount);
console.log("未收货订单:", report.unreceived.map((row) => `${row.orderNumber}:${row.reason}`).join(", "));
console.log("无效订单行数:", report.invalid.length);
database.close();
