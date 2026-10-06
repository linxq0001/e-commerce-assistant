import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadLocalEnvEnvironment, requireDatabaseUrls } from "./local-environment.mjs";

const rootDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const secret = (name) => process.env[name] ?? randomBytes(24).toString("hex");
const localEnvironment = loadLocalEnvEnvironment();

const environment = {
  ...process.env,
  ...localEnvironment,
  COLLECTION_SERVICE_TOKEN: secret("COLLECTION_SERVICE_TOKEN"),
  PUBLISHING_SERVICE_TOKEN: secret("PUBLISHING_SERVICE_TOKEN"),
  SELECTION_SERVICE_TOKEN: secret("SELECTION_SERVICE_TOKEN"),
  STORE_SERVICE_TOKEN: secret("STORE_SERVICE_TOKEN"),
  SETTLEMENT_SERVICE_TOKEN: secret("SETTLEMENT_SERVICE_TOKEN"),
  MAINTENANCE_SERVICE_TOKEN: secret("MAINTENANCE_SERVICE_TOKEN"),
  COLLECTION_SERVICE_URL: process.env.COLLECTION_SERVICE_URL ?? "http://127.0.0.1:4101",
  PUBLISHING_SERVICE_URL: process.env.PUBLISHING_SERVICE_URL ?? "http://127.0.0.1:4102",
  SELECTION_SERVICE_URL: process.env.SELECTION_SERVICE_URL ?? "http://127.0.0.1:4103",
  STORE_SERVICE_URL: process.env.STORE_SERVICE_URL ?? "http://127.0.0.1:4104",
  SETTLEMENT_SERVICE_URL: process.env.SETTLEMENT_SERVICE_URL ?? "http://127.0.0.1:4105",
  MAINTENANCE_SERVICE_URL: process.env.MAINTENANCE_SERVICE_URL ?? "http://127.0.0.1:4106",
  COLLECTION_DATA_DIR: resolve(
    process.env.COLLECTION_DATA_DIR ?? localEnvironment.COLLECTION_DATA_DIR ?? "data/collection-service-v2",
  ),
  PUBLISHING_DATA_DIR: resolve(
    process.env.PUBLISHING_DATA_DIR ?? localEnvironment.PUBLISHING_DATA_DIR ?? "data/publishing-service",
  ),
  SELECTION_DATA_DIR: resolve(process.env.SELECTION_DATA_DIR ?? "data/selection-service"),
  STORE_DATA_DIR: resolve(process.env.STORE_DATA_DIR ?? "data/store-service"),
  SETTLEMENT_DATA_DIR: resolve(process.env.SETTLEMENT_DATA_DIR ?? "data/settlement-service"),
  MAINTENANCE_DATA_DIR: resolve(process.env.MAINTENANCE_DATA_DIR ?? "data/maintenance-service"),
};

requireDatabaseUrls(environment);

const commands = [
  ["services/collection-service/dist/main.js"],
  ["services/collection-service/dist/worker.js"],
  ["services/selection-service/dist/main.js"],
  ["services/selection-service/dist/worker.js"],
  ["services/store-service/dist/main.js"],
  ["services/publishing-service/dist/main.js"],
  ["services/publishing-service/dist/worker.js"],
  ["services/settlement-service/dist/main.js"],
  ["services/maintenance-service/dist/main.js"],
  [
    "node_modules/next/dist/bin/next",
    "start",
    "apps/web",
    "--hostname",
    process.env.WEB_HOST ?? "127.0.0.1",
    "--port",
    process.env.WEB_PORT ?? "3000",
  ],
];

const children = commands.map((args) =>
  spawn(process.execPath, args, {
    cwd: rootDirectory,
    env: environment,
    stdio: "inherit",
  }),
);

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
