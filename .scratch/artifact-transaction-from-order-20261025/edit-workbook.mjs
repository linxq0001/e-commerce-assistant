import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-all-remarks/货代数据_备注格式统一.xlsx";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-transaction-from-order";
const outputPath = `${outputDir}/货代数据_交易编号使用订单号.xlsx`;
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-transaction-from-order-20261025";

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
let updatedCount = 0;
let blankOrderCount = 0;

for (const sheetName of ["货代信息", "重复发货"]) {
  const sheet = workbook.worksheets.getItem(sheetName);
  const rowCount = sheet.getUsedRange().values.length;
  const orderValues = sheet.getRange(`D2:D${rowCount}`).values.map(([value]) => {
    const orderNumber = value == null || value === "" ? null : String(value);
    if (orderNumber === null) blankOrderCount += 1;
    updatedCount += 1;
    return [orderNumber];
  });
  sheet.getRange(`B2:B${rowCount}`).values = orderValues;
}

workbook.recalculate();

for (const sheetName of ["货代信息", "重复发货"]) {
  const sheet = workbook.worksheets.getItem(sheetName);
  const values = sheet.getUsedRange().values;
  for (let rowIndex = 1; rowIndex < values.length; rowIndex += 1) {
    const transactionNumber = values[rowIndex][1] == null ? null : String(values[rowIndex][1]);
    const orderNumber = values[rowIndex][3] == null ? null : String(values[rowIndex][3]);
    if (transactionNumber !== orderNumber) {
      throw new Error(`${sheetName} 第 ${rowIndex + 1} 行交易编号与订单号不一致`);
    }
  }
}

console.log((await workbook.inspect({
  kind: "table",
  sheetId: "货代信息",
  range: "A1:D10",
  include: "values,formulas",
  tableMaxRows: 12,
  tableMaxCols: 4,
  maxChars: 12000,
})).ndjson);
console.log((await workbook.inspect({
  kind: "table",
  sheetId: "重复发货",
  range: "A1:D2",
  include: "values,formulas",
  tableMaxRows: 4,
  tableMaxCols: 4,
  maxChars: 5000,
})).ndjson);
console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  maxChars: 5000,
  summary: "公式错误扫描",
})).ndjson);

for (const sheetName of ["货代信息", "重复发货"]) {
  const preview = await workbook.render({
    sheetName,
    range: sheetName === "货代信息" ? "A1:I10" : "A1:I2",
    scale: 1.5,
    format: "png",
  });
  await fs.writeFile(`${previewDir}/after-${sheetName}.png`, new Uint8Array(await preview.arrayBuffer()));
}

await fs.mkdir(outputDir, { recursive: true });
const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);

const savedWorkbook = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
console.log((await savedWorkbook.inspect({
  kind: "match",
  searchTerm: "GSU1SJ20400MU7V",
  options: { useRegex: false, maxResults: 10 },
  maxChars: 5000,
  summary: "保存后的目标订单号",
})).ndjson);
console.log(JSON.stringify({ updatedCount, blankOrderCount, outputPath }));
