import fs from "node:fs/promises";
import pg from "pg";
import { FileBlob, SpreadsheetFile, Workbook } from "@oai/artifact-tool";

const repoRoot = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant";
const outputDir = `${repoRoot}/outputs/program-forwarder-export-20261024`;
const outputPath = `${outputDir}/货代数据_程序导出.xlsx`;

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

if (!env.SETTLEMENT_SERVICE_DATABASE_URL) {
  throw new Error("SETTLEMENT_SERVICE_DATABASE_URL is not configured.");
}

const client = new pg.Client({ connectionString: env.SETTLEMENT_SERVICE_DATABASE_URL });
await client.connect();
let receipts;
try {
  await client.query("BEGIN READ ONLY");
  const result = await client.query(`
    SELECT receipt_id, received_on, internal_order_id, online_order_number, tracking_number,
      forwarder_name, intl_freight_cny, last_mile_cny, operation_fee_cny, packing_cny,
      last_mile_freight_cny, weight_kg
    FROM forwarder_receipts
    ORDER BY received_on, file_name, source_row, receipt_id
  `);
  receipts = result.rows;
  await client.query("COMMIT");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}

const headers = [
  "序号",
  "交易编号",
  "结算日期",
  "发货时间",
  "国家编码",
  "货代名称",
  "订单号",
  "运单号",
  "计费重量(KG)",
  "出库操作费用(￥)",
  "合计(￥)",
  "备注",
];

function excelDate(dateText) {
  if (!dateText) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText);
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86_400_000 + 25_569;
}

function amount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function money(value) {
  return amount(value).toFixed(2);
}

function note(receipt) {
  const parts = [];
  if (receipt.internal_order_id && receipt.internal_order_id !== receipt.online_order_number) {
    parts.push(`内部单:${receipt.internal_order_id}`);
  }
  parts.push(`国际:${money(receipt.intl_freight_cny)}`);
  parts.push(`尾程面单:${money(receipt.last_mile_cny)}`);
  parts.push(`打包:${money(receipt.packing_cny)}`);
  parts.push(`尾程运费:${money(receipt.last_mile_freight_cny)}(合计外)`);
  return parts.join("；");
}

const rows = receipts.map((receipt, index) => {
  const total = amount(receipt.intl_freight_cny)
    + amount(receipt.last_mile_cny)
    + amount(receipt.operation_fee_cny)
    + amount(receipt.packing_cny);
  return [
    index + 1,
    receipt.receipt_id,
    excelDate(receipt.received_on),
    null,
    null,
    receipt.forwarder_name || null,
    receipt.online_order_number || null,
    receipt.tracking_number || null,
    amount(receipt.weight_kg),
    amount(receipt.operation_fee_cny),
    Math.round((total + Number.EPSILON) * 100) / 100,
    note(receipt),
  ];
});

if (rows.length === 0) throw new Error("The program contains no forwarder receipt rows.");

const workbook = Workbook.create();
const sheet = workbook.worksheets.add("货代信息");
sheet.getRange("A1").write([headers, ...rows]);
const lastRow = rows.length + 1;
const table = sheet.tables.add(`A1:L${lastRow}`, true, "ProgramForwarderData");
table.style = "TableStyleMedium2";
table.showBandedColumns = false;
table.showFilterButton = true;

sheet.showGridLines = false;
sheet.freezePanes.freezeRows(1);
sheet.getRange(`A1:L${lastRow}`).format.font = { name: "Arial", size: 10, color: "#1F2937" };
sheet.getRange("A1:L1").format = {
  fill: "#1F4E78",
  font: { name: "Arial", size: 10, bold: true, color: "#FFFFFF" },
  horizontalAlignment: "center",
  verticalAlignment: "center",
  wrapText: true,
  borders: { preset: "outside", style: "thin", color: "#1F4E78" },
};
sheet.getRange(`A2:L${lastRow}`).format.verticalAlignment = "center";
sheet.getRange(`A2:A${lastRow}`).format.horizontalAlignment = "center";
sheet.getRange(`E2:F${lastRow}`).format.horizontalAlignment = "center";
sheet.getRange(`I2:K${lastRow}`).format.horizontalAlignment = "right";
sheet.getRange(`C2:C${lastRow}`).setNumberFormat("yyyy-mm-dd");
sheet.getRange(`I2:I${lastRow}`).setNumberFormat("0.000");
sheet.getRange(`J2:K${lastRow}`).setNumberFormat("#,##0.00;[Red]-#,##0.00");
sheet.getRange(`B2:B${lastRow}`).setNumberFormat("@");
sheet.getRange(`G2:H${lastRow}`).setNumberFormat("@");
sheet.getRange("A:A").format.columnWidth = 8;
sheet.getRange("B:B").format.columnWidth = 48;
sheet.getRange("C:C").format.columnWidth = 14;
sheet.getRange("D:D").format.columnWidth = 20;
sheet.getRange("E:E").format.columnWidth = 10;
sheet.getRange("F:F").format.columnWidth = 12;
sheet.getRange("G:G").format.columnWidth = 20;
sheet.getRange("H:H").format.columnWidth = 27;
sheet.getRange("I:I").format.columnWidth = 17;
sheet.getRange("J:J").format.columnWidth = 21;
sheet.getRange("K:K").format.columnWidth = 15;
sheet.getRange("L:L").format.columnWidth = 68;
sheet.getRange("1:1").format.rowHeight = 30;
sheet.getRange(`2:${lastRow}`).format.rowHeight = 22;

workbook.recalculate();

const firstCheck = await workbook.inspect({
  kind: "table",
  sheetId: sheet.name,
  range: "A1:L8",
  include: "values,formulas",
  tableMaxRows: 8,
  tableMaxCols: 12,
  maxChars: 8000,
});
console.log(firstCheck.ndjson);
const lastCheck = await workbook.inspect({
  kind: "table",
  sheetId: sheet.name,
  range: `A${lastRow - 5}:L${lastRow}`,
  include: "values,formulas",
  tableMaxRows: 6,
  tableMaxCols: 12,
  maxChars: 8000,
});
console.log(lastCheck.ndjson);
const errors = await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  summary: "final formula error scan",
});
console.log(errors.ndjson);

await fs.mkdir(outputDir, { recursive: true });
for (const [name, range] of [
  ["top", "A1:L12"],
  ["middle", "A245:L256"],
  ["bottom", `A${lastRow - 11}:L${lastRow}`],
]) {
  const preview = await workbook.render({ sheetName: sheet.name, range, scale: 1.25, format: "png" });
  await fs.writeFile(`${outputDir}/preview-${name}.png`, new Uint8Array(await preview.arrayBuffer()));
}

const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);

const saved = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
const savedSheet = saved.worksheets.getItem("货代信息");
const savedRows = savedSheet.getRange(`A2:L${lastRow}`).values;
const sequence = savedSheet.getRange(`A2:A${lastRow}`).values.flat();
if (
  savedRows.length !== rows.length ||
  sequence.some((value, index) => value !== index + 1) ||
  savedRows[0][1] !== rows[0][1] ||
  savedRows.at(-1)?.[1] !== rows.at(-1)?.[1]
) {
  throw new Error("Saved workbook data does not match the program query.");
}

const totalForwarderCostCny = rows.reduce((sum, row) => sum + row[10], 0);
console.log(JSON.stringify({
  outputPath,
  rowCount: rows.length,
  firstReceivedOn: receipts[0]?.received_on,
  lastReceivedOn: receipts.at(-1)?.received_on,
  forwarders: [...new Set(receipts.map((item) => item.forwarder_name))].sort(),
  totalForwarderCostCny: Math.round((totalForwarderCostCny + Number.EPSILON) * 100) / 100,
}));
