import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-all-remarks/货代数据_备注格式统一.xlsx";
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-transaction-from-order-20261025";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));

for (const sheetName of ["货代信息", "重复发货"]) {
  console.log((await workbook.inspect({
    kind: "table",
    sheetId: sheetName,
    range: sheetName === "货代信息" ? "A1:D10" : "A1:D2",
    include: "values,formulas",
    tableMaxRows: 12,
    tableMaxCols: 4,
    maxChars: 12000,
  })).ndjson);
  const preview = await workbook.render({
    sheetName,
    range: sheetName === "货代信息" ? "A1:I10" : "A1:I2",
    scale: 1.5,
    format: "png",
  });
  await fs.writeFile(`${previewDir}/before-${sheetName}.png`, new Uint8Array(await preview.arrayBuffer()));
}
