import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-transaction-from-order/货代数据_交易编号使用订单号.xlsx";
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-multi-item-corrected-20261025";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));

for (const sheetName of ["货代信息", "重复发货"]) {
  const sheet = workbook.worksheets.getItem(sheetName);
  const values = sheet.getUsedRange().values;
  const groups = [];
  const unmatchedBlankRows = [];

  let rowIndex = 1;
  while (rowIndex < values.length) {
    const waybill = String(values[rowIndex][4] ?? "").trim();
    let endIndex = rowIndex;
    while (waybill && endIndex + 1 < values.length && String(values[endIndex + 1][4] ?? "").trim() === waybill) {
      endIndex += 1;
    }
    if (endIndex > rowIndex) {
      const rows = [];
      for (let i = rowIndex; i <= endIndex; i += 1) {
        rows.push({ excelRow: i + 1, orderNumber: String(values[i][3] ?? "").trim(), waybill });
      }
      if (rows[0].orderNumber && rows.slice(1).every((row) => !row.orderNumber)) groups.push(rows);
    }
    rowIndex = endIndex + 1;
  }

  const groupedRows = new Set(groups.flat().map((row) => row.excelRow));
  for (let i = 1; i < values.length; i += 1) {
    if (!String(values[i][3] ?? "").trim() && !groupedRows.has(i + 1)) {
      unmatchedBlankRows.push({ excelRow: i + 1, waybill: String(values[i][4] ?? "").trim() });
    }
  }

  console.log(JSON.stringify({
    sheetName,
    groupCount: groups.length,
    highlightedRows: groups.flat().length,
    extraItemRows: groups.reduce((sum, group) => sum + group.length - 1, 0),
    groups,
    unmatchedBlankRows,
  }));

  if (groups.length > 0) {
    const first = groups[0];
    const preview = await workbook.render({
      sheetName,
      range: `A${Math.max(1, first[0].excelRow - 1)}:I${Math.min(values.length, first.at(-1).excelRow + 1)}`,
      scale: 1.5,
      format: "png",
    });
    await fs.writeFile(`${previewDir}/before-${sheetName}.png`, new Uint8Array(await preview.arrayBuffer()));
  }
}
