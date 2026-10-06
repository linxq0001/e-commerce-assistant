import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { loadLocalEnvEnvironment, requireDatabaseUrls } from "./local-environment.mjs";

const collectionToken = randomBytes(24).toString("hex");
const publishingToken = randomBytes(24).toString("hex");
const selectionToken = randomBytes(24).toString("hex");
const storeToken = randomBytes(24).toString("hex");
const settlementToken = randomBytes(24).toString("hex");
const maintenanceToken = randomBytes(24).toString("hex");
// COLLECTION_DATA_DIR 允许在 .env 里指向仓库外的目录（例如本机的商品图片归档盘）。
const localEnvironment = loadLocalEnvEnvironment();
const sharedEnvironment = {
  ...process.env,
  ...localEnvironment,
  COLLECTION_SERVICE_TOKEN: collectionToken,
  PUBLISHING_SERVICE_TOKEN: publishingToken,
  SELECTION_SERVICE_TOKEN: selectionToken,
  STORE_SERVICE_TOKEN: storeToken,
  SETTLEMENT_SERVICE_TOKEN: settlementToken,
  MAINTENANCE_SERVICE_TOKEN: maintenanceToken,
  COLLECTION_SERVICE_URL: "http://127.0.0.1:4101",
  PUBLISHING_SERVICE_URL: "http://127.0.0.1:4102",
  SELECTION_SERVICE_URL: "http://127.0.0.1:4103",
  STORE_SERVICE_URL: "http://127.0.0.1:4104",
  SETTLEMENT_SERVICE_URL: "http://127.0.0.1:4105",
  MAINTENANCE_SERVICE_URL: "http://127.0.0.1:4106",
  COLLECTION_DATA_DIR: resolve(
    process.env.COLLECTION_DATA_DIR ?? localEnvironment.COLLECTION_DATA_DIR ?? "data/collection-service-v2",
  ),
  PUBLISHING_DATA_DIR: resolve(
    process.env.PUBLISHING_DATA_DIR ?? localEnvironment.PUBLISHING_DATA_DIR ?? "data/publishing-service",
  ),
  SELECTION_DATA_DIR: resolve("data/selection-service"),
  STORE_DATA_DIR: resolve("data/store-service"),
  SETTLEMENT_DATA_DIR: resolve("data/settlement-service"),
  MAINTENANCE_DATA_DIR: resolve("data/maintenance-service"),
};

requireDatabaseUrls(sharedEnvironment);

const commands = [
  ["run", "dev", "--workspace", "@commerce/collection-service"],
  ["run", "worker", "--workspace", "@commerce/collection-service"],
  ["run", "dev", "--workspace", "@commerce/selection-service"],
  ["run", "worker", "--workspace", "@commerce/selection-service"],
  ["run", "dev", "--workspace", "@commerce/store-service"],
  ["run", "dev", "--workspace", "@commerce/publishing-service"],
  ["run", "worker", "--workspace", "@commerce/publishing-service"],
  ["run", "dev", "--workspace", "@commerce/settlement-service"],
  ["run", "dev", "--workspace", "@commerce/maintenance-service"],
  ["run", "dev", "--workspace", "@commerce/web"],
];

const children = commands.map((args) =>
  spawn("npm", args, {
    env: sharedEnvironment,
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
  child.on("exit", (code, signal) => {
    if (!stopping) stop(code ?? (signal === null ? 0 : 1));
  });
}

process.once("SIGINT", () => stop());
process.once("SIGTERM", () => stop());
