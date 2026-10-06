import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// 各服务使用独立 PostgreSQL 逻辑库。服务在缺少连接串时会静默回落到
// data/ 下的历史 SQLite 文件（停留在 2026-09-10 迁移前的数据），
// 所以启动脚本必须要求这些变量显式存在。
const databaseUrlVariables = [
  "COLLECTION_SERVICE_DATABASE_URL",
  "SELECTION_SERVICE_DATABASE_URL",
  "PUBLISHING_SERVICE_DATABASE_URL",
  "STORE_SERVICE_DATABASE_URL",
  "SETTLEMENT_SERVICE_DATABASE_URL",
  "MAINTENANCE_SERVICE_DATABASE_URL",
];

export function loadLocalEnvEnvironment() {
  const loaded = {};
  const path = resolve(import.meta.dirname, "../.env");
  if (!existsSync(path)) return loaded;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator < 1) continue;
    const key = trimmed.slice(0, separator).trim();
    if (!key || process.env[key] !== undefined) continue;
    loaded[key] = trimmed.slice(separator + 1).trim();
  }
  return loaded;
}

export function requireDatabaseUrls(environment) {
  const missing = databaseUrlVariables.filter((name) => !environment[name]);
  if (missing.length === 0) return;
  console.error([
    `启动中止：缺少 ${missing.join("、")}。`,
    "服务不会回落到 data/ 下的旧 SQLite 文件，请按 .env.example 在 .env 中补齐后重试。",
  ].join("\n"));
  process.exit(1);
}
