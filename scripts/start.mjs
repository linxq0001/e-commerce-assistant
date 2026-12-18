import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServiceEnvironment, superviseChildren } from "./local-environment.mjs";

const rootDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const environment = buildServiceEnvironment({
  rootDirectory,
  preserveExistingTokensAndUrls: true,
});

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
  ["services/logistics-service/dist/main.js"],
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

superviseChildren(children);
