import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  LocalServiceDefinition,
  LocalServiceExtension,
  LocalWorkerOptions,
} from "./types.js";

export function migrateLocalService(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
  extension?: LocalServiceExtension,
): void {
  const database = openServiceDatabase(definition, options);
  extension?.migrateDatabase?.(database);
  database.close();
}

export function openServiceDatabase(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
): DatabaseSync {
  mkdirSync(options.dataDir, { recursive: true });
  const database = new DatabaseSync(
    join(options.dataDir, `${definition.serviceName}.sqlite`),
  );
  database.exec("PRAGMA busy_timeout = 5000;");
  try {
    database.exec("PRAGMA journal_mode = WAL;");
  } catch (error) {
    if (!isDatabaseLocked(error)) {
      throw error;
    }
  }
  database.exec("PRAGMA foreign_keys = ON;");
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS persisted_jobs (
      job_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS worker_state (
      worker_id TEXT PRIMARY KEY,
      heartbeat_at TEXT NOT NULL
    ) STRICT;

    INSERT OR IGNORE INTO schema_migrations (version, applied_at)
    VALUES (1, CURRENT_TIMESTAMP);
  `);
  return database;
}

function isDatabaseLocked(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ERR_SQLITE_ERROR" &&
    "errcode" in error && error.errcode === 5;
}

export function getWorkerStatus(
  database: DatabaseSync,
): "configured" | "ready" {
  const row = database
    .prepare(
      "SELECT heartbeat_at AS heartbeatAt FROM worker_state WHERE worker_id = 'primary'",
    )
    .get() as { heartbeatAt: string } | undefined;

  if (!row) {
    return "configured";
  }

  return Date.now() - Date.parse(row.heartbeatAt) <= 5_000
    ? "ready"
    : "configured";
}
