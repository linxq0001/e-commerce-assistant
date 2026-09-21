import type { DatabaseSync } from "node:sqlite";
import { normalizeProductCode } from "./publication-lifecycle.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import { finishedPublicationResults } from "./publication-control.js";
import { PublishingRequestError } from "./target-store.js";

/**
 * 发布历史是发布服务对发布尝试及结果的只读聚合投影：一条记录 = 一次店铺发布结果。
 * 它不是通用操作记录，身份是“商品货号 × 目标平台 × 目标店铺”。
 */
export interface PublicationHistoryRecord {
  historyId: string;
  sourceProductId: string;
  imageResourceRef: string | null;
  productCode: string;
  title: string | null;
  platform: string;
  storeId: string;
  storeName: string;
  result: string;
  failureReason: string | null;
  platformProductId: string | null;
  startedAt: string;
  finishedAt: string | null;
  submittedAt: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
  /** 删除资格由发布服务判定，避免界面再抄一份终态清单。 */
  deletable: boolean;
}

export type PublicationEligibilityState =
  | "available"
  | "publishing"
  | "already_published"
  | "sync_required";

export interface StorePublicationEligibility {
  storeId: string;
  storeName: string;
  state: PublicationEligibilityState;
  code: string;
  reason: string;
  historyId: string | null;
}

/** 这些状态表示本地还有未完成的发布工作，允许它们再发一次会造出重复任务。 */
const activeStatuses = [
  "queued",
  "filling",
  "submitting",
  "awaiting_upload_authorization",
  "awaiting_manual_submit",
] as const;

const historyColumns = `
  a.attempt_id AS historyId, task.source_product_id AS sourceProductId,
  a.product_code AS productCode, a.status AS result, a.platform_reason AS failureReason,
  a.platform_product_id AS platformProductId, a.submitted_at AS submittedAt,
  a.last_synced_at AS lastSyncedAt, a.created_at AS createdAt,
  a.created_at AS startedAt,
  CASE WHEN a.status IN ('published', 'failed', 'rejected', 'cancelled') THEN COALESCE(
    a.last_synced_at,
    (SELECT MAX(observation.observed_at) FROM publication_observations observation
      WHERE observation.attempt_id = a.attempt_id),
    (SELECT MAX(operation.occurred_at) FROM publishing_operations operation
      WHERE operation.target_type = 'publication_attempt' AND operation.target_id = a.attempt_id),
    a.submitted_at,
    a.created_at
  ) ELSE NULL END AS finishedAt,
  a.store_id AS storeId, s.name AS storeName, s.platform AS platform,
  r.content_json AS contentJson`;

/**
 * 发布历史记录的是“一次店铺发布的结果”：还在本地排队或等待人工动作的任务属于
 * 调度台，有平台结果或已被运营人员结束的才进入历史。
 */
const historyResults = [
  "published",
  "failed",
  "rejected",
  "cancelled",
  "platform_processing",
  "result_unknown",
] as const;

const historyJoins = `
  FROM publication_attempts a
  JOIN target_stores s ON s.store_id = a.store_id
  JOIN draft_revisions r ON r.revision_id = a.revision_id
  JOIN publishing_drafts draft ON draft.draft_id = a.draft_id
  JOIN placement_tasks task ON task.task_id = draft.task_id`;

export function listPublicationHistory(
  database: DatabaseSync,
  filters: {
    platform?: string | null;
    storeId?: string | null;
    productCode?: string | null;
    result?: string | null;
    page?: number;
    pageSize?: number;
  } = {},
) {
  const clauses = [
    "a.history_removed_at IS NULL",
    `a.status IN (${historyResults.map(() => "?").join(", ")})`,
  ];
  const values: Array<string | number> = [...historyResults];
  if (filters.platform) { clauses.push("s.platform = ?"); values.push(filters.platform); }
  if (filters.storeId) { clauses.push("a.store_id = ?"); values.push(filters.storeId); }
  if (filters.productCode) {
    // 精确身份：只去首尾空白。列表的包含搜索是另一件事，不能混进重复发布资格。
    clauses.push("a.product_code = ?");
    values.push(normalizeProductCode(filters.productCode));
  }
  if (filters.result) { clauses.push("a.status = ?"); values.push(filters.result); }
  const where = `WHERE ${clauses.join(" AND ")}`;
  const pageSize = clampInteger(filters.pageSize, 20, 100);
  const page = clampInteger(filters.page, 1, 10_000);
  const total = Number((database.prepare(`
    SELECT COUNT(*) AS count ${historyJoins} ${where}
  `).get(...values) as { count: number }).count);
  const items = (database.prepare(`
    SELECT ${historyColumns} ${historyJoins} ${where}
    ORDER BY COALESCE(a.submitted_at, a.created_at) DESC, a.attempt_id DESC
    LIMIT ? OFFSET ?
  `).all(...values, pageSize, (page - 1) * pageSize) as unknown as Array<Record<string, unknown>>)
    .map(projectHistoryRecord);
  return { items, page, pageSize, total, hasMore: page * pageSize < total };
}

/**
 * 按“规范化商品货号 × 目标平台 × 目标店铺”计算发布资格。
 * 这里只表达本地历史和活动任务造成的限制，不代表店铺连接、草稿完整性或平台预检已经通过。
 */
export function evaluateStorePublicationEligibility(
  database: DatabaseSync,
  input: { productCode: string; platform: string; storeIds: string[] },
): StorePublicationEligibility[] {
  const productCode = normalizeProductCode(input.productCode);
  return input.storeIds.map((storeId) => {
    const store = database.prepare(`
      SELECT name, platform FROM target_stores WHERE store_id = ?
    `).get(storeId) as { name: string; platform: string } | undefined;
    if (!store) {
      throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
    }
    if (store.platform !== input.platform) {
      throw new PublishingRequestError(
        "store_platform_mismatch",
        "The target store does not belong to the selected platform.",
        400,
      );
    }
    const attempts = database.prepare(`
      SELECT attempt_id AS historyId, status,
        COALESCE(control_state, 'active') AS controlState
      FROM publication_attempts
      WHERE store_id = ? AND product_code = ? AND history_removed_at IS NULL
      ORDER BY COALESCE(submitted_at, created_at) DESC, attempt_id DESC
    `).all(storeId, productCode) as unknown as Array<{
      historyId: string; status: string; controlState: string;
    }>;
    const published = attempts.find((attempt) => attempt.status === "published");
    if (published) {
      return eligibility(storeId, store.name, "already_published",
        "history_published",
        "This product code is already published in this store.",
        published.historyId);
    }
    const waiting = attempts.find((attempt) =>
      attempt.status === "platform_processing" || attempt.status === "result_unknown");
    if (waiting) {
      return eligibility(storeId, store.name, "sync_required",
        "publication_result_unknown",
        "The previous submission has no confirmed platform result yet.",
        waiting.historyId);
    }
    const active = attempts.find((attempt) =>
      attempt.controlState !== "cancelled" &&
      activeStatuses.includes(attempt.status as typeof activeStatuses[number]));
    if (active) {
      return eligibility(storeId, store.name, "publishing",
        "publication_already_active",
        "This store already has an active publication for this product code.",
        active.historyId);
    }
    return eligibility(storeId, store.name, "available",
      "publication_available",
      "No local history or active task blocks a new publication.",
      null);
  });
}

/**
 * 软删除：默认历史列表不再展示这条记录，并解除它造成的本地重复发布限制。
 * 原发布尝试、平台商品 ID、观察记录、步骤证据和操作记录都保留。
 */
export function removePublicationHistory(
  database: DatabaseSync,
  historyId: string,
  now: Date,
): { historyId: string; removedAt: string; alreadyRemoved: boolean } {
  const row = database.prepare(`
    SELECT status, history_removed_at AS removedAt FROM publication_attempts WHERE attempt_id = ?
  `).get(historyId) as { status: string; removedAt: string | null } | undefined;
  if (!row) {
    throw new PublishingRequestError("not_found", "The publication history record does not exist.", 404);
  }
  if (row.removedAt) return { historyId, removedAt: row.removedAt, alreadyRemoved: true };
  if (!isDeletableResult(row.status)) {
    throw new PublishingRequestError(
      "publication_history_not_deletable",
      "Only a finished publication result can be removed from history.",
      409,
    );
  }
  const removedAt = now.toISOString();
  database.prepare(`
    UPDATE publication_attempts SET history_removed_at = ?
    WHERE attempt_id = ? AND history_removed_at IS NULL
  `).run(removedAt, historyId);
  recordPublishingOperation(
    database, "publication_history_removed", "publication_attempt", historyId,
    { result: row.status }, now,
  );
  return { historyId, removedAt, alreadyRemoved: false };
}

function eligibility(
  storeId: string,
  storeName: string,
  state: PublicationEligibilityState,
  code: string,
  reason: string,
  historyId: string | null,
): StorePublicationEligibility {
  return { storeId, storeName, state, code, reason, historyId };
}

function projectHistoryRecord(row: Record<string, unknown>): PublicationHistoryRecord {
  return {
    historyId: String(row.historyId),
    sourceProductId: String(row.sourceProductId),
    imageResourceRef: mediaResourceRef(row.contentJson),
    productCode: String(row.productCode ?? ""),
    title: textValue(row.contentJson, "title"),
    platform: String(row.platform),
    storeId: String(row.storeId),
    storeName: String(row.storeName),
    result: String(row.result),
    failureReason: typeof row.failureReason === "string" && row.failureReason.trim()
      ? row.failureReason.trim()
      : null,
    platformProductId: typeof row.platformProductId === "string" ? row.platformProductId : null,
    startedAt: String(row.startedAt),
    finishedAt: typeof row.finishedAt === "string" ? row.finishedAt : null,
    submittedAt: typeof row.submittedAt === "string" ? row.submittedAt : null,
    lastSyncedAt: typeof row.lastSyncedAt === "string" ? row.lastSyncedAt : null,
    createdAt: String(row.createdAt),
    deletable: isDeletableResult(String(row.result)),
  };
}

function mediaResourceRef(contentJson: unknown): string | null {
  try {
    const content = JSON.parse(String(contentJson)) as {
      media?: Array<{ sourceAssetRef?: unknown; assetRef?: unknown }>;
    };
    const first = content.media?.[0];
    const value = first?.sourceAssetRef ?? first?.assetRef;
    return typeof value === "string" && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

/** 只有没有活动执行、且已经落定的结果可以删除。 */
function isDeletableResult(status: string): boolean {
  return (finishedPublicationResults as readonly string[]).includes(status);
}

function textValue(contentJson: unknown, key: string): string | null {
  try {
    const field = (JSON.parse(String(contentJson)) as Record<string, { value?: unknown }>)[key];
    return typeof field?.value === "string" && field.value.trim() ? field.value.trim() : null;
  } catch {
    return null;
  }
}

function clampInteger(value: number | undefined, fallback: number, maximum: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(1, Math.trunc(value as number)));
}
