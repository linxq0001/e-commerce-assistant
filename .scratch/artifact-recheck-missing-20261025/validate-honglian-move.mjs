import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-panda-completed/货代数据_熊猫易达已补齐.xlsx";
const outputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-honglian-duplicates-moved/货代数据_弘联重复发货已移出.xlsx";
const moved = new Set(["GFUS01077969583877", "GFUS01077969575811"]);
const retained = new Set(["GFUS01077973143298", "GFUS01078008321667"]);
const input = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
const output = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
const inputMain = input.worksheets.getItem("货代信息").getUsedRange().values.slice(1).filter((row) => row.some((value) => value != null && value !== ""));
const outputMainSheet = output.worksheets.getItem("货代信息");
const outputMain = outputMainSheet.getUsedRange().values.slice(1).filter((row) => row.some((value) => value != null && value !== ""));
const inputDuplicate = input.worksheets.getItem("重复发货").getUsedRange().values.slice(1).filter((row) => row.some((value) => value != null && value !== ""));
const outputDuplicateSheet = output.worksheets.getItem("重复发货");
const outputDuplicate = outputDuplicateSheet.getUsedRange().values.slice(1).filter((row) => row.some((value) => value != null && value !== ""));
const normalize = (row) => JSON.stringify(row.slice(1, 9).map((value) => value instanceof Date ? value.toISOString() : value));
const expectedMain = inputMain.filter((row) => !moved.has(String(row[4] ?? "")));
const issues = [];
if (outputMain.length !== expectedMain.length) issues.push(`主表有效行数异常: ${outputMain.length}/${expectedMain.length}`);
if (JSON.stringify(outputMain.map(normalize)) !== JSON.stringify(expectedMain.map(normalize))) issues.push("主表除移出两行和序号外发生变化");
if (outputDuplicate.length !== inputDuplicate.length + 2) issues.push("重复发货表未增加两行");
for (const tracking of moved) {
  if (outputMain.some((row) => String(row[4] ?? "") === tracking)) issues.push(`主表仍含弘联重复运单: ${tracking}`);
  const matches = outputDuplicate.filter((row) => String(row[4] ?? "") === tracking);
  if (matches.length !== 1 || !String(matches[0][8] ?? "").includes("重复发货")) issues.push(`重复发货表记录异常: ${tracking}`);
}
for (const tracking of retained) {
  const matches = outputMain.filter((row) => String(row[4] ?? "") === tracking);
  if (matches.length !== 1 || !String(matches[0][8] ?? "").startsWith("货代:零界限；")) issues.push(`零界限记录异常: ${tracking}`);
}
const mainTable = outputMainSheet.tables.items[0];
const duplicateTable = outputDuplicateSheet.tables.items[0];
const formulaErrors = await output.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  maxChars: 5000,
  summary: "保存后公式错误扫描",
});
if (!formulaErrors.ndjson.includes("matched 0 entries")) issues.push("存在公式错误");
if (issues.length) throw new Error(issues.join("\n"));
console.log((await output.inspect({ kind: "workbook,sheet,table", maxChars: 8000, tableMaxRows: 5, tableMaxCols: 9 })).ndjson);
console.log(JSON.stringify({
  mainEffectiveRows: outputMain.length,
  duplicateEffectiveRows: outputDuplicate.length,
  mainTableName: mainTable.name,
  duplicateTableName: duplicateTable.name,
  movedTrackings: [...moved],
  retainedZeroBoundaryTrackings: [...retained],
  formulaErrors: 0,
  unintendedChanges: 0,
}, null, 2));
