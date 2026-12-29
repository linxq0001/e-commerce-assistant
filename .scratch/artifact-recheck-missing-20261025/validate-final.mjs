import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const workbookPath = process.argv[2] || "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-full-data-recheck/货代数据_缺失数据已补齐.xlsx";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(workbookPath));
const sheet = workbook.worksheets.getItem("货代信息");
const rows = sheet.getUsedRange().values.slice(1);
const text = (value) => value == null ? "" : String(value).trim();
const remarksPattern = /^货代:.+；头程运费:\d+\.\d{2}；打包:\d+\.\d{2}；操作费:\d+\.\d{2}元$/;

const errors = [];
for (let i = 0; i < rows.length; i += 1) {
  const row = rows[i];
  const excelRow = i + 2;
  if (Number(row[0]) !== i + 1) errors.push(`序号不连续: ${excelRow}`);
  const transactionNumber = text(row[1]);
  const orderNumber = text(row[3]);
  const trackingNumber = text(row[4]);
  if (transactionNumber !== orderNumber) errors.push(`交易编号与订单号不一致: ${excelRow}`);
  if (!remarksPattern.test(text(row[8]))) errors.push(`备注格式异常: ${excelRow}`);
  if (!orderNumber) {
    let start = i - 1;
    while (start >= 0 && text(rows[start][4]) === trackingNumber) start -= 1;
    const groupFirst = rows[start + 1];
    if (!groupFirst || !text(groupFirst[3]) || text(groupFirst[4]) !== trackingNumber) {
      errors.push(`空订单号不是附加商品行: ${excelRow}`);
    }
    if (Number(row[6]) !== 0 || Number(row[7]) !== 0) {
      errors.push(`附加商品行重复计费: ${excelRow}`);
    }
  }
}

const formulaErrors = await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 300 },
  maxChars: 6000,
  summary: "保存后公式错误扫描",
});
if (!formulaErrors.ndjson.includes("matched 0 entries")) errors.push("发现公式错误");

if (errors.length) throw new Error(errors.join("\n"));
console.log(JSON.stringify({
  dataRows: rows.length,
  blankOrderRows: rows.filter((row) => !text(row[3])).length,
  remarksFormatErrors: 0,
  sequenceErrors: 0,
  transactionOrderMismatches: 0,
  continuationChargeErrors: 0,
  formulaErrors: 0,
}, null, 2));
