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
  {
    name: "collection-service",
    workspace: "@commerce/collection-service",
    hasWorker: true,
    dbEnv: "COLLECTION_SERVICE_DATABASE_URL",
    remoteDbEnv: "COLLECTION_SERVICE_REMOTE_DB_URL",
    tokenEnv: "COLLECTION_SERVICE_TOKEN",
    urlEnv: "COLLECTION_SERVICE_URL",
    defaultUrl: "http://127.0.0.1:4101",
    dataDirEnv: "COLLECTION_DATA_DIR",
    defaultDataDir: "data/collection-service-v2",
    preserveDataDirFromEnv: true,
  },
  {
    name: "selection-service",
    workspace: "@commerce/selection-service",
    hasWorker: true,
    dbEnv: "SELECTION_SERVICE_DATABASE_URL",
    remoteDbEnv: "SELECTION_SERVICE_REMOTE_DB_URL",
    tokenEnv: "SELECTION_SERVICE_TOKEN",
    urlEnv: "SELECTION_SERVICE_URL",
    defaultUrl: "http://127.0.0.1:4103",
    dataDirEnv: "SELECTION_DATA_DIR",
    defaultDataDir: "data/selection-service",
    preserveDataDirFromEnv: false,
  },
  {
    name: "store-service",
    workspace: "@commerce/store-service",
    hasWorker: false,
    dbEnv: "STORE_SERVICE_DATABASE_URL",
    remoteDbEnv: "STORE_SERVICE_REMOTE_DB_URL",
    tokenEnv: "STORE_SERVICE_TOKEN",
    urlEnv: "STORE_SERVICE_URL",
    defaultUrl: "http://127.0.0.1:4104",
    dataDirEnv: "STORE_DATA_DIR",
    defaultDataDir: "data/store-service",
    preserveDataDirFromEnv: false,
  },
  {
    name: "publishing-service",
    workspace: "@commerce/publishing-service",
    hasWorker: true,
    dbEnv: "PUBLISHING_SERVICE_DATABASE_URL",
    remoteDbEnv: "PUBLISHING_SERVICE_REMOTE_DB_URL",
    tokenEnv: "PUBLISHING_SERVICE_TOKEN",
    urlEnv: "PUBLISHING_SERVICE_URL",
    defaultUrl: "http://127.0.0.1:4102",
    dataDirEnv: "PUBLISHING_DATA_DIR",
    defaultDataDir: "data/publishing-service",
    preserveDataDirFromEnv: true,
  },
  {
    name: "settlement-service",
    workspace: "@commerce/settlement-service",
    hasWorker: false,
    dbEnv: "SETTLEMENT_SERVICE_DATABASE_URL",
    remoteDbEnv: "SETTLEMENT_SERVICE_REMOTE_DB_URL",
    tokenEnv: "SETTLEMENT_SERVICE_TOKEN",
    urlEnv: "SETTLEMENT_SERVICE_URL",
    defaultUrl: "http://127.0.0.1:4105",
    dataDirEnv: "SETTLEMENT_DATA_DIR",
    defaultDataDir: "data/settlement-service",
    preserveDataDirFromEnv: false,
  },
  {
    name: "maintenance-service",
    workspace: "@commerce/maintenance-service",
    hasWorker: false,
    dbEnv: "MAINTENANCE_SERVICE_DATABASE_URL",
    remoteDbEnv: "MAINTENANCE_SERVICE_REMOTE_DB_URL",
    tokenEnv: "MAINTENANCE_SERVICE_TOKEN",
    urlEnv: "MAINTENANCE_SERVICE_URL",
    defaultUrl: "http://127.0.0.1:4106",
    dataDirEnv: "MAINTENANCE_DATA_DIR",
    defaultDataDir: "data/maintenance-service",
    preserveDataDirFromEnv: false,
  },
  {
    name: "logistics-service",
    workspace: "@commerce/logistics-service",
    hasWorker: false,
    dbEnv: "LOGISTICS_SERVICE_DATABASE_URL",
    remoteDbEnv: "LOGISTICS_SERVICE_REMOTE_DB_URL",
    tokenEnv: "LOGISTICS_SERVICE_TOKEN",
    urlEnv: "LOGISTICS_SERVICE_URL",
    defaultUrl: "http://127.0.0.1:4107",
    dataDirEnv: "LOGISTICS_DATA_DIR",
    defaultDataDir: "data/logistics-service",
    preserveDataDirFromEnv: false,
  },
];

export function isLoopbackUrl(rawUrl) {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return true;
  }
}

export function isRemoteServiceConfigured(environment, urlEnv) {
  const value = environment?.[urlEnv];
  return typeof value === "string" && value.trim().length > 0 && !isLoopbackUrl(value);
}

export function selectLocalDevCommands(environment, { localScraperOnly = false } = {}) {
  const commands = [];
  const cloudMode = environment?.DEPLOYMENT_MODE?.trim().toLowerCase() === "cloud";
  const localOnlyNames = localScraperOnly
    ? new Set(["collection-service", "store-service"])
    : null;

  for (const descriptor of serviceDescriptors) {
    if (localOnlyNames && !localOnlyNames.has(descriptor.name)) continue;
    if (!localScraperOnly && isRemoteServiceConfigured(environment, descriptor.urlEnv)) continue;
    if (!localScraperOnly && cloudMode && !environment?.[descriptor.dbEnv]?.trim() && !environment?.DATABASE_URL?.trim()) {
      continue;
    }
    commands.push({
      name: descriptor.name,
      workspace: descriptor.workspace,
      args: ["run", "dev", "--workspace", descriptor.workspace],
    });
    if (descriptor.hasWorker) {
      commands.push({
        name: `${descriptor.name}:worker`,
        workspace: descriptor.workspace,
        args: ["run", "worker", "--workspace", descriptor.workspace],
      });
    }
  }

  if (!localScraperOnly && environment?.SKIP_LOCAL_WEB !== "true") {
    commands.push({
      name: "web",
      workspace: "@commerce/web",
      args: ["run", "dev", "--workspace", "@commerce/web"],
    });
  }

  return commands;
}

export function listRemoteServices(environment) {
  const remotes = [];
  for (const descriptor of serviceDescriptors) {
    if (isRemoteServiceConfigured(environment, descriptor.urlEnv)) {
      remotes.push({ name: descriptor.name, url: environment[descriptor.urlEnv].trim() });
    }
  }
  if (isRemoteServiceConfigured(environment, "SHEIN_OPENAPI_SERVICE_URL")) {
    remotes.push({ name: "shein-openapi", url: environment.SHEIN_OPENAPI_SERVICE_URL.trim() });
  }
  if (isRemoteServiceConfigured(environment, "CLOUD_STORE_SERVICE_URL")) {
    remotes.push({ name: "cloud-store-forward", url: environment.CLOUD_STORE_SERVICE_URL.trim() });
  }
  return remotes;
}

export function loadLocalEnvEnvironment(rootDirectory = resolve(import.meta.dirname, "..")) {
  const loaded = {};
  const path = resolve(rootDirectory, ".env");
  if (!existsSync(path)) return loaded;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator < 1) continue;
    const key = trimmed.slice(0, separator).trim();
    if (!key) continue;
    loaded[key] = trimmed.slice(separator + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  return loaded;
}

export function requireDatabaseUrls(environment, requiredKeys = databaseUrlVariables) {
  const missing = requiredKeys.filter((name) => !environment[name]);
  if (missing.length === 0) return;
  console.error([
    `启动中止：缺少 ${missing.join("、")}。`,
    "服务不会回落到 data/ 下的旧 SQLite 文件，请按 .env.example 在 .env 中补齐后重试。",
  ].join("\n"));
  process.exit(1);
}

export function buildServiceEnvironment({
  rootDirectory = resolve(import.meta.dirname, ".."),
  preserveExistingTokensAndUrls = false,
  localScraperOnly = false,
  envOverrides,
} = {}) {
  const localEnvironment = loadLocalEnvEnvironment(rootDirectory);
  const environment = {
    ...localEnvironment,
    ...process.env,
    ...(envOverrides ?? {}),
  };

  for (const descriptor of serviceDescriptors) {
    const configuredUrl = environment[descriptor.urlEnv]?.trim() || undefined;
    const configuredToken = environment[descriptor.tokenEnv]?.trim() || undefined;
    const keepConfigured = preserveExistingTokensAndUrls
      || (configuredUrl ? !isLoopbackUrl(configuredUrl) : false);

    environment[descriptor.urlEnv] = keepConfigured
      ? (configuredUrl ?? descriptor.defaultUrl)
      : descriptor.defaultUrl;
    environment[descriptor.tokenEnv] = keepConfigured
      ? (configuredToken ?? randomBytes(24).toString("hex"))
      : randomBytes(24).toString("hex");

    const configuredDir = keepConfigured || descriptor.preserveDataDirFromEnv
      ? (environment[descriptor.dataDirEnv]?.trim() || descriptor.defaultDataDir)
      : descriptor.defaultDataDir;
    environment[descriptor.dataDirEnv] = resolve(rootDirectory, configuredDir);
  }

  if (
    localScraperOnly
    || ((isRemoteServiceConfigured(environment, "SHEIN_OPENAPI_SERVICE_URL")
      || isRemoteServiceConfigured(environment, "CLOUD_STORE_SERVICE_URL"))
      && !environment.STORE_SERVICE_MODE?.trim())
  ) {
    environment.STORE_SERVICE_MODE = "local";
  }

  const localServiceNames = new Set(
    selectLocalDevCommands(environment, { localScraperOnly })
      .map((cmd) => cmd.name.replace(/:worker$/, "")),
  );
  const requiredDbVars = environment.DATABASE_URL?.trim()
    ? []
    : serviceDescriptors
        .filter((descriptor) =>
          localServiceNames.has(descriptor.name) && !environment[descriptor.remoteDbEnv]?.trim(),
        )
        .map((descriptor) => descriptor.dbEnv);

  requireDatabaseUrls(environment, requiredDbVars);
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
