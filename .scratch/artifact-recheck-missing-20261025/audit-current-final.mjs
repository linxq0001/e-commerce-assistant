import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const currentPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-panda-completed/货代数据_熊猫易达已补齐.xlsx";
const previousPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-full-data-recheck/货代数据_缺失数据已补齐.xlsx";
const appRows = JSON.parse(await fs.readFile("/tmp/order-received-rows-20261025.json", "utf8"));
const current = await SpreadsheetFile.importXlsx(await FileBlob.load(currentPath));
const previous = await SpreadsheetFile.importXlsx(await FileBlob.load(previousPath));
const main = current.worksheets.getItem("货代信息");
const duplicate = current.worksheets.getItem("重复发货");
const previousMain = previous.worksheets.getItem("货代信息");
const previousDuplicate = previous.worksheets.getItem("重复发货");
const rows = main.getUsedRange().values.slice(1);
const duplicateRows = duplicate.getUsedRange().values.slice(1);
const previousRows = previousMain.getUsedRange().values.slice(1);
const previousDuplicateRows = previousDuplicate.getUsedRange().values.slice(1);
const text = (value) => value == null ? "" : String(value).trim();
const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const dateKey = (value) => value instanceof Date ? value.getTime() : Number(value);
const dateText = (value) => {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const serial = Number(value);
  if (!Number.isFinite(serial)) return "";
  return new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10);
};
const rowKey = (row) => JSON.stringify(row.slice(1, 9).map((value) => value instanceof Date ? value.toISOString() : value));
const remarksPattern = /^货代:([^；]+)；(?:重复发货；)?头程运费:(\d+\.\d{2})；打包:(\d+\.\d{2})；操作费:(\d+\.\d{2})元$/;
const addedOrders = new Set(["GSU1S7380000DBB", "GSU1S8310001X8V"]);

const issues = [];
if (JSON.stringify(current.worksheets.items.map((sheet) => sheet.name)) !== JSON.stringify(["货代信息", "重复发货"])) {
  issues.push("工作表结构变化");
}
if (rows.length !== previousRows.length + 2) issues.push("主表行数不是仅增加 2 行");
const currentWithoutAdded = rows.filter((row) => !addedOrders.has(text(row[3])));
if (JSON.stringify(currentWithoutAdded.map(rowKey)) !== JSON.stringify(previousRows.map(rowKey))) {
  issues.push("除两条熊猫易达新增行外，原有数据发生变化");
}
if (JSON.stringify(duplicateRows.map(rowKey)) !== JSON.stringify(previousDuplicateRows.map(rowKey))) {
  issues.push("重复发货表发生非预期变化");
}

let previousDate = -Infinity;
const trackingGroups = new Map();
const orderTrackings = new Map();
const carrierSummary = new Map();
for (let i = 0; i < rows.length; i += 1) {
  const row = rows[i];
  const excelRow = i + 2;
  if (Number(row[0]) !== i + 1) issues.push(`序号不连续: ${excelRow}`);
  const transaction = text(row[1]);
  const order = text(row[3]);
  const tracking = text(row[4]);
  const weight = Number(row[5]);
  const operation = Number(row[6]);
  const total = Number(row[7]);
  const remarks = text(row[8]);
  const parsed = remarks.match(remarksPattern);
  if (transaction !== order) issues.push(`交易编号与订单号不一致: ${excelRow}`);
  if (!tracking) issues.push(`运单号为空: ${excelRow}`);
  if (!Number.isFinite(weight) || weight < 0) issues.push(`重量异常: ${excelRow}`);
  if (!Number.isFinite(operation) || operation < 0 || !Number.isFinite(total) || total < 0) issues.push(`费用异常: ${excelRow}`);
  if (!parsed) {
    issues.push(`备注格式异常: ${excelRow}`);
  } else {
    const [, carrier, freightText, packingText, operationText] = parsed;
    const freight = Number(freightText);
    const packing = Number(packingText);
    const remarksOperation = Number(operationText);
    if (round2(freight + packing + remarksOperation) !== round2(total)) issues.push(`备注金额与合计不符: ${excelRow}`);
    if (round2(remarksOperation) !== round2(operation)) issues.push(`备注操作费与操作费列不符: ${excelRow}`);
    if (!carrierSummary.has(carrier)) carrierSummary.set(carrier, { rows: 0, totalCny: 0 });
    const summary = carrierSummary.get(carrier);
    summary.rows += 1;
    summary.totalCny = round2(summary.totalCny + total);
  }
  const currentDate = dateKey(row[2]);
  if (currentDate < previousDate) issues.push(`结算日期未按升序: ${excelRow}`);
  previousDate = currentDate;
  if (!trackingGroups.has(tracking)) trackingGroups.set(tracking, []);
  trackingGroups.get(tracking).push({ excelRow, order, transaction, operation, total, remarks });
  if (order) {
    if (!orderTrackings.has(order)) orderTrackings.set(order, new Set());
    orderTrackings.get(order).add(tracking);
  }
}

let continuationRows = 0;
for (const [tracking, group] of trackingGroups) {
  if (group.length === 1) continue;
  if (!group[0].order) issues.push(`一单多件首行缺订单号: ${tracking}`);
  for (const item of group.slice(1)) {
    continuationRows += 1;
    if (item.order || item.transaction) issues.push(`一单多件附加行订单号未留空: ${item.excelRow}`);
    if (item.operation !== 0 || item.total !== 0) issues.push(`一单多件附加行重复计费: ${item.excelRow}`);
  }
  const excelRows = group.map((item) => item.excelRow);
  for (let i = 1; i < excelRows.length; i += 1) {
    if (excelRows[i] !== excelRows[i - 1] + 1) issues.push(`同一运单未连续排列: ${tracking}`);
  }
}

const duplicateOrdersInMain = [...orderTrackings.entries()]
  .filter(([, trackings]) => trackings.size > 1)
  .map(([order, trackings]) => ({ order, trackingNumbers: [...trackings] }));

const appByTracking = new Map();
for (const row of appRows) {
  const tracking = text(row.trackingNumber);
  if (!appByTracking.has(tracking)) appByTracking.set(tracking, []);
  appByTracking.get(tracking).push(row);
}
const missingAppTracking = [];
const appCountMismatches = [];
const appOrderMismatches = [];
const appFieldMismatches = [];
for (const [tracking, appItems] of appByTracking) {
  const group = trackingGroups.get(tracking);
  if (!group) {
    missingAppTracking.push(tracking);
    continue;
  }
  if (group.length !== appItems.length) appCountMismatches.push({ tracking, workbook: group.length, app: appItems.length });
  const workbookOrders = [...new Set(group.map((item) => item.order).filter(Boolean))].sort();
  const appOrders = [...new Set(appItems.map((item) => text(item.orderNumber)).filter(Boolean))].sort();
  if (JSON.stringify(workbookOrders) !== JSON.stringify(appOrders)) appOrderMismatches.push({ tracking, workbookOrders, appOrders });
  const workbookFirst = group[0];
  const workbookRow = rows[workbookFirst.excelRow - 2];
  const appFirst = appItems[0];
  const carrier = text(workbookRow[8]).match(/^货代:([^；]+)/)?.[1] ?? "";
  const differences = {};
  if (dateText(workbookRow[2]) !== text(appFirst.receivedOn)) differences.date = { workbook: dateText(workbookRow[2]), app: text(appFirst.receivedOn) };
  if (round2(workbookRow[5]) !== round2(appFirst.weightKg)) differences.weightKg = { workbook: workbookRow[5], app: appFirst.weightKg };
  if (round2(workbookRow[7]) !== round2(appFirst.forwarderCostCny)) differences.totalCny = { workbook: workbookRow[7], app: appFirst.forwarderCostCny };
  if (carrier !== text(appFirst.forwarderName)) differences.forwarder = { workbook: carrier, app: text(appFirst.forwarderName) };
  if (Object.keys(differences).length) appFieldMismatches.push({ tracking, order: appFirst.orderNumber, differences });
}

const workbookOnlyTracking = [...trackingGroups.keys()].filter((tracking) => !appByTracking.has(tracking));
const pandaRows = rows.filter((row) => text(row[8]).startsWith("货代:熊猫易达；"));
const pandaSep20 = pandaRows.filter((row) => dateKey(row[2]) === 46285 || (row[2] instanceof Date && row[2].toISOString().startsWith("2026-09-20")));
const pandaOct4 = pandaRows.filter((row) => text(row[3]) === "GSU1SJ20400MU7V");
const pandaChecks = {
  rowCount: pandaRows.length,
  sep20Rows: pandaSep20.length,
  sep20WeightKg: pandaSep20.reduce((sum, row) => sum + Number(row[5]), 0),
  sep20OperationCny: pandaSep20.reduce((sum, row) => sum + Number(row[6]), 0),
  sep20TotalCny: pandaSep20.reduce((sum, row) => sum + Number(row[7]), 0),
  oct4Rows: pandaOct4.length,
  oct4TotalCny: pandaOct4.reduce((sum, row) => sum + Number(row[7]), 0),
  totalCny: pandaRows.reduce((sum, row) => sum + Number(row[7]), 0),
};

const formulaErrors = await current.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  maxChars: 6000,
  summary: "审核公式错误扫描",
});
const formulaErrorCount = formulaErrors.ndjson.includes("matched 0 entries") ? 0 : 1;
if (formulaErrorCount) issues.push("存在公式错误");

console.log(JSON.stringify({
  workbook: {
    sheets: current.worksheets.items.map((sheet) => sheet.name),
    mainRows: rows.length,
    mainPackages: trackingGroups.size,
    duplicateRows: duplicateRows.length,
    continuationRows,
  },
  sourceCoverage: {
    appRows: appRows.length,
    appPackages: appByTracking.size,
    missingAppTrackingCount: missingAppTracking.length,
    appCountMismatchCount: appCountMismatches.length,
    appOrderMismatchCount: appOrderMismatches.length,
    appFieldMismatchCount: appFieldMismatches.length,
    appFieldMismatches,
    workbookOnlyTrackingCount: workbookOnlyTracking.length,
  },
  consistency: {
    issueCount: issues.length,
    issues: issues.slice(0, 100),
    duplicateOrdersInMain,
    formulaErrorCount,
  },
  pandaChecks,
  carrierSummary: Object.fromEntries([...carrierSummary.entries()].sort()),
  dateOrderContext: rows.slice(89, 98).map((row, index) => ({ excelRow: index + 91, row: row.slice(0, 9) })),
  duplicateOrderDetails: duplicateOrdersInMain.map(({ order, trackingNumbers }) => ({
    order,
    rows: rows
      .map((row, index) => ({ excelRow: index + 2, row }))
      .filter(({ row }) => text(row[3]) === order)
      .map(({ excelRow, row }) => ({ excelRow, date: row[2], tracking: row[4], weight: row[5], total: row[7], remarks: row[8] })),
  })),
  duplicateSheet: duplicateRows,
}, null, 2));
