import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type { Pool, PoolClient } from "pg";
import type { LocalServiceDefinition, LocalWorkerOptions } from "./types.js";

export interface AsyncDatabaseQueryable {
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

export interface AsyncServiceDatabase extends AsyncDatabaseQueryable {
  readonly dialect: "postgresql";
  transaction<T>(fn: (tx: AsyncDatabaseQueryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function migrateAsyncLocalService(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
  migrate?: (database: AsyncServiceDatabase) => Promise<void> | void,
): Promise<void> {
  const database = await openAsyncServiceDatabase(definition, options, migrate);
  await database.close();
}

export async function openAsyncServiceDatabase(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
  migrate?: (database: AsyncServiceDatabase) => Promise<void> | void,
): Promise<AsyncServiceDatabase> {
  const environmentName = `${definition.serviceName.replace(/-/g, "_").toUpperCase()}_DATABASE_URL`;
  const explicitUrl = options.databaseUrl ?? process.env[environmentName];
  const testPostgresUrl = !explicitUrl ? process.env.COMMERCE_TEST_POSTGRES_URL : undefined;
  const connectionString = explicitUrl ?? testPostgresUrl;
  if (!connectionString) {
    throw new Error(
      `Missing PostgreSQL connection string: set ${environmentName} or pass options.databaseUrl.`,
    );
  }

  const schema = testPostgresUrl
    ? buildTestSchemaName(definition.serviceName, options.dataDir)
    : undefined;
  const { Pool: PgPool } = await import("pg");
  const pool = new PgPool({
    connectionString,
    max: testPostgresUrl ? 2 : 10,
    ...(testPostgresUrl ? { idleTimeoutMillis: 500, allowExitOnIdle: true } : {}),
    ...(schema ? { options: `-c search_path=${schema},public` } : {}),
  });
  pool.on("error", (error) => {
    console.error(JSON.stringify({
      event: "postgres_pool_error",
      service: definition.serviceName,
      message: error.message,
    }));
  });

  const poolDb = createPostgresPoolDatabase(pool);
  const migrationLockKey = `migration:${schema ?? "public"}:${definition.serviceName}`;
  const migrationClient = await pool.connect();
  let migrating = true;
  try {
    await migrationClient.query("SELECT pg_advisory_lock(hashtext($1))", [migrationLockKey]);
    try {
      if (schema) {
        await migrationClient.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
        await migrationClient.query(`SET search_path TO "${schema}", public`);
      }
      const migrationDb = wrapPostgresMigrationDatabase(migrationClient, poolDb, () => migrating);
      await initializeAsyncDatabase(migrationDb);
      await migrate?.(migrationDb);
    } finally {
      migrating = false;
      await migrationClient.query("SELECT pg_advisory_unlock(hashtext($1))", [migrationLockKey]);
    }
  } finally {
    migrationClient.release();
  }

  console.info(JSON.stringify({
    event: "service_database_ready",
    service: definition.serviceName,
    dialect: "postgresql",
    mode: "async",
    target: describeDatabaseTarget(connectionString),
    ...(schema ? { schema } : {}),
  }));

  return poolDb;
}

function buildTestSchemaName(serviceName: string, dataDir: string): string {
  const hash = createHash("sha256")
    .update(`${serviceName}:${resolve(dataDir)}`)
    .digest("hex")
    .slice(0, 20);
  return `t_${hash}`;
}

function createPostgresPoolDatabase(pool: Pool): AsyncServiceDatabase {
  const queryable = makePoolQueryable(pool);
  return {
    dialect: "postgresql",
    ...queryable,
    async transaction<T>(fn: (tx: AsyncDatabaseQueryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      const tx = makePoolQueryable(client);
      try {
        await client.query("BEGIN");
        const result = await fn(tx);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}

export function wrapPostgresMigrationDatabase(
  client: PoolClient,
  poolDb: AsyncServiceDatabase,
  isMigrating: () => boolean,
): AsyncServiceDatabase {
  const clientQueryable = makePoolQueryable(client);
  const active = (): AsyncDatabaseQueryable => (isMigrating() ? clientQueryable : poolDb);
  return {
    dialect: "postgresql",
    query: (sql, values) => active().query(sql, values),
    queryOne: (sql, values) => active().queryOne(sql, values),
    execute: (sql, values) => active().execute(sql, values),
    exec: (sql) => active().exec(sql),
    async transaction<T>(fn: (tx: AsyncDatabaseQueryable) => Promise<T>): Promise<T> {
      if (!isMigrating()) return poolDb.transaction(fn);
      await client.query("BEGIN");
      try {
        const result = await fn(clientQueryable);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    },
    close: () => poolDb.close(),
  };
}

function makePoolQueryable(runner: Pick<Pool, "query">): AsyncDatabaseQueryable {
  return {
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      values: unknown[] = [],
    ): Promise<T[]> {
      const result = await runner.query(sql, values);
      return result.rows as T[];
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      values: unknown[] = [],
    ): Promise<T | undefined> {
      const result = await runner.query(sql, values);
      return result.rows[0] as T | undefined;
    },
    async execute(sql: string, values: unknown[] = []): Promise<{ rowCount: number }> {
      const result = await runner.query(sql, values);
      return { rowCount: result.rowCount ?? 0 };
    },
    async exec(sql: string): Promise<void> {
      await runner.query(sql);
    },
  };
}

async function initializeAsyncDatabase(database: AsyncDatabaseQueryable): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS persisted_jobs (
      job_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS worker_state (
      worker_id TEXT PRIMARY KEY,
      heartbeat_at TEXT NOT NULL
    );
    INSERT INTO schema_migrations (version, applied_at)
    VALUES (1, CURRENT_TIMESTAMP)
    ON CONFLICT (version) DO NOTHING;
  `);
}

export async function getAsyncWorkerStatus(
  database: AsyncDatabaseQueryable,
): Promise<"configured" | "ready"> {
  const row = await database.queryOne<{ heartbeatAt: string }>(`
    SELECT heartbeat_at AS "heartbeatAt" FROM worker_state WHERE worker_id = 'primary'
  `);
  return row && Date.now() - Date.parse(row.heartbeatAt) <= 5_000 ? "ready" : "configured";
}

export async function addAsyncColumnIfMissing(
  database: AsyncServiceDatabase,
  table: string,
  column: string,
  definition: string,
): Promise<void> {
  await database.exec(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${definition}`);
}

function describeDatabaseTarget(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    return `${url.host}${url.pathname}`;
  } catch {
    return "unknown";
  }
}
