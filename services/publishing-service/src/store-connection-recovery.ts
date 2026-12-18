import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "@commerce/service-runtime";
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
  database: AsyncServiceDatabase;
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
  await settlePendingPublicationControls(database, now);
  const due = await database.query<{ storeId: string }>(`
    SELECT DISTINCT store_id AS "storeId" FROM publication_attempts
    WHERE status = 'awaiting_connection' AND COALESCE(control_state, 'active') = 'active'
      AND (next_attempt_at IS NULL OR next_attempt_at <= $1)
    ORDER BY store_id LIMIT $2
  `, [now.toISOString(), options.batchSize ?? 4]);

  let recovered = false;
  for (const { storeId } of due) {
    recovered = await coordinateStore(database, options.boundary, storeId, now, backoffMs) || recovered;
  }
  return recovered;
}

/**
 * 店铺服务是 SHEIN 店铺连接状态的唯一权威来源，但发布服务的预检、发布和规则读取仍读本地
 * target_stores.connection_status。这里把店铺服务确认的 connected / needs_login 同步回来，
 * 否则在店铺管理页登录成功后，发布流程仍会一直报「店铺登录态已失效」。
 */
export async function syncTargetStoreConnections(
  database: AsyncServiceDatabase,
  boundary: Pick<StoreConnectionRecoveryBoundary, "readConnectionRecovery">,
  options: { onlyDisconnected?: boolean; platform?: string } = {},
): Promise<number> {
  const platform = options.platform ?? "shein-us-marketplace";
  const stores = await database.query<{ storeId: string; connectionStatus: string }>(`
    SELECT store_id AS "storeId", connection_status AS "connectionStatus"
    FROM target_stores
    WHERE platform = $1${options.onlyDisconnected ? " AND connection_status <> 'connected'" : ""}
  `, [platform]);
  const changes = await Promise.all(stores.map(async (store) => {
    try {
      const state = await boundary.readConnectionRecovery(store.storeId);
      const next = state?.openApiReady ? "connected" : state?.connectionStatus;
      if ((next !== "connected" && next !== "needs_login" && next !== "not_connected")
        || next === store.connectionStatus) return 0;
      await database.execute(
        "UPDATE target_stores SET connection_status = $1 WHERE store_id = $2",
        [next, store.storeId],
      );
      return 1;
    } catch {
      // 店铺服务暂时不可用时保持本地状态，下一次再同步。
      return 0;
    }
  }));
  return changes.reduce<number>((total, count) => total + count, 0);
}

async function coordinateStore(
  database: AsyncServiceDatabase,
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
    await holdAwaitingConnection(database, storeId, now, backoffMs, "store_service_unavailable");
    return false;
  }
  if (!state) {
    await holdAwaitingConnection(database, storeId, now, backoffMs, "store_service_unavailable");
    return false;
  }
  const recovery = state.recovery;
  if (state.openApiReady || state.connectionStatus === "connected" || recovery?.status === "connected") {
    return (await requeueAwaitingConnectionAttempts(database, storeId, now)).length > 0;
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
    await holdAwaitingConnection(database, storeId, now, backoffMs, "store_connection_recovery_started");
    return false;
  }
  if (recovery.status === "cancelled") {
    await holdAwaitingConnection(database, storeId, now, backoffMs, "store_connection_recovery_cancelled");
    return false;
  }
  await holdAwaitingConnection(database, storeId, now, backoffMs, recovery.detailCode ?? recovery.status);
  return false;
}

/**
 * 保持等待：任务仍然停在 awaiting_connection，只更新可读原因和下次复查时间。
 * 用 next_attempt_at 做退避不会影响领取，因为领取只处理 queued 状态。
 */
async function holdAwaitingConnection(
  database: AsyncServiceDatabase,
  storeId: string,
  now: Date,
  backoffMs: number,
  reasonCode: string,
): Promise<void> {
  await database.execute(`
    UPDATE publication_attempts
    SET execution_state = $1, platform_reason = $2, next_attempt_at = $3
    WHERE store_id = $4 AND status = 'awaiting_connection'
      AND COALESCE(control_state, 'active') = 'active'
  `, [
    waitingForStoreConnection, reasonCode,
    new Date(now.getTime() + backoffMs).toISOString(), storeId,
  ]);
}

/**
 * 在一个本地事务里把同店等待任务重新排队：保留 attemptId、草稿修订、当前步骤、
 * 步骤证据、创建时间和控制状态，只清除旧的连接错误、执行状态、重试时间和残留 claim。
 * 只有业务状态为 awaiting_connection 且控制状态为 active 的尝试会被恢复。
 */
export async function requeueAwaitingConnectionAttempts(
  database: AsyncServiceDatabase,
  storeId: string,
  now: Date,
): Promise<string[]> {
  // 「残留 claim」只包括已经过期的 claim；另一个 worker 正在执行的尝试不能被抢走。
  const staleBefore = new Date(now.getTime() - claimLeaseMs()).toISOString();
  const orderColumn = "ctid";
  const requeued = await database.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('publication-store-connection-recovery'));");
    const waiting = await tx.query<{ attemptId: string }>(`
      SELECT attempt_id AS "attemptId" FROM publication_attempts
      WHERE store_id = $1 AND status = 'awaiting_connection'
        AND COALESCE(control_state, 'active') = 'active'
        AND (locked_by IS NULL OR COALESCE(heartbeat_at, locked_at) <= $2)
      ORDER BY created_at, ${orderColumn}
    `, [storeId, staleBefore]);
    const list: string[] = [];
    for (const { attemptId } of waiting) {
      const result = await tx.execute(`
        UPDATE publication_attempts
        SET status = 'queued', platform_reason = NULL, execution_state = NULL,
          next_attempt_at = NULL, locked_by = NULL, locked_at = NULL, heartbeat_at = NULL
        WHERE attempt_id = $1 AND status = 'awaiting_connection'
          AND COALESCE(control_state, 'active') = 'active'
          AND (locked_by IS NULL OR COALESCE(heartbeat_at, locked_at) <= $2)
      `, [attemptId, staleBefore]);
      if (result.rowCount === 1) list.push(attemptId);
    }
    if (list.length) {
      await tx.execute(
        "UPDATE target_stores SET connection_status = 'connected' WHERE store_id = $1",
        [storeId],
      );
    }
    return list;
  });
  // 审计和界面通知都发生在事务提交之后：它们挂起不会阻止任务回到队列。
  for (const attemptId of requeued) {
    await recordPublishingOperation(
      database, "publication_store_connection_recovered", "publication_attempt", attemptId,
      { step: await currentStepOf(database, attemptId) }, now,
    );
  }
  return requeued;
}

async function currentStepOf(database: AsyncDatabaseQueryable, attemptId: string): Promise<string | null> {
  const row = await database.queryOne<{ currentStep: string | null }>(
    "SELECT current_step AS \"currentStep\" FROM publication_attempts WHERE attempt_id = $1",
    [attemptId],
  );
  return row?.currentStep ?? null;
}
