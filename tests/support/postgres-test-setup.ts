import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const result: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    result[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return result;
}

function resolveTestPostgresUrl(): string {
  if (process.env.COMMERCE_TEST_POSTGRES_URL?.trim()) {
    return process.env.COMMERCE_TEST_POSTGRES_URL.trim();
  }
  const envFile = readEnvFile(resolve(import.meta.dirname, "../../.env"));
  const password = process.env.POSTGRES_PASSWORD ?? envFile.POSTGRES_PASSWORD ?? "commerce";
  const port = process.env.POSTGRES_PORT ?? envFile.POSTGRES_PORT ?? "5432";
  const baseUrl = envFile.COLLECTION_SERVICE_DATABASE_URL;
  if (baseUrl) {
    try {
      const parsed = new URL(baseUrl);
      parsed.pathname = "/commerce_test";
      return parsed.toString();
    } catch {
      // Fall back to default local credentials below.
    }
  }
  return `postgresql://commerce:${encodeURIComponent(password)}@127.0.0.1:${port}/commerce_test`;
}

async function ensureDatabaseExists(testUrl: string): Promise<void> {
  const parsed = new URL(testUrl);
  const dbName = parsed.pathname.replace(/^\//, "");
  parsed.pathname = "/postgres";
  const adminPool = new pg.Pool({ connectionString: parsed.toString(), max: 1 });
  try {
    const existing = await adminPool.query<{ oid: string }>(
      "SELECT oid FROM pg_database WHERE datname = $1",
      [dbName],
    );
    if (existing.rowCount === 0) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(dbName)) {
        throw new Error(`Unsafe PostgreSQL test database name: ${dbName}`);
      }
      await adminPool.query(`CREATE DATABASE "${dbName}"`);
    }
  } finally {
    await adminPool.end();
  }
}

async function dropTestSchemas(testUrl: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: testUrl, max: 1 });
  try {
    const { rows } = await pool.query<{ schemaName: string }>(
      `SELECT schema_name AS "schemaName" FROM information_schema.schemata WHERE schema_name LIKE 't_%'`,
    );
    for (const { schemaName } of rows) {
      if (/^t_[a-f0-9]+$/i.test(schemaName)) {
        await pool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
      }
    }
  } finally {
    await pool.end();
  }
}

export async function setup(): Promise<() => Promise<void>> {
  const testUrl = resolveTestPostgresUrl();
  await ensureDatabaseExists(testUrl);
  await dropTestSchemas(testUrl);
  process.env.COMMERCE_TEST_POSTGRES_URL = testUrl;

  return async () => {
    await dropTestSchemas(testUrl).catch(() => undefined);
  };
}
