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

export function createDatabaseContext(
  connectionString: string,
  options: { maxConnections?: number } = {},
): DatabaseContext {
  const pool = new pg.Pool({
    connectionString,
    max: options.maxConnections ?? 10,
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
