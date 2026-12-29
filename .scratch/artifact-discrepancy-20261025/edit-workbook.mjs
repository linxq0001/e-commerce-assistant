import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-multi-item-corrected/货代数据_一单多件正确标注.xlsx";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-five-item-fix";
const outputPath = `${outputDir}/货代数据_五件商品已补齐.xlsx`;
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-discrepancy-20261025";
const targetOrder = "GSU1SV36Q002T1R";
const targetWaybill = "9200190352018936566834";
const targetDate = 46299;
const targetWeight = 4;
const targetRemarks = "货代:弘联；头程运费:0.00；打包:0.00；操作费:0.00元";

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
const sheet = workbook.worksheets.getItem("货代信息");
const table = sheet.tables.items[0];
if (!table || table.name !== "ProgramForwarderData") {
  throw new Error("货代信息表格结构不符合预期");
}

const beforeValues = sheet.getUsedRange().values;
const targetRowsBefore = [];
for (let rowIndex = 1; rowIndex < beforeValues.length; rowIndex += 1) {
  if (String(beforeValues[rowIndex][4] ?? "").trim() === targetWaybill) targetRowsBefore.push(rowIndex + 1);
}
if (JSON.stringify(targetRowsBefore) !== JSON.stringify([105, 106, 107])) {
  throw new Error(`目标运单现有行不符合预期: ${JSON.stringify(targetRowsBefore)}`);
}

sheet.getRange("B105").values = [[targetOrder]];
sheet.getRange("D105").values = [[targetOrder]];

table.rows.add(106, [
  [null, null, targetDate, null, targetWaybill, targetWeight, 0, 0, targetRemarks],
  [null, null, targetDate, null, targetWaybill, targetWeight, 0, 0, targetRemarks],
]);

const rowCount = sheet.getUsedRange().values.length;
sheet.getRange(`A2:A${rowCount}`).values = Array.from({ length: rowCount - 1 }, (_, index) => [index + 1]);

const values = sheet.getUsedRange().values;
const groups = [];
let rowIndex = 1;
while (rowIndex < values.length) {
  const waybill = String(values[rowIndex][4] ?? "").trim();
  let endIndex = rowIndex;
  while (waybill && endIndex + 1 < values.length && String(values[endIndex + 1][4] ?? "").trim() === waybill) {
    endIndex += 1;
  }
  if (endIndex > rowIndex) {
    const memberRows = [];
    for (let i = rowIndex; i <= endIndex; i += 1) {
      memberRows.push({ excelRow: i + 1, orderNumber: String(values[i][3] ?? "").trim() });
    }
    if (memberRows[0].orderNumber && memberRows.slice(1).every((row) => !row.orderNumber)) {
      groups.push({ orderNumber: memberRows[0].orderNumber, waybill, rows: memberRows.map((row) => row.excelRow) });
    }
  }
  rowIndex = endIndex + 1;
}

for (const group of groups) {
  for (const excelRow of group.rows) {
    sheet.getRange(`A${excelRow}:I${excelRow}`).format.fill = "#FFD966";
    sheet.getRange(`E${excelRow}`).format.font = { bold: true, color: "#9C0006" };
  }
  sheet.getRange(`D${group.rows[0]}`).format.font = { bold: true, color: "#9C0006" };
}

workbook.recalculate();

const targetRowsAfter = [];
const finalValues = sheet.getUsedRange().values;
for (let i = 1; i < finalValues.length; i += 1) {
  if (String(finalValues[i][4] ?? "").trim() === targetWaybill) targetRowsAfter.push(i + 1);
}
if (targetRowsAfter.length !== 5 || String(finalValues[targetRowsAfter[0] - 1][3] ?? "") !== targetOrder) {
  throw new Error(`目标订单未正确补齐: ${JSON.stringify(targetRowsAfter)}`);
}
if (!targetRowsAfter.slice(1).every((excelRow) => finalValues[excelRow - 1][3] == null || finalValues[excelRow - 1][3] === "")) {
  throw new Error("附加商品行的订单号应保持为空");
}

console.log((await workbook.inspect({
  kind: "table",
  sheetId: "货代信息",
  range: "A103:I111",
  include: "values,formulas",
  tableMaxRows: 12,
  tableMaxCols: 9,
  maxChars: 14000,
})).ndjson);
console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  maxChars: 5000,
  summary: "公式错误扫描",
})).ndjson);

const preview = await workbook.render({
  sheetName: "货代信息",
  range: "A103:I111",
  scale: 1.5,
  format: "png",
});
await fs.writeFile(`${previewDir}/target-after.png`, new Uint8Array(await preview.arrayBuffer()));

await fs.mkdir(outputDir, { recursive: true });
const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);

const savedWorkbook = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
const savedSheet = savedWorkbook.worksheets.getItem("货代信息");
const savedValues = savedSheet.getUsedRange().values;
const savedMatches = [];
for (let i = 1; i < savedValues.length; i += 1) {
  if (String(savedValues[i][4] ?? "").trim() === targetWaybill) savedMatches.push({ excelRow: i + 1, row: savedValues[i].slice(0, 9) });
}
if (savedMatches.length !== 5) throw new Error(`保存后目标运单不是 5 行: ${savedMatches.length}`);
for (const match of savedMatches) {
  console.log((await savedWorkbook.inspect({
    kind: "computedStyle",
    sheetId: "货代信息",
    range: `E${match.excelRow}`,
    maxChars: 1200,
  })).ndjson);
}
console.log(JSON.stringify({
  targetOrder,
  targetWaybill,
  itemRows: savedMatches.length,
  groups: groups.length,
  outputPath,
}));
