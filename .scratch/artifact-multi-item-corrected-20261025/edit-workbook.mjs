import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-transaction-from-order/货代数据_交易编号使用订单号.xlsx";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-multi-item-corrected";
const outputPath = `${outputDir}/货代数据_一单多件正确标注.xlsx`;
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-multi-item-corrected-20261025";

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
const groups = [];

for (const sheetName of ["货代信息", "重复发货"]) {
  const sheet = workbook.worksheets.getItem(sheetName);
  const values = sheet.getUsedRange().values;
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
        groups.push({ sheetName, orderNumber: memberRows[0].orderNumber, waybill, rows: memberRows.map((row) => row.excelRow) });
      }
    }
    rowIndex = endIndex + 1;
  }
}

for (const group of groups) {
  const sheet = workbook.worksheets.getItem(group.sheetName);
  for (const excelRow of group.rows) {
    sheet.getRange(`A${excelRow}:I${excelRow}`).format.fill = "#FFD966";
    sheet.getRange(`E${excelRow}`).format.font = { bold: true, color: "#9C0006" };
  }
  sheet.getRange(`D${group.rows[0]}`).format.font = { bold: true, color: "#9C0006" };
}

workbook.recalculate();

const highlightedRows = groups.flatMap((group) => group.rows.map((row) => ({ sheetName: group.sheetName, row, waybill: group.waybill })));
for (const item of highlightedRows) {
  console.log((await workbook.inspect({
    kind: "computedStyle",
    sheetId: item.sheetName,
    range: `E${item.row}`,
    maxChars: 1200,
  })).ndjson);
}
console.log((await workbook.inspect({
  kind: "table",
  sheetId: "货代信息",
  range: "A211:I214",
  include: "values,formulas",
  tableMaxRows: 6,
  tableMaxCols: 9,
  maxChars: 10000,
})).ndjson);
console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  maxChars: 5000,
  summary: "公式错误扫描",
})).ndjson);

for (const group of groups) {
  const sheet = workbook.worksheets.getItem(group.sheetName);
  const rowCount = sheet.getUsedRange().values.length;
  const preview = await workbook.render({
    sheetName: group.sheetName,
    range: `A${Math.max(1, group.rows[0] - 1)}:I${Math.min(rowCount, group.rows.at(-1) + 1)}`,
    scale: 1.5,
    format: "png",
  });
  await fs.writeFile(`${previewDir}/after-${group.orderNumber}.png`, new Uint8Array(await preview.arrayBuffer()));
}

await fs.mkdir(outputDir, { recursive: true });
const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);

const savedWorkbook = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
for (const item of highlightedRows) {
  console.log((await savedWorkbook.inspect({
    kind: "computedStyle",
    sheetId: item.sheetName,
    range: `E${item.row}`,
    maxChars: 1200,
  })).ndjson);
}
console.log(JSON.stringify({
  groupCount: groups.length,
  highlightedRows: highlightedRows.length,
  extraItemRows: highlightedRows.length - groups.length,
  groups,
  outputPath,
}));
