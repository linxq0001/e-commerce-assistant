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

export function createDatabaseContext(
  connectionString: string,
  options: { maxConnections?: number } = {},
): DatabaseContext {
  const pool = new pg.Pool({
    connectionString,
    max: options.maxConnections ?? resolveDefaultMaxConnections(),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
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
