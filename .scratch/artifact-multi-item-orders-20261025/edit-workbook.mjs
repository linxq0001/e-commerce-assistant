import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-transaction-from-order/货代数据_交易编号使用订单号.xlsx";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-multi-item-highlight";
const outputPath = `${outputDir}/货代数据_一单多件已标注.xlsx`;
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-multi-item-orders-20261025";

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
const highlighted = [];

for (const sheetName of ["货代信息", "重复发货"]) {
  const sheet = workbook.worksheets.getItem(sheetName);
  const values = sheet.getUsedRange().values;
  const counts = new Map();
  for (let rowIndex = 1; rowIndex < values.length; rowIndex += 1) {
    const orderNumber = String(values[rowIndex][3] ?? "").trim();
    if (orderNumber) counts.set(orderNumber, (counts.get(orderNumber) ?? 0) + 1);
  }

  for (let rowIndex = 1; rowIndex < values.length; rowIndex += 1) {
    const orderNumber = String(values[rowIndex][3] ?? "").trim();
    if (!orderNumber || (counts.get(orderNumber) ?? 0) < 2) continue;

    const excelRow = rowIndex + 1;
    sheet.getRange(`A${excelRow}:I${excelRow}`).format.fill = "#FFD966";
    sheet.getRange(`D${excelRow}`).format.font = { bold: true, color: "#9C0006" };
    highlighted.push({ sheetName, row: excelRow, orderNumber });
  }
}

workbook.recalculate();

const grouped = new Map();
for (const item of highlighted) {
  const key = `${item.sheetName}:${item.orderNumber}`;
  if (!grouped.has(key)) grouped.set(key, []);
  grouped.get(key).push(item.row);
}
for (const [key, rows] of grouped) {
  if (rows.length < 2) throw new Error(`${key} 未完整标注全部明细行`);
}

for (const item of highlighted) {
  console.log((await workbook.inspect({
    kind: "computedStyle",
    sheetId: item.sheetName,
    range: `D${item.row}`,
    maxChars: 1200,
  })).ndjson);
}
console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  maxChars: 5000,
  summary: "公式错误扫描",
})).ndjson);

for (const item of highlighted) {
  const sheet = workbook.worksheets.getItem(item.sheetName);
  const rowCount = sheet.getUsedRange().values.length;
  const preview = await workbook.render({
    sheetName: item.sheetName,
    range: `A${Math.max(1, item.row - 1)}:I${Math.min(rowCount, item.row + 1)}`,
    scale: 1.5,
    format: "png",
  });
  await fs.writeFile(`${previewDir}/after-${item.orderNumber}-${item.row}.png`, new Uint8Array(await preview.arrayBuffer()));
}

await fs.mkdir(outputDir, { recursive: true });
const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);

const savedWorkbook = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
for (const item of highlighted) {
  console.log((await savedWorkbook.inspect({
    kind: "computedStyle",
    sheetId: item.sheetName,
    range: `D${item.row}`,
    maxChars: 1200,
  })).ndjson);
}
console.log(JSON.stringify({
  highlightedRows: highlighted.length,
  highlightedOrders: grouped.size,
  orders: [...grouped.entries()].map(([key, rows]) => ({ key, rows })),
  outputPath,
}));
