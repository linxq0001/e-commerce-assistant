import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

const collectionToken = randomBytes(24).toString("hex");
const publishingToken = randomBytes(24).toString("hex");
const sharedEnvironment = {
  ...process.env,
  COLLECTION_SERVICE_TOKEN: collectionToken,
  PUBLISHING_SERVICE_TOKEN: publishingToken,
  COLLECTION_SERVICE_URL: "http://127.0.0.1:4101",
  PUBLISHING_SERVICE_URL: "http://127.0.0.1:4102",
  COLLECTION_DATA_DIR: resolve("data/collection-service"),
  PUBLISHING_DATA_DIR: resolve("data/publishing-service"),
};

const commands = [
  ["run", "dev", "--workspace", "@commerce/collection-service"],
  ["run", "worker", "--workspace", "@commerce/collection-service"],
  ["run", "dev", "--workspace", "@commerce/publishing-service"],
  ["run", "worker", "--workspace", "@commerce/publishing-service"],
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
