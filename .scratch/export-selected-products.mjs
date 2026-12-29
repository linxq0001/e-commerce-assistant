import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { Workbook, SpreadsheetFile } from "@oai/artifact-tool";

const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/selected-products";
const outputPath = `${outputDir}/selected-products.xlsx`;

const query = [
  "SELECT product_code, supplier_price_cny",
  "FROM product_selections",
  "ORDER BY created_at DESC, selection_id DESC;",
].join(" ");

const raw = execFileSync(
  "docker",
  [
    "exec",
    "e-commerce-assistant-postgres-1",
    "psql",
    "-U",
    "commerce",
    "-d",
    "selection",
    "-P",
    "pager=off",
    "-F",
    "\t",
    "-Atc",
    query,
  ],
  { encoding: "utf8" },
);

const sourceRows = raw
  .trimEnd()
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => {
    const [productCode, price] = line.split("\t");
    return [productCode, Number(price)];
  });

if (sourceRows.length !== 499 || sourceRows.some(([productCode, price]) => !productCode || !Number.isFinite(price))) {
  throw new Error(`Unexpected selection data: ${sourceRows.length} rows`);
}

const seenProductCodes = new Set();
const rows = sourceRows.filter(([productCode]) => {
  if (seenProductCodes.has(productCode)) return false;
  seenProductCodes.add(productCode);
  return true;
});

await fs.mkdir(outputDir, { recursive: true });

const workbook = Workbook.create({ defaultFont: "Aptos" });
const sheet = workbook.worksheets.add("入选商品");
sheet.showGridLines = true;

sheet.getRange("A1:B1").values = [["货号", "采购价（CNY）"]];
sheet.getRangeByIndexes(1, 0, rows.length, 2).values = rows;

const usedRange = `A1:B${rows.length + 1}`;
const table = sheet.tables.add(usedRange, true, "SelectedProductsTable");
table.showFilterButton = true;
table.style = "TableStyleMedium2";

sheet.getRange(`A1:A${rows.length + 1}`).format.numberFormat = "@";
sheet.getRange(`B2:B${rows.length + 1}`).format.numberFormat = '¥#,##0.00';
sheet.getRange("A1:B1").format.font = { bold: true, color: "#FFFFFF" };
sheet.getRange("A1:B1").format.fill = "#17365D";
sheet.getRange("A1:B1").format.horizontalAlignment = "center";
sheet.getRange("A1:B1").format.verticalAlignment = "center";
sheet.getRange(`A2:A${rows.length + 1}`).format.horizontalAlignment = "left";
sheet.getRange(`B2:B${rows.length + 1}`).format.horizontalAlignment = "right";
sheet.getRange(usedRange).format.verticalAlignment = "center";
sheet.getRange("A:A").format.columnWidth = 20;
sheet.getRange("B:B").format.columnWidth = 18;
sheet.getRange("1:1").format.rowHeight = 24;
sheet.freezePanes.freezeRows(1);

workbook.recalculate();

const check = await workbook.inspect({
  kind: "table",
  range: usedRange,
  include: "values,formulas",
  tableMaxRows: 3,
  tableMaxCols: 2,
  maxChars: 3000,
});
console.log(check.ndjson);

const preview = await workbook.render({
  sheetName: sheet.name,
  range: "A1:B12",
  scale: 1.5,
  format: "png",
});
await fs.writeFile(`${outputDir}/preview.png`, new Uint8Array(await preview.arrayBuffer()));

const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);
console.log(JSON.stringify({ outputPath, rowCount: rows.length }));
