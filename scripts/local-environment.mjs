import { randomBytes } from "node:crypto";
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
  "LOGISTICS_SERVICE_DATABASE_URL",
];

const serviceDescriptors = [
  { tokenEnv: "COLLECTION_SERVICE_TOKEN", urlEnv: "COLLECTION_SERVICE_URL", defaultUrl: "http://127.0.0.1:4101", dataDirEnv: "COLLECTION_DATA_DIR", defaultDataDir: "data/collection-service-v2", preserveDataDirFromEnv: true },
  { tokenEnv: "PUBLISHING_SERVICE_TOKEN", urlEnv: "PUBLISHING_SERVICE_URL", defaultUrl: "http://127.0.0.1:4102", dataDirEnv: "PUBLISHING_DATA_DIR", defaultDataDir: "data/publishing-service", preserveDataDirFromEnv: true },
  { tokenEnv: "SELECTION_SERVICE_TOKEN", urlEnv: "SELECTION_SERVICE_URL", defaultUrl: "http://127.0.0.1:4103", dataDirEnv: "SELECTION_DATA_DIR", defaultDataDir: "data/selection-service", preserveDataDirFromEnv: false },
  { tokenEnv: "STORE_SERVICE_TOKEN", urlEnv: "STORE_SERVICE_URL", defaultUrl: "http://127.0.0.1:4104", dataDirEnv: "STORE_DATA_DIR", defaultDataDir: "data/store-service", preserveDataDirFromEnv: false },
  { tokenEnv: "SETTLEMENT_SERVICE_TOKEN", urlEnv: "SETTLEMENT_SERVICE_URL", defaultUrl: "http://127.0.0.1:4105", dataDirEnv: "SETTLEMENT_DATA_DIR", defaultDataDir: "data/settlement-service", preserveDataDirFromEnv: false },
  { tokenEnv: "MAINTENANCE_SERVICE_TOKEN", urlEnv: "MAINTENANCE_SERVICE_URL", defaultUrl: "http://127.0.0.1:4106", dataDirEnv: "MAINTENANCE_DATA_DIR", defaultDataDir: "data/maintenance-service", preserveDataDirFromEnv: false },
  { tokenEnv: "LOGISTICS_SERVICE_TOKEN", urlEnv: "LOGISTICS_SERVICE_URL", defaultUrl: "http://127.0.0.1:4107", dataDirEnv: "LOGISTICS_DATA_DIR", defaultDataDir: "data/logistics-service", preserveDataDirFromEnv: false },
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

export function buildServiceEnvironment({
  rootDirectory = process.cwd(),
  preserveExistingTokensAndUrls = false,
} = {}) {
  const localEnvironment = loadLocalEnvEnvironment();
  const environment = {
    ...process.env,
    ...localEnvironment,
  };

  for (const descriptor of serviceDescriptors) {
    environment[descriptor.tokenEnv] = preserveExistingTokensAndUrls
      ? (process.env[descriptor.tokenEnv] ?? randomBytes(24).toString("hex"))
      : randomBytes(24).toString("hex");
    environment[descriptor.urlEnv] = preserveExistingTokensAndUrls
      ? (process.env[descriptor.urlEnv] ?? descriptor.defaultUrl)
      : descriptor.defaultUrl;
    const configuredDir = preserveExistingTokensAndUrls || descriptor.preserveDataDirFromEnv
      ? (process.env[descriptor.dataDirEnv] ?? localEnvironment[descriptor.dataDirEnv] ?? descriptor.defaultDataDir)
      : descriptor.defaultDataDir;
    environment[descriptor.dataDirEnv] = resolve(rootDirectory, configuredDir);
  }

  requireDatabaseUrls(environment);
  return environment;
}

export function superviseChildren(children) {
  let stopping = false;
  function stop(exitCode = 0) {
    if (stopping) return;
    stopping = true;
    for (const child of children) child.kill("SIGTERM");
    process.exitCode = exitCode;
  }

  for (const child of children) {
    child.once("error", () => stop(1));
    child.once("exit", (code, signal) => {
      if (!stopping) stop(code ?? (signal === null ? 0 : 1));
    });
  }

  process.once("SIGINT", () => stop());
  process.once("SIGTERM", () => stop());
}
