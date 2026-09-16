import type { DatabaseSync } from "node:sqlite";
import { publicationSteps, type PublicationStep } from "@commerce/publishing-contracts";
import {
  executionStateExpression,
  nextPublicationStep,
  preSubmissionSteps,
} from "./publication-lifecycle.js";
import { externallyResolvedStatuses, finishedPublicationResults } from "./publication-control.js";
import { PublishingRequestError } from "./target-store.js";

/**
 * 调度台面向运营人员的任务投影：把发布尝试、绑定修订、目标店铺和步骤证据
 * 聚合成一张可直接阅读的任务卡，不改写任何发布状态。
 */
export interface PublicationTask {
  attemptId: string;
  draftId: string;
  revisionId: string;
  storeId: string;
  productCode: string | null;
  title: string | null;
  platform: string;
  storeName: string;
  status: string;
  controlState: string;
  executionState: string | null;
  group: "running" | "queued" | "paused";
  currentStep: string | null;
  nextStep: string | null;
  platformReason: string | null;
  createdAt: string;
  updatedAt: string;
  /** 服务端说得出这次任务当前允许哪些控制命令，界面不再自己推断。 */
  actions: PublicationTaskAction[];
  authorizationChallenge: {
    challengeId: string;
    message: string | null;
    expiresAt: string | null;
    hasScreenshot: boolean;
  } | null;
  steps: Array<{ step: string; status: "completed" | "current" | "upcoming"; completedAt: string | null }>;
  events: Array<{ action: string; result: string; occurredAt: string; step: string | null; reason: string | null }>;
}

export type PublicationTaskAction = "pause" | "resume" | "cancel";

const taskColumns = `
  a.attempt_id AS attemptId,
  -- 运营人员看到的是商品池里的发布草稿；店铺快照只是发布时的内部副本。
  COALESCE(placement.platform_product_id, a.draft_id) AS draftId,
  a.revision_id AS revisionId,
  a.store_id AS storeId, a.status,
  COALESCE(a.control_state, 'active') AS controlState,
  a.current_step AS currentStep, a.submission_mode AS submissionMode,
  ${executionStateExpression()},
  a.platform_reason AS platformReason, a.created_at AS createdAt,
  a.locked_at AS lockedAt, a.heartbeat_at AS heartbeatAt,
  a.browser_challenge_id AS browserChallengeId,
  a.browser_challenge_message AS browserChallengeMessage,
  a.browser_challenge_screenshot AS browserChallengeScreenshot,
  a.browser_challenge_expires_at AS browserChallengeExpiresAt,
  s.name AS storeName, s.platform AS platform,
  r.content_json AS contentJson`;

const taskJoins = `
  FROM publication_attempts a
  JOIN target_stores s ON s.store_id = a.store_id
  JOIN draft_revisions r ON r.revision_id = a.revision_id
  LEFT JOIN publishing_drafts snapshot ON snapshot.draft_id = a.draft_id
  LEFT JOIN placement_tasks placement ON placement.task_id = snapshot.task_id`;

export function listPublicationTasks(
  database: DatabaseSync,
  filters: { limit?: number } = {},
): PublicationTask[] {
  const requestedLimit = filters.limit ?? 200;
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(500, Math.max(1, requestedLimit))
    : 200;
  const rows = database.prepare(`
    SELECT ${taskColumns} ${taskJoins}
    WHERE a.status NOT IN (${finishedPublicationResults.map(() => "?").join(", ")})
    ORDER BY a.created_at, a.rowid LIMIT ?
  `).all(...finishedPublicationResults, limit) as Array<Record<string, unknown>>;
  return projectTasks(database, rows);
}

export function getPublicationTask(database: DatabaseSync, attemptId: string): PublicationTask {
  const row = database.prepare(`
    SELECT ${taskColumns} ${taskJoins}
    WHERE a.attempt_id = ?
  `).get(attemptId) as Record<string, unknown> | undefined;
  if (!row) throw new PublishingRequestError("not_found", "The publication task does not exist.", 404);
  return projectTasks(database, [row])[0]!;
}

function projectTasks(
  database: DatabaseSync,
  rows: Array<Record<string, unknown>>,
): PublicationTask[] {
  if (!rows.length) return [];
  const attemptIds = rows.map((row) => String(row.attemptId));
  const evidence = new Map<string, Map<string, string>>();
  const events = new Map<string, PublicationTask["events"]>();
  for (const attemptId of attemptIds) {
    evidence.set(attemptId, new Map());
    events.set(attemptId, []);
  }
  const placeholders = attemptIds.map(() => "?").join(", ");
  const stepRows = database.prepare(`
    SELECT attempt_id AS attemptId, step, completed_at AS completedAt
    FROM publication_step_evidence WHERE attempt_id IN (${placeholders})
    ORDER BY completed_at, step
  `).all(...attemptIds) as unknown as Array<{ attemptId: string; step: string; completedAt: string }>;
  for (const step of stepRows) evidence.get(step.attemptId)?.set(step.step, step.completedAt);
  const eventRows = database.prepare(`
    SELECT target_id AS attemptId, action, result, details_json AS detailsJson,
      occurred_at AS occurredAt
    FROM publishing_operations
    WHERE target_type = 'publication_attempt' AND target_id IN (${placeholders})
    ORDER BY occurred_at, rowid
  `).all(...attemptIds) as unknown as Array<{
    attemptId: string; action: string; result: string;
    detailsJson: string; occurredAt: string;
  }>;
  for (const event of eventRows) {
    events.get(event.attemptId)?.push({
      action: event.action,
      result: event.result,
      occurredAt: event.occurredAt,
      step: stringDetail(event.detailsJson, "step"),
      reason: stringDetail(event.detailsJson, "reason"),
    });
  }
  return rows.map((row) => projectTask(row, evidence.get(String(row.attemptId))!, events.get(String(row.attemptId))!));
}

function projectTask(
  row: Record<string, unknown>,
  completedSteps: Map<string, string>,
  events: PublicationTask["events"],
): PublicationTask {
  const status = String(row.status);
  const controlState = String(row.controlState);
  const executionState = typeof row.executionState === "string" ? row.executionState : null;
  const currentStep = typeof row.currentStep === "string" ? row.currentStep : null;
  const submissionMode = String(row.submissionMode);
  const content = parseContent(row.contentJson);
  const finished = (finishedPublicationResults as readonly string[]).includes(status);
  return {
    attemptId: String(row.attemptId),
    draftId: String(row.draftId),
    revisionId: String(row.revisionId),
    storeId: String(row.storeId),
    productCode: textValue(content.productCode),
    title: textValue(content.title),
    platform: String(row.platform),
    storeName: String(row.storeName),
    status,
    controlState,
    executionState,
    group: taskGroup(status, controlState, executionState),
    currentStep,
    nextStep: finished ? null : nextStepFor(submissionMode, currentStep, completedSteps),
    platformReason: typeof row.platformReason === "string" ? row.platformReason : null,
    createdAt: String(row.createdAt),
    updatedAt: latestTimestamp([
      String(row.createdAt),
      row.lockedAt,
      row.heartbeatAt,
      ...completedSteps.values(),
      ...events.map((event) => event.occurredAt),
    ]),
    actions: taskActions(status, controlState),
    authorizationChallenge: authorizationChallenge(row),
    // 终态任务没有“当前步骤”：保留原始字段，但不再指向某一步。
    steps: projectSteps(submissionMode, finished ? null : currentStep, completedSteps),
    events,
  };
}

/**
 * 可用动作由服务端给出：有平台结果的尝试不能再“结束”，暂停请求待收敛时也不能
 * 再点暂停。界面据此渲染按钮，不需要自己复述状态机。
 */
function taskActions(status: string, controlState: string): PublicationTaskAction[] {
  if ((finishedPublicationResults as readonly string[]).includes(status)) return [];
  if (controlState === "cancel_requested") return [];
  const actions: PublicationTaskAction[] = [];
  if (controlState === "paused") actions.push("resume");
  else if (controlState === "active") actions.push("pause");
  if (!(externallyResolvedStatuses as readonly string[]).includes(status)) actions.push("cancel");
  return actions;
}

function authorizationChallenge(row: Record<string, unknown>): PublicationTask["authorizationChallenge"] {
  if (typeof row.browserChallengeId !== "string") return null;
  return {
    challengeId: row.browserChallengeId,
    message: typeof row.browserChallengeMessage === "string" ? row.browserChallengeMessage : null,
    expiresAt: typeof row.browserChallengeExpiresAt === "string" ? row.browserChallengeExpiresAt : null,
    hasScreenshot: typeof row.browserChallengeScreenshot === "string"
      && row.browserChallengeScreenshot.length > 0,
  };
}

/**
 * 只有还在等待本地动作的尝试算“排队中”；已经被 worker 领取、等待人工确认或
 * 等平台结果的都算“正在进行”。暂停覆盖群组，因为运营人员要看的是待办。
 */
function taskGroup(
  status: string,
  controlState: string,
  executionState: string | null,
): PublicationTask["group"] {
  if (controlState === "paused") return "paused";
  if (status === "queued" && executionState !== "running") return "queued";
  return "running";
}

function projectSteps(
  submissionMode: string,
  currentStep: string | null,
  completedSteps: Map<string, string>,
): PublicationTask["steps"] {
  const order = stepOrder(submissionMode);
  // 证据里出现过但不在当前模式顺序里的步骤照样要显示，不能因为界面不认识就隐藏。
  for (const step of completedSteps.keys()) if (!order.includes(step)) order.push(step);
  if (currentStep && !order.includes(currentStep)) order.push(currentStep);
  return order.map((step) => {
    const completedAt = completedSteps.get(step);
    if (completedAt) return { step, status: "completed" as const, completedAt };
    return {
      step,
      status: step === currentStep ? "current" as const : "upcoming" as const,
      completedAt: null,
    };
  });
}

function nextStepFor(
  submissionMode: string,
  currentStep: string | null,
  completedSteps: Map<string, string>,
): string | null {
  if (!currentStep) return "editor_binding";
  if (completedSteps.has(currentStep)) return null;
  if (!publicationSteps.includes(currentStep as PublicationStep)) return null;
  return nextPublicationStep(submissionMode, currentStep as PublicationStep);
}

/** 人工终点和自动终点是互斥的收尾步骤，顺序里只保留这次发布实际会走的那一条。 */
function stepOrder(submissionMode: string): string[] {
  const endpoint = submissionMode === "automatic" ? "automatic_submission" : "manual_review";
  return [...preSubmissionSteps, endpoint, "status_sync"];
}

function parseContent(contentJson: unknown): Record<string, unknown> {
  if (typeof contentJson !== "string") return {};
  try {
    const parsed = JSON.parse(contentJson) as unknown;
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function textValue(field: unknown): string | null {
  const value = (field as { value?: unknown } | undefined)?.value;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function stringDetail(detailsJson: string, key: string): string | null {
  try {
    const value = (JSON.parse(detailsJson) as Record<string, unknown>)[key];
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

function latestTimestamp(values: unknown[]): string {
  const times = values.filter((value): value is string => typeof value === "string" && value.length > 0);
  return times.reduce((latest, value) => (value > latest ? value : latest), times[0] ?? "");
}
