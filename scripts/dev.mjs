import { spawn } from "node:child_process";
import { buildServiceEnvironment, superviseChildren } from "./local-environment.mjs";

const sharedEnvironment = buildServiceEnvironment();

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
  ["run", "dev", "--workspace", "@commerce/logistics-service"],
  ["run", "dev", "--workspace", "@commerce/web"],
];

const children = commands.map((args) =>
  spawn("npm", args, {
    env: sharedEnvironment,
    stdio: "inherit",
  }),
);

superviseChildren(children);
