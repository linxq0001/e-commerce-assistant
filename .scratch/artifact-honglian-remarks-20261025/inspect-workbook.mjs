import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-carrier-in-remarks/货代数据_货代写入备注.xlsx";
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-honglian-remarks-20261025";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));

console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "货代:弘联",
  options: { useRegex: false, maxResults: 12 },
  maxChars: 12000,
  summary: "弘联备注样例",
})).ndjson);

for (const sheetName of ["货代信息", "重复发货"]) {
  const preview = await workbook.render({
    sheetName,
    range: sheetName === "货代信息" ? "A1:I10" : "A1:I2",
    scale: 1.5,
    format: "png",
  });
  await fs.writeFile(`${previewDir}/before-${sheetName}.png`, new Uint8Array(await preview.arrayBuffer()));
}
