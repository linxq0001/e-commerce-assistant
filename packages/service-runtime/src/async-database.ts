import type { Pool, PoolClient } from "pg";
import {
  resolvePostgresConnectionConfig,
  type DatabaseConnectionMode,
} from "./database-config.js";
import {
  createRemoteHttpServiceDatabase,
  resolveRemoteHttpDbConfig,
} from "./http-db-rpc.js";
import { normalizeCapabilities } from "./job-queue.js";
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

export interface ActiveWorkerInfo {
  workerId: string;
  heartbeatAt: string;
  capabilities: string[];
  hostname: string | null;
  serviceName: string | null;
}

export interface RegisteredWorkerInfo extends ActiveWorkerInfo {
  online: boolean;
}

export async function migrateAsyncLocalService(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
  migrate?: (database: AsyncServiceDatabase) => Promise<void> | void,
): Promise<void> {
  const database = await openAsyncServiceDatabaseWithMode(
    definition,
    options,
    "migrate",
    migrate,
  );
  await database.close();
}

export async function openAsyncServiceDatabase(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
  migrate?: (database: AsyncServiceDatabase) => Promise<void> | void,
): Promise<AsyncServiceDatabase> {
  return openAsyncServiceDatabaseWithMode(definition, options, "runtime", migrate);
}

async function openAsyncServiceDatabaseWithMode(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
  mode: DatabaseConnectionMode,
  migrate?: (database: AsyncServiceDatabase) => Promise<void> | void,
): Promise<AsyncServiceDatabase> {
  if (mode === "runtime" && !options.databaseUrl?.trim()) {
    const remoteConfig = resolveRemoteHttpDbConfig(definition, process.env);
    if (remoteConfig) {
      const remoteDb = createRemoteHttpServiceDatabase(remoteConfig);
      console.info(JSON.stringify({
        event: "service_database_ready",
        service: definition.serviceName,
        dialect: "postgresql",
        mode: "remote-http",
        target: remoteConfig.target,
        sourceEnv: remoteConfig.sourceEnv,
      }));
      return remoteDb;
    }
  }

  const config = resolvePostgresConnectionConfig(definition, options, process.env, mode);
  const { Pool: PgPool } = await import("pg");
  const pool = new PgPool({
    connectionString: config.sanitizedConnectionString,
    max: config.isTestDatabase ? 2 : 10,
    ...(config.isTestDatabase ? { idleTimeoutMillis: 500, allowExitOnIdle: true } : {}),
    ...(config.isSessionPooler && mode === "runtime" && !config.isTestDatabase
      ? { min: 1, idleTimeoutMillis: 60_000 }
      : {}),
    ...(config.ssl ? { ssl: config.ssl } : {}),
    ...(config.schema && !config.isTransactionPooler
      ? { options: `-c search_path=${config.schema},public` }
      : {}),
  });
  pool.on("error", (error) => {
    console.error(JSON.stringify({
      event: "postgres_pool_error",
      service: definition.serviceName,
      message: error.message,
    }));
  });

  const poolerSchema = config.isTransactionPooler ? config.schema : undefined;
  const poolDb = createPostgresPoolDatabase(pool, poolerSchema);
  const skipStartupMigrations =
    mode === "runtime"
    && (process.env.SKIP_STARTUP_MIGRATIONS?.trim().toLowerCase() === "true");

  if (!skipStartupMigrations) {
    const migrationLockKey = `migration:${config.schema ?? "public"}:${definition.serviceName}`;
    const migrationClient = await pool.connect();
    let migrating = true;
    try {
      if (config.isTransactionPooler) {
        // PgBouncer transaction pooling does not support session-level advisory locks.
        // Run schema initialization and migrations inside a transaction with an xact lock.
        await migrationClient.query("BEGIN");
        try {
          await migrationClient.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
            migrationLockKey,
          ]);
          if (config.schema) {
            await migrationClient.query(`CREATE SCHEMA IF NOT EXISTS "${config.schema}"`);
            await migrationClient.query(`SET LOCAL search_path TO "${config.schema}", public`);
          }
          const migrationDb = wrapPostgresMigrationDatabase(
            migrationClient,
            poolDb,
            () => migrating,
            true,
          );
          await initializeAsyncDatabase(migrationDb);
          await migrate?.(migrationDb);
          await migrationClient.query("COMMIT");
        } catch (error) {
          await migrationClient.query("ROLLBACK").catch(() => undefined);
          throw error;
        } finally {
          migrating = false;
        }
      } else {
        await migrationClient.query("SELECT pg_advisory_lock(hashtext($1))", [
          migrationLockKey,
        ]);
        try {
          if (config.schema) {
            await migrationClient.query(`CREATE SCHEMA IF NOT EXISTS "${config.schema}"`);
            await migrationClient.query(`SET search_path TO "${config.schema}", public`);
          }
          const migrationDb = wrapPostgresMigrationDatabase(
            migrationClient,
            poolDb,
            () => migrating,
            false,
          );
          await initializeAsyncDatabase(migrationDb);
          await migrate?.(migrationDb);
        } finally {
          migrating = false;
          await migrationClient.query("SELECT pg_advisory_unlock(hashtext($1))", [
            migrationLockKey,
          ]);
        }
      }
    } finally {
      migrationClient.release();
    }
  }

  console.info(JSON.stringify({
    event: "service_database_ready",
    service: definition.serviceName,
    dialect: "postgresql",
    mode: mode === "migrate" ? "migrate" : "async",
    target: describeDatabaseTarget(config.connectionString),
    sourceEnv: config.sourceEnv,
    ...(config.schema ? { schema: config.schema } : {}),
    ...(config.isTransactionPooler ? { pooler: "transaction" } : {}),
  }));

  return poolDb;
}

function createPostgresPoolDatabase(
  pool: Pool,
  poolerSchema?: string,
): AsyncServiceDatabase {
  const queryable = poolerSchema
    ? makePoolerScopedQueryable(pool, poolerSchema)
    : makePoolQueryable(pool);
  return {
    dialect: "postgresql",
    ...queryable,
    async transaction<T>(fn: (tx: AsyncDatabaseQueryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      const tx = makePoolQueryable(client);
      try {
        await client.query("BEGIN");
        if (poolerSchema) {
          await client.query(`SET LOCAL search_path TO "${poolerSchema}", public`);
        }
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

function makePoolerScopedQueryable(pool: Pool, schema: string): AsyncDatabaseQueryable {
  const runScoped = async <T>(
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL search_path TO "${schema}", public`);
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };

  return {
    query: <T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      values: unknown[] = [],
    ) =>
      runScoped(async (client) => {
        const result = await client.query(sql, values);
        return result.rows as T[];
      }),
    queryOne: <T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      values: unknown[] = [],
    ) =>
      runScoped(async (client) => {
        const result = await client.query(sql, values);
        return result.rows[0] as T | undefined;
      }),
    execute: (sql: string, values: unknown[] = []) =>
      runScoped(async (client) => {
        const result = await client.query(sql, values);
        return { rowCount: result.rowCount ?? 0 };
      }),
    exec: (sql: string) =>
      runScoped(async (client) => {
        await client.query(sql);
      }),
  };
}

export function wrapPostgresMigrationDatabase(
  client: PoolClient,
  poolDb: AsyncServiceDatabase,
  isMigrating: () => boolean,
  inOuterTransaction = false,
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
      if (inOuterTransaction) {
        const savepoint = `sp_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
        await client.query(`SAVEPOINT ${savepoint}`);
        try {
          const result = await fn(clientQueryable);
          await client.query(`RELEASE SAVEPOINT ${savepoint}`);
          return result;
        } catch (error) {
          await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`).catch(() => undefined);
          throw error;
        }
      }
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
    ALTER TABLE persisted_jobs ADD COLUMN IF NOT EXISTS required_capabilities_json TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE persisted_jobs ADD COLUMN IF NOT EXISTS claimed_by TEXT;
    ALTER TABLE persisted_jobs ADD COLUMN IF NOT EXISTS claimed_at TEXT;
    ALTER TABLE persisted_jobs ADD COLUMN IF NOT EXISTS checkpoint_json TEXT;
    ALTER TABLE persisted_jobs ADD COLUMN IF NOT EXISTS result_json TEXT;
    ALTER TABLE persisted_jobs ADD COLUMN IF NOT EXISTS error_message TEXT;
    CREATE INDEX IF NOT EXISTS idx_persisted_jobs_status_created
      ON persisted_jobs (status, created_at);

    CREATE TABLE IF NOT EXISTS worker_state (
      worker_id TEXT PRIMARY KEY,
      heartbeat_at TEXT NOT NULL
    );
    ALTER TABLE worker_state ADD COLUMN IF NOT EXISTS capabilities_json TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE worker_state ADD COLUMN IF NOT EXISTS hostname TEXT;
    ALTER TABLE worker_state ADD COLUMN IF NOT EXISTS service_name TEXT;

    INSERT INTO schema_migrations (version, applied_at)
    VALUES (1, CURRENT_TIMESTAMP)
    ON CONFLICT (version) DO NOTHING;
  `);
}

export async function listRegisteredWorkers(
  database: AsyncDatabaseQueryable,
  maxAgeMs = 15_000,
): Promise<RegisteredWorkerInfo[]> {
  const rows = await database.query<{
    workerId: string;
    heartbeatAt: string;
    capabilitiesJson: string | null;
    hostname: string | null;
    serviceName: string | null;
  }>(`
    SELECT
      worker_id AS "workerId",
      heartbeat_at AS "heartbeatAt",
      capabilities_json AS "capabilitiesJson",
      hostname,
      service_name AS "serviceName"
    FROM worker_state
    ORDER BY worker_id ASC
  `);

  const now = Date.now();
  return rows.map((row) => {
    const parsed = Date.parse(row.heartbeatAt);
    const online = Number.isFinite(parsed) && now - parsed <= maxAgeMs;
    let capabilities: string[] = [];
    if (row.capabilitiesJson) {
      try {
        const parsedCaps = JSON.parse(row.capabilitiesJson);
        if (Array.isArray(parsedCaps)) {
          capabilities = normalizeCapabilities(parsedCaps.map(String));
        }
      } catch {
        capabilities = [];
      }
    }
    return {
      workerId: row.workerId,
      heartbeatAt: row.heartbeatAt,
      capabilities,
      hostname: row.hostname ?? null,
      serviceName: row.serviceName ?? null,
      online,
    };
  });
}

export async function listActiveWorkers(
  database: AsyncDatabaseQueryable,
  maxAgeMs = 15_000,
): Promise<ActiveWorkerInfo[]> {
  const workers = await listRegisteredWorkers(database, maxAgeMs);
  return workers
    .filter((worker) => worker.online)
    .map(({ online: _online, ...worker }) => worker);
}

export async function getAsyncWorkerStatus(
  database: AsyncDatabaseQueryable,
): Promise<"configured" | "ready"> {
  const active = await listActiveWorkers(database, 15_000);
  return active.length > 0 ? "ready" : "configured";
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
