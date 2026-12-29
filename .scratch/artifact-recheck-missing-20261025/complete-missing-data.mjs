import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-five-item-fix/货代数据_五件商品已补齐.xlsx";
const appRowsPath = "/tmp/order-received-rows-20261025.json";
const auditPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-recheck-missing-20261025/audit-result.json";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-full-data-recheck";
const outputPath = `${outputDir}/货代数据_缺失数据已补齐.xlsx`;
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-recheck-missing-20261025";

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
const sheet = workbook.worksheets.getItem("货代信息");
const table = sheet.tables.items[0];
if (!table || table.name !== "ProgramForwarderData") {
  throw new Error("货代信息表格结构不符合预期");
}

const appRows = JSON.parse(await fs.readFile(appRowsPath, "utf8"));
const priorAudit = JSON.parse(await fs.readFile(auditPath, "utf8"));
const text = (value) => value == null ? "" : String(value).trim();
const appByTracking = new Map();
for (const row of appRows) {
  const trackingNumber = text(row.trackingNumber);
  if (!appByTracking.has(trackingNumber)) appByTracking.set(trackingNumber, []);
  appByTracking.get(trackingNumber).push(row);
}

function currentRowsByTracking() {
  const values = sheet.getUsedRange().values;
  const result = new Map();
  for (let i = 1; i < values.length; i += 1) {
    const trackingNumber = text(values[i][4]);
    if (!trackingNumber) continue;
    if (!result.has(trackingNumber)) result.set(trackingNumber, []);
    result.get(trackingNumber).push({ excelRow: i + 1, row: values[i] });
  }
  return result;
}

const initialByTracking = currentRowsByTracking();
for (const mismatch of priorAudit.countMismatches) {
  const existing = initialByTracking.get(mismatch.trackingNumber) ?? [];
  if (existing.length !== mismatch.workbookCount) {
    throw new Error(`编辑前数量已变化: ${mismatch.trackingNumber}`);
  }
}
for (const missing of priorAudit.missingTrackingInWorkbook) {
  if (initialByTracking.has(missing.trackingNumber)) {
    throw new Error(`待补整单已存在: ${missing.trackingNumber}`);
  }
}

// 先补首行订单号。交易编号与订单号保持一致。
for (const mismatch of priorAudit.orderMismatches) {
  const existing = initialByTracking.get(mismatch.trackingNumber);
  if (!existing || existing.length === 0 || mismatch.appOrders.length !== 1) {
    throw new Error(`无法补订单号: ${mismatch.trackingNumber}`);
  }
  const excelRow = existing[0].excelRow;
  const orderNumber = mismatch.appOrders[0];
  sheet.getRange(`B${excelRow}`).values = [[orderNumber]];
  sheet.getRange(`D${excelRow}`).values = [[orderNumber]];
}

// 从底部向上插入附加商品行，避免上方插入改变尚未处理的行号。
const insertions = priorAudit.countMismatches
  .map((mismatch) => {
    const existing = initialByTracking.get(mismatch.trackingNumber);
    const appItems = appByTracking.get(mismatch.trackingNumber) ?? [];
    if (!existing || appItems.length !== mismatch.appCount) {
      throw new Error(`页面件数无法核对: ${mismatch.trackingNumber}`);
    }
    return {
      ...mismatch,
      existing,
      appItems,
      lastExcelRow: existing.at(-1).excelRow,
      missingCount: mismatch.appCount - mismatch.workbookCount,
    };
  })
  .sort((a, b) => b.lastExcelRow - a.lastExcelRow);

for (const item of insertions) {
  const firstRow = item.existing[0].row;
  const appSample = item.appItems[0];
  const forwarderName = text(appSample.forwarderName) || text(firstRow[8]).match(/货代:([^；]+)/)?.[1] || "";
  const zeroRemarks = `货代:${forwarderName}；头程运费:0.00；打包:0.00；操作费:0.00元`;
  const addedRows = Array.from({ length: item.missingCount }, () => [
    null,
    null,
    firstRow[2],
    null,
    item.trackingNumber,
    firstRow[5],
    0,
    0,
    zeroRemarks,
  ]);
  table.rows.add(item.lastExcelRow - 1, addedRows);
}

// 补入页面中整单缺失的包裹，放在同一结算日期区域末尾。
for (const missing of priorAudit.missingTrackingInWorkbook) {
  const appItems = appByTracking.get(missing.trackingNumber) ?? [];
  if (appItems.length !== 1) throw new Error(`整单缺失数据不唯一: ${missing.trackingNumber}`);
  const item = appItems[0];
  const dateSerial = Math.floor((Date.parse(`${item.receivedOn}T00:00:00Z`) - Date.parse("1899-12-30T00:00:00Z")) / 86400000);
  const currentValues = sheet.getUsedRange().values;
  let insertionExcelRow = currentValues.length + 1;
  for (let i = 1; i < currentValues.length; i += 1) {
    const serial = Number(currentValues[i][2]);
    if (Number.isFinite(serial) && serial > dateSerial) {
      insertionExcelRow = i + 1;
      break;
    }
  }
  const remarks = `货代:${item.forwarderName}；头程运费:${Number(item.intlFreightCny).toFixed(2)}；打包:${Number(item.packingCny).toFixed(2)}；操作费:${Number(item.operationFeeCny).toFixed(2)}元`;
  table.rows.add(insertionExcelRow - 2, [[
    null,
    item.orderNumber,
    dateSerial,
    item.orderNumber,
    item.trackingNumber,
    item.weightKg,
    item.operationFeeCny,
    item.forwarderCostCny,
    remarks,
  ]]);
}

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

// 对全部一单多件组重新应用统一标记。
const finalValues = sheet.getUsedRange().values;
const multiItemGroups = [];
let index = 1;
while (index < finalValues.length) {
  const trackingNumber = text(finalValues[index][4]);
  let endIndex = index;
  while (trackingNumber && endIndex + 1 < finalValues.length && text(finalValues[endIndex + 1][4]) === trackingNumber) {
    endIndex += 1;
  }
  if (endIndex > index) {
    const rows = [];
    for (let i = index; i <= endIndex; i += 1) rows.push(i + 1);
    const firstOrder = text(finalValues[index][3]);
    const trailingOrdersBlank = rows.slice(1).every((excelRow) => !text(finalValues[excelRow - 1][3]));
    if (!firstOrder || !trailingOrdersBlank) {
      throw new Error(`一单多件结构异常: ${trackingNumber}`);
    }
    multiItemGroups.push({ trackingNumber, orderNumber: firstOrder, rows });
  }
  index = endIndex + 1;
}

for (const group of multiItemGroups) {
  const firstRow = group.rows[0];
  const lastRow = group.rows.at(-1);
  sheet.getRange(`A${firstRow}:I${lastRow}`).format.fill = "#FFD966";
  sheet.getRange(`D${firstRow}`).format.font = { bold: true, color: "#9C0006" };
  sheet.getRange(`E${firstRow}:E${lastRow}`).format.font = { bold: true, color: "#9C0006" };
}

workbook.recalculate();

console.log((await workbook.inspect({
  kind: "table",
  sheetId: "货代信息",
  range: `A1:I${rowCount}`,
  include: "values,formulas",
  tableMaxRows: 8,
  tableMaxCols: 9,
  maxChars: 12000,
})).ndjson);
console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  maxChars: 6000,
  summary: "最终公式错误扫描",
})).ndjson);

await fs.mkdir(outputDir, { recursive: true });
await fs.mkdir(previewDir, { recursive: true });
for (const [name, range] of [
  ["after-early.png", "A125:I170"],
  ["after-middle-1.png", "A195:I230"],
  ["after-middle-2.png", "A280:I390"],
  ["after-late.png", "A505:I550"],
]) {
  const preview = await workbook.render({ sheetName: "货代信息", range, scale: 1.15, format: "png" });
  await fs.writeFile(`${previewDir}/${name}`, new Uint8Array(await preview.arrayBuffer()));
}

const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);

// 保存后重新导入，确认关键计数与首行/附加行结构没有在导出时丢失。
const savedWorkbook = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
const savedSheet = savedWorkbook.worksheets.getItem("货代信息");
const savedValues = savedSheet.getUsedRange().values;
const savedByTracking = new Map();
for (let i = 1; i < savedValues.length; i += 1) {
  const trackingNumber = text(savedValues[i][4]);
  if (!trackingNumber) continue;
  if (!savedByTracking.has(trackingNumber)) savedByTracking.set(trackingNumber, []);
  savedByTracking.get(trackingNumber).push({ excelRow: i + 1, row: savedValues[i] });
}
for (const [trackingNumber, appItems] of appByTracking) {
  const savedItems = savedByTracking.get(trackingNumber);
  if (!savedItems || savedItems.length !== appItems.length) {
    throw new Error(`保存后商品件数不一致: ${trackingNumber}`);
  }
  const appOrders = [...new Set(appItems.map((row) => text(row.orderNumber)).filter(Boolean))].sort();
  const savedOrders = [...new Set(savedItems.map((item) => text(item.row[3])).filter(Boolean))].sort();
  if (JSON.stringify(appOrders) !== JSON.stringify(savedOrders)) {
    throw new Error(`保存后订单号不一致: ${trackingNumber}`);
  }
}

console.log(JSON.stringify({
  outputPath,
  dataRows: savedValues.length - 1,
  appPackages: appByTracking.size,
  multiItemGroups: multiItemGroups.length,
  addedItemRows: priorAudit.countMismatches.reduce((sum, item) => sum + item.appCount - item.workbookCount, 0),
  addedPackages: priorAudit.missingTrackingInWorkbook.length,
}, null, 2));
