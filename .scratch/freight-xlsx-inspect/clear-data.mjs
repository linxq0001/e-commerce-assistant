import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const workbookPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/freight-visible-columns-20261024/直邮运费_可见列.xlsx";
const previewPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/freight-visible-columns-20261024/blank-preview.png";

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(workbookPath));
const sheet = workbook.worksheets.getItem("货代信息");
sheet.getRange("A2:K50").clear({ applyTo: "contents" });

workbook.recalculate();

const dataValues = sheet.getRange("A2:K50").values;
const nonEmptyCellCount = dataValues.flat().filter((value) => value !== null && value !== "").length;
if (nonEmptyCellCount !== 0) {
  throw new Error(`Data clear verification failed: ${nonEmptyCellCount} non-empty cells remain.`);
}

const inspection = await workbook.inspect({
  kind: "table",
  sheetId: sheet.name,
  range: "A1:K8",
  include: "values,formulas",
  tableMaxRows: 8,
  tableMaxCols: 11,
  maxChars: 6000,
});
console.log(inspection.ndjson);

const errors = await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  summary: "final formula error scan",
});
console.log(errors.ndjson);

const preview = await workbook.render({
  sheetName: sheet.name,
  range: "A1:K8",
  scale: 1.5,
  format: "png",
});
await fs.writeFile(previewPath, new Uint8Array(await preview.arrayBuffer()));

const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(workbookPath);

const saved = await SpreadsheetFile.importXlsx(await FileBlob.load(workbookPath));
const savedSheet = saved.worksheets.getItem("货代信息");
const savedValues = savedSheet.getRange("A2:K50").values;
const savedNonEmptyCellCount = savedValues.flat().filter((value) => value !== null && value !== "").length;
if (savedNonEmptyCellCount !== 0) {
  throw new Error(`Saved file verification failed: ${savedNonEmptyCellCount} non-empty cells remain.`);
}

console.log(JSON.stringify({ workbookPath, savedNonEmptyCellCount }));
