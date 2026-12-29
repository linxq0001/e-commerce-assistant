import fs from "node:fs/promises";
import pg from "pg";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const repoRoot = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant";
const manifestPath = "/Users/xiaoqiang/Documents/面单/寰宇货代签收/寰宇发货单-总.xlsx";
const apply = process.argv.includes("--apply");

const envText = await fs.readFile(`${repoRoot}/.env`, "utf8");
const env = Object.fromEntries(
  envText.split(/\r?\n/).flatMap((line) => {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (!match) return [];
    let value = match[2] ?? "";
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    return [[match[1], value]];
  }),
);
if (!env.SETTLEMENT_SERVICE_DATABASE_URL) throw new Error("SETTLEMENT_SERVICE_DATABASE_URL is not configured.");

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(manifestPath));
const sheet = workbook.worksheets.getItem("Sheet1");
const sourceRows = sheet.getRange("A2:C52").values.flatMap((row, offset) => {
  const logisticsNumber = String(row[0] ?? "").trim();
  const trackingNumber = String(row[1] ?? "").trim();
  const orderNumber = String(row[2] ?? "").trim();
  return orderNumber.startsWith("GSU")
    ? [{ row: offset + 2, logisticsNumber, trackingNumber, orderNumber }]
    : [];
});

const mappingByTracking = new Map();
for (const row of sourceRows) {
  if (!row.trackingNumber) continue;
  const matches = mappingByTracking.get(row.trackingNumber) ?? [];
  matches.push(row);
  mappingByTracking.set(row.trackingNumber, matches);
}

const client = new pg.Client({ connectionString: env.SETTLEMENT_SERVICE_DATABASE_URL });
await client.connect();
let receipts;
let officialLines;
try {
  await client.query(apply ? "BEGIN" : "BEGIN READ ONLY");
  const receiptResult = await client.query(`
    SELECT receipt_id, received_on, tracking_number, online_order_number
    FROM forwarder_receipts
    WHERE forwarder_code = 'huanyu'
    ORDER BY received_on, source_row, receipt_id
  `);
  receipts = receiptResult.rows;
  const officialResult = await client.query(`
    SELECT order_number, tracking_number
    FROM official_order_lines
    WHERE order_number = ANY($1::text[]) AND tracking_number <> ''
    ORDER BY order_number, source_row, line_id
  `, [sourceRows.filter((row) => !row.trackingNumber).map((row) => row.orderNumber)]);
  officialLines = officialResult.rows;
} catch (error) {
  await client.query("ROLLBACK");
  await client.end();
  throw error;
}

const duplicateMappings = [...mappingByTracking.entries()]
  .filter(([, rows]) => new Set(rows.map((row) => row.orderNumber)).size > 1)
  .map(([trackingNumber, rows]) => ({ trackingNumber, rows }));
const officialTrackingByOrder = new Map();
for (const line of officialLines) {
  const tracking = officialTrackingByOrder.get(line.order_number) ?? new Set();
  tracking.add(line.tracking_number);
  officialTrackingByOrder.set(line.order_number, tracking);
}
const resolvedSourceRows = sourceRows.map((row) => {
  if (row.trackingNumber) return { ...row, matchedBy: "manifest_tracking" };
  const trackingNumbers = [...(officialTrackingByOrder.get(row.orderNumber) ?? [])];
  return {
    ...row,
    trackingNumber: trackingNumbers.length === 1 ? trackingNumbers[0] : "",
    matchedBy: trackingNumbers.length === 1 ? "official_order" : "unresolved",
  };
});
const receiptsByTracking = new Map();
for (const receipt of receipts) {
  const found = receiptsByTracking.get(receipt.tracking_number) ?? [];
  found.push(receipt);
  receiptsByTracking.set(receipt.tracking_number, found);
}
const matches = resolvedSourceRows.flatMap((source) => {
  const found = receiptsByTracking.get(source.trackingNumber) ?? [];
  return found.length === 1 ? [{ receipt: found[0], source }] : [];
});
const conflicts = matches.filter(({ receipt, source }) =>
  receipt.online_order_number && receipt.online_order_number !== source.orderNumber);
const matchedTracking = new Set(matches.map(({ receipt }) => receipt.tracking_number));
const unmatchedReceipts = receipts.filter((receipt) => !matchedTracking.has(receipt.tracking_number));
const unmatchedSourceRows = resolvedSourceRows.filter((row) =>
  !row.trackingNumber || (receiptsByTracking.get(row.trackingNumber) ?? []).length !== 1);
const duplicateReceiptMatches = matches.length - new Set(matches.map(({ receipt }) => receipt.receipt_id)).size;

if (
  duplicateMappings.length || conflicts.length || unmatchedReceipts.length || unmatchedSourceRows.length
  || duplicateReceiptMatches || matches.length !== sourceRows.length
) {
  await client.query("ROLLBACK");
  await client.end();
  throw new Error("Huanyu order matching is incomplete or ambiguous; no database rows were changed.");
}

let updatedRows = 0;
if (apply) {
  for (const { receipt, source } of matches) {
    const result = await client.query(`
      UPDATE forwarder_receipts
      SET online_order_number = $1
      WHERE receipt_id = $2
        AND (online_order_number = '' OR online_order_number = $1)
    `, [source.orderNumber, receipt.receipt_id]);
    updatedRows += result.rowCount ?? 0;
  }
}
await client.query("COMMIT");
await client.end();

console.log(JSON.stringify({
  mode: apply ? "apply" : "dry_run",
  sourceOrderRows: sourceRows.length,
  sourceRowsWithTracking: sourceRows.filter((row) => row.trackingNumber).length,
  sourceRowsWithoutTracking: sourceRows.filter((row) => !row.trackingNumber),
  huanyuReceipts: receipts.length,
  directMatches: matches.length,
  manifestTrackingMatches: matches.filter(({ source }) => source.matchedBy === "manifest_tracking").length,
  officialOrderMatches: matches.filter(({ source }) => source.matchedBy === "official_order").length,
  updatedRows,
  duplicateMappings,
  conflicts,
  unmatchedReceipts,
  unmatchedSourceRows,
  sampleMatches: matches.slice(0, 3),
}, null, 2));
