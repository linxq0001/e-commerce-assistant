import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-multi-item-corrected/货代数据_一单多件正确标注.xlsx";
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-discrepancy-20261025";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
const sheet = workbook.worksheets.getItem("货代信息");
const values = sheet.getUsedRange().values;
const targetWaybill = "9200190352018936566834";
const matches = [];

for (let rowIndex = 1; rowIndex < values.length; rowIndex += 1) {
  if (String(values[rowIndex][4] ?? "").trim() === targetWaybill) {
    matches.push({ excelRow: rowIndex + 1, values: values[rowIndex] });
  }
}

console.log(JSON.stringify({ targetWaybill, count: matches.length, matches }));
console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "GSU1SV36Q002T1",
  options: { useRegex: false, maxResults: 20 },
  maxChars: 5000,
  summary: "截图订单号前缀",
})).ndjson);
console.log((await workbook.inspect({
  kind: "table",
  sheetId: "货代信息",
  range: "A100:I110",
  include: "values,formulas",
  tableMaxRows: 15,
  tableMaxCols: 9,
  maxChars: 16000,
})).ndjson);

const preview = await workbook.render({
  sheetName: "货代信息",
  range: "A100:I110",
  scale: 1.5,
  format: "png",
});
await fs.writeFile(`${previewDir}/target-before.png`, new Uint8Array(await preview.arrayBuffer()));

const originalPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/program-forwarder-export-20261024/货代数据_程序导出.xlsx";
const originalWorkbook = await SpreadsheetFile.importXlsx(await FileBlob.load(originalPath));
console.log((await originalWorkbook.inspect({
  kind: "match",
  searchTerm: targetWaybill,
  options: { useRegex: false, maxResults: 30 },
  maxChars: 12000,
  summary: "原始程序导出中的目标运单",
})).ndjson);
console.log((await originalWorkbook.inspect({
  kind: "table",
  sheetId: "货代信息",
  range: "A100:L110",
  include: "values,formulas",
  tableMaxRows: 15,
  tableMaxCols: 12,
  maxChars: 18000,
})).ndjson);
