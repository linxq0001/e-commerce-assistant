import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-five-item-fix/货代数据_五件商品已补齐.xlsx";
const outDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-recheck-missing-20261025";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
const sheet = workbook.worksheets.getItem("货代信息");

console.log((await workbook.inspect({
  kind: "workbook,sheet,table",
  maxChars: 8000,
  tableMaxRows: 8,
  tableMaxCols: 12,
})).ndjson);

for (const range of ["A1:I12", "A125:I155", "A500:I532"]) {
  console.log((await workbook.inspect({
    kind: "table",
    sheetId: "货代信息",
    range,
    include: "values,formulas",
    tableMaxRows: 40,
    tableMaxCols: 9,
    maxChars: 30000,
  })).ndjson);
}

const preview = await workbook.render({
  sheetName: "货代信息",
  range: "A125:I155",
  scale: 1.25,
  format: "png",
});
await fs.writeFile(`${outDir}/before-edit.png`, new Uint8Array(await preview.arrayBuffer()));
