import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as platformSchema from "./schema/platform.js";
import * as domainSchemas from "./schema/domains.js";

export const schema = {
  ...platformSchema,
  ...domainSchemas,
};

export type AppDatabase = NodePgDatabase<typeof schema>;

export interface DatabaseContext {
  pool: pg.Pool;
  db: AppDatabase;
  close: () => Promise<void>;
}

function resolveDefaultMaxConnections(): number {
  const parsed = Number.parseInt(process.env.PG_POOL_MAX ?? "", 10);
  return Number.isInteger(parsed) && parsed >= 2 && parsed <= 100 ? parsed : 25;
}

function resolveDefaultStatementTimeoutMs(): number {
  const parsed = Number.parseInt(process.env.PG_STATEMENT_TIMEOUT_MS ?? "", 10);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 600_000 ? parsed : 30_000;
}

export function createDatabaseContext(
  connectionString: string,
  options: { maxConnections?: number; statementTimeoutMs?: number } = {},
): DatabaseContext {
  const statementTimeoutMs = options.statementTimeoutMs ?? resolveDefaultStatementTimeoutMs();
  const pool = new pg.Pool({
    connectionString,
    max: options.maxConnections ?? resolveDefaultMaxConnections(),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    ...(statementTimeoutMs > 0 ? { statement_timeout: statementTimeoutMs } : {}),
  });
  const db = drizzle(pool, { schema });
  return {
    pool,
    db,
    close: async () => {
      await pool.end();
    },
  };
}
