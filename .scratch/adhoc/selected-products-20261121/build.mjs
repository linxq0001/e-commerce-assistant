import fs from "node:fs/promises";
import { FileBlob, SpreadsheetFile, Workbook } from "@oai/artifact-tool";

const sourcePath = new URL("./source.json", import.meta.url);
const outputDir = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/selected-products-20261121";
const outputPath = `${outputDir}/已入选商品.xlsx`;
const source = JSON.parse(await fs.readFile(sourcePath, "utf8"));

const categoryLabels = {
  women_shoes: "女鞋",
  women_apparel: "女装",
};

const publishStatusLabels = {
  not_started: "未开始",
  collecting: "采集中",
  publishing: "发布中",
  draft_created: "草稿已创建",
  collection_failed: "采集失败",
  publishing_failed: "发布失败",
  published: "已发布",
};

const failedCheckLabels = {
  purchase_price: "采购价超限",
  weight: "重量超限",
  competitor_margin: "竞品毛利率不足",
};

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function asDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : new Date(date.getTime() + 8 * 60 * 60 * 1000);
}

function asExcelText(value) {
  return String(value ?? "");
}

function excelTextFormula(value) {
  return `="${String(value ?? "").replaceAll('"', '""')}"`;
}

function storeIds(row) {
  const parsed = parseJson(row.publishing_store_ids_json, []);
  if (Array.isArray(parsed) && parsed.length) return parsed.filter(Boolean);
  return row.publishing_store_id ? [row.publishing_store_id] : [];
}

const rows = source.rows.map((row, index) => {
  const calculations = parseJson(row.calculations_json, {});
  const recommendation = parseJson(row.recommendation_json, {});
  const failedChecks = Array.isArray(recommendation.failedChecks)
    ? recommendation.failedChecks.map((value) => failedCheckLabels[value] ?? value).join("、")
    : "";
  return [
    index + 1,
    asExcelText(row.product_code),
    categoryLabels[row.category] ?? row.category ?? "",
    row.supplier_product_url ?? "",
    row.supplier_price_cny,
    row.shipping_cost_cny,
    row.weight_kg,
    row.competitor_product_url ?? "",
    row.competitor_price_usd,
    row.forwarder_name ?? "",
    calculations.totalCostCny ?? null,
    calculations.suggestedSalePriceUsd ?? null,
    row.pricing_quote_usd,
    row.pricing_discount_rate,
    calculations.competitorMargin ?? null,
    recommendation.recommended === true ? "是" : "否",
    failedChecks,
    row.collection_batch_id ?? "",
    publishStatusLabels[row.publish_status] ?? row.publish_status ?? "",
    row.publishing_platform ?? "",
    storeIds(row).join("、"),
    asDate(row.created_at),
    asDate(row.updated_at),
    row.selection_id,
  ];
});

const backupRows = [];
for (const row of source.rows) {
  const links = parseJson(row.backup_supplier_product_urls_json, []);
  if (!Array.isArray(links)) continue;
  links.forEach((link, index) => {
    if (!link) return;
    backupRows.push([
      asExcelText(row.product_code),
      row.supplier_product_url ?? "",
      index + 1,
      link,
      row.selection_id,
    ]);
  });
}

const workbook = Workbook.create();
const main = workbook.worksheets.add("已入选商品");
const backups = workbook.worksheets.add("备用供应商链接");
const fontName = "Arial";
const navy = "#183153";
const blue = "#2F6B9A";
const paleBlue = "#EAF2F8";
const lightGray = "#D9E2EC";
const bodyText = "#172B4D";

main.showGridLines = false;
main.tabColor = navy;
main.getRange("A2:X2").merge();
main.getRange("A2").values = [["已入选商品"]];
main.getRange("A2:X2").format = {
  font: { name: fontName, size: 16, bold: true, color: navy },
  verticalAlignment: "center",
  rowHeight: 26,
};
main.getRange("A3:X3").format.borders = {
  bottom: { style: "thin", color: blue },
};
main.getRange("A4:X4").merge();
main.getRange("A4").values = [[
  `共 ${rows.length} 个商品；女鞋 ${source.rows.filter((row) => row.category === "women_shoes").length} 个；女装 ${source.rows.filter((row) => row.category === "women_apparel").length} 个。数据来源：选品服务数据库，范围：decision=selected；时间为北京时间。`,
]];
main.getRange("A4:X4").format = {
  font: { name: fontName, size: 10, italic: true, color: "#52677D" },
  verticalAlignment: "center",
  rowHeight: 22,
};

const headers = [
  "序号", "商品编码", "类目", "供应商商品链接", "采购价（CNY）", "国内运费（CNY）",
  "重量（kg）", "竞品链接", "竞品价（USD）", "货代", "总成本（CNY）", "系统建议售价（USD）",
  "营销报价（USD）", "营销折扣", "竞品毛利率", "系统推荐", "未通过项", "采集批次ID",
  "发布状态", "发布平台", "目标店铺ID", "入选时间", "更新时间", "选品ID",
];
main.getRange("A6:X6").values = [headers];
main.getRange(`A7:X${6 + rows.length}`).values = rows;
main.getRange(`B7:B${6 + rows.length}`).formulas = source.rows.map((row) => [excelTextFormula(row.product_code)]);
main.getRange(`A6:X${6 + rows.length}`).format.font = { name: fontName, size: 10, color: bodyText };
main.getRange("A6:X6").format = {
  fill: navy,
  font: { name: fontName, size: 10, bold: true, color: "#FFFFFF" },
  horizontalAlignment: "center",
  verticalAlignment: "center",
  rowHeight: 32,
  wrapText: true,
  borders: {
    insideVertical: { style: "thin", color: "#FFFFFF" },
    bottom: { style: "medium", color: navy },
  },
};
main.getRange(`A7:X${6 + rows.length}`).format.verticalAlignment = "center";
main.getRange(`A7:X${6 + rows.length}`).format.rowHeight = 22;
main.getRange(`A7:A${6 + rows.length}`).format.horizontalAlignment = "right";
main.getRange(`C7:C${6 + rows.length}`).format.horizontalAlignment = "center";
main.getRange(`P7:P${6 + rows.length}`).format.horizontalAlignment = "center";
main.getRange(`S7:S${6 + rows.length}`).format.horizontalAlignment = "center";
main.getRange(`B7:B${6 + rows.length}`).format.numberFormat = "0";
main.getRange(`R7:R${6 + rows.length}`).format.numberFormat = "@";
main.getRange(`U7:U${6 + rows.length}`).format.numberFormat = "@";
main.getRange(`X7:X${6 + rows.length}`).format.numberFormat = "@";
main.getRange(`E7:F${6 + rows.length}`).format.numberFormat = '"¥"#,##0.00';
main.getRange(`G7:G${6 + rows.length}`).format.numberFormat = "0.000";
main.getRange(`I7:I${6 + rows.length}`).format.numberFormat = '"$"#,##0.00';
main.getRange(`K7:K${6 + rows.length}`).format.numberFormat = '"¥"#,##0.00';
main.getRange(`L7:M${6 + rows.length}`).format.numberFormat = '"$"#,##0.00';
main.getRange(`N7:O${6 + rows.length}`).format.numberFormat = "0.0%";
main.getRange(`V7:W${6 + rows.length}`).format.numberFormat = "yyyy-mm-dd hh:mm";
main.getRange(`A7:X${6 + rows.length}`).format.borders = {
  bottom: { style: "thin", color: lightGray },
};

const mainTable = main.tables.add(`A6:X${6 + rows.length}`, true, "SelectedProductsTable");
mainTable.style = "TableStyleMedium2";
mainTable.showBandedColumns = false;
mainTable.showFilterButton = true;
main.freezePanes.freezeRows(6);
main.freezePanes.freezeColumns(3);

const widths = {
  A: 7, B: 18, C: 9, D: 38, E: 15, F: 16, G: 12, H: 38, I: 15, J: 14, K: 15, L: 18,
  M: 16, N: 12, O: 14, P: 12, Q: 20, R: 40, S: 14, T: 14, U: 22, V: 19, W: 19, X: 40,
};
for (const [column, width] of Object.entries(widths)) main.getRange(`${column}:${column}`).format.columnWidth = width;

main.getRange(`P7:P${6 + rows.length}`).conditionalFormats.add("containsText", {
  text: "否",
  format: { fill: "#FDECEC", font: { bold: true, color: "#B42318" } },
});
main.getRange(`S7:S${6 + rows.length}`).conditionalFormats.add("containsText", {
  text: "失败",
  format: { fill: "#FDECEC", font: { bold: true, color: "#B42318" } },
});

backups.showGridLines = false;
backups.tabColor = blue;
backups.getRange("A2:E2").merge();
backups.getRange("A2").values = [["备用供应商链接"]];
backups.getRange("A2:E2").format = {
  font: { name: fontName, size: 16, bold: true, color: navy },
  verticalAlignment: "center",
  rowHeight: 26,
};
backups.getRange("A3:E3").format.borders = {
  bottom: { style: "thin", color: blue },
};
backups.getRange("A4:E4").merge();
backups.getRange("A4").values = [[`共 ${backupRows.length} 条备用链接，按商品编码与主供应商链接关联。`]];
backups.getRange("A4:E4").format = {
  font: { name: fontName, size: 10, italic: true, color: "#52677D" },
  verticalAlignment: "center",
  rowHeight: 22,
};
const backupHeaders = ["商品编码", "主供应商链接", "备用序号", "备用供应商链接", "选品ID"];
backups.getRange("A6:E6").values = [backupHeaders];
backups.getRange(`A7:E${6 + backupRows.length}`).values = backupRows;
backups.getRange(`A7:A${6 + backupRows.length}`).formulas = backupRows.map((row) => [excelTextFormula(row[0])]);
backups.getRange(`A6:E${6 + backupRows.length}`).format.font = { name: fontName, size: 10, color: bodyText };
backups.getRange("A6:E6").format = {
  fill: navy,
  font: { name: fontName, size: 10, bold: true, color: "#FFFFFF" },
  horizontalAlignment: "center",
  verticalAlignment: "center",
  rowHeight: 28,
  borders: {
    insideVertical: { style: "thin", color: "#FFFFFF" },
    bottom: { style: "medium", color: navy },
  },
};
backups.getRange(`A7:E${6 + backupRows.length}`).format.verticalAlignment = "center";
backups.getRange(`A7:E${6 + backupRows.length}`).format.rowHeight = 22;
backups.getRange(`A7:A${6 + backupRows.length}`).format.numberFormat = "0";
backups.getRange(`E7:E${6 + backupRows.length}`).format.numberFormat = "@";
backups.getRange(`C7:C${6 + backupRows.length}`).format.horizontalAlignment = "center";
backups.getRange(`A7:E${6 + backupRows.length}`).format.borders = {
  bottom: { style: "thin", color: lightGray },
};
const backupTable = backups.tables.add(`A6:E${6 + backupRows.length}`, true, "BackupSupplierLinksTable");
backupTable.style = "TableStyleMedium2";
backupTable.showFilterButton = true;
backups.freezePanes.freezeRows(6);
backups.freezePanes.freezeColumns(1);
backups.getRange("A:A").format.columnWidth = 18;
backups.getRange("B:B").format.columnWidth = 42;
backups.getRange("C:C").format.columnWidth = 12;
backups.getRange("D:D").format.columnWidth = 42;
backups.getRange("E:E").format.columnWidth = 38;

workbook.recalculate();

const checks = {
  mainTop: (await workbook.inspect({
    kind: "table",
    range: "已入选商品!A1:X12",
    include: "values,formulas",
    tableMaxRows: 12,
    tableMaxCols: 24,
  })).ndjson,
  mainBottom: (await workbook.inspect({
    kind: "table",
    range: `已入选商品!A${Math.max(7, rows.length + 4)}:X${rows.length + 6}`,
    include: "values,formulas",
    tableMaxRows: 4,
    tableMaxCols: 24,
  })).ndjson,
  backups: (await workbook.inspect({
    kind: "table",
    range: `备用供应商链接!A1:E${6 + backupRows.length}`,
    include: "values,formulas",
    tableMaxRows: 30,
    tableMaxCols: 5,
  })).ndjson,
  errors: (await workbook.inspect({
    kind: "match",
    searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
    options: { useRegex: true, maxResults: 300 },
    summary: "final formula error scan",
  })).ndjson,
};

await fs.mkdir(outputDir, { recursive: true });
const previewMainLeft = await workbook.render({ sheetName: "已入选商品", range: "A1:L16", scale: 1.2, format: "png" });
const previewMainRight = await workbook.render({ sheetName: "已入选商品", range: "M1:X16", scale: 1.2, format: "png" });
const previewBackups = await workbook.render({ sheetName: "备用供应商链接", range: `A1:E${6 + backupRows.length}`, scale: 1.2, format: "png" });
await fs.writeFile(`${outputDir}/preview-main-left.png`, new Uint8Array(await previewMainLeft.arrayBuffer()));
await fs.writeFile(`${outputDir}/preview-main-right.png`, new Uint8Array(await previewMainRight.arrayBuffer()));
await fs.writeFile(`${outputDir}/preview-backups.png`, new Uint8Array(await previewBackups.arrayBuffer()));
const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);
const savedWorkbook = await SpreadsheetFile.importXlsx(await FileBlob.load(outputPath));
const savedProductCodes = (await savedWorkbook.inspect({
  kind: "table",
  range: "已入选商品!B6:B10",
  include: "values,formulas",
  tableMaxRows: 5,
  tableMaxCols: 1,
})).ndjson;
await fs.writeFile(`${outputDir}/verification.json`, JSON.stringify({
  sourceRows: source.rows.length,
  workbookRows: rows.length,
  backupRows: backupRows.length,
  checks,
  savedProductCodes,
}, null, 2));

console.log(JSON.stringify({ outputPath, rowCount: rows.length, backupRowCount: backupRows.length }));
