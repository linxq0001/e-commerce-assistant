import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-transaction-from-order/货代数据_交易编号使用订单号.xlsx";
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-multi-item-orders-20261025";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));

for (const sheetName of ["货代信息", "重复发货"]) {
  const sheet = workbook.worksheets.getItem(sheetName);
  const values = sheet.getUsedRange().values;
  const counts = new Map();
  for (let rowIndex = 1; rowIndex < values.length; rowIndex += 1) {
    const orderNumber = String(values[rowIndex][3] ?? "").trim();
    if (orderNumber) counts.set(orderNumber, (counts.get(orderNumber) ?? 0) + 1);
  }
  const duplicates = [...counts.entries()].filter(([, count]) => count > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const duplicateRows = [];
  const duplicateSet = new Set(duplicates.map(([orderNumber]) => orderNumber));
  for (let rowIndex = 1; rowIndex < values.length; rowIndex += 1) {
    const orderNumber = String(values[rowIndex][3] ?? "").trim();
    if (duplicateSet.has(orderNumber)) duplicateRows.push(rowIndex + 1);
  }
  console.log(JSON.stringify({ sheetName, duplicateOrders: duplicates.length, duplicateRows: duplicateRows.length, examples: duplicates.slice(0, 12), firstRows: duplicateRows.slice(0, 12) }));

  if (duplicateRows.length > 0) {
    const firstRow = duplicateRows[0];
    const preview = await workbook.render({
      sheetName,
      range: `A${Math.max(1, firstRow - 2)}:I${Math.min(values.length, firstRow + 3)}`,
      scale: 1.5,
      format: "png",
    });
    await fs.writeFile(`${previewDir}/before-${sheetName}.png`, new Uint8Array(await preview.arrayBuffer()));
  }
}
