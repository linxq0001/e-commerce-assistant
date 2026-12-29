import { randomUUID } from "node:crypto";
import { type SchemaDatabase } from "../../db/schema-db.js";
import type { PublishingAdapters } from "./publishing-browser.js";
import type { CollectionServiceConnection } from "./collection-service-import.js";
import { getPlatformProduct } from "./platform-products.js";
import {
  confirmPlatformDraftStore,
  findConfirmedPlatformDraftStore,
  mapWithPublicationConcurrency,
  parseImmediateListingByStore,
  prefetchStorePublishQuotas,
  preflightPlatformDraft,
  publicationDispatchConcurrency,
  type StoreRules,
} from "./platform-draft-publication.js";
import { countDraftSkcs, type DraftContent } from "./publishing-draft-readiness.js";
import type { SelectionServiceConnection } from "./selection-service-client.js";
import type { StorePublishQuotaSnapshot, StoreServiceClient } from "./store-service-client.js";
import { hashJson } from "./json-hash.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import { PublishingRequestError } from "./target-store.js";

/**
 * 批量发布的规模上限。Web 端展示同一组数字，服务端仍然自己校验一次，
 * 因为绕过界面直接调用接口也要受同样的限制。
 */
export const batchPublicationLimits = {
  maxDrafts: 100,
  maxStores: 20,
  maxCombinations: 1_000,
} as const;

export interface BatchDraftRef {
  draftId: string;
  revisionId: string;
}

interface BatchRequest {
  platform: string;
  drafts: BatchDraftRef[];
  storeIds: string[];
}

export interface BatchCombinationResult {
  draftId: string;
  revisionId: string;
  storeId: string;
  ok: boolean;
  code?: string;
  detail?: string;
  issues: string[];
  fieldLabels?: Record<string, string>;
  attemptId?: string;
}

export interface BatchPublishResponse {
  batchId: string;
  platform: string;
  summary: { started: number; blocked: number; total: number };
  items: BatchCombinationResult[];
}

/**
 * 批量预检：把“发布草稿 × 目标店铺”展开成完整笛卡尔积，逐组合复用单草稿
 * 预检，但不创建投放任务、店铺发布快照或发布尝试。
 */
export async function batchPreflightPlatformDrafts(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  body: unknown,
  now: Date,
  collectionService?: CollectionServiceConnection,
  selectionService?: SelectionServiceConnection,
  storeService?: StoreServiceClient,
) {
  const request = await validateBatchRequest(database, body);
  const storeRules = new Map<string, Promise<StoreRules>>();
  const firstListingWarehouses = new Map<string, Promise<void>>();
  const openApiReadyByStore = new Map<string, Promise<boolean>>();
  const publishQuotas = await prefetchStorePublishQuotas(request.storeIds, storeService);
  const remainingQuotaByStore = await initRemainingQuotaMap(request.storeIds, publishQuotas);
  const items: BatchCombinationResult[] = [];
  for (const draft of request.drafts) {
    const current = await getPlatformProduct(database, draft.draftId);
    // 预检同样绑定请求里的修订：草稿已经被改过就在矩阵里直接说明，而不是留到确认才报错。
    if (current.revisionId !== draft.revisionId) {
      for (const storeId of request.storeIds) {
        items.push({
          draftId: draft.draftId, revisionId: draft.revisionId, storeId,
          ok: false, issues: [], code: "draft_revision_changed",
          detail: "The publishing draft changed after it was selected.",
        });
      }
      continue;
    }
    const draftSkcCount = countDraftSkcs(current.content as DraftContent);
    const preflight = await preflightPlatformDraft(
      database, dataDir, adapters, draft.draftId,
      { storeIds: request.storeIds }, now, collectionService,
      {
        storeRules,
        selectionService,
        storeService,
        firstListingWarehouses,
        publishQuotas,
        remainingQuotaByStore,
        openApiReadyByStore,
      },
    );
    for (const item of preflight.items) {
      if (item.ok && remainingQuotaByStore.has(item.storeId)) {
        remainingQuotaByStore.set(item.storeId, Math.max(0, remainingQuotaByStore.get(item.storeId)! - draftSkcCount));
      }
      items.push({
        draftId: draft.draftId,
        revisionId: draft.revisionId,
        ...combinationResult(item),
      });
    }
  }
  return { platform: request.platform, combinationCount: items.length, items };
}

/**
 * 批量确认。一次请求只授权一次，但每个组合仍然独立创建投放任务、店铺发布快照
 * 和发布尝试；幂等键相同就重放已处理结果并继续未完成组合。
 */
export async function batchPublishPlatformDrafts(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  collectionService: CollectionServiceConnection | undefined,
  body: unknown,
  idempotencyKey: string,
  now: Date,
  selectionService?: SelectionServiceConnection,
  storeService?: StoreServiceClient,
): Promise<{ response: BatchPublishResponse; idempotent: boolean }> {
  if ((body as { confirmed?: unknown })?.confirmed !== true) {
    throw new PublishingRequestError(
      "publication_confirmation_required",
      "Confirm this batch explicitly.",
      400,
    );
  }
  const request = await validateBatchRequest(database, body);
  const immediateListingByStore = parseImmediateListingByStore(body);
  const immediateListingHash = immediateListingByStore
    ? Object.fromEntries(
        [...request.storeIds].sort()
          .filter((storeId) => storeId in immediateListingByStore)
          .map((storeId) => [storeId, immediateListingByStore[storeId]!]),
      )
    : undefined;
  const requestHash = hashJson({
    platform: request.platform,
    drafts: request.drafts.map((draft) => ({ draftId: draft.draftId, revisionId: draft.revisionId })),
    storeIds: [...request.storeIds].sort(),
    confirmed: true,
    ...(immediateListingHash && Object.keys(immediateListingHash).length ? { immediateListingByStore: immediateListingHash } : {}),
  });
  const replay = await database.queryOne<{
    batchId: string; requestHash: string; responseJson: string; completed: number;
  }>(`
    SELECT batch_id AS "batchId", request_hash AS "requestHash",
      response_json AS "responseJson", completed
    FROM platform_draft_batch_publications WHERE idempotency_key = $1
  `, [idempotencyKey]);
  if (replay) {
    if (replay.requestHash !== requestHash) {
      throw new PublishingRequestError("idempotency_key_reused", "The idempotency key was reused.", 409);
    }
    if (replay.completed) {
      return { response: JSON.parse(replay.responseJson) as BatchPublishResponse, idempotent: true };
    }
  }
  const partial: BatchPublishResponse = replay
    ? JSON.parse(replay.responseJson) as BatchPublishResponse
    : { batchId: randomUUID(), platform: request.platform, summary: summarize([]), items: [] };
  if (!replay) {
    await database.execute(`
      INSERT INTO platform_draft_batch_publications (
        idempotency_key, batch_id, request_hash, response_json, completed, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, 0, $5, $6)
      ON CONFLICT (idempotency_key) DO NOTHING
    `, [
      idempotencyKey, partial.batchId, requestHash, JSON.stringify(partial),
      now.toISOString(), now.toISOString(),
    ]);
  }

  const storeRules = new Map<string, Promise<StoreRules>>();
  const openApiReadyByStore = new Map<string, Promise<boolean>>();
  const publishQuotas = await prefetchStorePublishQuotas(request.storeIds, storeService);
  const remainingQuotaByStore = await initRemainingQuotaMap(request.storeIds, publishQuotas);
  let persistChain = Promise.resolve();
  const recordBatchItem = (item: BatchCombinationResult) => {
    persistChain = persistChain.then(async () => {
      partial.items.push(item);
      await persistBatchProgress(database, idempotencyKey, partial, false, now);
    });
    return persistChain;
  };
  await mapWithPublicationConcurrency(request.storeIds, publicationDispatchConcurrency(), async (storeId) => {
    for (const draft of request.drafts) {
      if (partial.items.some((item) => item.draftId === draft.draftId && item.storeId === storeId)) continue;
      const item = await publishCombination({
        database, dataDir, adapters, collectionService, selectionService, storeService, draft, storeId, storeRules,
        openApiReadyByStore, publishQuotas, remainingQuotaByStore, idempotencyKey, now,
        ...(immediateListingByStore && storeId in immediateListingByStore
          ? { immediateListing: immediateListingByStore[storeId]! }
          : {}),
      });
      await recordBatchItem(item);
    }
  });
  await persistChain;
  const draftOrder = new Map(request.drafts.map((d, index) => [d.draftId, index]));
  const storeOrder = new Map(request.storeIds.map((id, index) => [id, index]));
  partial.items.sort((a, b) =>
    (draftOrder.get(a.draftId) ?? 0) - (draftOrder.get(b.draftId) ?? 0)
    || (storeOrder.get(a.storeId) ?? 0) - (storeOrder.get(b.storeId) ?? 0));
  partial.summary = summarize(partial.items);
  await persistBatchProgress(database, idempotencyKey, partial, true, now);
  await recordPublishingOperation(database, "platform_drafts_batch_published", "platform_draft_batch", partial.batchId, {
    platform: partial.platform,
    draftCount: request.drafts.length,
    storeCount: request.storeIds.length,
    started: partial.summary.started,
    blocked: partial.summary.blocked,
    draftIds: request.drafts.map((draft) => draft.draftId),
    storeIds: request.storeIds,
  }, now);
  return { response: partial, idempotent: false };
}

async function publishCombination(input: {
  database: SchemaDatabase;
  dataDir: string;
  adapters: PublishingAdapters;
  collectionService: CollectionServiceConnection | undefined;
  selectionService: SelectionServiceConnection | undefined;
  storeService: StoreServiceClient | undefined;
  draft: BatchDraftRef;
  storeId: string;
  storeRules: Map<string, Promise<StoreRules>>;
  openApiReadyByStore: Map<string, Promise<boolean>>;
  publishQuotas: Map<string, Promise<StorePublishQuotaSnapshot | undefined>>;
  remainingQuotaByStore: Map<string, number>;
  idempotencyKey: string;
  now: Date;
  immediateListing?: boolean;
}): Promise<BatchCombinationResult> {
  const { database, dataDir, adapters, collectionService, draft, storeId, now } = input;
  const base = { draftId: draft.draftId, revisionId: draft.revisionId, storeId };
  const combinationKey = `${input.idempotencyKey}:${draft.draftId}:${storeId}`;
  const recoveredAttemptId = await findConfirmedPlatformDraftStore(database, draft.draftId, storeId, combinationKey);
  if (recoveredAttemptId) return { ...base, ok: true, issues: [], attemptId: recoveredAttemptId };
  const current = await getPlatformProduct(database, draft.draftId);
  // 预检后草稿被改过时只拦这一个草稿的组合，其他草稿照原请求继续。
  if (current.revisionId !== draft.revisionId) {
    return { ...base, ok: false, code: "draft_revision_changed", issues: [],
      detail: "The publishing draft changed after preflight. Run preflight again." };
  }
  const draftSkcCount = countDraftSkcs(current.content as DraftContent);
  const preflight = await preflightPlatformDraft(
    database, dataDir, adapters, draft.draftId, { storeIds: [storeId] }, now, collectionService,
    {
      storeRules: input.storeRules,
      preferCached: true,
      selectionService: input.selectionService,
      storeService: input.storeService,
      openApiReadyByStore: input.openApiReadyByStore,
      publishQuotas: input.publishQuotas,
      remainingQuotaByStore: input.remainingQuotaByStore,
    },
  );
  const item = preflight.items[0];
  if (!item || !item.ok) {
    return {
      ...base,
      ...(item ? combinationResult(item) : { ok: false, issues: [], code: "draft_not_ready" }),
    };
  }
  try {
    const result = await confirmPlatformDraftStore(
      database, dataDir, collectionService, draft.draftId, draft.revisionId,
      storeId, combinationKey, now, input.selectionService, input.storeService,
      {
        publishQuotas: input.publishQuotas,
        remainingQuotaByStore: input.remainingQuotaByStore,
        ...(input.immediateListing !== undefined ? { immediateListing: input.immediateListing } : {}),
      },
    );
    if (!result.ok || !result.attemptId) {
      return {
        ...base, ok: false, issues: result.issues,
        code: result.code ?? "publication_orchestration_failed",
        ...(result.detail ? { detail: result.detail } : {}),
      };
    }
    if (input.remainingQuotaByStore.has(storeId)) {
      input.remainingQuotaByStore.set(storeId, Math.max(0, input.remainingQuotaByStore.get(storeId)! - draftSkcCount));
    }
    return { ...base, ok: true, issues: [], attemptId: result.attemptId };
  } catch (error) {
    if (!(error instanceof PublishingRequestError)) throw error;
    return { ...base, ok: false, issues: [], code: error.code, detail: error.message };
  }
}

async function persistBatchProgress(
  database: SchemaDatabase,
  idempotencyKey: string,
  response: BatchPublishResponse,
  completed: boolean,
  now: Date,
): Promise<void> {
  response.summary = summarize(response.items);
  await database.execute(`
    UPDATE platform_draft_batch_publications
    SET response_json = $1, completed = $2, updated_at = $3
    WHERE idempotency_key = $4
  `, [JSON.stringify(response), completed ? 1 : 0, now.toISOString(), idempotencyKey]);
}

function summarize(items: BatchCombinationResult[]): BatchPublishResponse["summary"] {
  const started = items.filter((item) => item.ok).length;
  return { started, blocked: items.length - started, total: items.length };
}

/** 预检结果和批量结果共用同一份逐组合投影，避免两处各拼一遍字段。 */
function combinationResult(item: {
  storeId: string;
  ok: boolean;
  issues: string[];
  code?: string;
  detail?: string;
  fieldLabels?: Record<string, string>;
}): Pick<BatchCombinationResult, "storeId" | "ok" | "issues" | "code" | "detail" | "fieldLabels"> {
  return {
    storeId: item.storeId,
    ok: item.ok,
    issues: item.issues,
    ...(item.code ? { code: item.code } : {}),
    ...(item.detail ? { detail: item.detail } : {}),
    ...(item.fieldLabels ? { fieldLabels: item.fieldLabels } : {}),
  };
}

/** 校验并解析批量请求；它会查库确认草稿与店铺存在，所以叫 validate 而不是 parse。 */
async function validateBatchRequest(database: SchemaDatabase, body: unknown): Promise<BatchRequest> {
  const input = body as { platform?: unknown; drafts?: unknown; storeIds?: unknown };
  if (typeof input?.platform !== "string" || !input.platform.trim()) {
    throw new PublishingRequestError("invalid_request", "Choose one target platform.", 400);
  }
  const platform = input.platform.trim();
  const drafts = parseDrafts(input.drafts);
  const storeIds = parseStoreIds(input.storeIds);
  if (drafts.length > batchPublicationLimits.maxDrafts || storeIds.length > batchPublicationLimits.maxStores) {
    throw limitExceeded();
  }
  if (drafts.length * storeIds.length > batchPublicationLimits.maxCombinations) throw limitExceeded();
  if (new Set(drafts.map((draft) => draft.draftId)).size !== drafts.length) {
    throw new PublishingRequestError(
      "duplicate_selection",
      "Each publishing draft can only appear once in a batch.",
      400,
    );
  }
  if (new Set(storeIds).size !== storeIds.length) {
    throw new PublishingRequestError(
      "duplicate_selection",
      "Each target store can only appear once in a batch.",
      400,
    );
  }
  for (const draft of drafts) {
    const product = await getPlatformProduct(database, draft.draftId);
    if (product.platform !== platform) {
      throw new PublishingRequestError(
        "draft_platform_mismatch",
        "A batch can only contain publishing drafts from the selected platform.",
        400,
      );
    }
  }
  for (const storeId of storeIds) await assertStorePlatform(database, storeId, platform);
  return { platform, drafts, storeIds };
}

function parseDrafts(value: unknown): BatchDraftRef[] {
  if (!Array.isArray(value) || !value.length) {
    throw new PublishingRequestError("invalid_request", "Choose between one and 100 publishing drafts.", 400);
  }
  return value.map((entry) => {
    const draft = entry as { draftId?: unknown; revisionId?: unknown };
    if (typeof draft?.draftId !== "string" || !draft.draftId.trim() ||
      typeof draft.revisionId !== "string" || !draft.revisionId.trim()) {
      throw new PublishingRequestError(
        "invalid_request",
        "Every draft needs an explicit revision.",
        400,
      );
    }
    return { draftId: draft.draftId.trim(), revisionId: draft.revisionId.trim() };
  });
}

function parseStoreIds(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length) {
    throw new PublishingRequestError("invalid_request", "Choose between one and 20 target stores.", 400);
  }
  return value.map((entry) => {
    if (typeof entry !== "string" || !entry.trim()) {
      throw new PublishingRequestError("invalid_request", "Target store IDs must be strings.", 400);
    }
    return entry.trim();
  });
}

async function assertStorePlatform(
  database: SchemaDatabase,
  storeId: string,
  platform: string,
): Promise<void> {
  const store = await database.queryOne<{ platform: string }>(
    "SELECT platform FROM target_stores WHERE store_id = $1",
    [storeId],
  );
  if (!store) throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
  if (store.platform !== platform) {
    throw new PublishingRequestError(
      "store_platform_mismatch",
      "Every target store must belong to the selected platform.",
      400,
    );
  }
}

function limitExceeded() {
  return new PublishingRequestError(
    "batch_limit_exceeded",
    `A batch is limited to ${batchPublicationLimits.maxDrafts} drafts, ` +
      `${batchPublicationLimits.maxStores} stores and ${batchPublicationLimits.maxCombinations} combinations.`,
    400,
  );
}

async function initRemainingQuotaMap(
  storeIds: string[],
  publishQuotas: Map<string, Promise<StorePublishQuotaSnapshot | undefined>>,
): Promise<Map<string, number>> {
  const remaining = new Map<string, number>();
  for (const storeId of [...new Set(storeIds)]) {
    const quota = await publishQuotas.get(storeId);
    if (quota?.status === "ok" && quota.isControlled && quota.availableQuota !== null) {
      remaining.set(storeId, quota.availableQuota);
    }
  }
  return remaining;
}
