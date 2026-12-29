import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-full-data-recheck/货代数据_缺失数据已补齐.xlsx";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-panda-completed";
const outputPath = `${outputDir}/货代数据_熊猫易达已补齐.xlsx`;
const previewPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-recheck-missing-20261025/panda-after-add.png";
const settlementDateSerial = 46285;
const additions = [
  {
    orderNumber: "GSU1S7380000DBB",
    trackingNumber: "9300120842400025448604",
  },
  {
    orderNumber: "GSU1S8310001X8V",
    trackingNumber: "GFUS01073881890436",
  },
];

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
const sheet = workbook.worksheets.getItem("货代信息");
const table = sheet.tables.items[0];
if (!table || table.name !== "ProgramForwarderData") throw new Error("主表结构不符合预期");

const beforeValues = sheet.getUsedRange().values;
for (const addition of additions) {
  const duplicate = beforeValues.slice(1).some((row) =>
    String(row[3] ?? "").trim() === addition.orderNumber ||
    String(row[4] ?? "").trim() === addition.trackingNumber
  );
  if (duplicate) throw new Error(`订单或运单已存在: ${addition.orderNumber}`);
}

let insertionExcelRow = beforeValues.length + 1;
for (let i = 1; i < beforeValues.length; i += 1) {
  const serial = Number(beforeValues[i][2]);
  if (Number.isFinite(serial) && serial > settlementDateSerial) {
    insertionExcelRow = i + 1;
    break;
  }
}

const addedRows = additions.map(({ orderNumber, trackingNumber }) => [
  null,
  orderNumber,
  settlementDateSerial,
  orderNumber,
  trackingNumber,
  0.5,
  4,
  43.5,
  "货代:熊猫易达；头程运费:37.50；打包:2.00；操作费:4.00元",
]);
table.rows.add(insertionExcelRow - 2, addedRows);

const rowCount = sheet.getUsedRange().values.length;
sheet.getRange(`A2:A${rowCount}`).values = Array.from({ length: rowCount - 1 }, (_, index) => [index + 1]);
sheet.getRange(`A1:I${rowCount}`).format.horizontalAlignment = "center";
sheet.getRange(`A1:I${rowCount}`).format.verticalAlignment = "center";
sheet.getRange(`A2:A${rowCount}`).format.numberFormat = "0";
sheet.getRange(`B2:B${rowCount}`).format.numberFormat = "@";
sheet.getRange(`C2:C${rowCount}`).format.numberFormat = "yyyy-mm-dd";
sheet.getRange(`D2:E${rowCount}`).format.numberFormat = "@";
sheet.getRange(`F2:F${rowCount}`).format.numberFormat = "0.000";
sheet.getRange(`G2:H${rowCount}`).format.numberFormat = "0.00";

workbook.recalculate();

const finalValues = sheet.getUsedRange().values;
const pandaRows = finalValues
  .map((row, index) => ({ excelRow: index + 1, row }))
  .filter(({ row }) => String(row[8] ?? "").startsWith("货代:熊猫易达；"));
if (pandaRows.length !== 3) throw new Error(`熊猫易达行数异常: ${pandaRows.length}`);

const addedMatches = additions.map((addition) => {
  const match = pandaRows.find(({ row }) => String(row[4] ?? "") === addition.trackingNumber);
  if (!match || String(match.row[3] ?? "") !== addition.orderNumber) {
    throw new Error(`新增对应关系未保存: ${addition.orderNumber}`);
  }
  return match;
});
const addedWeight = addedMatches.reduce((sum, item) => sum + Number(item.row[5]), 0);
const addedOperation = addedMatches.reduce((sum, item) => sum + Number(item.row[6]), 0);
const addedTotal = addedMatches.reduce((sum, item) => sum + Number(item.row[7]), 0);
if (addedWeight !== 1 || addedOperation !== 8 || addedTotal !== 87) {
  throw new Error(`熊猫易达 9月20日合计不符: ${addedWeight}/${addedOperation}/${addedTotal}`);
}

console.log((await workbook.inspect({
  kind: "table",
  sheetId: "货代信息",
  range: `A${insertionExcelRow - 3}:I${insertionExcelRow + 4}`,
  include: "values,formulas",
  tableMaxRows: 10,
  tableMaxCols: 9,
  maxChars: 10000,
})).ndjson);
console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  maxChars: 5000,
  summary: "最终公式错误扫描",
})).ndjson);

const preview = await workbook.render({
  sheetName: "货代信息",
  range: `A${insertionExcelRow - 4}:I${insertionExcelRow + 5}`,
  scale: 1.4,
  format: "png",
});
await fs.writeFile(previewPath, new Uint8Array(await preview.arrayBuffer()));

await fs.mkdir(outputDir, { recursive: true });
const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);

const savedWorkbook = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
const savedSheet = savedWorkbook.worksheets.getItem("货代信息");
const savedValues = savedSheet.getUsedRange().values;
for (const addition of additions) {
  const matches = savedValues.filter((row) =>
    String(row[3] ?? "") === addition.orderNumber &&
    String(row[4] ?? "") === addition.trackingNumber
  );
  if (matches.length !== 1) throw new Error(`保存后对应关系异常: ${addition.orderNumber}`);
}

console.log(JSON.stringify({
  outputPath,
  dataRows: savedValues.length - 1,
  pandaRows: 3,
  addedRows: 2,
  allocatedWeightKg: addedWeight,
  allocatedOperationCny: addedOperation,
  allocatedTotalCny: addedTotal,
}, null, 2));
