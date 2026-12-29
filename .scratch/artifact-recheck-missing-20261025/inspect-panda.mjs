import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const workbookPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-full-data-recheck/货代数据_缺失数据已补齐.xlsx";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(workbookPath));
const terms = [
  "熊猫易达",
  "GSU1SJ20400MU7V",
  "9300120842400028627877",
  "9200190352018936485920",
  "GSU1S7380000DBB",
  "GSU1S8310001X8V",
  "79033997564027",
  "79034198303081",
];
const result = {};
for (const sheet of workbook.worksheets.items) {
  const values = sheet.getUsedRange().values;
  result[sheet.name] = values
    .map((row, index) => ({ excelRow: index + 1, row }))
    .filter(({ row }) => terms.some((term) => row.some((value) => String(value ?? "").includes(term))));
}
console.log(JSON.stringify(result, null, 2));
const preview = await workbook.render({
  sheetName: "货代信息",
  range: "A10:I45",
  scale: 1.2,
  format: "png",
});
await fs.writeFile(
  "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-recheck-missing-20261025/panda-before-add.png",
  new Uint8Array(await preview.arrayBuffer()),
);
