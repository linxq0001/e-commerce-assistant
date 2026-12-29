import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { FileBlob, SpreadsheetFile, Workbook } from "@oai/artifact-tool";

const run = promisify(execFile);
const inputPath = "/Users/xiaoqiang/Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files/wxid_5809968099612_5bc2/msg/file/2026-10/直邮运费.xlsx";
const pythonPath = "/Users/xiaoqiang/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3";
const extractorPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.scratch/freight-xlsx-inspect/extract-visible.py";
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/freight-visible-columns-20261024";
const outputPath = `${outputDir}/直邮运费_可见列.xlsx`;

const { stdout } = await run(pythonPath, [extractorPath, inputPath], {
  maxBuffer: 10 * 1024 * 1024,
});
const extracted = JSON.parse(stdout);
const rows = extracted.rows.map((row) =>
  row.map((value) => {
    if (value && typeof value === "object" && value.type === "datetime") {
      return new Date(value.value);
    }
    return value;
  }),
);

const workbook = Workbook.create();
const sheet = workbook.worksheets.add("货代信息");
const matrix = [extracted.headers, ...rows];
sheet.getRange("A1").write(matrix);

const lastRow = matrix.length;
const table = sheet.tables.add(`A1:K${lastRow}`, true, "FreightData");
table.style = "TableStyleMedium2";
table.showBandedColumns = false;
table.showFilterButton = true;

sheet.showGridLines = false;
sheet.freezePanes.freezeRows(1);
sheet.getRange(`A1:K${lastRow}`).format.font = { name: "Arial", size: 10, color: "#1F2937" };
sheet.getRange("A1:K1").format = {
  fill: "#1F4E78",
  font: { name: "Arial", size: 10, bold: true, color: "#FFFFFF" },
  horizontalAlignment: "center",
  verticalAlignment: "center",
  wrapText: true,
  borders: { preset: "outside", style: "thin", color: "#1F4E78" },
};
sheet.getRange(`A2:K${lastRow}`).format.verticalAlignment = "center";
sheet.getRange(`A2:A${lastRow}`).format.horizontalAlignment = "center";
sheet.getRange(`E2:E${lastRow}`).format.horizontalAlignment = "center";
sheet.getRange(`H2:J${lastRow}`).format.horizontalAlignment = "right";
sheet.getRange(`C2:D${lastRow}`).setNumberFormat("yyyy-mm-dd hh:mm:ss");
sheet.getRange(`H2:H${lastRow}`).setNumberFormat("0.000");
sheet.getRange(`I2:J${lastRow}`).setNumberFormat("#,##0.00;[Red]-#,##0.00");
sheet.getRange(`B2:B${lastRow}`).setNumberFormat("@");
sheet.getRange(`F2:G${lastRow}`).setNumberFormat("@");
sheet.getRange("A:A").format.columnWidth = 8;
sheet.getRange("B:B").format.columnWidth = 36;
sheet.getRange("C:C").format.columnWidth = 21;
sheet.getRange("D:D").format.columnWidth = 21;
sheet.getRange("E:E").format.columnWidth = 10;
sheet.getRange("F:F").format.columnWidth = 20;
sheet.getRange("G:G").format.columnWidth = 27;
sheet.getRange("H:H").format.columnWidth = 17;
sheet.getRange("I:I").format.columnWidth = 21;
sheet.getRange("J:J").format.columnWidth = 15;
sheet.getRange("K:K").format.columnWidth = 64;
sheet.getRange("1:1").format.rowHeight = 30;
sheet.getRange(`2:${lastRow}`).format.rowHeight = 22;

workbook.recalculate();
const inspection = await workbook.inspect({
  kind: "table",
  sheetId: sheet.name,
  range: `A1:K${lastRow}`,
  include: "values,formulas",
  tableMaxRows: 55,
  tableMaxCols: 12,
  maxChars: 50000,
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
const preview = await workbook.render({
  sheetName: sheet.name,
  range: `A1:K${lastRow}`,
  scale: 1,
  format: "png",
});
await fs.writeFile(`${outputDir}/preview.png`, new Uint8Array(await preview.arrayBuffer()));

const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);

const saved = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
const savedInspection = await saved.inspect({
  kind: "table",
  sheetId: "货代信息",
  range: `A1:K${lastRow}`,
  include: "values,formulas",
  tableMaxRows: 55,
  tableMaxCols: 12,
  maxChars: 50000,
});
console.log(savedInspection.ndjson);
console.log(JSON.stringify({ outputPath, rowCount: rows.length, visibleColumnCount: extracted.headers.length }));
