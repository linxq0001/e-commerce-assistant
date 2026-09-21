import { Worker } from "node:worker_threads";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { LocalServiceDefinition, LocalServiceExtension, LocalWorkerOptions } from "./types.js";

const bufferSize = 16 * 1024 * 1024;
const controlBytes = 20;
type SqliteCompatibleDatabase = Pick<DatabaseSync, "exec" | "prepare" | "close"> & {
  dialect: "postgresql";
};

export function isPostgresDatabase(database: DatabaseSync): boolean {
  return (database as unknown as { dialect?: string }).dialect === "postgresql";
}

export function migrateLocalService(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
  extension?: LocalServiceExtension,
): void {
  const database = openServiceDatabase(definition, options, extension?.migrateDatabase);
  database.close();
}

export function openServiceDatabase(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
  migrate?: (database: DatabaseSync) => void,
): DatabaseSync {
  const environmentName = `${definition.serviceName.replace(/-/g, "_").toUpperCase()}_DATABASE_URL`;
  if (!options.databaseUrl && !process.env[environmentName]) {
    // 运行库固定为 PostgreSQL（docs/adr/0019）。这个分支只服务单元测试和一次性
    // 历史数据迁移，不要在它上面增加新的运行行为或迁移步骤。
    mkdirSync(options.dataDir, { recursive: true });
    const sqlite = new DatabaseSync(join(options.dataDir, `${definition.serviceName}.sqlite`));
    sqlite.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    try { sqlite.exec("PRAGMA journal_mode = WAL;"); }
    catch (error) {
      if (!(error instanceof Error && "errcode" in error && error.errcode === 5)) throw error;
    }
    initializeDatabase(sqlite);
    runMigrationsWithConcurrencyRetry(sqlite, migrate);
    console.warn(JSON.stringify({
      event: "service_database_ready",
      service: definition.serviceName,
      dialect: "sqlite",
      path: join(options.dataDir, `${definition.serviceName}.sqlite`),
    }));
    return sqlite;
  }
  const connectionString = options.databaseUrl ?? process.env[environmentName]!;
  const database = createPostgresDatabase(connectionString);
  const migrationLockKey = `migration:${definition.serviceName}`;
  database.exec(`SELECT pg_advisory_lock(hashtext('${migrationLockKey}'))`);
  try {
    initializeDatabase(database as unknown as DatabaseSync);
    migrate?.(database as unknown as DatabaseSync);
  } finally {
    database.exec(`SELECT pg_advisory_unlock(hashtext('${migrationLockKey}'))`);
  }
  console.info(JSON.stringify({
    event: "service_database_ready",
    service: definition.serviceName,
    dialect: "postgresql",
    target: describeDatabaseTarget(connectionString),
  }));
  return database as unknown as DatabaseSync;
}

function describeDatabaseTarget(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    return `${url.host}${url.pathname}`;
  } catch {
    return "unknown";
  }
}

// The API and worker processes of one service start together and each runs the
// migrations. The add-column steps read the table shape before altering it, so
// two racing processes can both decide a column is missing. Re-running the
// migrations is safe because every step is idempotent.
function runMigrationsWithConcurrencyRetry(
  database: DatabaseSync,
  migrate?: (database: DatabaseSync) => void,
): void {
  if (!migrate) return;
  for (let attempt = 1; ; attempt += 1) {
    try {
      migrate(database);
      return;
    } catch (error) {
      const racingProcessWon = error instanceof Error &&
        /duplicate column name/i.test(error.message);
      if (!racingProcessWon || attempt >= 5) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 50);
    }
  }
}

function initializeDatabase(database: DatabaseSync): void {
  database.exec(`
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
    INSERT OR IGNORE INTO schema_migrations (version, applied_at)
    VALUES (1, CURRENT_TIMESTAMP);
  `);
}

export function getWorkerStatus(database: DatabaseSync): "configured" | "ready" {
  const row = database.prepare(`
    SELECT heartbeat_at AS heartbeatAt FROM worker_state WHERE worker_id = 'primary'
  `).get() as { heartbeatAt: string } | undefined;
  return row && Date.now() - Date.parse(row.heartbeatAt) <= 5_000 ? "ready" : "configured";
}

function createPostgresDatabase(connectionString: string): SqliteCompatibleDatabase {
  const shared = new SharedArrayBuffer(controlBytes + bufferSize);
  const control = new Int32Array(shared, 0, 5);
  const bytes = new Uint8Array(shared, controlBytes);
  Atomics.store(control, 3, -1);
  const worker = new Worker(workerSource, {
    eval: true,
    workerData: { shared, connectionString, bufferSize, controlBytes },
  });
  Atomics.wait(control, 3, -1);
  if (Atomics.load(control, 4) === 3) throwRemoteError(readPayload(control, bytes));
  let closed = false;
  let sequence = 0;

  const call = (request: Record<string, unknown>) => {
    if (closed) throw new Error("The PostgreSQL connection is closed.");
    const payload = Buffer.from(JSON.stringify(request));
    if (payload.length > bufferSize) throw new Error("PostgreSQL request exceeds the runtime buffer.");
    bytes.set(payload);
    Atomics.store(control, 1, payload.length);
    sequence += 1;
    Atomics.store(control, 0, sequence);
    Atomics.notify(control, 0);
    while (Atomics.load(control, 3) !== sequence) {
      Atomics.wait(control, 3, Atomics.load(control, 3));
    }
    const status = Atomics.load(control, 4);
    const result = readPayload(control, bytes);
    if (status === 3) throwRemoteError(result);
    return result as { rows?: Array<Record<string, unknown>>; rowCount?: number };
  };

  return {
    dialect: "postgresql",
    exec(sql: string) {
      call({ operation: "query", sql: normalizeSql(sql), values: [] });
    },
    prepare(sql: string) {
      const normalized = normalizeSql(sql, true);
      return {
        all(...values: unknown[]) {
          return call({ operation: "query", sql: normalized, values }).rows ?? [];
        },
        get(...values: unknown[]) {
          return call({ operation: "query", sql: normalized, values }).rows?.[0];
        },
        run(...values: unknown[]) {
          const result = call({ operation: "query", sql: normalized, values });
          return { changes: result.rowCount ?? 0, lastInsertRowid: 0 };
        },
      } as ReturnType<DatabaseSync["prepare"]>;
    },
    close() {
      if (closed) return;
      call({ operation: "close" });
      closed = true;
      void worker.terminate();
    },
  };
}

function readPayload(control: Int32Array, bytes: Uint8Array): unknown {
  const length = Atomics.load(control, 2);
  if (length > bufferSize) throw new Error("PostgreSQL response exceeds the runtime buffer.");
  const json = Buffer.from(bytes.subarray(0, length)).toString("utf8");
  return json ? JSON.parse(json) : undefined;
}

function throwRemoteError(value: unknown): never {
  const detail = value as { message?: string; code?: string; stack?: string };
  const error = new Error(detail?.message ?? "PostgreSQL query failed.");
  if (detail?.code) Object.assign(error, { code: detail.code });
  if (detail?.stack) Object.assign(error, { remoteStack: detail.stack });
  throw error;
}

export function normalizeSql(sql: string, placeholders = false): string {
  const statements = sql
    .replace(/PRAGMA\s+foreign_keys\s*=\s*(?:ON|OFF)\s*;?/gi, "")
    .replace(/\bBEGIN IMMEDIATE\b/gi, "BEGIN")
    .replace(/\)\s*STRICT\b/gi, ")")
    .replace(/\bBLOB\b/gi, "BYTEA")
    .replace(/\browid\b/gi, "ctid")
    // SQLite 允许 `JOIN json_each(...)` 这种没有连接条件的连接；PostgreSQL 的 JOIN
    // 必须有 ON/USING，所以先改写成等价的 CROSS JOIN，再交给下面的 json_each 转换。
    .replace(/\bJOIN\s+(?=json_each\()/gi, "CROSS JOIN ")
    .replace(/json_each\(([^,()]+),\s*'\$\.([A-Za-z0-9_]+)'\)\s+([A-Za-z_][A-Za-z0-9_]*)/gi, "jsonb_array_elements(($1::jsonb) -> '$2') AS $3(value)")
    .replace(/json_each\(([^()]+)\)\s+([A-Za-z_][A-Za-z0-9_]*)/gi, "jsonb_array_elements($1::jsonb) AS $2(value)")
    .replace(/json_extract\(([^,]+),\s*'\$\.recommended'\)/gi, "CASE WHEN ($1::jsonb ->> 'recommended')::boolean THEN 1 ELSE 0 END")
    .replace(/json_extract\(([^,]+),\s*'\$\.([A-Za-z0-9_]+)'\)/gi, "($1::jsonb ->> '$2')")
    .replace(/json_valid\(([^()]+)\)/gi, "($1 IS JSON)")
    .split(";")
    .map((statement) => {
      const trimmed = statement.trim();
      return /INSERT\s+OR\s+IGNORE\s+INTO/i.test(trimmed)
        ? `${trimmed.replace(/INSERT\s+OR\s+IGNORE\s+INTO/i, "INSERT INTO")} ON CONFLICT DO NOTHING`
        : trimmed;
    })
    .filter(Boolean)
    .join("; ");
  const pragmaTable = /^PRAGMA\s+table_info\(([^)]+)\)$/i.exec(statements);
  const pragmaIndexes = /^PRAGMA\s+index_list\(([^)]+)\)$/i.exec(statements);
  const pragmaIndexInfo = /^PRAGMA\s+index_info\(([^)]+)\)$/i.exec(statements);
  let normalized = pragmaTable
    ? `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${pragmaTable[1]!.replace(/'/g, "''")}' ORDER BY ordinal_position`
    : pragmaIndexes
      ? `SELECT indexname AS name, CASE WHEN indexdef ILIKE 'CREATE UNIQUE INDEX%' THEN 1 ELSE 0 END AS unique FROM pg_indexes WHERE schemaname = current_schema() AND tablename = '${pragmaIndexes[1]!.replace(/'/g, "''")}'`
      : pragmaIndexInfo
        ? `SELECT attribute.attname AS name FROM pg_class index_class JOIN pg_namespace namespace ON namespace.oid = index_class.relnamespace JOIN pg_index index_data ON index_data.indexrelid = index_class.oid JOIN unnest(index_data.indkey) WITH ORDINALITY AS key(attnum, position) ON true JOIN pg_attribute attribute ON attribute.attrelid = index_data.indrelid AND attribute.attnum = key.attnum WHERE namespace.nspname = current_schema() AND index_class.relname = '${pragmaIndexInfo[1]!.replace(/'/g, "''")}' ORDER BY key.position`
        : statements;
  normalized = normalized.replace(/\bAS\s+([a-z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*)/g, 'AS "$1"');
  if (placeholders) {
    let index = 0;
    normalized = normalized.replace(/\?/g, () => `$${++index}`);
    normalized = normalized.replace(/(\$\d+) IS NULL/g, "$1::text IS NULL");
  }
  return normalized;
}

const workerSource = String.raw`
  const { workerData } = require('node:worker_threads');
  const { Client } = require('pg');
  const control = new Int32Array(workerData.shared, 0, 5);
  const bytes = new Uint8Array(workerData.shared, workerData.controlBytes);
  const write = (value, status, sequence) => {
    let payload = Buffer.from(JSON.stringify(value));
    if (payload.length > workerData.bufferSize) {
      payload = Buffer.from(JSON.stringify({ message: 'PostgreSQL response exceeds the runtime buffer.', code: 'RESPONSE_TOO_LARGE' }));
      status = 3;
    }
    bytes.set(payload);
    Atomics.store(control, 2, payload.length);
    Atomics.store(control, 4, status);
    Atomics.store(control, 3, sequence);
    Atomics.notify(control, 3);
  };
  const client = new Client({ connectionString: workerData.connectionString });
  (async () => {
    try { await client.connect(); write({}, 2, 0); }
    catch (error) { write({ message: error.message, code: error.code, stack: error.stack }, 3, 0); return; }
    let sequence = 0;
    while (true) {
      while (Atomics.load(control, 0) === sequence) Atomics.wait(control, 0, sequence);
      sequence = Atomics.load(control, 0);
      const requestLength = Atomics.load(control, 1);
      const request = JSON.parse(Buffer.from(bytes.subarray(0, requestLength)).toString('utf8'));
      try {
        if (request.operation === 'close') {
          await client.end();
          write({}, 2, sequence);
          return;
        }
        const result = await client.query(request.sql, request.values);
        const finalResult = Array.isArray(result) ? result[result.length - 1] : result;
        write({ rows: finalResult.rows || [], rowCount: finalResult.rowCount || 0 }, 2, sequence);
      } catch (error) {
        write({ message: error.message + '\nSQL: ' + request.sql, code: error.code, stack: error.stack }, 3, sequence);
      }
    }
  })();
`;
