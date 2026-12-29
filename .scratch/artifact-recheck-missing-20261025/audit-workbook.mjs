import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const workbookPath = process.argv[2] || "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-five-item-fix/货代数据_五件商品已补齐.xlsx";
const appRowsPath = "/tmp/order-received-rows-20261025.json";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(workbookPath));
const sheet = workbook.worksheets.getItem("货代信息");
const rows = sheet.getUsedRange().values.slice(1);
const appRows = JSON.parse(await fs.readFile(appRowsPath, "utf8"));

function text(value) {
  return value == null ? "" : String(value).trim();
}

function add(map, key, value) {
  if (!key) return;
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

const workbookByTracking = new Map();
rows.forEach((row, index) => add(workbookByTracking, text(row[4]), {
  excelRow: index + 2,
  orderNumber: text(row[3]),
  transactionNumber: text(row[1]),
  receivedOn: row[2],
  weightKg: row[5],
  totalCny: row[7],
}));

const appByTracking = new Map();
appRows.forEach((row, index) => add(appByTracking, text(row.trackingNumber), {
  sourceIndex: index,
  orderNumber: text(row.orderNumber),
  receivedOn: text(row.receivedOn),
  weightKg: row.weightKg,
  forwarderCostCny: row.forwarderCostCny,
}));

const countMismatches = [];
const orderMismatches = [];
for (const [trackingNumber, appItems] of appByTracking) {
  const workbookItems = workbookByTracking.get(trackingNumber);
  if (!workbookItems) continue;
  if (workbookItems.length !== appItems.length) {
    countMismatches.push({
      trackingNumber,
      workbookCount: workbookItems.length,
      appCount: appItems.length,
      workbookRows: workbookItems.map((item) => item.excelRow),
      appOrders: [...new Set(appItems.map((item) => item.orderNumber))],
      appSample: appItems[0],
      workbookItems,
    });
  }
  const workbookOrders = [...new Set(workbookItems.map((item) => item.orderNumber).filter(Boolean))];
  const appOrders = [...new Set(appItems.map((item) => item.orderNumber).filter(Boolean))];
  if (JSON.stringify(workbookOrders.sort()) !== JSON.stringify(appOrders.sort())) {
    orderMismatches.push({ trackingNumber, workbookOrders, appOrders, workbookRows: workbookItems.map((item) => item.excelRow) });
  }
}

const missingTrackingInWorkbook = [...appByTracking.entries()]
  .filter(([trackingNumber]) => !workbookByTracking.has(trackingNumber))
  .map(([trackingNumber, items]) => ({
    trackingNumber,
    appCount: items.length,
    appOrders: [...new Set(items.map((item) => item.orderNumber))],
    receivedOn: [...new Set(items.map((item) => item.receivedOn))],
    appSample: items[0],
  }));

const workbookOnlyTracking = [...workbookByTracking.entries()]
  .filter(([trackingNumber]) => !appByTracking.has(trackingNumber))
  .map(([trackingNumber, items]) => ({
    trackingNumber,
    workbookCount: items.length,
    workbookRows: items.map((item) => item.excelRow),
    workbookOrders: [...new Set(items.map((item) => item.orderNumber).filter(Boolean))],
  }));

const blankOrderRows = rows
  .map((row, index) => ({ excelRow: index + 2, trackingNumber: text(row[4]), orderNumber: text(row[3]) }))
  .filter((item) => !item.orderNumber);

const result = {
  workbookRows: rows.length,
  workbookPackages: workbookByTracking.size,
  appRows: appRows.length,
  appPackages: appByTracking.size,
  commonPackages: [...appByTracking.keys()].filter((key) => workbookByTracking.has(key)).length,
  countMismatches,
  orderMismatches,
  missingTrackingInWorkbook,
  workbookOnlyTracking,
  blankOrderRows,
};

await fs.writeFile(
  process.argv[3] || "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-recheck-missing-20261025/audit-result.json",
  JSON.stringify(result, null, 2),
);
console.log(JSON.stringify({
  workbookRows: result.workbookRows,
  workbookPackages: result.workbookPackages,
  appRows: result.appRows,
  appPackages: result.appPackages,
  commonPackages: result.commonPackages,
  countMismatchCount: countMismatches.length,
  orderMismatchCount: orderMismatches.length,
  missingTrackingCount: missingTrackingInWorkbook.length,
  workbookOnlyTrackingCount: workbookOnlyTracking.length,
  blankOrderRowCount: blankOrderRows.length,
}, null, 2));
console.log("COUNT_MISMATCHES", JSON.stringify(countMismatches, null, 2));
console.log("ORDER_MISMATCHES", JSON.stringify(orderMismatches, null, 2));
console.log("MISSING_TRACKING", JSON.stringify(missingTrackingInWorkbook.slice(0, 50), null, 2));
