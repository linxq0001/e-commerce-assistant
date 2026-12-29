// 生成发布填表脚本到 /tmp/fill-script.js，便于直接用 ziniao-cli 计时复现。
// 用法：npx tsx .scratch/adhoc/dump-fill-script.mts <contentJsonPath> <categoryId>
import { readFileSync, writeFileSync } from "node:fs";
import { fillAndVerifyScript } from "../../services/store-service/src/ziniao-browser.js";
const content = JSON.parse(readFileSync(process.argv[2]!, "utf8"));
const script = fillAndVerifyScript(process.argv[3] ?? "2859", content);
writeFileSync("/tmp/fill-script.js", script);
console.log("bytes", script.length);
