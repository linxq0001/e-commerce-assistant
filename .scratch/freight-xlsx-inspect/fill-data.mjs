import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const run = promisify(execFile);
const sourcePath = "/Users/xiaoqiang/Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files/wxid_5809968099612_5bc2/msg/file/2026-10/直邮运费.xlsx";
const workbookPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/freight-visible-columns-20261024/直邮运费_可见列.xlsx";
const pythonPath = "/Users/xiaoqiang/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3";
const extractorPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/freight-xlsx-inspect/extract-visible.py";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/freight-visible-columns-20261024";

const { stdout } = await run(pythonPath, [extractorPath, sourcePath], {
  maxBuffer: 10 * 1024 * 1024,
});
const extracted = JSON.parse(stdout);
const rows = extracted.rows.map((row) =>
  row.map((value) => {
    if (value && typeof value === "object" && value.type === "excelDate") {
      return value.value;
    }
    if (value && typeof value === "object" && value.type === "time") {
      return value.value;
    }
    return value;
  }),
);

if (extracted.headers.length !== 11 || rows.length !== 49) {
  throw new Error(`Unexpected source shape: ${extracted.headers.length} columns, ${rows.length} rows.`);
}

const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(workbookPath));
const sheet = workbook.worksheets.getItem("货代信息");
const targetHeaders = sheet.getRange("A1:K1").values[0];
if (JSON.stringify(targetHeaders) !== JSON.stringify(extracted.headers)) {
  throw new Error("Target headers do not match the source visible columns.");
}

sheet.getRange("A2:K50").clear({ applyTo: "contents" });
sheet.getRange("A2").write(rows);
workbook.recalculate();

const targetValues = sheet.getRange("A2:K50").values;
if (targetValues.length !== 49 || targetValues[0][1] !== rows[0][1] || targetValues[48][1] !== rows[48][1]) {
  throw new Error("In-memory row verification failed.");
}

const inspection = await workbook.inspect({
  kind: "table",
  sheetId: sheet.name,
  range: "A1:K50",
  include: "values,formulas",
  tableMaxRows: 52,
  tableMaxCols: 11,
  maxChars: 40000,
});
console.log(inspection.ndjson);

const errors = await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  summary: "final formula error scan",
});
console.log(errors.ndjson);

await fs.mkdir(outputDir, { recursive: true });
const topPreview = await workbook.render({
  sheetName: sheet.name,
  range: "A1:K12",
  scale: 1.5,
  format: "png",
});
await fs.writeFile(`${outputDir}/filled-preview-top.png`, new Uint8Array(await topPreview.arrayBuffer()));
const bottomPreview = await workbook.render({
  sheetName: sheet.name,
  range: "A38:K50",
  scale: 1.5,
  format: "png",
});
await fs.writeFile(`${outputDir}/filled-preview-bottom.png`, new Uint8Array(await bottomPreview.arrayBuffer()));

const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(workbookPath);

const saved = await SpreadsheetFile.importXlsx(await FileBlob.load(workbookPath));
const savedSheet = saved.worksheets.getItem("货代信息");
const savedValues = savedSheet.getRange("A2:K50").values;
const sequences = savedSheet.getRange("A2:A50").values.flat();
if (
  savedValues.length !== 49 ||
  sequences.some((value, index) => value !== index + 1) ||
  savedValues[0][1] !== rows[0][1] ||
  savedValues[0][6] !== rows[0][6] ||
  savedValues[48][1] !== rows[48][1] ||
  savedValues[48][10] !== rows[48][10]
) {
  throw new Error("Saved file verification failed.");
}

console.log(JSON.stringify({
  workbookPath,
  rowCount: savedValues.length,
  visibleColumnCount: extracted.headers.length,
  firstTrackingNumber: savedValues[0][6],
  lastSequence: sequences[48],
}));
