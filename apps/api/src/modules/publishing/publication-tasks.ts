import { listingSchedule } from "./first-listing-schedule.js";
import { type SchemaDatabase } from "../../db/schema-db.js";
import { publicationSteps, type PublicationStep } from "@commerce/contracts";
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
  group: "running" | "queued" | "paused" | "failed" | "completed";
  mediaUpload?: { total: number; completed: number; current: string; resourceId?: string };
  listingSchedule?: ReturnType<typeof listingSchedule>;
  listingStage?: string;
  listingImmediate?: boolean;
  listingQuoteCents?: number;
  listingPlanQuoteCents?: number;
  listingPendingAction?: string;
  listingReason?: string;
  canRetryUpload?: boolean;
  openApi?: boolean;
  openApiReview: boolean;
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
  events: Array<{ quoteUsd?: string; status?: string; stage?: string; count?: number; action: string; result: string; occurredAt: string; step: string | null; reason: string | null }>;
}

export type PublicationTaskAction = "pause" | "resume" | "cancel";

function taskColumns(): string {
  return `
  a.attempt_id AS "attemptId",
  -- 运营人员看到的是商品池里的发布草稿；店铺快照只是发布时的内部副本。
  COALESCE(placement.platform_product_id, a.draft_id) AS "draftId",
  a.revision_id AS "revisionId",
  a.store_id AS "storeId", a.status, a.console_dismissed_at AS "archivedAt", a.product_code AS "code",
  COALESCE(a.control_state, 'active') AS "controlState",
  a.binding_external_store_id AS "bindingProvider", a.current_step AS "currentStep", a.submission_mode AS "submissionMode",
  ${executionStateExpression()},
  a.platform_reason AS "platformReason", a.created_at AS "createdAt",
  a.locked_at AS "lockedAt", a.heartbeat_at AS "heartbeatAt",
  a.browser_challenge_id AS "browserChallengeId",
  a.browser_challenge_message AS "browserChallengeMessage",
  a.browser_challenge_screenshot AS "browserChallengeScreenshot",
  a.browser_challenge_expires_at AS "browserChallengeExpiresAt",
  a.submitted_at AS "submittedAt", fl.stage AS "listingStage", fl.quote_cents AS "listingQuoteCents", fl.reason AS "listingReason",
  fl.stage_entered_at AS "enteredAt", fl.checked_at AS "lastCheckedAt", fl.next_check_at AS "nextCheckAt",
  fl.manual_required AS "manualRequired", fl.alerted_at AS "alertedAt", settings.enabled AS "listingEnabled",
  COALESCE(fl.immediate_listing, 1) AS "immediateListing",
  fl.pending_action AS "listingPendingAction", fl.plan_json AS "listingPlan",
  s.name AS "storeName", s.platform AS platform,
  r.content_json AS "contentJson"`;
}

const taskJoins = `
  FROM publication_attempts a
  LEFT JOIN first_listing_stores settings ON settings.store_id = a.store_id
  LEFT JOIN first_listing_runs fl ON fl.attempt_id = a.attempt_id
  JOIN target_stores s ON s.store_id = a.store_id
  JOIN draft_revisions r ON r.revision_id = a.revision_id
  LEFT JOIN publishing_drafts snapshot ON snapshot.draft_id = a.draft_id
  LEFT JOIN placement_tasks placement ON placement.task_id = snapshot.task_id`;

export async function listPublicationTasks(
  database: SchemaDatabase,
  filters: {
    limit?: number;
    includePublished?: boolean;
    compact?: boolean;
    draftIds?: readonly string[];
    attemptIds?: readonly string[];
    latestPerStore?: boolean;
  } = {},
): Promise<PublicationTask[]> {
  const orderColumn = "ctid";
  const requestedLimit = filters.limit ?? 200;
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(500, Math.max(1, requestedLimit))
    : 200;
  const attemptIds = filters.attemptIds?.filter((id) => id.trim().length > 0);
  const draftIds = filters.draftIds?.filter((id) => id.trim().length > 0);
  const values: Array<string | number | string[]> = [];
  const clauses = ["a.history_removed_at IS NULL", "a.console_dismissed_at IS NULL", "a.status <> 'cancelled'"];
  if (attemptIds?.length) {
    values.push([...new Set(attemptIds)]);
    clauses.push(`a.attempt_id = ANY($${values.length}::text[])`);
  } else {
    values.push(Number(!!filters.includePublished));
    clauses.push(`(a.status <> 'published' OR fl.stage IS NOT NULL OR $${values.length} = 1)`);
  }
  if (draftIds?.length) {
    values.push([...new Set(draftIds)]);
    clauses.push(`COALESCE(placement.platform_product_id, a.draft_id) = ANY($${values.length}::text[])`);
  }
  const whereClause = clauses.join(" AND ");
  const orderBy = `CASE WHEN a.status IN ('failed','rejected') THEN 1
      WHEN a.status = 'published' AND (fl.stage IS NULL OR fl.stage = 'listed') THEN 2 ELSE 0 END,
      a.created_at DESC, a.${orderColumn} DESC`;
  values.push(limit);
  const limitParam = `$${values.length}`;
  const sql = filters.latestPerStore
    ? `
      SELECT * FROM (
        SELECT ${taskColumns()},
          ROW_NUMBER() OVER (
            PARTITION BY COALESCE(placement.platform_product_id, a.draft_id), a.store_id
            ORDER BY a.created_at DESC, a.${orderColumn} DESC
          ) AS "__rn",
          CASE WHEN a.status IN ('failed','rejected') THEN 1
            WHEN a.status = 'published' AND (fl.stage IS NULL OR fl.stage = 'listed') THEN 2 ELSE 0 END AS "__priority"
        ${taskJoins}
        WHERE ${whereClause}
      ) ranked
      WHERE "__rn" = 1
      ORDER BY "__priority", "createdAt" DESC
      LIMIT ${limitParam}
    `
    : `
      SELECT ${taskColumns()} ${taskJoins}
      WHERE ${whereClause}
      ORDER BY ${orderBy} LIMIT ${limitParam}
    `;
  const rows = await database.query<Record<string, unknown>>(sql, values);
  return projectTasks(database, rows, {
    includeEvents: !filters.compact,
    compact: Boolean(filters.compact),
  });
}

export async function getPublicationTask(
  database: SchemaDatabase,
  attemptId: string,
): Promise<PublicationTask> {
  const row = await database.queryOne<Record<string, unknown>>(`
    SELECT ${taskColumns()} ${taskJoins}
    WHERE a.attempt_id = $1 AND a.history_removed_at IS NULL
  `, [attemptId]);
  if (!row) throw new PublishingRequestError("not_found", "The publication task does not exist.", 404);
  return (await projectTasks(database, [row]))[0]!;
}

async function projectTasks(
  database: SchemaDatabase,
  rows: Array<Record<string, unknown>>,
  options: { includeEvents?: boolean; compact?: boolean; eventAttemptIds?: readonly string[] } = {},
): Promise<PublicationTask[]> {
  if (!rows.length) return [];
  const orderColumn = "seq";
  const attemptIds = rows.map((row) => String(row.attemptId));
  const evidence = new Map<string, Map<string, string>>();
  const events = new Map<string, PublicationTask["events"]>();
  for (const attemptId of attemptIds) {
    evidence.set(attemptId, new Map());
    events.set(attemptId, []);
  }
  const placeholders = attemptIds.map((_, index) => `$${index + 1}`).join(", ");
  const uploads = new Map<string, NonNullable<PublicationTask["mediaUpload"]>>();
  const stepRows = await database.query<{ attemptId: string; step: string; completedAt: string; status: string; evidence: string }>(`
    SELECT attempt_id AS "attemptId", step, status, completed_at AS "completedAt",
      CASE WHEN step = 'media_upload' THEN evidence_json ELSE '{}' END AS evidence
    FROM publication_step_evidence WHERE attempt_id IN (${placeholders})
    ORDER BY completed_at, step
  `, attemptIds);
  for (const step of stepRows) {
    if (step.status === "completed") evidence.get(step.attemptId)?.set(step.step, step.completedAt);
    if (step.step === "media_upload") {
      const upload = JSON.parse(step.evidence).mediaUpload;
      if (upload) uploads.set(step.attemptId, {
        total: upload.total, completed: upload.completed, current: upload.current, resourceId: upload.resourceId,
      });
    }
  }
  const eventTargetIds = options.eventAttemptIds !== undefined
    ? options.eventAttemptIds.filter((id) => events.has(id))
    : options.includeEvents !== false
      ? attemptIds
      : [];
  if (eventTargetIds.length > 0) {
    const eventPlaceholders = eventTargetIds.map((_, index) => `$${index + 1}`).join(", ");
    const eventRows = await database.query<{
      attemptId: string; action: string; result: string;
      detailsJson: string; occurredAt: string;
    }>(`
      SELECT target_id AS "attemptId", action, result, details_json AS "detailsJson",
        occurred_at AS "occurredAt"
      FROM publishing_operations
      WHERE target_type = 'publication_attempt' AND target_id IN (${eventPlaceholders})
      ORDER BY occurred_at, ${orderColumn}
    `, [...eventTargetIds]);
    for (const event of eventRows) {
      const history = events.get(event.attemptId)!;
      const previous = history.at(-1);
      const details = parseDetails(event.detailsJson);
      const status = stringField(details, "status");
      const stage = stringField(details, "stage");
      const quoteUsd = stringField(details, "quoteUsd");
      const step = stringField(details, "step");
      const reason = stringField(details, "reason");
      if (["first_listing_checked", "publication_status_synced"].includes(event.action) && previous?.action === event.action
        && (previous.stage ?? null) === stage && previous.reason === reason
        && (previous.status ?? null) === status && previous.step === step) {
        previous.count = (previous.count ?? 1) + 1;
        previous.occurredAt = event.occurredAt;
        continue;
      }
      history.push({
        ...(status ? { status } : {}),
        ...(stage ? { stage } : {}),
        ...(quoteUsd ? { quoteUsd } : {}),
        action: event.action,
        result: event.result,
        occurredAt: event.occurredAt,
        step,
        reason: event.action === "publication_step_completed" && step === "media_upload"
          && uploads.has(event.attemptId) ? `已上传 ${uploads.get(event.attemptId)!.completed}/${uploads.get(event.attemptId)!.total} 张`
          : reason,
      });
    }
  }
  return rows.map((row) => {
    const task = projectTask(
      row,
      evidence.get(String(row.attemptId))!,
      events.get(String(row.attemptId))!,
      options.compact,
    );
    const upload = uploads.get(task.attemptId);
    return upload ? { ...task, mediaUpload: upload } : task;
  });
}

function projectTask(
  row: Record<string, unknown>,
  completedSteps: Map<string, string>,
  events: PublicationTask["events"],
  compact = false,
): PublicationTask {
  const status = String(row.status);
  const controlState = String(row.controlState);
  const executionState = typeof row.executionState === "string" ? row.executionState : null;
  const currentStep = typeof row.currentStep === "string" ? row.currentStep : null;
  const submissionMode = String(row.submissionMode);
  const content = compact ? {} : parseContent(row.contentJson);
  const finished = (finishedPublicationResults as readonly string[]).includes(status);
  return {
    attemptId: String(row.attemptId),
    draftId: String(row.draftId),
    revisionId: String(row.revisionId),
    storeId: String(row.storeId),
    productCode: compact ? null : typeof row.code === "string" ? row.code : textValue(content.productCode),
    ...(row.archivedAt ? { archived: true } : {}),
    title: compact ? null : textValue(content.title),
    platform: String(row.platform),
    storeName: String(row.storeName),
    status,
    controlState,
    executionState,
    group: status === "failed" || status === "rejected" || row.listingStage === "rejected" ? "failed"
      : status === "published" && (!row.listingStage || row.listingStage === "listed") ? "completed"
        : taskGroup(status, controlState, executionState),
    ...(typeof row.listingPlan === "string" ? { listingPlanQuoteCents: JSON.parse(row.listingPlan).quoteCents } : {}),
    ...(typeof row.listingPendingAction === "string" ? { listingPendingAction: row.listingPendingAction } : {}),
    ...(typeof row.listingQuoteCents === "number" ? { listingQuoteCents: row.listingQuoteCents } : {}),
    ...(typeof row.listingStage === "string" ? {
      listingStage: row.listingStage,
      listingImmediate: row.immediateListing !== 0,
      listingSchedule: listingSchedule(row, row.listingStage, row.listingPendingAction),
    } : {}),
    ...(typeof row.listingReason === "string" ? { listingReason: row.listingReason } : {}),
    canRetryUpload: status === "failed" && row.bindingProvider === "openapi" && currentStep === "media_upload" && !row.submittedAt,
    openApi: row.bindingProvider === "openapi",
    openApiReview: row.bindingProvider === "openapi" && status === "awaiting_manual_submit",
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
    actions: compact ? [] : taskActions(status, controlState),
    authorizationChallenge: compact ? null : authorizationChallenge(row),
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

function parseDetails(detailsJson: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(detailsJson) as unknown;
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function stringField(details: Record<string, unknown>, key: string): string | null {
  const value = details[key];
  return typeof value === "string" ? value : null;
}

function latestTimestamp(values: unknown[]): string {
  const times = values.filter((value): value is string => typeof value === "string" && value.length > 0);
  return times.reduce((latest, value) => (value > latest ? value : latest), times[0] ?? "");
}

export async function retryUpload(database: SchemaDatabase, attemptId: string) {
  const result = await database.execute(`
    UPDATE publication_attempts SET status = 'queued', platform_reason = NULL, next_attempt_at = NULL,
      execution_state = NULL, console_dismissed_at = NULL
    WHERE attempt_id = $1 AND status = 'failed' AND current_step = 'media_upload'
      AND binding_external_store_id = 'openapi' AND binding_target_id IS NOT NULL
      AND submitted_at IS NULL AND history_removed_at IS NULL AND locked_by IS NULL
      AND COALESCE(control_state, 'active') = 'active'
      AND revision_id = (SELECT current_revision_id FROM publishing_drafts WHERE draft_id = publication_attempts.draft_id)
      AND NOT EXISTS (SELECT 1 FROM publication_attempts other
        WHERE other.store_id = publication_attempts.store_id AND other.product_code = publication_attempts.product_code
          AND other.attempt_id <> $1 AND other.history_removed_at IS NULL
          AND (other.created_at > publication_attempts.created_at OR other.status NOT IN ('failed','rejected','cancelled')))
  `, [attemptId]);
  if (!result.rowCount) throw new PublishingRequestError("retry_unavailable", "任务已变化或草稿已更新，请刷新后从最新草稿发布。", 409);
}

export async function dismissTask(database: SchemaDatabase, attemptId: string, now: Date) {
  const result = await database.execute(`
    UPDATE publication_attempts SET console_dismissed_at = $1 WHERE attempt_id = $2
      AND (status IN ('failed','rejected') OR (status = 'published' AND NOT EXISTS (
        SELECT 1 FROM first_listing_runs WHERE attempt_id = $2 AND stage NOT IN ('listed','rejected'))))
  `, [now.toISOString(), attemptId]);
  if (!result.rowCount) throw new PublishingRequestError("task_active", "进行中的任务不能移除。", 409);
}

export async function tasksForAttempts(
  database: SchemaDatabase,
  ids: string[],
  options?: { includeEvents?: boolean; eventAttemptIds?: readonly string[] },
) {
  if (!ids.length) return [];
  const rows = await database.query<Record<string, unknown>>(`
    SELECT ${taskColumns()} ${taskJoins}
    WHERE a.history_removed_at IS NULL AND a.attempt_id IN (${ids.map((_, i) => "$" + (i + 1)).join(", ")})
  `, ids);
  return projectTasks(database, rows, options);
}
