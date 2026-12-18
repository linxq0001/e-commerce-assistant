import { randomUUID } from "node:crypto";
import { addAsyncColumnIfMissing, type AsyncServiceDatabase } from "@commerce/service-runtime";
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

export async function migrateStoreRecoveries(database: AsyncServiceDatabase): Promise<void> {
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
  await addAsyncColumnIfMissing(
    database,
    "store_connection_recoveries",
    "reopen_requested",
    "INTEGER NOT NULL DEFAULT 1",
  );
  // 一家店铺同时只有一条进行中的恢复：重复点击重新登录只会复用同一条记录。
  await database.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS store_connection_recoveries_active_unique
      ON store_connection_recoveries(store_id) WHERE ended_at IS NULL;
    CREATE INDEX IF NOT EXISTS store_connection_recoveries_due_idx
      ON store_connection_recoveries(ended_at, next_check_at);
  `);
}

export async function startStoreConnectionRecovery(
  database: AsyncServiceDatabase,
  storeId: string,
  now: Date,
): Promise<{ recovery: StoreConnectionRecovery; reused: boolean }> {
  // 不存在的店铺要按 404 返回，而不是给一条永远检查不了的恢复记录。
  await getStore(database, storeId);
  const timestamp = now.toISOString();
  const active = await findActiveStoreConnectionRecovery(database, storeId);
  if (active) {
    // 再次发起登录时保持同一条恢复记录幂等，但要求下一次检查立即执行并在窗口被关闭时重开。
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
    // 并发发起时唯一索引会拦住第二条；复用先到的那条即可。
    const concurrent = await findActiveStoreConnectionRecovery(database, storeId);
    if (concurrent) return { recovery: concurrent, reused: true };
    throw error;
  }
  const recovery = (await findActiveStoreConnectionRecovery(database, storeId))!;
  await recordRecoveryEvent(database, recovery, "store_connection_recovery_started", timestamp);
  return { recovery, reused: false };
}

export async function getStoreConnectionRecovery(
  database: AsyncServiceDatabase,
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
  database: AsyncServiceDatabase,
): Promise<StoreConnectionRecovery[]> {
  return await database.query<StoreConnectionRecovery & Record<string, unknown>>(`
    SELECT ${recoveryColumns} FROM store_connection_recoveries
    WHERE ended_at IS NULL
  `);
}

/**
 * 店铺管理页展示的恢复投影：除了进行中的恢复外，也保留最近一次因超时、换绑或提供方切换而停止的
 * `needs_attention` 记录，避免 5 分钟过期或换绑后提示在界面上无声消失。
 */
export async function listDisplayableStoreConnectionRecoveries(
  database: AsyncServiceDatabase,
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
  database: AsyncServiceDatabase,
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
  database: AsyncServiceDatabase,
  storeId: string,
  now: Date,
): Promise<StoreConnectionRecovery | undefined> {
  const active = await findActiveStoreConnectionRecovery(database, storeId);
  if (!active) return undefined;
  const timestamp = now.toISOString();
  await endRecovery(database, active, "cancelled", "recovery_cancelled", timestamp);
  return await getStoreConnectionRecovery(database, storeId);
}

/**
 * 店铺被删除、紫鸟绑定被替换或浏览器提供方被换掉时，旧恢复不能再认这个窗口。
 */
export async function stopStoreConnectionRecovery(
  database: AsyncServiceDatabase,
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
  database: AsyncServiceDatabase,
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
  // 恢复已经被取消或已经结束时，迟到的检查结果不能把它复活。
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
        outcome.status, outcome.detailCode ?? null, attempts, timestamp,
        new Date(now.getTime() + delayMs).toISOString(), timestamp, recoveryId,
      ],
    );
  }
  const recovery = await database.queryOne<StoreConnectionRecovery & Record<string, unknown>>(
    `SELECT ${recoveryColumns} FROM store_connection_recoveries WHERE recovery_id = $1`,
    [recoveryId],
  );
  if (recovery) {
    // 店铺服务是店铺连接状态的唯一权威来源，恢复结果必须落到 stores 上。
    const connectionStatus = connectionStatusFor(outcome.status);
    try {
      if (connectionStatus) await setStoreConnectionStatus(database, recovery.storeId, connectionStatus);
    } catch (error) {
      // 店铺刚好在这条检查结束后被删除时忽略即可，恢复记录已经随店铺级联删除。
      if (!(error instanceof StoreRequestError && error.code === "not_found")) throw error;
    }
    await recordRecoveryEvent(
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

export type DueStoreConnectionRecovery = StoreConnectionRecovery & {
  reopenRequested?: number | boolean;
};

export async function dueStoreConnectionRecoveries(
  database: AsyncServiceDatabase,
  now: Date,
  limit: number,
): Promise<DueStoreConnectionRecovery[]> {
  const rowOrder = "ctid";
  // 连接成功、取消和换绑都会写 ended_at，所以它本身就是“还有没有未结束的恢复”。
  return await database.query<DueStoreConnectionRecovery & Record<string, unknown>>(
    `
      SELECT ${recoveryColumns}, reopen_requested AS "reopenRequested"
      FROM store_connection_recoveries
      WHERE ended_at IS NULL AND (next_check_at IS NULL OR next_check_at <= $1)
      ORDER BY updated_at, ${rowOrder} LIMIT $2
    `,
    [now.toISOString(), limit],
  );
}

const recoveryColumns = `
  recovery_id AS "recoveryId", store_id AS "storeId", status, detail_code AS "detailCode",
  attempts, last_checked_at AS "lastCheckedAt", next_check_at AS "nextCheckAt",
  created_at AS "createdAt", updated_at AS "updatedAt", ended_at AS "endedAt"`;

async function findActiveStoreConnectionRecovery(
  database: AsyncServiceDatabase,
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
  database: AsyncServiceDatabase,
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
  database: AsyncServiceDatabase,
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
      randomUUID(), recovery.recoveryId, recovery.storeId, action, recovery.status,
      detailCode ?? recovery.detailCode ?? null, timestamp,
    ],
  );
}

export interface StoreConnectionRecoveryDependencies {
  /** 数据库由服务容器在迁移阶段交付，所以这里用取值函数而不是实例。 */
  database: () => AsyncServiceDatabase | undefined;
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
        const due = await dueStoreConnectionRecoveries(database, dependencies.now(), batchSize);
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
  recovery: DueStoreConnectionRecovery,
  checkTimeoutMs: number,
  backoff: RecoveryBackoff,
): Promise<void> {
  const now = dependencies.now();
  const database = dependencies.database();
  if (!database) return;
  if (now.getTime() - Date.parse(recovery.createdAt) >= 5 * 60_000) {
    await stopStoreConnectionRecovery(database, recovery.storeId, now, "connection_recovery_expired");
    return;
  }
  let resolved: { adapter: ManagedStoreBrowser; input: StoreBrowserInput };
  try {
    resolved = await dependencies.resolveBrowser(recovery.storeId);
  } catch (error) {
    await applyStoreConnectionCheck(
      database, recovery.recoveryId,
      { status: "needs_attention", detailCode: recoveryErrorCode(error, "browser_binding_required") },
      now, backoff,
    );
    return;
  }
  if (!resolved.adapter.checkConnection) {
    await applyStoreConnectionCheck(
      database, recovery.recoveryId,
      { status: "needs_attention", detailCode: "browser_action_unavailable" },
      now, backoff,
    );
    return;
  }
  let result: StoreConnectionCheck;
  try {
    result = await withCheckTimeout(
      dependencies.lanes.run(recovery.storeId, async () => {
        const current = await database.queryOne<{ recoveryId: string; reopenRequested: number | boolean }>(
          `
            SELECT recovery_id AS "recoveryId", reopen_requested AS "reopenRequested"
            FROM store_connection_recoveries
            WHERE store_id = $1 AND ended_at IS NULL LIMIT 1
          `,
          [recovery.storeId],
        );
        if (current?.recoveryId !== recovery.recoveryId) {
          return "needs_login" as const;
        }
        const shouldOpen = recovery.attempts === 0 || Boolean(current.reopenRequested) || Boolean(recovery.reopenRequested);
        return resolved.adapter.checkConnection!({ ...resolved.input, openIfMissing: shouldOpen });
      }),
      checkTimeoutMs,
    );
  } catch (error) {
    const code = error instanceof StoreRequestError && error.code === "store_proxy_unavailable"
      ? "store_proxy_unavailable"
      : recoveryErrorCode(error, "connection_check_failed");
    await applyStoreConnectionCheck(
      database, recovery.recoveryId,
      {
        status: code === "store_proxy_unavailable" ? "proxy_unavailable" : "needs_attention",
        detailCode: code,
      },
      now, backoff,
    );
    return;
  }
  await applyStoreConnectionCheck(
    database, recovery.recoveryId, recoveryOutcome(result), now, backoff, { clearReopenRequest: true },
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
