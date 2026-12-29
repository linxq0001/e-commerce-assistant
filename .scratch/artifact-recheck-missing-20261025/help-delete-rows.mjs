import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const inputPath = "/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/outputs/panda-duplicate-20261025-panda-completed/货代数据_熊猫易达已补齐.xlsx";
const workbook = await SpreadsheetFile.importXlsx(await FileBlob.load(inputPath));
console.log(workbook.help("range.delete", { include: "index,examples,notes", maxChars: 5000 }).ndjson);
