import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { getStore, setStoreConnectionStatus, StoreRequestError } from "./stores.js";
import type { ManagedStoreBrowser, StoreBrowserInput, StoreConnectionCheck } from "./store-browser.js";
import type { StoreLaneQueue } from "./store-lanes.js";

/**
 * 店铺连接恢复是店铺服务拥有的持久流程：运营人员发起后它一直存在，
 * 直到确认连接、明确取消、店铺被删除或紫鸟绑定被替换。
 */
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

export function migrateStoreRecoveries(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS store_connection_recoveries (
      recovery_id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      detail_code TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_checked_at TEXT,
      next_check_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ended_at TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS store_connection_recovery_events (
      event_id TEXT PRIMARY KEY,
      recovery_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      detail_code TEXT,
      occurred_at TEXT NOT NULL
    ) STRICT;
  `);
  // 一家店铺同时只有一条进行中的恢复：重复点击重新登录只会复用同一条记录。
  database.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS store_connection_recoveries_active_unique
      ON store_connection_recoveries(store_id) WHERE ended_at IS NULL;
    CREATE INDEX IF NOT EXISTS store_connection_recoveries_due_idx
      ON store_connection_recoveries(ended_at, next_check_at);
  `);
}

export function startStoreConnectionRecovery(
  database: DatabaseSync,
  storeId: string,
  now: Date,
): { recovery: StoreConnectionRecovery; reused: boolean } {
  // 不存在的店铺要按 404 返回，而不是给一条永远检查不了的恢复记录。
  getStore(database, storeId);
  const active = findActiveStoreConnectionRecovery(database, storeId);
  if (active) return { recovery: active, reused: true };
  const timestamp = now.toISOString();
  const recoveryId = randomUUID();
  try {
    database.prepare(`
      INSERT INTO store_connection_recoveries (
        recovery_id, store_id, status, attempts, next_check_at, created_at, updated_at
      ) VALUES (?, ?, 'waiting_login', 0, ?, ?, ?)
    `).run(recoveryId, storeId, timestamp, timestamp, timestamp);
  } catch (error) {
    // 并发发起时唯一索引会拦住第二条；复用先到的那条即可。
    const concurrent = findActiveStoreConnectionRecovery(database, storeId);
    if (concurrent) return { recovery: concurrent, reused: true };
    throw error;
  }
  const recovery = findActiveStoreConnectionRecovery(database, storeId)!;
  recordRecoveryEvent(database, recovery, "store_connection_recovery_started", timestamp);
  return { recovery, reused: false };
}

export function getStoreConnectionRecovery(
  database: DatabaseSync,
  storeId: string,
): StoreConnectionRecovery | undefined {
  const active = findActiveStoreConnectionRecovery(database, storeId);
  if (active) return active;
  return database.prepare(`
    SELECT ${recoveryColumns} FROM store_connection_recoveries
    WHERE store_id = ? ORDER BY updated_at DESC LIMIT 1
  `).get(storeId) as StoreConnectionRecovery | undefined;
}

export function listActiveStoreConnectionRecoveries(
  database: DatabaseSync,
): StoreConnectionRecovery[] {
  return database.prepare(`
    SELECT ${recoveryColumns} FROM store_connection_recoveries
    WHERE ended_at IS NULL
  `).all() as unknown as StoreConnectionRecovery[];
}

export function cancelStoreConnectionRecovery(
  database: DatabaseSync,
  storeId: string,
  now: Date,
): StoreConnectionRecovery | undefined {
  const active = findActiveStoreConnectionRecovery(database, storeId);
  if (!active) return undefined;
  const timestamp = now.toISOString();
  endRecovery(database, active, "cancelled", "recovery_cancelled", timestamp);
  return getStoreConnectionRecovery(database, storeId);
}

/**
 * 店铺被删除、紫鸟绑定被替换或浏览器提供方被换掉时，旧恢复不能再认这个窗口。
 */
export function stopStoreConnectionRecovery(
  database: DatabaseSync,
  storeId: string,
  now: Date,
  detailCode: string,
): StoreConnectionRecovery | undefined {
  const active = findActiveStoreConnectionRecovery(database, storeId);
  if (!active) return undefined;
  const timestamp = now.toISOString();
  endRecovery(database, active, "needs_attention", detailCode, timestamp);
  recordRecoveryEvent(database, active, "store_connection_recovery_stopped", timestamp, detailCode);
  return getStoreConnectionRecovery(database, storeId);
}

export interface ConnectionCheckOutcome {
  status: Exclude<StoreConnectionRecoveryStatus, "cancelled">;
  detailCode?: string;
}

export interface RecoveryBackoff {
  baseMs: number;
  maxMs: number;
}

export function applyStoreConnectionCheck(
  database: DatabaseSync,
  recoveryId: string,
  outcome: ConnectionCheckOutcome,
  now: Date,
  backoff: RecoveryBackoff,
): StoreConnectionRecovery | undefined {
  const row = database.prepare(
    "SELECT store_id AS storeId, attempts FROM store_connection_recoveries WHERE recovery_id = ? AND ended_at IS NULL",
  ).get(recoveryId) as { storeId: string; attempts: number } | undefined;
  // 恢复已经被取消或已经结束时，迟到的检查结果不能把它复活。
  if (!row) return undefined;
  const timestamp = now.toISOString();
  const attempts = Number(row.attempts) + 1;
  if (outcome.status === "connected") {
    database.prepare(`
      UPDATE store_connection_recoveries
      SET status = 'connected', detail_code = NULL, attempts = ?, last_checked_at = ?,
        next_check_at = NULL, updated_at = ?, ended_at = ?
      WHERE recovery_id = ? AND ended_at IS NULL
    `).run(attempts, timestamp, timestamp, timestamp, recoveryId);
  } else {
    const delayMs = Math.min(backoff.maxMs, backoff.baseMs * 2 ** Math.min(attempts - 1, 4));
    database.prepare(`
      UPDATE store_connection_recoveries
      SET status = ?, detail_code = ?, attempts = ?, last_checked_at = ?,
        next_check_at = ?, updated_at = ?
      WHERE recovery_id = ? AND ended_at IS NULL
    `).run(
      outcome.status, outcome.detailCode ?? null, attempts, timestamp,
      new Date(now.getTime() + delayMs).toISOString(), timestamp, recoveryId,
    );
  }
  const recovery = database.prepare(
    `SELECT ${recoveryColumns} FROM store_connection_recoveries WHERE recovery_id = ?`,
  ).get(recoveryId) as StoreConnectionRecovery | undefined;
  if (recovery) {
    // 店铺服务是店铺连接状态的唯一权威来源，恢复结果必须落到 stores 上。
    const connectionStatus = connectionStatusFor(outcome.status);
    try {
      if (connectionStatus) setStoreConnectionStatus(database, recovery.storeId, connectionStatus);
    } catch (error) {
      // 店铺刚好在这条检查结束后被删除时忽略即可，恢复记录已经随店铺级联删除。
      if (!(error instanceof StoreRequestError && error.code === "not_found")) throw error;
    }
    recordRecoveryEvent(
      database, recovery,
      outcome.status === "connected" ? "store_connection_recovery_connected" : "store_connection_recovery_checked",
      timestamp, outcome.detailCode,
    );
  }
  return recovery;
}

/**
 * 只有登录相关的结果才改写店铺连接状态；代理不可用或需要人工处理不是登录问题，
 * 把店铺标成 needs_login 会让运营人员去修错的东西。
 */
function connectionStatusFor(status: StoreConnectionRecoveryStatus): string | undefined {
  if (status === "connected") return "connected";
  if (status === "identity_mismatch" || status === "waiting_login") return "needs_login";
  return undefined;
}

export function dueStoreConnectionRecoveries(
  database: DatabaseSync,
  now: Date,
  limit: number,
): StoreConnectionRecovery[] {
  // 连接成功、取消和换绑都会写 ended_at，所以它本身就是“还有没有未结束的恢复”。
  return database.prepare(`
    SELECT ${recoveryColumns} FROM store_connection_recoveries
    WHERE ended_at IS NULL AND (next_check_at IS NULL OR next_check_at <= ?)
    ORDER BY updated_at, rowid LIMIT ?
  `).all(now.toISOString(), limit) as unknown as StoreConnectionRecovery[];
}

const recoveryColumns = `
  recovery_id AS recoveryId, store_id AS storeId, status, detail_code AS detailCode,
  attempts, last_checked_at AS lastCheckedAt, next_check_at AS nextCheckAt,
  created_at AS createdAt, updated_at AS updatedAt, ended_at AS endedAt`;

function findActiveStoreConnectionRecovery(
  database: DatabaseSync,
  storeId: string,
): StoreConnectionRecovery | undefined {
  return database.prepare(`
    SELECT ${recoveryColumns} FROM store_connection_recoveries
    WHERE store_id = ? AND ended_at IS NULL LIMIT 1
  `).get(storeId) as StoreConnectionRecovery | undefined;
}

function endRecovery(
  database: DatabaseSync,
  recovery: StoreConnectionRecovery,
  status: StoreConnectionRecoveryStatus,
  detailCode: string,
  timestamp: string,
): void {
  database.prepare(`
    UPDATE store_connection_recoveries
    SET status = ?, detail_code = ?, next_check_at = NULL, updated_at = ?, ended_at = ?
    WHERE recovery_id = ? AND ended_at IS NULL
  `).run(status, detailCode, timestamp, timestamp, recovery.recoveryId);
}

function recordRecoveryEvent(
  database: DatabaseSync,
  recovery: StoreConnectionRecovery,
  action: string,
  timestamp: string,
  detailCode?: string,
): void {
  database.prepare(`
    INSERT INTO store_connection_recovery_events (
      event_id, recovery_id, store_id, action, status, detail_code, occurred_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    randomUUID(), recovery.recoveryId, recovery.storeId, action, recovery.status,
    detailCode ?? recovery.detailCode ?? null, timestamp,
  );
}

export interface StoreConnectionRecoveryDependencies {
  /** 数据库由服务容器在迁移阶段交付，所以这里用取值函数而不是实例。 */
  database: () => DatabaseSync | undefined;
  lanes: StoreLaneQueue;
  now: () => Date;
  /** 解析当前生效的浏览器提供方与该店铺的绑定，供恢复流程打开正确窗口。 */
  resolveBrowser: (storeId: string) => Promise<{
    adapter: ManagedStoreBrowser;
    input: StoreBrowserInput;
  }>;
  checkTimeoutMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  batchSize?: number;
}

/** 恢复调度的可调参数子集；服务组装时用它覆盖环境变量默认值。 */
export type StoreConnectionRecoveryOptions = Partial<
  Pick<StoreConnectionRecoveryDependencies, "checkTimeoutMs" | "baseBackoffMs" | "maxBackoffMs" | "batchSize">
>;

/**
 * 后台恢复调度：每次只处理少量到期店铺，检查有超时，
 * 失败按有上限的退避重试，绝不长时间占用店铺动作通道。
 */
export function createStoreConnectionRecoveryRunner(
  dependencies: StoreConnectionRecoveryDependencies,
) {
  const checkTimeoutMs = dependencies.checkTimeoutMs
    ?? Number(process.env.STORE_CONNECTION_CHECK_TIMEOUT_MS ?? 30_000);
  const backoff: RecoveryBackoff = {
    baseMs: dependencies.baseBackoffMs
      ?? Number(process.env.STORE_CONNECTION_RECOVERY_BACKOFF_MS ?? 3_000),
    maxMs: dependencies.maxBackoffMs
      ?? Number(process.env.STORE_CONNECTION_RECOVERY_MAX_POLL_MS ?? 15_000),
  };
  const batchSize = dependencies.batchSize ?? 2;
  let running = false;
  return {
    backoff,
    async tick(): Promise<boolean> {
      if (running) return false;
      running = true;
      try {
        const database = dependencies.database();
        if (!database) return false;
        const due = dueStoreConnectionRecoveries(database, dependencies.now(), batchSize);
        for (const recovery of due) {
          await checkStoreConnectionRecovery(dependencies, recovery, checkTimeoutMs, backoff);
        }
        return due.length > 0;
      } finally {
        running = false;
      }
    },
  };
}

async function checkStoreConnectionRecovery(
  dependencies: StoreConnectionRecoveryDependencies,
  recovery: StoreConnectionRecovery,
  checkTimeoutMs: number,
  backoff: RecoveryBackoff,
): Promise<void> {
  const now = dependencies.now();
  const database = dependencies.database();
  if (!database) return;
  let resolved: { adapter: ManagedStoreBrowser; input: StoreBrowserInput };
  try {
    resolved = await dependencies.resolveBrowser(recovery.storeId);
  } catch (error) {
    applyStoreConnectionCheck(
      database, recovery.recoveryId,
      { status: "needs_attention", detailCode: recoveryErrorCode(error, "browser_binding_required") },
      now, backoff,
    );
    return;
  }
  if (!resolved.adapter.checkConnection) {
    applyStoreConnectionCheck(
      database, recovery.recoveryId,
      { status: "needs_attention", detailCode: "browser_action_unavailable" },
      now, backoff,
    );
    return;
  }
  let result: StoreConnectionCheck;
  try {
    result = await withCheckTimeout(
      dependencies.lanes.run(recovery.storeId, () => resolved.adapter.checkConnection!(resolved.input)),
      checkTimeoutMs,
    );
  } catch (error) {
    const code = error instanceof StoreRequestError && error.code === "store_proxy_unavailable"
      ? "store_proxy_unavailable"
      : recoveryErrorCode(error, "connection_check_failed");
    applyStoreConnectionCheck(
      database, recovery.recoveryId,
      {
        status: code === "store_proxy_unavailable" ? "proxy_unavailable" : "needs_attention",
        detailCode: code,
      },
      now, backoff,
    );
    return;
  }
  applyStoreConnectionCheck(
    database, recovery.recoveryId, recoveryOutcome(result), now, backoff,
  );
}

function recoveryOutcome(result: StoreConnectionCheck): ConnectionCheckOutcome {
  if (result === "connected") return { status: "connected" };
  if (result === "store_mismatch") return { status: "identity_mismatch", detailCode: "store_identity_mismatch" };
  if (result === "unavailable") return { status: "proxy_unavailable", detailCode: "store_proxy_unavailable" };
  return { status: "waiting_login", detailCode: "store_connection_needs_login" };
}

function recoveryErrorCode(error: unknown, fallback: string): string {
  return error instanceof StoreRequestError ? error.code : fallback;
}

async function withCheckTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  if (!(timeoutMs > 0)) return await work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new StoreRequestError("connection_check_timeout", "The store connection check timed out.", 409)),
          timeoutMs,
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
