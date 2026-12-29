import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-panda-completed/货代数据_熊猫易达已补齐.xlsx";
const outDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-recheck-missing-20261025";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));

for (const [sheetName, range] of [
  ["货代信息", "A305:I315"],
  ["货代信息", "A344:I354"],
  ["重复发货", "A1:I5"],
]) {
  console.log((await workbook.inspect({
    kind: "table",
    sheetId: sheetName,
    range,
    include: "values,formulas",
    tableMaxRows: 15,
    tableMaxCols: 9,
    maxChars: 12000,
  })).ndjson);
  const preview = await workbook.render({ sheetName, range, scale: 1.35, format: "png" });
  await fs.writeFile(`${outDir}/${sheetName}-${range.replaceAll(":", "-")}-before.png`, new Uint8Array(await preview.arrayBuffer()));
}
