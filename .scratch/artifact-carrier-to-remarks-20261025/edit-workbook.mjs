import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-centered/货代数据_已标记重复发货_居中.xlsx";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-carrier-in-remarks";
const outputPath = `${outputDir}/货代数据_货代写入备注.xlsx`;
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-carrier-to-remarks-20261025";

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
const retainedColumnIndexes = [0, 1, 2, 4, 5, 6, 7, 8, 9];
const expectedHeaders = ["序号", "交易编号", "结算日期", "订单号", "运单号", "计费重量(KG)", "出库操作费用(￥)", "合计(￥)", "备注"];

for (const config of [
  { sheetName: "货代信息", tableName: "ProgramForwarderData" },
  { sheetName: "重复发货", tableName: "DuplicateShipmentData" },
]) {
  const sheet = workbook.worksheets.getItem(config.sheetName);
  const originalValues = sheet.getUsedRange().values;
  const rowCount = originalValues.length;
  const columnWidths = retainedColumnIndexes.map((columnIndex) =>
    sheet.getRangeByIndexes(0, columnIndex, rowCount, 1).format.columnWidth,
  );
  const compactValues = originalValues.map((row, rowIndex) => {
    if (rowIndex === 0) return expectedHeaders;
    const carrierName = String(row[3] ?? "").trim();
    const originalRemarks = String(row[9] ?? "").trim();
    const remarks = carrierName
      ? `货代:${carrierName}${originalRemarks ? `；${originalRemarks}` : ""}`
      : originalRemarks;
    return [row[0] ?? null, row[1] ?? null, row[2] ?? null, row[4] ?? null, row[5] ?? null,
      row[6] ?? null, row[7] ?? null, row[8] ?? null, remarks];
  });

  const table = sheet.tables.items[0];
  if (!table || table.name !== config.tableName) {
    throw new Error(`${config.sheetName} 的表格结构不符合预期`);
  }
  table.delete();
  sheet.getRange(`A1:J${rowCount}`).clear({ applyTo: "all" });
  sheet.getRange(`A1:I${rowCount}`).values = compactValues;

  const numberFormats = ["0", "@", "yyyy-mm-dd", "@", "@", "0.000", "#,##0.00;[Red]-#,##0.00", "#,##0.00;[Red]-#,##0.00", "General"];
  for (let columnIndex = 0; columnIndex < 9; columnIndex += 1) {
    const destinationColumn = sheet.getRangeByIndexes(0, columnIndex, rowCount, 1);
    destinationColumn.format.columnWidth = columnWidths[columnIndex];
    destinationColumn.format.numberFormat = numberFormats[columnIndex];
  }

  const rebuiltTable = sheet.tables.add(`A1:I${rowCount}`, true, config.tableName);
  rebuiltTable.style = "TableStyleMedium2";
  rebuiltTable.showHeaders = true;
  rebuiltTable.showTotals = false;
  rebuiltTable.showBandedColumns = false;
  rebuiltTable.showFilterButton = true;
  sheet.getRange(`A1:I${rowCount}`).format.horizontalAlignment = "center";
  sheet.getRange(`A1:I${rowCount}`).format.verticalAlignment = "center";
  sheet.freezePanes.freezeRows(1);

  const actualHeaders = sheet.getRange("A1:I1").values[0];
  if (JSON.stringify(actualHeaders) !== JSON.stringify(expectedHeaders)) {
    throw new Error(`${config.sheetName} 删除货代列后的表头不符合预期: ${JSON.stringify(actualHeaders)}`);
  }
}

workbook.recalculate();

console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "货代名称|#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  summary: "deleted header and formula error scan",
})).ndjson);
console.log((await workbook.inspect({
  kind: "table",
  sheetId: "货代信息",
  range: "A89:I93",
  include: "values,formulas",
  tableMaxRows: 8,
  tableMaxCols: 9,
  maxChars: 10000,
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

for (const sheetName of ["货代信息", "重复发货"]) {
  const preview = await workbook.render({
    sheetName,
    range: sheetName === "货代信息" ? "A89:I93" : "A1:I2",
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
