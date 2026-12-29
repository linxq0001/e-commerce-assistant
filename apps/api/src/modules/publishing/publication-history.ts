import { listingSchedule } from "./first-listing-schedule.js";
import { type SchemaDatabase } from "../../db/schema-db.js";
import { normalizeProductCode } from "./publication-lifecycle.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import { PublishingRequestError } from "./target-store.js";

/**
 * 发布历史是发布服务对发布尝试及结果的只读聚合投影：一条记录 = 一次店铺发布结果。
 * 它不是通用操作记录，身份是“商品货号 × 目标平台 × 目标店铺”。
 */
export interface PublicationHistoryRecord {
  historyId: string;
  openApi?: boolean;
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
  firstListing?: {
    schedule: ReturnType<typeof listingSchedule>;
    stage: string; pendingAction?: string; quoteCents: number | null; planQuoteCents: number; reason: string | null; canList: boolean; spu: string | null;
  };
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
  // 等待店铺重新登录的任务恢复后会继续执行，同样不能再发起第二个同货号任务。
  "awaiting_connection",
] as const;

const historyColumns = `
  a.attempt_id AS "historyId", task.source_product_id AS "sourceProductId",
  a.binding_external_store_id AS "provider", a.product_code AS "productCode", a.status AS result, a.platform_reason AS "failureReason",
  a.platform_product_id AS "platformProductId", a.submitted_at AS "submittedAt",
  a.last_synced_at AS "lastSyncedAt", a.created_at AS "createdAt",
  a.created_at AS "startedAt",
  CASE WHEN f.stage IN ('listed', 'rejected') THEN f.checked_at
    WHEN a.status = 'published' AND f.stage IS NOT NULL THEN NULL
    WHEN a.status IN ('published', 'failed', 'rejected', 'cancelled') THEN COALESCE(
    a.last_synced_at,
    (SELECT MAX(observation.observed_at) FROM publication_observations observation
      WHERE observation.attempt_id = a.attempt_id),
    (SELECT MAX(operation.occurred_at) FROM publishing_operations operation
      WHERE operation.target_type = 'publication_attempt' AND operation.target_id = a.attempt_id),
    a.submitted_at,
    a.created_at
  ) ELSE NULL END AS "finishedAt",
  a.store_id AS "storeId", s.name AS "storeName", s.platform AS platform,
  r.content_json AS "contentJson", f.stage AS "firstListingStage", f.quote_cents AS "firstListingQuote",
  a.control_state AS "controlState", f.stage_entered_at AS "enteredAt", f.checked_at AS "lastCheckedAt", f.next_check_at AS "nextCheckAt",
  f.manual_required AS "manualRequired", f.alerted_at AS "alertedAt", settings.enabled AS "listingEnabled",
  f.pending_action AS "firstListingPendingAction", f.plan_json AS "firstListingPlan", f.reason AS "firstListingReason", f.spu AS "firstListingSpu",
  COALESCE(f.immediate_listing, 1) AS "immediateListing",
  COALESCE(f.immediate_listing, 1) AS "firstListingImmediate",
  CASE WHEN settings.enabled = 1 AND f.pending_action IS NULL AND f.reason IS NULL THEN f.can_list ELSE 0 END AS "firstListingCanList"`;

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
  JOIN placement_tasks task ON task.task_id = draft.task_id
  LEFT JOIN first_listing_runs f ON f.attempt_id = a.attempt_id
  LEFT JOIN first_listing_stores settings ON settings.store_id = a.store_id`;

export async function listPublicationHistory(
  database: SchemaDatabase,
  filters: {
    platform?: string | null;
    storeId?: string | null;
    productCode?: string | null;
    result?: string | null;
    page?: number;
    pageSize?: number;
  } = {},
) {
  const values: Array<string | number> = [...historyResults];
  const clauses = [
    "a.history_removed_at IS NULL",
    `a.status IN (${historyResults.map((_, index) => `$${index + 1}`).join(", ")})`,
  ];
  if (filters.platform) {
    values.push(filters.platform);
    clauses.push(`s.platform = $${values.length}`);
  }
  if (filters.storeId) {
    values.push(filters.storeId);
    clauses.push(`a.store_id = $${values.length}`);
  }
  if (filters.productCode) {
    // 精确身份：只去首尾空白。列表的包含搜索是另一件事，不能混进重复发布资格。
    values.push(normalizeProductCode(filters.productCode));
    clauses.push(`a.product_code = $${values.length}`);
  }
  if (filters.result) {
    values.push(filters.result);
    clauses.push(`a.status = $${values.length}`);
  }
  const where = `WHERE ${clauses.join(" AND ")}`;
  const pageSize = clampInteger(filters.pageSize, 20, 100);
  const page = clampInteger(filters.page, 1, 10_000);
  const countRow = await database.queryOne<{ count: number | string }>(`
    SELECT COUNT(*) AS count ${historyJoins} ${where}
  `, values);
  const total = Number(countRow?.count ?? 0);
  const limitPlaceholder = `$${values.length + 1}`;
  const offsetPlaceholder = `$${values.length + 2}`;
  const rows = await database.query<Record<string, unknown>>(`
    SELECT ${historyColumns} ${historyJoins} ${where}
    ORDER BY COALESCE(a.submitted_at, a.created_at) DESC, a.attempt_id DESC
    LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}
  `, [...values, pageSize, (page - 1) * pageSize]);
  const items = rows.map(projectHistoryRecord);
  return { items, page, pageSize, total, hasMore: page * pageSize < total };
}

/**
 * 按“规范化商品货号 × 目标平台 × 目标店铺”计算发布资格。
 * 这里只表达本地历史和活动任务造成的限制，不代表店铺连接、草稿完整性或平台预检已经通过。
 */
export async function evaluateStorePublicationEligibility(
  database: SchemaDatabase,
  input: { productCode: string; platform: string; storeIds: string[] },
): Promise<StorePublicationEligibility[]> {
  const productCode = normalizeProductCode(input.productCode);
  return Promise.all(input.storeIds.map(async (storeId) => {
    const store = await database.queryOne<{ name: string; platform: string }>(`
      SELECT name, platform FROM target_stores WHERE store_id = $1
    `, [storeId]);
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
    const attempts = await database.query<EligibilityAttempt>(`
      SELECT attempt_id AS "historyId", status,
        COALESCE(control_state, 'active') AS "controlState"
      FROM publication_attempts
      WHERE store_id = $1 AND product_code = $2 AND history_removed_at IS NULL
      ORDER BY COALESCE(submitted_at, created_at) DESC, attempt_id DESC
    `, [storeId, productCode]);
    return classifyAttempts(storeId, store, attempts);
  }));
}

type EligibilityAttempt = { historyId: string; status: string; controlState: string };

function classifyAttempts(storeId: string, store: { name: string }, attempts: EligibilityAttempt[]) {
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
}

// 一次读取整个选店弹窗的限制，避免逐商品逐店请求，也不依赖调度台最近 500 条记录。
export async function listPublicationBlocks(database: SchemaDatabase, draftIds: string[]) {
  const params = draftIds.map((_, index) => `$${index + 1}`).join(",");
  const drafts = await database.query<{ id: string; platform: string; content: string }>(`
    SELECT p.platform_product_id AS id, p.platform, r.content_json AS content
    FROM platform_products p JOIN platform_product_revisions r ON r.revision_id = p.current_revision_id
    WHERE p.platform_product_id IN (${params})
  `, draftIds);
  if (drafts.length !== draftIds.length) throw new PublishingRequestError("not_found", "Draft not found.", 404);
  const codes = drafts.map((draft) => normalizeProductCode(JSON.parse(draft.content).productCode?.value));
  const rows = await database.query<EligibilityAttempt & { storeId: string; name: string; platform: string; code: string }>(`
    SELECT a.attempt_id AS "historyId", a.status, COALESCE(a.control_state, 'active') AS "controlState",
      a.store_id AS "storeId", s.name, s.platform, a.product_code AS code
    FROM publication_attempts a JOIN target_stores s ON a.store_id = s.store_id
    WHERE a.history_removed_at IS NULL AND a.product_code IN (${params})
    ORDER BY COALESCE(a.submitted_at, a.created_at) DESC, a.attempt_id DESC
  `, codes);
  return drafts.flatMap((draft, index) => {
    const matches = rows.filter((row) => row.platform === draft.platform && row.code === codes[index]);
    return [...new Set(matches.map((row) => row.storeId))].map((storeId) => {
      const attempts = matches.filter((row) => row.storeId === storeId);
      const result = classifyAttempts(storeId, attempts[0]!, attempts);
      const status = result.state === "publishing" ? "publishing"
        : attempts.find((row) => row.historyId === result.historyId)?.status;
      return { draftId: draft.id, storeId, status };
    }).filter((item) => item.status);
  });
}


/**
 * 软删除：默认历史列表不再展示这条记录，并解除它造成的本地重复发布限制。
 * 原发布尝试、平台商品 ID、观察记录、步骤证据和操作记录都保留。
 */
export async function removePublicationHistory(
  database: SchemaDatabase,
  historyId: string,
  now: Date,
  scope = "record",
): Promise<{ historyId: string; removedAt: string; alreadyRemoved: boolean }> {
  if (!["record", "store", "product"].includes(scope)) {
    throw new PublishingRequestError("invalid_request", "Invalid deletion scope.", 400);
  }
  return database.transaction(async (tx) => {
    const anchor = await tx.queryOne<{
      removedAt: string | null; code: string | null; draft: string; store: string;
    }>(`
      SELECT history_removed_at AS "removedAt", product_code AS code, draft_id AS draft, store_id AS store
      FROM publication_attempts WHERE attempt_id = $1
    `, [historyId]);
    if (!anchor) throw new PublishingRequestError("not_found", "The publication history record does not exist.", 404);
    // 已删除的锚点不能在请求重放时误删后续新发布。
    if (anchor.removedAt) return { historyId, removedAt: anchor.removedAt, alreadyRemoved: true };

    const match = scope === "record" ? "attempt_id = $1"
      : anchor.code ? "product_code = $1" : "COALESCE(product_code, '') = '' AND draft_id = $1";
    const values = [scope === "record" ? historyId : anchor.code || anchor.draft];
    if (scope === "store") values.push(anchor.store);
    const rows = await tx.query<{ id: string; status: string }>(`
      SELECT attempt_id AS id, status FROM publication_attempts
      WHERE history_removed_at IS NULL AND ${match}${scope === "store" ? " AND store_id = $2" : ""}
      ORDER BY attempt_id FOR UPDATE
    `, values);
    const removedAt = now.toISOString();
    for (const row of rows) {
      await tx.execute(`
        UPDATE publication_attempts SET history_removed_at = $1, control_state = 'cancelled',
          status = CASE WHEN status IN ('published','failed','rejected') THEN status ELSE 'cancelled' END,
          locked_by = NULL, locked_at = NULL, heartbeat_at = NULL, execution_state = NULL,
          next_attempt_at = NULL, next_status_sync_at = NULL
        WHERE attempt_id = $2
      `, [removedAt, row.id]);
      await recordPublishingOperation(tx, "publication_history_removed", "publication_attempt", row.id,
        { result: row.status, scope }, now);
    }
    return { historyId, removedAt, alreadyRemoved: rows.length === 0 };
  });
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
  const plan = typeof row.firstListingStage === "string"
    ? JSON.parse(String(row.firstListingPlan)) as { quoteCents: number; padResourceIds?: string[] }
    : undefined;
  const firstListing = plan && typeof row.firstListingStage === "string" ? {
    stage: row.firstListingStage,
    schedule: listingSchedule(row, row.firstListingStage, row.firstListingPendingAction),
    ...(typeof row.firstListingPendingAction === "string" ? { pendingAction: row.firstListingPendingAction } : {}),
    quoteCents: typeof row.firstListingQuote === "number" ? row.firstListingQuote : null,
    planQuoteCents: plan.quoteCents,
    reason: typeof row.firstListingReason === "string" ? row.firstListingReason : null,
    spu: typeof row.firstListingSpu === "string" ? row.firstListingSpu : null,
    canList: row.firstListingCanList === 1
      && (row.firstListingStage === "ready_to_list"
        || (row.firstListingStage === "stock" && row.firstListingImmediate === 0)),
    immediateListing: row.firstListingImmediate !== 0,
  } : undefined;
  return {
    historyId: String(row.historyId),
    ...(row.provider === "openapi" ? { openApi: true } : {}),
    sourceProductId: String(row.sourceProductId),
    imageResourceRef: mediaResourceRef(row.contentJson, plan?.padResourceIds),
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
    deletable: true,
    ...(firstListing ? { firstListing } : {}),
  };
}

function mediaResourceRef(contentJson: unknown, padResourceIds: string[] = []): string | null {
  try {
    const content = JSON.parse(String(contentJson)) as {
      firstListingPadResourceIds?: string[];
      media?: Array<{ sourceResourceId?: unknown; sourceAssetRef?: unknown; assetRef?: unknown }>;
    };
    const pads = new Set([...padResourceIds, ...(content.firstListingPadResourceIds ?? [])]);
    const media = (Array.isArray(content.media) ? content.media : []).filter(({ sourceResourceId }) =>
      typeof sourceResourceId !== "string" || (!sourceResourceId.startsWith("library:") && !pads.has(sourceResourceId)));
    for (const item of media) {
      if (typeof item.sourceAssetRef === "string" && item.sourceAssetRef.trim()) {
        return item.sourceAssetRef.trim();
      }
    }
    for (const item of media) {
      if (typeof item.assetRef === "string" && item.assetRef.trim()) {
        return item.assetRef.trim();
      }
    }
    return null;
  } catch {
    return null;
  }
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

export async function historyForAttempts(database: SchemaDatabase, ids: string[]) {
  if (!ids.length) return [];
  const rows = await database.query<Record<string, unknown>>(`
    SELECT ${historyColumns} ${historyJoins}
    WHERE a.history_removed_at IS NULL AND a.attempt_id IN (${ids.map((_, i) => "$" + (i + 1)).join(", ")})
  `, ids);
  return rows.map(projectHistoryRecord);
}
