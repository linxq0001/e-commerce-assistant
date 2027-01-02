import type pg from "pg";
import type { DomainSchemaName } from "./schema/domains.js";

export interface SchemaQueryable {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    values?: unknown[],
  ): Promise<T[]>;
  queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    values?: unknown[],
  ): Promise<T | undefined>;
  execute(sql: string, values?: unknown[]): Promise<{ rowCount: number }>;
  exec(sql: string): Promise<void>;
}

export interface SchemaDatabase extends SchemaQueryable {
  readonly dialect: "postgresql";
  readonly schema: DomainSchemaName;
  transaction<T>(fn: (tx: SchemaQueryable, client: pg.PoolClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function makeClientQueryable(client: pg.PoolClient): SchemaQueryable {
  return {
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      values: unknown[] = [],
    ): Promise<T[]> {
      const result = await client.query(sql, values);
      return result.rows as T[];
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      values: unknown[] = [],
    ): Promise<T | undefined> {
      const result = await client.query(sql, values);
      return result.rows[0] as T | undefined;
    },
    async execute(sql: string, values: unknown[] = []): Promise<{ rowCount: number }> {
      const result = await client.query(sql, values);
      return { rowCount: result.rowCount ?? 0 };
    },
    async exec(sql: string): Promise<void> {
      await client.query(sql);
    },
  };
}

const clientSearchPathCache = new WeakMap<pg.PoolClient, DomainSchemaName>();

async function ensureClientSearchPath(
  client: pg.PoolClient,
  schema: DomainSchemaName,
): Promise<void> {
  if (clientSearchPathCache.get(client) === schema) {
    return;
  }
  await client.query(`SET search_path TO "${schema}", public`);
  clientSearchPathCache.set(client, schema);
}

export function createSchemaDatabase(
  pool: pg.Pool,
  schema: DomainSchemaName,
): SchemaDatabase {
  const setLocalSearchPathSql = `SET LOCAL search_path TO "${schema}", public`;

  const runSingle = async <T>(fn: (q: SchemaQueryable) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    const queryable = makeClientQueryable(client);
    try {
      await ensureClientSearchPath(client, schema);
      return await fn(queryable);
    } catch (error) {
      // Clear cached search_path on errors that might invalidate or reset the session state.
      clientSearchPathCache.delete(client);
      throw error;
    } finally {
      client.release();
    }
  };

  const runScoped = async <T>(fn: (tx: SchemaQueryable, client: pg.PoolClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    const queryable = makeClientQueryable(client);
    try {
      await client.query("BEGIN");
      await client.query(setLocalSearchPathSql);
      const result = await fn(queryable, client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      clientSearchPathCache.delete(client);
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };

  return {
    dialect: "postgresql",
    schema,
    query<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      values: unknown[] = [],
    ): Promise<T[]> {
      return runSingle((q) => q.query<T>(sql, values));
    },
    queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      values: unknown[] = [],
    ): Promise<T | undefined> {
      return runSingle((q) => q.queryOne<T>(sql, values));
    },
    execute(sql: string, values: unknown[] = []): Promise<{ rowCount: number }> {
      return runSingle((q) => q.execute(sql, values));
    },
    exec(sql: string): Promise<void> {
      return runSingle((q) => q.exec(sql));
    },
    transaction<T>(fn: (tx: SchemaQueryable, client: pg.PoolClient) => Promise<T>): Promise<T> {
      return runScoped(fn);
    },
    async close(): Promise<void> {
      // Shared pool lifecycle is managed by DatabaseContext.
    },
  };
}

export async function addColumnIfMissing(
  database: SchemaQueryable,
  table: string,
  column: string,
  definition: string,
): Promise<void> {
  await database.exec(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${definition}`);
}
