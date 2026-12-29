import fs from "node:fs/promises";
import { SpreadsheetFile, Workbook } from "@oai/artifact-tool";
import sharp from "sharp";

const sourcePath = new URL("./source.json", import.meta.url);
const imageSourcePath = new URL("./images.json", import.meta.url);
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/unsubsidized-pricing-20261102";
const previewPath = new URL("./preview-top.png", import.meta.url);
const missingImagePreviewPath = new URL("./preview-missing-image.png", import.meta.url);
const source = JSON.parse(await fs.readFile(sourcePath, "utf8"));
const imageSource = JSON.parse(await fs.readFile(imageSourcePath, "utf8"));

if (source.items.length !== 74) {
  throw new Error(`Expected 74 pricing rows, received ${source.items.length}.`);
}

const imageByCode = new Map(imageSource.items.map((item) => [item.productCode, item]));
const thumbnailByCode = new Map();
await fs.mkdir(new URL("./thumbnails/", import.meta.url), { recursive: true });
for (const item of source.items) {
  const image = imageByCode.get(item.productCode);
  if (!image?.path) continue;
  const thumbnailPath = new URL(`./thumbnails/${item.productCode}.jpg`, import.meta.url);
  await sharp(image.path)
    .rotate()
    .resize(160, 160, { fit: "cover", position: "centre" })
    .jpeg({ quality: 78, mozjpeg: true })
    .toFile(thumbnailPath.pathname);
  thumbnailByCode.set(item.productCode, thumbnailPath.pathname);
}

const workbook = Workbook.create();
const sheet = workbook.worksheets.add("无运补定价");
const firstDataRow = 10;
const lastDataRow = firstDataRow + source.items.length - 1;
const fontName = "Arial";

sheet.showGridLines = false;
sheet.freezePanes.freezeRows(9);
sheet.freezePanes.freezeColumns(3);

sheet.getRange("A2").values = [["无运补定价预览表"]];
sheet.getRange("A3").values = [[
  "按 1 USD = ¥6.60 计算；当前利润包含现有运补，无运补新报价向上取整到 $0.01。",
]];

sheet.getRange("A5:F5").values = [[
  "汇率 CNY/USD", source.exchangeRate,
  "运补门槛 CNY", source.subsidyThresholdCny,
  "当前运补 CNY", source.shippingSubsidyCny,
]];
sheet.getRange("H5:M5").values = [[
  "商品数", null, "当前盈利", null, "当前亏损", null,
]];
sheet.getRange("A6:F6").values = [[
  "当前总利润 CNY", null,
  "调价后总利润 CNY", null,
  "平均涨价 USD", null,
]];
sheet.getRange("H6:M6").values = [[
  "当前运补合计 CNY", null,
  "利润差额 CNY", null,
  "标题待补", null,
]];

sheet.getRange("I5").formulas = [[`=COUNTA(C${firstDataRow}:C${lastDataRow})`]];
sheet.getRange("K5").formulas = [[`=COUNTIFS(O${firstDataRow}:O${lastDataRow},"保持利润")`]];
sheet.getRange("M5").formulas = [[`=COUNTIFS(O${firstDataRow}:O${lastDataRow},"当前亏损")`]];
sheet.getRange("B6").formulas = [[`=SUM(J${firstDataRow}:J${lastDataRow})`]];
sheet.getRange("D6").formulas = [[`=SUM(M${firstDataRow}:M${lastDataRow})`]];
sheet.getRange("F6").formulas = [[`=AVERAGE(L${firstDataRow}:L${lastDataRow})`]];
sheet.getRange("I6").formulas = [[`=SUM(I${firstDataRow}:I${lastDataRow})`]];
sheet.getRange("K6").formulas = [["=D6-B6"]];
sheet.getRange("M6").formulas = [[`=COUNTIFS(D${firstDataRow}:D${lastDataRow},"标题待补")`]];

sheet.getRange("A7").values = [[
  `数据来源：选品库与采集商品库（截至 ${source.asOf}）。商品图取采集库首张主图；亏损商品保持原利润口径。`,
]];

const headers = [
  "商品图", "品类", "货号", "商品标题", "当前报价 USD", "折扣率", "折后商品收入 CNY",
  "总成本 CNY", "当前运补 CNY", "当前利润 CNY", "无运补新报价 USD",
  "涨价金额 USD", "预计新利润 CNY", "无运补保本价 USD", "状态",
];
sheet.getRange("A9:O9").values = [headers];

const inputRows = source.items.map((item) => [
  null,
  item.category,
  Number(item.productCode),
  item.title,
  item.currentQuoteUsd,
  item.discountRate,
  null,
  item.totalCostCny,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
]);
sheet.getRange(`A${firstDataRow}:O${lastDataRow}`).values = inputRows;

sheet.getRange(`G${firstDataRow}`).formulas = [[`=ROUND(E${firstDataRow}*$B$5*F${firstDataRow},6)`]];
sheet.getRange(`G${firstDataRow}:G${lastDataRow}`).fillDown();
sheet.getRange(`I${firstDataRow}`).formulas = [[`=IF(G${firstDataRow}<$D$5,$F$5,0)`]];
sheet.getRange(`I${firstDataRow}:I${lastDataRow}`).fillDown();
sheet.getRange(`J${firstDataRow}`).formulas = [[`=G${firstDataRow}+I${firstDataRow}-H${firstDataRow}`]];
sheet.getRange(`J${firstDataRow}:J${lastDataRow}`).fillDown();
sheet.getRange(`K${firstDataRow}`).formulas = [[`=ROUNDUP(((G${firstDataRow}+I${firstDataRow})/$B$5/F${firstDataRow})-0.000000001,2)`]];
sheet.getRange(`K${firstDataRow}:K${lastDataRow}`).fillDown();
sheet.getRange(`L${firstDataRow}`).formulas = [[`=K${firstDataRow}-E${firstDataRow}`]];
sheet.getRange(`L${firstDataRow}:L${lastDataRow}`).fillDown();
sheet.getRange(`M${firstDataRow}`).formulas = [[`=K${firstDataRow}*$B$5*F${firstDataRow}-H${firstDataRow}`]];
sheet.getRange(`M${firstDataRow}:M${lastDataRow}`).fillDown();
sheet.getRange(`N${firstDataRow}`).formulas = [[`=ROUNDUP((H${firstDataRow}/$B$5/F${firstDataRow})-0.000000001,2)`]];
sheet.getRange(`N${firstDataRow}:N${lastDataRow}`).fillDown();
sheet.getRange(`O${firstDataRow}`).formulas = [[`=IF(J${firstDataRow}<0,"当前亏损","保持利润")`]];
sheet.getRange(`O${firstDataRow}:O${lastDataRow}`).fillDown();

const table = sheet.tables.add(`A9:O${lastDataRow}`, true, "UnsubsidizedPricingTable");
table.style = "TableStyleMedium2";
table.showFilterButton = true;

for (const [index, item] of source.items.entries()) {
  const row = firstDataRow + index;
  const thumbnailPath = thumbnailByCode.get(item.productCode);
  if (!thumbnailPath) {
    sheet.getRange(`A${row}`).values = [["暂无图片"]];
    continue;
  }
  const imageBytes = await fs.readFile(thumbnailPath);
  sheet.images.add({
    dataUrl: `data:image/jpeg;base64,${imageBytes.toString("base64")}`,
    anchor: {
      from: { row: row - 1, col: 0, rowOffsetPx: 5, colOffsetPx: 10 },
      extent: { widthPx: 60, heightPx: 60 },
    },
  });
}

sheet.getRange(`A2:O${lastDataRow}`).format.font = { name: fontName, size: 10, color: "#222222" };
sheet.getRange("A2").format.font = { name: fontName, size: 15, bold: true, color: "#17365D" };
sheet.getRange("A3").format.font = { name: fontName, size: 10, italic: true, color: "#666666" };
sheet.getRange("A7").format.font = { name: fontName, size: 9, italic: true, color: "#666666" };

for (const labelRange of ["A5:A6", "C5:C6", "E5:E6", "H5:H6", "J5:J6", "L5:L6"]) {
  const range = sheet.getRange(labelRange);
  range.format.fill = "#E9EFF7";
  range.format.font = { name: fontName, size: 9, bold: true, color: "#44546A" };
  range.format.verticalAlignment = "center";
}
for (const valueRange of ["B5", "D5", "F5"]) {
  const range = sheet.getRange(valueRange);
  range.format.fill = "#FFF2CC";
  range.format.font = { name: fontName, size: 11, bold: true, color: "#0000FF" };
}
for (const valueRange of ["I5", "K5", "M5", "B6", "D6", "F6", "I6", "K6", "M6"]) {
  const range = sheet.getRange(valueRange);
  range.format.fill = "#F4F7FB";
  range.format.font = { name: fontName, size: 11, bold: true, color: "#17365D" };
}
sheet.getRange("A5:M6").format.borders = { preset: "outside", style: "thin", color: "#B4C6E7" };

sheet.getRange("A9:O9").format = {
  fill: "#1F4E78",
  font: { name: fontName, size: 10, bold: true, color: "#FFFFFF" },
  horizontalAlignment: "center",
  verticalAlignment: "center",
  wrapText: true,
  borders: { preset: "inside", style: "thin", color: "#FFFFFF" },
};
sheet.getRange("A9:O9").format.rowHeight = 34;
sheet.getRange(`A${firstDataRow}:O${lastDataRow}`).format.verticalAlignment = "center";
sheet.getRange(`A${firstDataRow}:C${lastDataRow}`).format.horizontalAlignment = "center";
sheet.getRange(`E${firstDataRow}:O${lastDataRow}`).format.horizontalAlignment = "right";
sheet.getRange(`O${firstDataRow}:O${lastDataRow}`).format.horizontalAlignment = "center";
sheet.getRange(`D${firstDataRow}:D${lastDataRow}`).format.wrapText = true;
sheet.getRange(`A${firstDataRow}:O${lastDataRow}`).format.rowHeight = 54;

sheet.getRange(`C${firstDataRow}:C${lastDataRow}`).format.numberFormat = "0";
sheet.getRange(`E${firstDataRow}:E${lastDataRow}`).format.numberFormat = '"$"#,##0.00';
sheet.getRange(`F${firstDataRow}:F${lastDataRow}`).format.numberFormat = "0.0%";
for (const rangeName of [`G${firstDataRow}:J${lastDataRow}`, `M${firstDataRow}:M${lastDataRow}`]) {
  sheet.getRange(rangeName).format.numberFormat = '"¥"#,##0.00;[Red]("¥"#,##0.00);-';
}
for (const rangeName of [`K${firstDataRow}:L${lastDataRow}`, `N${firstDataRow}:N${lastDataRow}`]) {
  sheet.getRange(rangeName).format.numberFormat = '"$"#,##0.00';
}
sheet.getRange("B5").format.numberFormat = "0.00";
sheet.getRange("D5:F5").format.numberFormat = '"¥"#,##0.00';
sheet.getRange("B6:D6").format.numberFormat = '"¥"#,##0.00;[Red]("¥"#,##0.00);-';
sheet.getRange("F6").format.numberFormat = '"$"#,##0.00';
sheet.getRange("I6:K6").format.numberFormat = '"¥"#,##0.00;[Red]("¥"#,##0.00);-';

const lossRows = sheet.getRange(`A${firstDataRow}:O${lastDataRow}`);
lossRows.conditionalFormats.addCustom(`=$J${firstDataRow}<0`, {
  fill: "#FDE9E7",
  font: { color: "#9C0006" },
});
sheet.getRange(`D${firstDataRow}:D${lastDataRow}`).conditionalFormats.addCustom(
  `=$D${firstDataRow}="标题待补"`,
  { fill: "#FFF2CC", font: { bold: true, color: "#9C6500" } },
);

const columnWidths = {
  A: 12, B: 10, C: 17, D: 46, E: 14, F: 10, G: 17, H: 14,
  I: 14, J: 14, K: 17, L: 14, M: 15, N: 17, O: 12,
};
for (const [column, width] of Object.entries(columnWidths)) {
  sheet.getRange(`${column}:${column}`).format.columnWidth = width;
}
sheet.getRange("2:2").format.rowHeight = 24;
sheet.getRange("3:3").format.rowHeight = 20;
sheet.getRange("5:6").format.rowHeight = 24;
sheet.getRange("7:7").format.rowHeight = 20;

workbook.recalculate();

const summaryInspect = await workbook.inspect({
  kind: "table",
  range: `无运补定价!A1:O14`,
  include: "values,formulas",
  tableMaxRows: 14,
  tableMaxCols: 15,
  maxChars: 12000,
});
const errorInspect = await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  summary: "final formula error scan",
  maxChars: 5000,
});

const preview = await workbook.render({
  sheetName: "无运补定价",
  range: "A1:O16",
  scale: 1,
  format: "png",
});
await fs.writeFile(previewPath, new Uint8Array(await preview.arrayBuffer()));

const missingImagePreview = await workbook.render({
  sheetName: "无运补定价",
  range: "A34:O40",
  scale: 1,
  format: "png",
});
await fs.writeFile(
  missingImagePreviewPath,
  new Uint8Array(await missingImagePreview.arrayBuffer()),
);

await fs.mkdir(outputDir, { recursive: true });
const output = await SpreadsheetFile.exportXlsx(workbook);
const outputPath = `${outputDir}/无运补定价预览表.xlsx`;
await output.save(outputPath);

console.log(JSON.stringify({
  outputPath,
  previewPath: previewPath.pathname,
  missingImagePreviewPath: missingImagePreviewPath.pathname,
  imageCount: thumbnailByCode.size,
  summaryInspect: summaryInspect.ndjson,
  errorInspect: errorInspect.ndjson,
}, null, 2));
