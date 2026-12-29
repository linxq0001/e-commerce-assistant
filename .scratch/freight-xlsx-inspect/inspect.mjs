import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files/wxid_5809968099612_5bc2/msg/file/2026-10/直邮运费.xlsx";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/freight-xlsx-inspect";

const input = await FileBlob.load(inputPath);
const workbook = await SpreadsheetFile.importXlsx(input);
const summary = await workbook.inspect({
  kind: "workbook,sheet,table",
  maxChars: 12000,
  tableMaxRows: 8,
  tableMaxCols: 12,
  tableMaxCellChars: 100,
});
console.log(summary.ndjson);

const sheet = workbook.worksheets.getItemAt(0);
const values = await workbook.inspect({
  kind: "table",
  sheetId: sheet.name,
  range: "A1:AE51",
  include: "values,formulas",
  tableMaxRows: 55,
  tableMaxCols: 35,
  maxChars: 50000,
});
console.log(values.ndjson);

const preview = await workbook.render({
  sheetName: sheet.name,
  range: "A1:AE51",
  scale: 1,
  format: "png",
});
await fs.writeFile(`${outputDir}/source-preview.png`, new Uint8Array(await preview.arrayBuffer()));
