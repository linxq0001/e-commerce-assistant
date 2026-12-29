import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const outputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/program-forwarder-export-20261024/货代数据_程序导出.xlsx";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
const sheet = workbook.worksheets.getItem("货代信息");
const rows = sheet.getUsedRange().values;
const allHuanyu = rows
  .map((values, index) => ({ row: index + 1, values }))
  .filter(({ values }) => values[5] === "寰宇");
const matches = rows
  .map((values, index) => ({ row: index + 1, values }))
  .filter(({ values }) => {
    const id = String(values[1] ?? "");
    return id.startsWith("huanyu|") && (id.includes("|10月8号") || id.includes("|10月9号"));
  });

if (rows.length !== 523) throw new Error(`Expected header plus 522 data rows, found ${rows.length}.`);
if (allHuanyu.length !== 42) throw new Error(`Expected 42 Huanyu rows, found ${allHuanyu.length}.`);
if (allHuanyu.some(({ values }) => !String(values[6] ?? "").startsWith("GSU"))) {
  throw new Error("Every Huanyu row must have a matched SHEIN order number.");
}
if (matches.length !== 22) throw new Error(`Expected 22 added Huanyu rows, found ${matches.length}.`);
if (matches.some(({ values }) => values[5] !== "寰宇" || typeof values[7] !== "string")) {
  throw new Error("Huanyu name or tracking-number text format was not preserved.");
}
const normalized = matches.filter(({ values }) => String(values[1] ?? "").startsWith("huanyu|420"));
if (normalized.length !== 8 || normalized.some(({ values }) => !String(values[7] ?? "").startsWith("9"))) {
  throw new Error("Huanyu 420 routing prefixes were not removed from every tracking number.");
}
const example = matches.find(({ values }) => String(values[1] ?? "").includes("420528049200190352018936252249"));
if (example?.values[7] !== "9200190352018936252249") {
  throw new Error("The requested Huanyu tracking-number example was not normalized correctly.");
}
if (example?.values[6] !== "GSU1SH31X0004FL") {
  throw new Error("The requested Huanyu tracking-number example was not matched to the expected order.");
}

const start = Math.max(1, matches[0].row - 1);
const end = Math.min(rows.length, matches.at(-1).row + 1);
const inspected = await workbook.inspect({
  kind: "table",
  sheetId: sheet.name,
  range: `A${start}:L${end}`,
  include: "values,formulas",
  tableMaxRows: 30,
  tableMaxCols: 12,
  maxChars: 20_000,
});
console.log(inspected.ndjson);

const errors = await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  summary: "saved workbook formula error scan",
});
console.log(errors.ndjson);

const preview = await workbook.render({
  sheetName: sheet.name,
  range: `A${start}:L${end}`,
  scale: 1.25,
  format: "png",
});
const previewPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/program-forwarder-export-20261024/preview-huanyu-10-08-10-09.png";
await fs.writeFile(previewPath, new Uint8Array(await preview.arrayBuffer()));
console.log(JSON.stringify({
  rowCount: rows.length - 1,
  huanyuCount: allHuanyu.length,
  huanyuWithOrderCount: allHuanyu.filter(({ values }) => String(values[6] ?? "").startsWith("GSU")).length,
  addedHuanyuCount: matches.length,
  exampleOrderNumber: example.values[6],
  exampleTrackingNumber: example.values[7],
  start,
  end,
  previewPath,
}));
