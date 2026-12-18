import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "@commerce/service-runtime";
import { PublishingRequestError } from "./target-store.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";

/**
 * 发布尝试的控制状态。它描述运营人员是否要求停止继续执行，
 * 不取代发布业务状态，也不与草稿就绪状态混在一起。
 */
export type PublicationControlState =
  | "active"
  | "pause_requested"
  | "paused"
  | "cancel_requested"
  | "cancelled";

/**
 * 已经有平台结果的尝试不能用“结束任务”伪装成未发布；它们只能通过状态同步
 * 或发布历史处理。submitting 也算在内：提交已经在飞，结果不可预判。
 */
export const externallyResolvedStatuses = [
  "submitting",
  "platform_processing",
  "result_unknown",
  "rejected",
  "published",
] as const;

/**
 * 已经有明确终点的发布结果不再占用调度台。
 */
export const finishedPublicationResults = [
  "published",
  "failed",
  "rejected",
  "cancelled",
] as const;

export async function pausePublicationTask(
  database: AsyncServiceDatabase,
  attemptId: string,
  now: Date,
): Promise<void> {
  const attempt = await requireControl(database, attemptId);
  if (attempt.controlState === "cancelled") {
    throw new PublishingRequestError(
      "publication_already_cancelled",
      "The publication task already ended and cannot be paused.",
      409,
    );
  }
  if (attempt.controlState === "paused" || attempt.controlState === "pause_requested") return;
  // 排队中的任务立即暂停；已经进入浏览器步骤的先生效请求，等这一步安全收尾。
  await setControlState(database, attemptId, attempt.liveClaim ? "pause_requested" : "paused");
  await recordPublishingOperation(
    database,
    attempt.liveClaim ? "publication_pause_requested" : "publication_paused",
    "publication_attempt",
    attemptId,
    { step: attempt.currentStep },
    now,
  );
}

export async function resumePublicationTask(
  database: AsyncServiceDatabase,
  attemptId: string,
  now: Date,
): Promise<void> {
  const attempt = await requireControl(database, attemptId);
  if (attempt.controlState === "cancelled") {
    throw new PublishingRequestError(
      "publication_already_cancelled",
      "The publication task already ended and cannot be resumed.",
      409,
    );
  }
  if (attempt.controlState === "cancel_requested") {
    throw new PublishingRequestError(
      "publication_cancel_in_progress",
      "The publication task is already ending and cannot be resumed.",
      409,
    );
  }
  // 继续是对“已暂停”的响应，保持重复调用的幂等。
  if (attempt.controlState === "active") return;
  if (attempt.controlState !== "paused") {
    throw new PublishingRequestError(
      "publication_not_paused",
      "Only a paused publication task can be resumed.",
      409,
    );
  }
  await setControlState(database, attemptId, "active");
  await recordPublishingOperation(
    database, "publication_resumed", "publication_attempt", attemptId, { step: attempt.currentStep }, now,
  );
}

export async function cancelPublicationTask(
  database: AsyncServiceDatabase,
  attemptId: string,
  now: Date,
): Promise<void> {
  const attempt = await requireControl(database, attemptId);
  if (attempt.controlState === "cancelled") return;
  if (hasExternalResult(attempt.status)) {
    throw new PublishingRequestError(
      "publication_result_already_recorded",
      "This publication already has a platform result and cannot be ended here.",
      409,
    );
  }
  if (attempt.liveClaim) {
    await setControlState(database, attemptId, "cancel_requested");
    await recordPublishingOperation(
      database, "publication_cancel_requested", "publication_attempt", attemptId,
      { step: attempt.currentStep }, now,
    );
    return;
  }
  await applyCancellation(database, attemptId, attempt.currentStep, now);
}

/**
 * worker 在每个 claim 释放点调用：把挂在任务上的暂停/结束请求落成稳定状态。
 * 结束是协作式的——当前浏览器原子步骤照常留证，只是不再领取下一步。
 */
export async function settlePublicationControl(
  database: AsyncDatabaseQueryable,
  attemptId: string,
  now: Date,
): Promise<void> {
  const attempt = await findControl(database, attemptId);
  if (!attempt || attempt.liveClaim) return;
  if (attempt.controlState === "pause_requested") {
    await setControlState(database, attemptId, "paused");
    await recordPublishingOperation(
      database, "publication_paused", "publication_attempt", attemptId, { step: attempt.currentStep }, now,
    );
    return;
  }
  if (attempt.controlState !== "cancel_requested") return;
  if (hasExternalResult(attempt.status)) {
    // 这一步最终把商品提交到了平台：结束请求必须让位给真实结果。
    await setControlState(database, attemptId, "active");
    await recordPublishingOperation(
      database, "publication_cancel_rejected", "publication_attempt", attemptId,
      { status: attempt.status, step: attempt.currentStep }, now, "failed",
    );
    return;
  }
  await applyCancellation(database, attemptId, attempt.currentStep, now);
}

/** 进程崩溃留下的挂起请求也要收敛，否则任务会停在“正在安全暂停”。 */
export async function settlePendingPublicationControls(
  database: AsyncDatabaseQueryable,
  now: Date,
): Promise<void> {
  const pending = await database.query<{ attemptId: string }>(`
    SELECT attempt_id AS "attemptId" FROM publication_attempts
    WHERE COALESCE(control_state, 'active') IN ('pause_requested', 'cancel_requested')
  `);
  for (const { attemptId } of pending) await settlePublicationControl(database, attemptId, now);
}

function hasExternalResult(status: string): boolean {
  return externallyResolvedStatuses.includes(status as typeof externallyResolvedStatuses[number]);
}

async function applyCancellation(
  database: AsyncDatabaseQueryable,
  attemptId: string,
  currentStep: string | null,
  now: Date,
): Promise<void> {
  await database.execute(`
    UPDATE publication_attempts
    SET control_state = 'cancelled', status = 'cancelled', execution_state = NULL,
      next_attempt_at = NULL, platform_reason = NULL
    WHERE attempt_id = $1
  `, [attemptId]);
  await recordPublishingOperation(
    database, "publication_cancelled", "publication_attempt", attemptId, { step: currentStep }, now,
  );
}

async function setControlState(
  database: AsyncDatabaseQueryable,
  attemptId: string,
  state: PublicationControlState,
): Promise<void> {
  await database.execute(
    "UPDATE publication_attempts SET control_state = $1 WHERE attempt_id = $2 AND history_removed_at IS NULL",
    [state, attemptId],
  );
}

interface AttemptControl {
  attemptId: string;
  status: string;
  controlState: string;
  currentStep: string | null;
  liveClaim: boolean;
}

async function findControl(
  database: AsyncDatabaseQueryable,
  attemptId: string,
): Promise<AttemptControl | undefined> {
  const row = await database.queryOne<Omit<AttemptControl, "liveClaim"> & { liveClaim: number }>(`
    SELECT attempt_id AS "attemptId", status,
      COALESCE(control_state, 'active') AS "controlState",
      current_step AS "currentStep",
      CASE WHEN locked_by IS NULL THEN 0 ELSE 1 END AS "liveClaim"
    FROM publication_attempts WHERE attempt_id = $1 AND history_removed_at IS NULL
  `, [attemptId]);
  return row ? { ...row, liveClaim: Number(row.liveClaim) === 1 } : undefined;
}

async function requireControl(
  database: AsyncDatabaseQueryable,
  attemptId: string,
): Promise<AttemptControl> {
  const attempt = await findControl(database, attemptId);
  if (!attempt) throw new PublishingRequestError("not_found", "The publication task does not exist.", 404);
  return attempt;
}
