import type { DatabaseSync } from "node:sqlite";
import { isPostgresDatabase } from "@commerce/service-runtime/service-database";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import { settlePendingPublicationControls } from "./publication-control.js";
import { claimLeaseMs } from "./publication-lifecycle.js";
import type { StoreConnectionRecoveryBoundary } from "./store-service-client.js";

/**
 * 等待店铺登录时的调度等待状态。发布任务本身仍是 awaiting_connection，
 * 这个值只说明 worker 正在按周期向店铺服务确认恢复进度。
 */
export const waitingForStoreConnection = "waiting_for_store_connection";

export function connectionRecoveryBackoffMs(): number {
  const configured = Number(process.env.PUBLICATION_CONNECTION_RECOVERY_POLL_MS ?? 5_000);
  return Number.isFinite(configured) && configured > 0 ? configured : 5_000;
}

export interface RecoverAwaitingConnectionOptions {
  database: DatabaseSync;
  boundary: StoreConnectionRecoveryBoundary;
  now: Date;
  retryBackoffMs?: number;
  batchSize?: number;
}

/**
 * 发布服务侧的连接恢复协调：只读取店铺服务的权威恢复状态并按退避复查，
 * 店铺服务确认同一平台店铺已连接时，在本地单个事务里把原任务重新排队。
 * 这里不创建第二个连接状态，也不等待人工登录本身。
 */
export async function recoverAwaitingConnectionPublications(
  options: RecoverAwaitingConnectionOptions,
): Promise<boolean> {
  const { database, now } = options;
  const backoffMs = options.retryBackoffMs ?? connectionRecoveryBackoffMs();
  // 暂停/结束请求先收敛成稳定状态，恢复只影响真正还在活动控制状态的任务。
  settlePendingPublicationControls(database, now);
  const due = database.prepare(`
    SELECT DISTINCT store_id AS storeId FROM publication_attempts
    WHERE status = 'awaiting_connection' AND COALESCE(control_state, 'active') = 'active'
      AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
    ORDER BY store_id LIMIT ?
  `).all(now.toISOString(), options.batchSize ?? 4) as unknown as Array<{ storeId: string }>;

  let recovered = false;
  for (const { storeId } of due) {
    recovered = await coordinateStore(database, options.boundary, storeId, now, backoffMs) || recovered;
  }
  return recovered;
}

async function coordinateStore(
  database: DatabaseSync,
  boundary: StoreConnectionRecoveryBoundary,
  storeId: string,
  now: Date,
  backoffMs: number,
): Promise<boolean> {
  let state: Awaited<ReturnType<StoreConnectionRecoveryBoundary["readConnectionRecovery"]>>;
  try {
    state = await boundary.readConnectionRecovery(storeId);
  } catch {
    // 店铺服务抖动不是发布失败：保持等待并按退避重试，绝不让非关键调用拖住任务。
    holdAwaitingConnection(database, storeId, now, backoffMs, "store_service_unavailable");
    return false;
  }
  if (!state) {
    holdAwaitingConnection(database, storeId, now, backoffMs, "store_service_unavailable");
    return false;
  }
  const recovery = state.recovery;
  if (state.connectionStatus === "connected" || recovery?.status === "connected") {
    return requeueAwaitingConnectionAttempts(database, storeId, now).length > 0;
  }
  // 还没有恢复记录时补一条：店铺会话仍然有效的话它会直接确认连接，无需人工操作。
  // 运营人员明确取消过的恢复不会被重新拉起，只能由再次点击「重新登录」发起。
  if (!recovery) {
    // 发起恢复是非关键调用：它挂起或失败都不能拖住状态读取，下一周期照样推进。
    void (async () => {
      try {
        await boundary.startConnectionRecovery(storeId);
      } catch {
        // 发起失败同样只是等待，下一周期再试。
      }
    })();
    holdAwaitingConnection(database, storeId, now, backoffMs, "store_connection_recovery_started");
    return false;
  }
  if (recovery.status === "cancelled") {
    holdAwaitingConnection(database, storeId, now, backoffMs, "store_connection_recovery_cancelled");
    return false;
  }
  holdAwaitingConnection(database, storeId, now, backoffMs, recovery.detailCode ?? recovery.status);
  return false;
}

/**
 * 保持等待：任务仍然停在 awaiting_connection，只更新可读原因和下次复查时间。
 * 用 next_attempt_at 做退避不会影响领取，因为领取只处理 queued 状态。
 */
function holdAwaitingConnection(
  database: DatabaseSync,
  storeId: string,
  now: Date,
  backoffMs: number,
  reasonCode: string,
): void {
  database.prepare(`
    UPDATE publication_attempts
    SET execution_state = ?, platform_reason = ?, next_attempt_at = ?
    WHERE store_id = ? AND status = 'awaiting_connection'
      AND COALESCE(control_state, 'active') = 'active'
  `).run(
    waitingForStoreConnection, reasonCode,
    new Date(now.getTime() + backoffMs).toISOString(), storeId,
  );
}

/**
 * 在一个本地事务里把同店等待任务重新排队：保留 attemptId、草稿修订、当前步骤、
 * 步骤证据、创建时间和控制状态，只清除旧的连接错误、执行状态、重试时间和残留 claim。
 * 只有业务状态为 awaiting_connection 且控制状态为 active 的尝试会被恢复。
 */
export function requeueAwaitingConnectionAttempts(
  database: DatabaseSync,
  storeId: string,
  now: Date,
): string[] {
  // 「残留 claim」只包括已经过期的 claim；另一个 worker 正在执行的尝试不能被抢走。
  const staleBefore = new Date(now.getTime() - claimLeaseMs()).toISOString();
  database.exec("BEGIN IMMEDIATE;");
  const requeued: string[] = [];
  try {
    if (isPostgresDatabase(database)) {
      database.exec("SELECT pg_advisory_xact_lock(hashtext('publication-store-connection-recovery'));");
    }
    const waiting = database.prepare(`
      SELECT attempt_id AS attemptId FROM publication_attempts
      WHERE store_id = ? AND status = 'awaiting_connection'
        AND COALESCE(control_state, 'active') = 'active'
        AND (locked_by IS NULL OR COALESCE(heartbeat_at, locked_at) <= ?)
      ORDER BY created_at, rowid
    `).all(storeId, staleBefore) as unknown as Array<{ attemptId: string }>;
    const requeue = database.prepare(`
      UPDATE publication_attempts
      SET status = 'queued', platform_reason = NULL, execution_state = NULL,
        next_attempt_at = NULL, locked_by = NULL, locked_at = NULL, heartbeat_at = NULL
      WHERE attempt_id = ? AND status = 'awaiting_connection'
        AND COALESCE(control_state, 'active') = 'active'
        AND (locked_by IS NULL OR COALESCE(heartbeat_at, locked_at) <= ?)
    `);
    for (const { attemptId } of waiting) {
      if (requeue.run(attemptId, staleBefore).changes === 1) requeued.push(attemptId);
    }
    if (requeued.length) {
      database.prepare("UPDATE target_stores SET connection_status = 'connected' WHERE store_id = ?")
        .run(storeId);
    }
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  // 审计和界面通知都发生在事务提交之后：它们挂起不会阻止任务回到队列。
  for (const attemptId of requeued) {
    recordPublishingOperation(
      database, "publication_store_connection_recovered", "publication_attempt", attemptId,
      { step: currentStepOf(database, attemptId) }, now,
    );
  }
  return requeued;
}

function currentStepOf(database: DatabaseSync, attemptId: string): string | null {
  const row = database.prepare(
    "SELECT current_step AS currentStep FROM publication_attempts WHERE attempt_id = ?",
  ).get(attemptId) as { currentStep: string | null } | undefined;
  return row?.currentStep ?? null;
}
