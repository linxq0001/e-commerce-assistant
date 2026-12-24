import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildServiceEnvironment,
  isRemoteApiConfigured,
  superviseChildren,
} from "./local-environment.mjs";

const rootDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const localAgentOnly = process.argv.includes("--local-agent") || process.env.LOCAL_AGENT_ONLY === "true";
const includeLocalAgent = process.argv.includes("--with-agent") || process.env.START_LOCAL_AGENT === "true";
const environment = buildServiceEnvironment({ rootDirectory, localAgentOnly });

const commands = [];

if (localAgentOnly) {
  commands.push(["apps/local-agent/dist/index.js"]);
} else {
  if (!isRemoteApiConfigured(environment)) {
    commands.push(["apps/api/dist/index.js"]);
  }
  if (environment.SKIP_LOCAL_WEB !== "true") {
    commands.push([
      "node_modules/next/dist/bin/next",
      "start",
      "apps/web",
      "--hostname",
      environment.WEB_HOST ?? "127.0.0.1",
      "--port",
      environment.WEB_PORT ?? "3000",
    ]);
  }
  if (includeLocalAgent) {
    commands.push(["apps/local-agent/dist/index.js"]);
  }
}

const children = commands.map((args) =>
  spawn(process.execPath, args, {
    cwd: rootDirectory,
    env: environment,
    stdio: "inherit",
  }),
);

superviseChildren(children);
