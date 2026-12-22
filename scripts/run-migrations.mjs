import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const rootDir = resolve(import.meta.dirname, "..");
const envFile = resolve(rootDir, ".env");

if (existsSync(envFile) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envFile);
}

const services = [
  "collection",
  "selection",
  "publishing",
  "store",
  "settlement",
  "maintenance",
  "logistics",
];

const requested = process.argv.slice(2).filter(Boolean);
const targets = requested.length > 0 ? requested : services;

for (const name of targets) {
  if (!services.includes(name)) {
    console.error(`Unknown service: ${name}. Expected one of: ${services.join(", ")}`);
    process.exit(1);
  }
}

for (const name of targets) {
  console.info(`\n==> Migrating @commerce/${name}-service ...`);
  const result = spawnSync(
    "npm",
    ["run", "migrate", "--workspace", `@commerce/${name}-service`],
    {
      cwd: rootDir,
      env: process.env,
      stdio: "inherit",
    },
  );
  if (result.status !== 0) {
    console.error(`Migration failed for @commerce/${name}-service (exit ${result.status ?? 1}).`);
    process.exit(result.status ?? 1);
  }
}

console.info(`\nAll ${targets.length} service migrations completed successfully.`);
