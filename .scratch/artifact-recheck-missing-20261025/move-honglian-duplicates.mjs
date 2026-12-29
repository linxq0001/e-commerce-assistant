import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-panda-completed/货代数据_熊猫易达已补齐.xlsx";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-honglian-duplicates-moved";
const outputPath = `${outputDir}/货代数据_弘联重复发货已移出.xlsx`;
const previewDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/artifact-recheck-missing-20261025";
const duplicateTrackings = new Set(["GFUS01077969583877", "GFUS01077969575811"]);
const retainedZeroBoundaryTrackings = new Set(["GFUS01077973143298", "GFUS01078008321667"]);

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
const mainSheet = workbook.worksheets.getItem("货代信息");
const duplicateSheet = workbook.worksheets.getItem("重复发货");
const mainTable = mainSheet.tables.items[0];
const duplicateTable = duplicateSheet.tables.items[0];
if (!mainTable || mainTable.name !== "ProgramForwarderData") throw new Error("主表结构不符合预期");
if (!duplicateTable) throw new Error("重复发货表结构不符合预期");

const header = mainSheet.getRange("A1:I1").values[0];
const originalRows = mainSheet.getRange("A2:I549").values.filter((row) => row.some((value) => value != null && value !== ""));
const movedRows = originalRows.filter((row) => duplicateTrackings.has(String(row[4] ?? "").trim()));
if (movedRows.length !== 2) throw new Error(`待移动弘联记录数量异常: ${movedRows.length}`);
for (const row of movedRows) {
  if (!String(row[8] ?? "").startsWith("货代:弘联；")) throw new Error(`待移动记录不是弘联: ${row[4]}`);
}

const retainedRows = originalRows.filter((row) => !duplicateTrackings.has(String(row[4] ?? "").trim()));
for (let i = 0; i < retainedRows.length; i += 1) retainedRows[i][0] = i + 1;

const mainStyle = mainTable.style;
mainTable.delete();
mainSheet.getRange("A1:I549").clear({ applyTo: "all" });
mainSheet.getRange("A1").writeValues([header, ...retainedRows]);
const lastMainRow = retainedRows.length + 1;
const rebuiltMainTable = mainSheet.tables.add(`A1:I${lastMainRow}`, true, "ProgramForwarderData");
if (mainStyle) rebuiltMainTable.style = mainStyle;

const duplicateRowsToAdd = movedRows.map((row) => {
  const copy = row.slice(0, 9);
  copy[0] = null;
  copy[8] = String(copy[8]).replace("货代:弘联；", "货代:弘联；重复发货；");
  return copy;
});
duplicateTable.rows.add(null, duplicateRowsToAdd);
const duplicateRowCount = duplicateSheet.getRange("A1:I10").values.filter((row) => row.some((value) => value != null && value !== "")).length;
duplicateSheet.getRange(`A2:A${duplicateRowCount}`).values = Array.from({ length: duplicateRowCount - 1 }, (_, index) => [index + 1]);

for (const [sheet, rowCount] of [[mainSheet, lastMainRow], [duplicateSheet, duplicateRowCount]]) {
  sheet.getRange(`A1:I${rowCount}`).format.horizontalAlignment = "center";
  sheet.getRange(`A1:I${rowCount}`).format.verticalAlignment = "center";
  sheet.getRange(`A2:A${rowCount}`).format.numberFormat = "0";
  sheet.getRange(`B2:B${rowCount}`).format.numberFormat = "@";
  sheet.getRange(`C2:C${rowCount}`).format.numberFormat = "yyyy-mm-dd";
  sheet.getRange(`D2:E${rowCount}`).format.numberFormat = "@";
  sheet.getRange(`F2:F${rowCount}`).format.numberFormat = "0.000";
  sheet.getRange(`G2:H${rowCount}`).format.numberFormat = "0.00";
}

// 恢复全部一单多件组的显著标记。
const finalRows = mainSheet.getRange(`A1:I${lastMainRow}`).values;
let index = 1;
while (index < finalRows.length) {
  const tracking = String(finalRows[index][4] ?? "").trim();
  let end = index;
  while (tracking && end + 1 < finalRows.length && String(finalRows[end + 1][4] ?? "").trim() === tracking) end += 1;
  if (end > index) {
    const firstExcelRow = index + 1;
    const lastExcelRow = end + 1;
    if (!String(finalRows[index][3] ?? "").trim()) throw new Error(`一单多件首行缺订单号: ${tracking}`);
    if (!finalRows.slice(index + 1, end + 1).every((row) => !String(row[3] ?? "").trim())) {
      throw new Error(`一单多件附加行订单号未留空: ${tracking}`);
    }
    mainSheet.getRange(`A${firstExcelRow}:I${lastExcelRow}`).format.fill = "#FFD966";
    mainSheet.getRange(`D${firstExcelRow}`).format.font = { bold: true, color: "#9C0006" };
    mainSheet.getRange(`E${firstExcelRow}:E${lastExcelRow}`).format.font = { bold: true, color: "#9C0006" };
  }
  index = end + 1;
}

workbook.recalculate();

const mainValues = mainSheet.getRange(`A1:I${lastMainRow}`).values;
const duplicateValues = duplicateSheet.getRange(`A1:I${duplicateRowCount}`).values;
for (const tracking of duplicateTrackings) {
  if (mainValues.some((row) => String(row[4] ?? "") === tracking)) throw new Error(`弘联重复运单仍在主表: ${tracking}`);
  const matches = duplicateValues.filter((row) => String(row[4] ?? "") === tracking);
  if (matches.length !== 1 || !String(matches[0][8] ?? "").includes("重复发货")) {
    throw new Error(`弘联重复运单未正确进入重复发货表: ${tracking}`);
  }
}
for (const tracking of retainedZeroBoundaryTrackings) {
  const matches = mainValues.filter((row) => String(row[4] ?? "") === tracking);
  if (matches.length !== 1 || !String(matches[0][8] ?? "").startsWith("货代:零界限；")) {
    throw new Error(`零界限运单未正确保留: ${tracking}`);
  }
}

console.log((await workbook.inspect({
  kind: "table",
  sheetId: "重复发货",
  range: `A1:I${duplicateRowCount}`,
  include: "values,formulas",
  tableMaxRows: 10,
  tableMaxCols: 9,
  maxChars: 12000,
})).ndjson);
console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  maxChars: 5000,
  summary: "最终公式错误扫描",
})).ndjson);

for (const [name, sheetName, range] of [
  ["duplicates-after.png", "重复发货", `A1:I${duplicateRowCount + 2}`],
  ["zero-boundary-1-after.png", "货代信息", "A385:I400"],
  ["zero-boundary-2-after.png", "货代信息", "A468:I485"],
]) {
  const preview = await workbook.render({ sheetName, range, scale: 1.35, format: "png" });
  await fs.writeFile(`${previewDir}/${name}`, new Uint8Array(await preview.arrayBuffer()));
}

await fs.mkdir(outputDir, { recursive: true });
const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);

const saved = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
const savedMain = saved.worksheets.getItem("货代信息").getUsedRange().values;
const savedDuplicate = saved.worksheets.getItem("重复发货").getUsedRange().values;
for (const tracking of duplicateTrackings) {
  if (savedMain.some((row) => String(row[4] ?? "") === tracking)) throw new Error(`保存后弘联重复运单仍在主表: ${tracking}`);
  if (savedDuplicate.filter((row) => String(row[4] ?? "") === tracking).length !== 1) throw new Error(`保存后重复发货表缺运单: ${tracking}`);
}

console.log(JSON.stringify({
  outputPath,
  mainRows: savedMain.length - 1,
  duplicateRows: savedDuplicate.length - 1,
  movedTrackings: [...duplicateTrackings],
  retainedZeroBoundaryTrackings: [...retainedZeroBoundaryTrackings],
}, null, 2));
