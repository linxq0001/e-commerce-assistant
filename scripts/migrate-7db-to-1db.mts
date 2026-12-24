import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  DOMAIN_LIST,
  migrateAllDomains,
  type DomainMigrationConfig,
} from "../apps/api/src/db/migrate-domains.ts";

function resolveEnvConfigs(): { targetUrl: string; configs: DomainMigrationConfig[] } {
  const targetUrl = process.env.DATABASE_URL?.trim();
  if (!targetUrl) {
    throw new Error("Target DATABASE_URL must be set.");
  }

  const configs: DomainMigrationConfig[] = [];
  for (const domain of DOMAIN_LIST) {
    const envKey = `${domain.toUpperCase()}_SERVICE_DATABASE_URL`;
    const sourceUrl = process.env[envKey]?.trim();
    if (sourceUrl) {
      configs.push({ domain, sourceUrl });
    }
  }

  if (configs.length === 0) {
    throw new Error("No *_SERVICE_DATABASE_URL source database URLs found in environment.");
  }
  return { targetUrl, configs };
}

async function main(): Promise<void> {
  const rootDir = resolve(import.meta.dirname, "..");
  const envFile = resolve(rootDir, ".env");
  if (existsSync(envFile) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envFile);
  }

  const args = new Set(process.argv.slice(2));
  const dryRun = args.has("--dry-run");
  const verifyOnly = args.has("--verify");
  const truncateTarget = args.has("--truncate-target");

  const { targetUrl, configs } = resolveEnvConfigs();
  const report = await migrateAllDomains(targetUrl, configs, {
    dryRun,
    verifyOnly,
    truncateTarget,
  });

  console.log(JSON.stringify(report, null, 2));
  if (!dryRun && !report.verification.ok) {
    console.error("Verification failed: mismatched table counts or sequence values detected.");
    process.exit(1);
  }
}

await main();
