import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025/货代数据_已标记重复发货.xlsx";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-remove-columns";
const outputPath = `${outputDir}/货代数据_已标记重复发货_精简列.xlsx`;
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-remove-columns-20261025";

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
const retainedColumnIndexes = [0, 1, 2, 5, 6, 7, 8, 9, 10, 11];
const expectedHeaders = ["序号", "交易编号", "结算日期", "货代名称", "订单号", "运单号", "计费重量(KG)", "出库操作费用(￥)", "合计(￥)", "备注"];

for (const config of [
  { sheetName: "货代信息", tableName: "ProgramForwarderData" },
  { sheetName: "重复发货", tableName: "DuplicateShipmentData" },
]) {
  const sheet = workbook.worksheets.getItem(config.sheetName);
  const usedRange = sheet.getUsedRange();
  const originalValues = usedRange.values;
  const rowCount = originalValues.length;
  const columnWidths = retainedColumnIndexes.map((columnIndex) =>
    sheet.getRangeByIndexes(0, columnIndex, rowCount, 1).format.columnWidth,
  );
  const compactValues = originalValues.map((row) => retainedColumnIndexes.map((columnIndex) => row[columnIndex] ?? null));

  const table = sheet.tables.items[0];
  if (!table || table.name !== config.tableName) {
    throw new Error(`${config.sheetName} 的表格结构不符合预期`);
  }
  table.delete();
  sheet.getRange(`A1:L${rowCount}`).clear({ applyTo: "all" });
  sheet.getRange(`A1:J${rowCount}`).values = compactValues;

  const numberFormats = ["0", "@", "yyyy-mm-dd", "General", "@", "@", "0.000", "#,##0.00;[Red]-#,##0.00", "#,##0.00;[Red]-#,##0.00", "General"];
  for (let columnIndex = 0; columnIndex < 10; columnIndex += 1) {
    const destinationColumn = sheet.getRangeByIndexes(0, columnIndex, rowCount, 1);
    destinationColumn.format.columnWidth = columnWidths[columnIndex];
    destinationColumn.format.numberFormat = numberFormats[columnIndex];
  }

  const rebuiltTable = sheet.tables.add(`A1:J${rowCount}`, true, config.tableName);
  rebuiltTable.style = "TableStyleMedium2";
  rebuiltTable.showHeaders = true;
  rebuiltTable.showTotals = false;
  rebuiltTable.showBandedColumns = false;
  rebuiltTable.showFilterButton = true;
  sheet.freezePanes.freezeRows(1);

  const actualHeaders = sheet.getRange("A1:J1").values[0];
  if (JSON.stringify(actualHeaders) !== JSON.stringify(expectedHeaders)) {
    throw new Error(`${config.sheetName} 删除列后的表头不符合预期: ${JSON.stringify(actualHeaders)}`);
  }
}

workbook.recalculate();

for (const sheetName of ["货代信息", "重复发货"]) {
  console.log((await workbook.inspect({
    kind: "table",
    sheetId: sheetName,
    range: sheetName === "货代信息" ? "A1:J5" : "A1:J2",
    include: "values,formulas",
    tableMaxRows: 6,
    tableMaxCols: 10,
    maxChars: 8000,
  })).ndjson);
  const preview = await workbook.render({
    sheetName,
    range: sheetName === "货代信息" ? "A1:J8" : "A1:J2",
    scale: 1.5,
    format: "png",
  });
  await fs.writeFile(`${previewDir}/after-${sheetName}.png`, new Uint8Array(await preview.arrayBuffer()));
}

console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "发货时间|国家编码|#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  summary: "deleted headers and formula error scan",
})).ndjson);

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
