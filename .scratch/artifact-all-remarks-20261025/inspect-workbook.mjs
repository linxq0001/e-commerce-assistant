import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-honglian-remarks/货代数据_弘联备注已调整.xlsx";
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-all-remarks-20261025";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));

for (const sheetName of ["货代信息", "重复发货"]) {
  const sheet = workbook.worksheets.getItem(sheetName);
  const values = sheet.getUsedRange().values;
  const patterns = new Map();
  const failures = [];
  for (let rowIndex = 1; rowIndex < values.length; rowIndex += 1) {
    const remarks = String(values[rowIndex][8] ?? "").trim();
    const carrier = remarks.match(/^货代:([^；]+)/)?.[1] ?? "<缺失>";
    patterns.set(carrier, (patterns.get(carrier) ?? 0) + 1);
    if (!/(?:国际|头程运费):[0-9.-]+/.test(remarks) || !/打包:[0-9.-]+/.test(remarks)) {
      failures.push({ row: rowIndex + 1, remarks });
    }
  }
  console.log(JSON.stringify({ sheetName, rows: values.length - 1, carriers: Object.fromEntries(patterns), failures: failures.slice(0, 20) }));

  const preview = await workbook.render({
    sheetName,
    range: sheetName === "货代信息" ? "A38:I46" : "A1:I2",
    scale: 1.5,
    format: "png",
  });
  await fs.writeFile(`${previewDir}/before-${sheetName}.png`, new Uint8Array(await preview.arrayBuffer()));
}
