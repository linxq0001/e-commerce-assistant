import { spawn } from "node:child_process";
import {
  buildServiceEnvironment,
  listRemoteServices,
  selectLocalDevCommands,
  superviseChildren,
} from "./local-environment.mjs";

const localScraperOnly = process.argv.includes("--local-scraper") || process.env.LOCAL_SCRAPER_ONLY === "true";
const sharedEnvironment = buildServiceEnvironment({
  preserveExistingTokensAndUrls: true,
  localScraperOnly,
});
const commands = selectLocalDevCommands(sharedEnvironment, { localScraperOnly });
const remotes = listRemoteServices(sharedEnvironment);

console.log(JSON.stringify({
  event: "dev_startup_topology",
  localScraperOnly,
  storeServiceMode: sharedEnvironment.STORE_SERVICE_MODE ?? "all",
  localProcesses: commands.map((cmd) => cmd.name),
  remoteServices: remotes,
}));

const children = commands.map((command) =>
  spawn("npm", command.args, {
    env: sharedEnvironment,
    stdio: "inherit",
  }),
);

superviseChildren(children);
