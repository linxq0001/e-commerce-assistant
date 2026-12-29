import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-honglian-remarks/货代数据_弘联备注已调整.xlsx";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-all-remarks";
const outputPath = `${outputDir}/货代数据_备注格式统一.xlsx`;
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-all-remarks-20261025";

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
const carrierCounts = new Map();
const exampleRows = new Map();
let updatedCount = 0;

for (const sheetName of ["货代信息", "重复发货"]) {
  const sheet = workbook.worksheets.getItem(sheetName);
  const rowCount = sheet.getUsedRange().values.length;
  const remarksRange = sheet.getRange(`I2:I${rowCount}`);
  const remarksValues = remarksRange.values;
  const operationFees = sheet.getRange(`G2:G${rowCount}`).values;

  remarksRange.values = remarksValues.map((row, index) => {
    const remarks = String(row[0] ?? "").trim();
    const carrierMatch = remarks.match(/^货代:([^；]+)/);
    const headFreightMatch = remarks.match(/(?:国际|头程运费):([0-9.-]+)/);
    const packingMatch = remarks.match(/打包:([0-9.-]+)/);
    if (!carrierMatch || !headFreightMatch || !packingMatch) {
      throw new Error(`${sheetName}!I${index + 2} 无法识别备注内容: ${remarks}`);
    }

    const carrier = carrierMatch[1];
    const headFreight = Number(headFreightMatch[1]);
    const packingFee = Number(packingMatch[1]);
    const operationFee = Number(operationFees[index][0] ?? 0);
    if (![headFreight, packingFee, operationFee].every(Number.isFinite)) {
      throw new Error(`${sheetName}!I${index + 2} 存在无效费用数字`);
    }

    const duplicateMarker = remarks.includes("重复发货") ? "；重复发货" : "";
    const updatedRemarks = `货代:${carrier}${duplicateMarker}；头程运费:${headFreight.toFixed(2)}；打包:${packingFee.toFixed(2)}；操作费:${operationFee.toFixed(2)}元`;
    carrierCounts.set(carrier, (carrierCounts.get(carrier) ?? 0) + 1);
    if (!exampleRows.has(carrier)) exampleRows.set(carrier, { sheetName, row: index + 2, value: updatedRemarks });
    updatedCount += 1;
    return [updatedRemarks];
  });
}

workbook.recalculate();

const exactFormat = /^货代:[^；]+(?:；重复发货)?；头程运费:-?\d+\.\d{2}；打包:-?\d+\.\d{2}；操作费:-?\d+\.\d{2}元$/;
for (const sheetName of ["货代信息", "重复发货"]) {
  const sheet = workbook.worksheets.getItem(sheetName);
  const values = sheet.getUsedRange().values;
  for (let rowIndex = 1; rowIndex < values.length; rowIndex += 1) {
    const remarks = String(values[rowIndex][8] ?? "").trim();
    if (!exactFormat.test(remarks)) {
      throw new Error(`${sheetName}!I${rowIndex + 1} 未符合统一格式: ${remarks}`);
    }
  }
}

console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  maxChars: 5000,
  summary: "公式错误扫描",
})).ndjson);
console.log((await workbook.inspect({
  kind: "table",
  sheetId: "重复发货",
  range: "A1:I2",
  include: "values,formulas",
  tableMaxRows: 4,
  tableMaxCols: 9,
  maxChars: 8000,
})).ndjson);

for (const [carrier, example] of exampleRows) {
  console.log(JSON.stringify({ carrier, ...example }));
}

const mainSheet = workbook.worksheets.getItem("货代信息");
for (const [carrier, example] of exampleRows) {
  if (example.sheetName !== "货代信息") continue;
  const startRow = Math.max(1, example.row - 1);
  const endRow = Math.min(mainSheet.getUsedRange().values.length, example.row + 1);
  const preview = await workbook.render({
    sheetName: "货代信息",
    range: `A${startRow}:I${endRow}`,
    scale: 1.5,
    format: "png",
  });
  await fs.writeFile(`${previewDir}/after-${carrier}.png`, new Uint8Array(await preview.arrayBuffer()));
}
const duplicatePreview = await workbook.render({
  sheetName: "重复发货",
  range: "A1:I2",
  scale: 1.5,
  format: "png",
});
await fs.writeFile(`${previewDir}/after-重复发货.png`, new Uint8Array(await duplicatePreview.arrayBuffer()));

await fs.mkdir(outputDir, { recursive: true });
const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);

const savedWorkbook = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
console.log((await savedWorkbook.inspect({
  kind: "match",
  searchTerm: "货代:熊猫易达；头程运费:69.00；打包:2.00；操作费:5.00元",
  options: { useRegex: false, maxResults: 10 },
  maxChars: 5000,
  summary: "保存后的熊猫易达备注",
})).ndjson);
console.log(JSON.stringify({ updatedCount, carrierCounts: Object.fromEntries(carrierCounts), outputPath }));
