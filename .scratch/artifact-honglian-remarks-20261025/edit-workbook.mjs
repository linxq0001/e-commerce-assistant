import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-carrier-in-remarks/货代数据_货代写入备注.xlsx";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-honglian-remarks";
const outputPath = `${outputDir}/货代数据_弘联备注已调整.xlsx`;
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-honglian-remarks-20261025";

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
let updatedCount = 0;

for (const sheetName of ["货代信息", "重复发货"]) {
  const sheet = workbook.worksheets.getItem(sheetName);
  const usedRange = sheet.getUsedRange();
  const rowCount = usedRange.values.length;
  const remarksRange = sheet.getRange(`I2:I${rowCount}`);
  const remarksValues = remarksRange.values;
  const operationFees = sheet.getRange(`G2:G${rowCount}`).values;

  const updatedRemarks = remarksValues.map((row, index) => {
    const remarks = String(row[0] ?? "").trim();
    if (!remarks.startsWith("货代:弘联")) return [remarks];

    const headFreightMatch = remarks.match(/(?:国际|头程运费):([0-9.-]+)/);
    const packingMatch = remarks.match(/打包:([0-9.-]+)/);
    if (!headFreightMatch || !packingMatch) {
      throw new Error(`${sheetName}!I${index + 2} 无法识别头程运费或打包费: ${remarks}`);
    }

    const duplicateMarker = remarks.includes("重复发货") ? "；重复发货" : "";
    const operationFee = Number(operationFees[index][0] ?? 0);
    if (!Number.isFinite(operationFee)) {
      throw new Error(`${sheetName}!G${index + 2} 操作费不是有效数字`);
    }

    updatedCount += 1;
    return [`货代:弘联${duplicateMarker}；头程运费:${Number(headFreightMatch[1]).toFixed(2)}；打包:${Number(packingMatch[1]).toFixed(2)}；操作费:${operationFee.toFixed(2)}元`];
  });

  remarksRange.values = updatedRemarks;
}

workbook.recalculate();

console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "货代:弘联",
  options: { useRegex: false, maxResults: 12 },
  maxChars: 12000,
  summary: "调整后的弘联备注样例",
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
  searchTerm: "货代:弘联；头程运费:176.00；打包:2.00；操作费:0.00元",
  options: { useRegex: false, maxResults: 10 },
  maxChars: 5000,
  summary: "保存后的指定备注",
})).ndjson);
console.log(JSON.stringify({ updatedCount, outputPath }));
