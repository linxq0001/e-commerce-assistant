import { randomUUID } from "node:crypto";
import pg from "pg";
import { runPlatformMigrations } from "../../src/db/migrate.js";
import { createDatabaseContext, type DatabaseContext } from "../../src/db/pool.js";

export function getTestAdminUrl(): string {
  const base = process.env.COMMERCE_TEST_POSTGRES_URL?.trim();
  if (!base) {
    throw new Error("COMMERCE_TEST_POSTGRES_URL must be set by Vitest setup.");
  }
  const parsed = new URL(base);
  parsed.pathname = "/postgres";
  return parsed.toString();
}

export async function createIsolatedTestDatabase(prefix = "eca_api_test"): Promise<{
  dbName: string;
  connectionString: string;
  ctx: DatabaseContext;
  cleanup: () => Promise<void>;
}> {
  const base = process.env.COMMERCE_TEST_POSTGRES_URL?.trim();
  if (!base) {
    throw new Error("COMMERCE_TEST_POSTGRES_URL must be set by Vitest setup.");
  }

  const dbName = `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const adminPool = new pg.Pool({ connectionString: getTestAdminUrl(), max: 1 });
  try {
    await adminPool.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await adminPool.end();
  }

  const targetParsed = new URL(base);
  targetParsed.pathname = `/${dbName}`;
  const connectionString = targetParsed.toString();
  const ctx = createDatabaseContext(connectionString, { maxConnections: 6 });
  await runPlatformMigrations(ctx.pool);

  return {
    dbName,
    connectionString,
    ctx,
    cleanup: async () => {
      await ctx.close();
      const dropPool = new pg.Pool({ connectionString: getTestAdminUrl(), max: 1 });
      try {
        await dropPool.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [dbName],
        );
        await dropPool.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      } finally {
        await dropPool.end();
      }
    },
  };
}
