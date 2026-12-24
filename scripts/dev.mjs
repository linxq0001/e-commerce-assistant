import { spawn } from "node:child_process";
import {
  buildServiceEnvironment,
  isRemoteApiConfigured,
  selectLocalDevCommands,
  superviseChildren,
} from "./local-environment.mjs";

const localAgentOnly = process.argv.includes("--local-agent") || process.env.LOCAL_AGENT_ONLY === "true";
const includeLocalAgent = process.argv.includes("--with-agent") || process.env.START_LOCAL_AGENT === "true";
const sharedEnvironment = buildServiceEnvironment({ localAgentOnly });
const commands = selectLocalDevCommands(sharedEnvironment, {
  localAgentOnly,
  includeLocalAgent,
});

console.log(JSON.stringify({
  event: "dev_startup_topology",
  localAgentOnly,
  includeLocalAgent,
  apiBaseUrl: sharedEnvironment.API_BASE_URL,
  remoteApi: isRemoteApiConfigured(sharedEnvironment),
  localProcesses: commands.map((cmd) => cmd.name),
}));

const children = commands.map((command) =>
  spawn("npm", command.args, {
    env: sharedEnvironment,
    stdio: "inherit",
  }),
);

superviseChildren(children);
