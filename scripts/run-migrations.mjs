import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const rootDir = resolve(import.meta.dirname, "..");
const envFile = resolve(rootDir, ".env");

if (existsSync(envFile) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envFile);
}

console.info("==> Migrating @commerce/api (platform + 7 domain schemas) ...");
const result = spawnSync(
  "npm",
  ["run", "db:migrate", "--workspace", "@commerce/api"],
  {
    cwd: rootDir,
    env: process.env,
    stdio: "inherit",
  },
);

if (result.status !== 0) {
  console.error(`Migration failed for @commerce/api (exit ${result.status ?? 1}).`);
  process.exit(result.status ?? 1);
}

console.info("All modular-monolith schema migrations completed successfully.");
