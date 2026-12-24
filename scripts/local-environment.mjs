import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_API_PORT = "4000";
const DEFAULT_WEB_PORT = "3000";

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

export function isRemoteApiConfigured(environment) {
  const value = environment?.API_BASE_URL;
  return typeof value === "string" && value.trim().length > 0 && !isLoopbackUrl(value);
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

export function selectLocalDevCommands(
  environment,
  { localAgentOnly = false, includeLocalAgent = false } = {},
) {
  const commands = [];

  if (localAgentOnly) {
    commands.push({
      name: "local-agent",
      workspace: "@commerce/local-agent",
      args: ["run", "dev", "--workspace", "@commerce/local-agent"],
    });
    return commands;
  }

  if (!isRemoteApiConfigured(environment)) {
    commands.push({
      name: "api",
      workspace: "@commerce/api",
      args: ["run", "dev", "--workspace", "@commerce/api"],
    });
  }

  if (environment?.SKIP_LOCAL_WEB !== "true") {
    commands.push({
      name: "web",
      workspace: "@commerce/web",
      args: ["run", "dev", "--workspace", "@commerce/web"],
    });
  }

  if (includeLocalAgent || environment?.START_LOCAL_AGENT === "true") {
    commands.push({
      name: "local-agent",
      workspace: "@commerce/local-agent",
      args: ["run", "dev", "--workspace", "@commerce/local-agent"],
    });
  }

  return commands;
}

export function buildServiceEnvironment({
  rootDirectory = resolve(import.meta.dirname, ".."),
  localAgentOnly = false,
  envOverrides,
} = {}) {
  const localEnvironment = loadLocalEnvEnvironment(rootDirectory);
  const environment = {
    ...localEnvironment,
    ...process.env,
    ...(envOverrides ?? {}),
  };

  const apiHost = environment.API_HOST?.trim() || DEFAULT_HOST;
  const apiPort = environment.API_PORT?.trim() || DEFAULT_API_PORT;
  const defaultApiUrl = `http://${apiHost}:${apiPort}`;

  environment.API_HOST = apiHost;
  environment.API_PORT = apiPort;
  environment.WEB_HOST = environment.WEB_HOST?.trim() || DEFAULT_HOST;
  environment.WEB_PORT = environment.WEB_PORT?.trim() || DEFAULT_WEB_PORT;
  environment.API_BASE_URL = (environment.API_BASE_URL?.trim() || defaultApiUrl).replace(/\/+$/, "");
  environment.INTERNAL_API_TOKEN = environment.INTERNAL_API_TOKEN?.trim() || randomBytes(24).toString("hex");

  const needsLocalApi = !localAgentOnly && !isRemoteApiConfigured(environment);
  if (needsLocalApi && !environment.DATABASE_URL?.trim()) {
    console.error([
      "启动中止：缺少 DATABASE_URL。",
      "模块化单体后端（apps/api）使用单一 PostgreSQL 18 实例，请在 .env 中配置 DATABASE_URL 后重试。",
    ].join("\n"));
    process.exit(1);
  }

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
