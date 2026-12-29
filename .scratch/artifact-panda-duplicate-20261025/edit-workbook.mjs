import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/program-forwarder-export-20261024/货代数据_程序导出.xlsx";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025";
const outputPath = `${outputDir}/货代数据_已标记重复发货.xlsx`;
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-panda-duplicate-20261025";

const input = await FileBlob.load(inputPath);
const workbook = await SpreadsheetFile.importXlsx(input);
const mainSheet = workbook.worksheets.getItem("货代信息");
const targetRow = 91;
const targetRange = mainSheet.getRange(`A${targetRow}:L${targetRow}`);
const originalHonglianRow = [...targetRange.values[0]];

if (originalHonglianRow[5] !== "弘联" || originalHonglianRow[6] !== "GSU1SJ20400MU7V") {
  throw new Error(`目标行不符合预期: ${JSON.stringify(originalHonglianRow)}`);
}

const duplicateSheet = workbook.worksheets.add("重复发货");
duplicateSheet.getRange("A1:L1").copyFrom(mainSheet.getRange("A1:L1"), "all");
duplicateSheet.getRange("A2:L2").copyFrom(targetRange, "all");

const duplicateRow = [...originalHonglianRow];
duplicateRow[0] = 1;
duplicateRow[11] = `重复发货；${String(duplicateRow[11] ?? "")}`;
duplicateSheet.getRange("A2:L2").values = [duplicateRow];

for (let column = 0; column < 12; column += 1) {
  const sourceColumn = mainSheet.getRangeByIndexes(0, column, 2, 1);
  const duplicateColumn = duplicateSheet.getRangeByIndexes(0, column, 2, 1);
  duplicateColumn.format.columnWidth = sourceColumn.format.columnWidth;
}
duplicateSheet.freezePanes.freezeRows(1);
duplicateSheet.showGridLines = mainSheet.showGridLines;
const duplicateTable = duplicateSheet.tables.add("A1:L2", true, "DuplicateShipmentData");
duplicateTable.style = "TableStyleMedium2";
duplicateTable.showHeaders = true;
duplicateTable.showTotals = false;
duplicateTable.showBandedColumns = false;
duplicateTable.showFilterButton = true;

targetRange.values = [[
  originalHonglianRow[0],
  "panda|SF0210229158498|10月4号",
  new Date("2026-10-04T00:00:00Z"),
  null,
  null,
  "熊猫易达",
  "GSU1SJ20400MU7V",
  "9300120842400028627877",
  0.92,
  5,
  76,
  "国内单:SF0210229158498；国际:69.00；尾程面单:0.00；打包:2.00；尾程运费:3.00(合计外)",
]];

workbook.recalculate();

console.log((await workbook.inspect({
  kind: "table",
  sheetId: "货代信息",
  range: "A89:L93",
  include: "values,formulas",
  tableMaxRows: 8,
  tableMaxCols: 12,
  maxChars: 8000,
})).ndjson);
console.log((await workbook.inspect({
  kind: "table",
  sheetId: "重复发货",
  range: "A1:L2",
  include: "values,formulas",
  tableMaxRows: 4,
  tableMaxCols: 12,
  maxChars: 8000,
})).ndjson);
console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  summary: "final formula error scan",
})).ndjson);

const mainPreview = await workbook.render({
  sheetName: "货代信息",
  range: "A89:L93",
  scale: 1.8,
  format: "png",
});
await fs.writeFile(`${previewDir}/after-main.png`, new Uint8Array(await mainPreview.arrayBuffer()));

const duplicatePreview = await workbook.render({
  sheetName: "重复发货",
  range: "A1:L2",
  scale: 1.8,
  format: "png",
});
await fs.writeFile(`${previewDir}/after-duplicate.png`, new Uint8Array(await duplicatePreview.arrayBuffer()));

await fs.mkdir(outputDir, { recursive: true });
const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);

const savedInput = await FileBlob.load(outputPath);
const savedWorkbook = await SpreadsheetFile.importXlsx(savedInput);
console.log((await savedWorkbook.inspect({ kind: "sheet", include: "id,name", maxChars: 3000 })).ndjson);
console.log((await savedWorkbook.inspect({
  kind: "match",
  searchTerm: "GSU1SJ20400MU7V",
  options: { useRegex: false, maxResults: 20 },
  maxChars: 5000,
  summary: "saved target order",
})).ndjson);
console.log(outputPath);
