import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-multi-item-corrected/货代数据_一单多件正确标注.xlsx";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
console.log(workbook.help("table.rows.add", { include: "index,examples,notes", maxChars: 5000 }).ndjson);
