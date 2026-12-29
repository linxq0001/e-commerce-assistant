import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-remove-columns/货代数据_已标记重复发货_精简列.xlsx";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-centered";
const outputPath = `${outputDir}/货代数据_已标记重复发货_居中.xlsx`;
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-center-data-20261025";

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));

for (const sheetName of ["货代信息", "重复发货"]) {
  const sheet = workbook.worksheets.getItem(sheetName);
  const usedRange = sheet.getUsedRange();
  usedRange.format.horizontalAlignment = "center";
  usedRange.format.verticalAlignment = "center";
}

workbook.recalculate();

console.log((await workbook.inspect({
  kind: "computedStyle",
  sheetId: "货代信息",
  range: "A1:J2",
  maxChars: 9000,
})).ndjson);
console.log((await workbook.inspect({
  kind: "computedStyle",
  sheetId: "重复发货",
  range: "A1:J2",
  maxChars: 9000,
})).ndjson);
console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  summary: "final formula error scan",
})).ndjson);

for (const sheetName of ["货代信息", "重复发货"]) {
  const preview = await workbook.render({
    sheetName,
    range: sheetName === "货代信息" ? "A1:J8" : "A1:J2",
    scale: 1.5,
    format: "png",
  });
  await fs.writeFile(`${previewDir}/after-${sheetName}.png`, new Uint8Array(await preview.arrayBuffer()));
}

await fs.mkdir(outputDir, { recursive: true });
const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);

const savedWorkbook = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
console.log((await savedWorkbook.inspect({ kind: "sheet", include: "id,name", maxChars: 3000 })).ndjson);
console.log((await savedWorkbook.inspect({
  kind: "match",
  searchTerm: "GSU1SJ20400MU7V",
  options: { useRegex: false, maxResults: 20 },
  maxChars: 5000,
  summary: "saved target order",
})).ndjson);
console.log(outputPath);
