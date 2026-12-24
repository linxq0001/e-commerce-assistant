import { randomUUID } from "node:crypto";
import { addColumnIfMissing, type SchemaDatabase } from "../../db/schema-db.js";
import { StoreRequestError } from "./errors.js";
import { getStore, setStoreConnectionStatus } from "./stores.js";

export const storeConnectionRecoveryStatuses = [
  "waiting_login",
  "connected",
  "identity_mismatch",
  "needs_attention",
  "proxy_unavailable",
  "cancelled",
] as const;

export type StoreConnectionRecoveryStatus = (typeof storeConnectionRecoveryStatuses)[number];

export interface StoreConnectionRecovery {
  recoveryId: string;
  storeId: string;
  status: StoreConnectionRecoveryStatus;
  detailCode: string | null;
  attempts: number;
  lastCheckedAt: string | null;
  nextCheckAt: string | null;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
}

export async function migrateStoreRecoveries(database: SchemaDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS store_connection_recoveries (
      recovery_id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      detail_code TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      reopen_requested INTEGER NOT NULL DEFAULT 1,
      last_checked_at TEXT,
      next_check_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ended_at TEXT
    );
    CREATE TABLE IF NOT EXISTS store_connection_recovery_events (
      event_id TEXT PRIMARY KEY,
      recovery_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      detail_code TEXT,
      occurred_at TEXT NOT NULL
    );
  `);
  await addColumnIfMissing(
    database,
    "store_connection_recoveries",
    "reopen_requested",
    "INTEGER NOT NULL DEFAULT 1",
  );
  await database.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS store_connection_recoveries_active_unique
      ON store_connection_recoveries(store_id) WHERE ended_at IS NULL;
    CREATE INDEX IF NOT EXISTS store_connection_recoveries_due_idx
      ON store_connection_recoveries(ended_at, next_check_at);
  `);
}

export async function startStoreConnectionRecovery(
  database: SchemaDatabase,
  storeId: string,
  now: Date,
): Promise<{ recovery: StoreConnectionRecovery; reused: boolean }> {
  await getStore(database, storeId);
  const timestamp = now.toISOString();
  const active = await findActiveStoreConnectionRecovery(database, storeId);
  if (active) {
    await database.execute(
      `
        UPDATE store_connection_recoveries
        SET reopen_requested = 1, next_check_at = $1, updated_at = $2
        WHERE recovery_id = $3 AND ended_at IS NULL
      `,
      [timestamp, timestamp, active.recoveryId],
    );
    const refreshed = await findActiveStoreConnectionRecovery(database, storeId);
    return { recovery: refreshed ?? active, reused: true };
  }
  const recoveryId = randomUUID();
  try {
    await database.execute(
      `
        INSERT INTO store_connection_recoveries (
          recovery_id, store_id, status, attempts, reopen_requested, next_check_at, created_at, updated_at
        ) VALUES ($1, $2, 'waiting_login', 0, 1, $3, $4, $5)
      `,
      [recoveryId, storeId, timestamp, timestamp, timestamp],
    );
  } catch (error) {
    const concurrent = await findActiveStoreConnectionRecovery(database, storeId);
    if (concurrent) return { recovery: concurrent, reused: true };
    throw error;
  }
  const recovery = (await findActiveStoreConnectionRecovery(database, storeId))!;
  await recordRecoveryEvent(database, recovery, "store_connection_recovery_started", timestamp);
  return { recovery, reused: false };
}

export async function getStoreConnectionRecovery(
  database: SchemaDatabase,
  storeId: string,
): Promise<StoreConnectionRecovery | undefined> {
  const active = await findActiveStoreConnectionRecovery(database, storeId);
  if (active) return active;
  return await database.queryOne<StoreConnectionRecovery & Record<string, unknown>>(
    `
      SELECT ${recoveryColumns} FROM store_connection_recoveries
      WHERE store_id = $1 ORDER BY updated_at DESC LIMIT 1
    `,
    [storeId],
  );
}

export async function listActiveStoreConnectionRecoveries(
  database: SchemaDatabase,
): Promise<StoreConnectionRecovery[]> {
  return await database.query<StoreConnectionRecovery & Record<string, unknown>>(`
    SELECT ${recoveryColumns} FROM store_connection_recoveries
    WHERE ended_at IS NULL
  `);
}

export async function listDisplayableStoreConnectionRecoveries(
  database: SchemaDatabase,
): Promise<StoreConnectionRecovery[]> {
  const active = await listActiveStoreConnectionRecoveries(database);
  const activeStoreIds = new Set(active.map((item) => item.storeId));
  const stopped = await database.query<StoreConnectionRecovery & Record<string, unknown>>(`
    SELECT ${recoveryColumns} FROM store_connection_recoveries r
    WHERE r.ended_at IS NOT NULL
      AND r.status = 'needs_attention'
      AND NOT EXISTS (
        SELECT 1 FROM store_connection_recoveries newer
        WHERE newer.store_id = r.store_id
          AND (newer.updated_at > r.updated_at
            OR (newer.updated_at = r.updated_at AND newer.recovery_id > r.recovery_id))
      )
  `);
  return [
    ...active,
    ...stopped.filter((item) => !activeStoreIds.has(item.storeId)),
  ];
}

export async function nudgeActiveStoreConnectionRecovery(
  database: SchemaDatabase,
  storeId: string,
  now: Date,
): Promise<boolean> {
  const timestamp = now.toISOString();
  const result = await database.execute(
    `
      UPDATE store_connection_recoveries
      SET reopen_requested = 1, next_check_at = $1, updated_at = $2
      WHERE store_id = $3 AND ended_at IS NULL
    `,
    [timestamp, timestamp, storeId],
  );
  return result.rowCount > 0;
}

export async function cancelStoreConnectionRecovery(
  database: SchemaDatabase,
  storeId: string,
  now: Date,
): Promise<StoreConnectionRecovery | undefined> {
  const active = await findActiveStoreConnectionRecovery(database, storeId);
  if (!active) return undefined;
  const timestamp = now.toISOString();
  await endRecovery(database, active, "cancelled", "recovery_cancelled", timestamp);
  return await getStoreConnectionRecovery(database, storeId);
}

export async function stopStoreConnectionRecovery(
  database: SchemaDatabase,
  storeId: string,
  now: Date,
  detailCode: string,
): Promise<StoreConnectionRecovery | undefined> {
  const active = await findActiveStoreConnectionRecovery(database, storeId);
  if (!active) return undefined;
  const timestamp = now.toISOString();
  await endRecovery(database, active, "needs_attention", detailCode, timestamp);
  await recordRecoveryEvent(database, active, "store_connection_recovery_stopped", timestamp, detailCode);
  return await getStoreConnectionRecovery(database, storeId);
}

export interface ConnectionCheckOutcome {
  status: Exclude<StoreConnectionRecoveryStatus, "cancelled">;
  detailCode?: string;
}

export interface RecoveryBackoff {
  baseMs: number;
  maxMs: number;
}

export async function applyStoreConnectionCheck(
  database: SchemaDatabase,
  recoveryId: string,
  outcome: ConnectionCheckOutcome,
  now: Date,
  backoff: RecoveryBackoff,
  options: { clearReopenRequest?: boolean } = {},
): Promise<StoreConnectionRecovery | undefined> {
  const row = await database.queryOne<{ storeId: string; attempts: number }>(
    `SELECT store_id AS "storeId", attempts FROM store_connection_recoveries WHERE recovery_id = $1 AND ended_at IS NULL`,
    [recoveryId],
  );
  if (!row) return undefined;
  const timestamp = now.toISOString();
  const attempts = Number(row.attempts) + 1;
  if (outcome.status === "connected") {
    await database.execute(
      `
        UPDATE store_connection_recoveries
        SET status = 'connected', detail_code = NULL, attempts = $1, reopen_requested = 0,
          last_checked_at = $2, next_check_at = NULL, updated_at = $3, ended_at = $4
        WHERE recovery_id = $5 AND ended_at IS NULL
      `,
      [attempts, timestamp, timestamp, timestamp, recoveryId],
    );
  } else {
    const delayMs = Math.min(backoff.maxMs, backoff.baseMs * 2 ** Math.min(attempts - 1, 4));
    const clearReopenSql = options.clearReopenRequest ? ", reopen_requested = 0" : "";
    await database.execute(
      `
        UPDATE store_connection_recoveries
        SET status = $1, detail_code = $2, attempts = $3, last_checked_at = $4,
          next_check_at = $5, updated_at = $6${clearReopenSql}
        WHERE recovery_id = $7 AND ended_at IS NULL
      `,
      [
        outcome.status,
        outcome.detailCode ?? null,
        attempts,
        timestamp,
        new Date(now.getTime() + delayMs).toISOString(),
        timestamp,
        recoveryId,
      ],
    );
  }
  const recovery = await database.queryOne<StoreConnectionRecovery & Record<string, unknown>>(
    `SELECT ${recoveryColumns} FROM store_connection_recoveries WHERE recovery_id = $1`,
    [recoveryId],
  );
  if (recovery) {
    const connectionStatus = connectionStatusFor(outcome.status);
    try {
      if (connectionStatus) await setStoreConnectionStatus(database, recovery.storeId, connectionStatus);
    } catch (error) {
      if (!(error instanceof StoreRequestError && error.code === "not_found")) throw error;
    }
    await recordRecoveryEvent(
      database,
      recovery,
      outcome.status === "connected" ? "store_connection_recovery_connected" : "store_connection_recovery_checked",
      timestamp,
      outcome.detailCode,
    );
  }
  return recovery;
}

function connectionStatusFor(status: StoreConnectionRecoveryStatus): string | undefined {
  if (status === "connected") return "connected";
  if (status === "identity_mismatch" || status === "waiting_login") return "needs_login";
  return undefined;
}

export type DueStoreConnectionRecovery = StoreConnectionRecovery & {
  reopenRequested?: number | boolean;
};

export async function dueStoreConnectionRecoveries(
  database: SchemaDatabase,
  now: Date,
  limit: number,
): Promise<DueStoreConnectionRecovery[]> {
  return await database.query<DueStoreConnectionRecovery & Record<string, unknown>>(
    `
      SELECT ${recoveryColumns}, reopen_requested AS "reopenRequested"
      FROM store_connection_recoveries
      WHERE ended_at IS NULL AND (next_check_at IS NULL OR next_check_at <= $1)
      ORDER BY updated_at, ctid LIMIT $2
    `,
    [now.toISOString(), limit],
  );
}

const recoveryColumns = `
  recovery_id AS "recoveryId", store_id AS "storeId", status, detail_code AS "detailCode",
  attempts, last_checked_at AS "lastCheckedAt", next_check_at AS "nextCheckAt",
  created_at AS "createdAt", updated_at AS "updatedAt", ended_at AS "endedAt"`;

async function findActiveStoreConnectionRecovery(
  database: SchemaDatabase,
  storeId: string,
): Promise<StoreConnectionRecovery | undefined> {
  return await database.queryOne<StoreConnectionRecovery & Record<string, unknown>>(
    `
      SELECT ${recoveryColumns} FROM store_connection_recoveries
      WHERE store_id = $1 AND ended_at IS NULL LIMIT 1
    `,
    [storeId],
  );
}

async function endRecovery(
  database: SchemaDatabase,
  recovery: StoreConnectionRecovery,
  status: StoreConnectionRecoveryStatus,
  detailCode: string,
  timestamp: string,
): Promise<void> {
  await database.execute(
    `
      UPDATE store_connection_recoveries
      SET status = $1, detail_code = $2, next_check_at = NULL, updated_at = $3, ended_at = $4
      WHERE recovery_id = $5 AND ended_at IS NULL
    `,
    [status, detailCode, timestamp, timestamp, recovery.recoveryId],
  );
}

async function recordRecoveryEvent(
  database: SchemaDatabase,
  recovery: StoreConnectionRecovery,
  action: string,
  timestamp: string,
  detailCode?: string,
): Promise<void> {
  await database.execute(
    `
      INSERT INTO store_connection_recovery_events (
        event_id, recovery_id, store_id, action, status, detail_code, occurred_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    `,
    [
      randomUUID(),
      recovery.recoveryId,
      recovery.storeId,
      action,
      recovery.status,
      detailCode ?? recovery.detailCode ?? null,
      timestamp,
    ],
  );
}
