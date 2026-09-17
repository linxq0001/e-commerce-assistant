import type { DatabaseSync } from "node:sqlite";
import type { PlatformRuleSet, PublishingAdapters } from "./publishing-browser.js";
import { confirmPublication } from "./publication-lifecycle.js";
import {
  applyPlatformVariantMapping,
  dispatchPlatformProduct,
  getPlatformProduct,
} from "./platform-products.js";
import {
  readCollectedProduct,
  type CollectionServiceConnection,
} from "./collection-service-import.js";
import { hashJson } from "./json-hash.js";
import { mapSourceParameters } from "./source-parameter-mapping.js";
import { PublishingRequestError, readTargetStoreRules } from "./target-store.js";
import { deriveVariantAxes } from "./publishing-claims.js";
import { evaluateComplianceIssues } from "./publishing-draft-readiness.js";
import { merchantDeclarations } from "./merchant-declarations.js";
import { evaluateStorePublicationEligibility } from "./publication-history.js";

export type StoreRules = Awaited<ReturnType<typeof readTargetStoreRules>>;

/**
 * 一次批量请求里 (店铺, 类目) 只读一次平台页面：单草稿预检本来就会逐店铺读规则，
 * 放大到多草稿时不做缓存会把浏览器读爆。
 */
export interface PlatformDraftPreflightOptions {
  storeRules?: Map<string, Promise<StoreRules>>;
}

export async function preflightPlatformDraft(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  draftId: string,
  body: unknown,
  now: Date,
  collectionService?: CollectionServiceConnection,
  options: PlatformDraftPreflightOptions = {},
) {
  const storeIds = parseStoreIds(body);
  const draft = getPlatformProduct(database, draftId);
  const product = collectionService
    ? await readCollectedProduct(collectionService, draft.sourceProductId)
    : undefined;
  const items = [];
  for (const storeId of storeIds) {
    try {
      validatePlatformDraftStore(database, draft.platform, storeId);
      assertPublicationEligible(database, draft, storeId);
      const rules = await readRulesOnce(
        database, dataDir, adapters, storeId, draft.content.categoryId, now, options,
      );
      const sourceMappedFields = product ? mapSourceParameters(product, rules.fields) : {};
      const effectiveDynamicFields = {
        ...sourceMappedFields,
        ...draft.content.dynamicFields,
        ...merchantDeclarations(draft.platform),
      };
      const issues = evaluateStoreIssues(draft, rules, effectiveDynamicFields);
      items.push({
        storeId,
        ok: issues.length === 0,
        ...(issues.length ? { code: "draft_not_ready", detail: "The publishing draft is not ready for this store." } : {}),
        issues,
        fieldLabels: issueFieldLabels(rules, issues),
        sourceMappedFieldCount: Object.keys(sourceMappedFields).length,
      });
    } catch (error) {
      if (error instanceof PublishingRequestError) {
        items.push({ storeId, ok: false, code: error.code, detail: error.message, issues: [] });
      } else {
        items.push({
          storeId,
          ok: false,
          code: "store_rules_unavailable",
          detail: "The latest platform rules could not be read for this store.",
          issues: [],
        });
      }
    }
  }
  return { draftId: draft.draftId, revisionId: draft.revisionId, items };
}

async function readRulesOnce(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  storeId: string,
  categoryId: string,
  now: Date,
  options: PlatformDraftPreflightOptions,
): Promise<StoreRules> {
  const cache = options.storeRules;
  if (!cache) return await readTargetStoreRules(database, dataDir, adapters, storeId, categoryId, now);
  const key = `${storeId}:${categoryId}`;
  const cached = cache.get(key);
  if (cached) return await cached;
  const pending = readTargetStoreRules(database, dataDir, adapters, storeId, categoryId, now);
  cache.set(key, pending);
  return await pending;
}

export async function preparePlatformDraftFieldSchema(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  draftId: string,
  categoryId: string | undefined,
  now: Date,
  collectionService?: CollectionServiceConnection,
  options: { localOnly?: boolean } = {},
) {
  const draft = getPlatformProduct(database, draftId);
  const selectedCategoryId = categoryId?.trim() || draft.content.categoryId;
  if (!selectedCategoryId) {
    throw new PublishingRequestError("category_required", "Choose a terminal platform category first.", 400);
  }
  const productPromise = collectionService
    ? readCollectedProduct(collectionService, draft.sourceProductId)
    : Promise.resolve(undefined);
  const cached = database.prepare(`
    SELECT rule.rule_version_id AS ruleVersionId, rule.store_id AS storeId,
      rule.content_hash AS contentHash, rule.rules_json AS rulesJson,
      rule.parser_version AS parserVersion
    FROM platform_rule_versions rule
    JOIN target_stores store ON store.store_id = rule.store_id
    WHERE store.platform = ? AND rule.category_id = ?
    ORDER BY rule.fetched_at DESC, rule.rule_version_id DESC
    LIMIT 1
  `).get(draft.platform, selectedCategoryId) as {
    ruleVersionId: string; storeId: string; contentHash: string; rulesJson: string;
    parserVersion: string;
  } | undefined;
  const cacheHasKnownBrokenControlDetection = draft.platform === "shein-us-marketplace"
    && ["shein-women-shoes-ziniao-3", "shein-women-shoes-ziniao-4"].includes(cached?.parserVersion ?? "");
  // 命中本地缓存的类目字段方案时不再打开平台页面；只有本地没有该末级类目时才读页面。
  let rulesSource: "local-cache" | "platform-page" = "local-cache";
  let rules: Awaited<ReturnType<typeof readTargetStoreRules>> | undefined = cached && !cacheHasKnownBrokenControlDetection
    ? {
      ruleVersionId: cached.ruleVersionId,
      storeId: cached.storeId,
      categoryId: selectedCategoryId,
      contentHash: cached.contentHash,
      ...JSON.parse(cached.rulesJson) as PlatformRuleSet,
    }
    : undefined;
  if (!rules) {
    if (options.localOnly) {
      throw new PublishingRequestError(
        "platform_rules_not_cached",
        "This category's field scheme has not been saved locally yet.",
        409,
      );
    }
    rulesSource = "platform-page";
    const stores = database.prepare(`
      SELECT store_id AS storeId
      FROM target_stores
      WHERE platform = ? AND connection_status = 'connected'
      ORDER BY created_at, store_id
    `).all(draft.platform) as Array<{ storeId: string }>;
    if (!stores.length) {
      throw new PublishingRequestError(
        "store_connection_required",
        "Connect one store on this platform before reading category fields.",
        409,
      );
    }
    let lastReadError: unknown;
    for (const store of stores) {
      try {
        rules = await readTargetStoreRules(
          database, dataDir, adapters, store.storeId, selectedCategoryId, now,
        );
        break;
      } catch (error) {
        lastReadError = error;
        if (error instanceof PublishingRequestError &&
          !["store_connection_required", "store_proxy_unavailable", "browser_binding_required",
            "browser_provider_unavailable", "ziniao_cli_failed"].includes(error.code)) {
          throw error;
        }
      }
    }
    if (!rules) {
      if (lastReadError instanceof PublishingRequestError) throw lastReadError;
      throw new PublishingRequestError(
        "store_rules_unavailable",
        "No connected store could read this category's fields.",
        409,
      );
    }
  }
  const product = await productPromise;
  const sourceMappedFields = product ? mapSourceParameters(product, rules.fields) : {};
  const fieldIds = new Set(rules.fields.map((field) => field.id));
  const currentFields = Object.fromEntries(Object.entries(draft.content.dynamicFields)
    .filter(([fieldId]) => fieldIds.has(fieldId)));
  const platformDefaults = rules.fields.some((field) => field.id === "brand")
    ? { brand: { value: "no-brand", source: "platform_rule" } }
    : {};
  const dynamicFields = { ...platformDefaults, ...sourceMappedFields, ...currentFields, ...merchantDeclarations(draft.platform) };
  const schemaDraft = selectedCategoryId === draft.content.categoryId
    ? draft
    : {
      ...draft,
      content: { ...draft.content, categoryId: selectedCategoryId },
      validationIssues: draft.validationIssues.filter((issue) => issue !== "category:required"),
    };
  return {
    draftId: draft.draftId,
    revisionId: draft.revisionId,
    categoryId: selectedCategoryId,
    ruleVersionId: rules.ruleVersionId,
    rulesSource,
    fields: rules.fields,
    // 平台规格轴用于把来源规格映射成 SHEIN 的规格轴/值；没有读到时不返回空数组。
    variantAxes: rules.variantAxes ?? [],
    // 商家看到的是“实际会用的映射”：系统自动匹配结果 + 草稿里已确认的人工覆盖。
    variantAxisMapping: applyPlatformVariantMapping(
      product ? deriveVariantAxes(product, rules.variantAxes ?? []) : [],
      draft.content.variantAxes,
    ),
    dynamicFields,
    issues: evaluateStoreIssues(schemaDraft, rules, dynamicFields),
    sourceMappedFieldIds: Object.keys(sourceMappedFields),
  };
}

export async function publishPlatformDraft(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  collectionService: CollectionServiceConnection | undefined,
  draftId: string,
  body: unknown,
  idempotencyKey: string,
  now: Date,
) {
  if ((body as { confirmed?: unknown })?.confirmed !== true) {
    throw new PublishingRequestError(
      "publication_confirmation_required",
      "Confirm this publishing draft explicitly.",
      400,
    );
  }
  const storeIds = parseStoreIds(body);
  const expectedRevisionId = (body as { revisionId?: unknown })?.revisionId;
  if (typeof expectedRevisionId !== "string" || !expectedRevisionId) {
    throw new PublishingRequestError(
      "draft_revision_changed",
      "Refresh the publishing draft before opening the editor.",
      409,
    );
  }
  const requestHash = hashJson({ draftId, revisionId: expectedRevisionId, storeIds: [...storeIds].sort(), confirmed: true });
  const replay = database.prepare(`
    SELECT request_hash AS requestHash, response_json AS responseJson, completed
    FROM platform_draft_publication_idempotency WHERE idempotency_key = ?
  `).get(idempotencyKey) as {
    requestHash: string;
    responseJson: string;
    completed: number;
  } | undefined;
  if (replay) {
    if (replay.requestHash !== requestHash) {
      throw new PublishingRequestError("idempotency_key_reused", "The idempotency key was reused.", 409);
    }
    if (replay.completed) {
      return { response: JSON.parse(replay.responseJson), idempotent: true };
    }
  }
  const draft = getPlatformProduct(database, draftId);
  if (expectedRevisionId !== draft.revisionId) {
    throw new PublishingRequestError(
      "draft_revision_changed",
      "The publishing draft changed. Refresh it before opening the editor.",
      409,
    );
  }
  type PublicationItem = {
    storeId: string;
    ok: boolean;
    attemptId?: string;
    code?: string;
    detail?: string;
    issues: string[];
  };
  const partialResponse = replay
    ? JSON.parse(replay.responseJson) as { draftId: string; revisionId: string; items: PublicationItem[] }
    : { draftId, revisionId: expectedRevisionId, items: [] as PublicationItem[] };
  if (!replay) {
    database.prepare(`
      INSERT INTO platform_draft_publication_idempotency (
        idempotency_key, request_hash, response_json, completed
      ) VALUES (?, ?, ?, 0)
    `).run(idempotencyKey, requestHash, JSON.stringify(partialResponse));
  }
  const items = partialResponse.items;
  for (const storeId of storeIds) {
    if (items.some((item) => item.storeId === storeId)) continue;
    const recoveredAttempt = database.prepare(`
      SELECT attempt.attempt_id AS attemptId
      FROM publication_attempts attempt
      JOIN publishing_drafts snapshot ON snapshot.draft_id = attempt.draft_id
      JOIN placement_tasks task ON task.task_id = snapshot.task_id
      WHERE attempt.idempotency_key = ? AND task.platform_product_id = ?
        AND attempt.store_id = ?
    `).get(`${idempotencyKey}:${storeId}:confirm`, draftId, storeId) as {
      attemptId: string;
    } | undefined;
    if (recoveredAttempt) {
      items.push({ storeId, ok: true, attemptId: recoveredAttempt.attemptId, issues: [] });
      persistPublicationProgress(database, idempotencyKey, { ...partialResponse, items }, false);
      continue;
    }
    try {
      validatePlatformDraftStore(database, draft.platform, storeId);
      assertPublicationEligible(database, draft, storeId);
      // 最终确认只做数据库内的编排：平台规则必须在预检阶段读完并缓存。
      // 这里读平台页面会把任务创建挂到浏览器响应时间上，也绕过运营人员的预检复核。
      const cachedRules = database.prepare(`
        SELECT 1 FROM platform_rule_versions WHERE store_id = ? AND category_id = ? LIMIT 1
      `).get(storeId, draft.content.categoryId);
      if (!cachedRules) {
        throw new PublishingRequestError(
          "preflight_required",
          "Run store preflight for this draft before confirming the publication.",
          409,
        );
      }
      const dispatched = await dispatchPlatformProduct(
        database,
        draftId,
        {
          storeId,
          categoryId: draft.content.categoryId,
          revisionId: expectedRevisionId,
        },
        `${idempotencyKey}:${storeId}:dispatch`,
        now,
        dataDir,
        collectionService,
      );
      const dispatchItem = dispatched.items[0] as {
        ok: boolean;
        draftId?: string;
        code?: string;
        detail?: string;
      };
      if (!dispatchItem.ok || !dispatchItem.draftId) {
        items.push({
          storeId,
          ok: false,
          code: dispatchItem.code ?? "draft_creation_failed",
          detail: dispatchItem.detail ?? "The store publishing snapshot could not be created.",
          issues: [],
        });
        persistPublicationProgress(database, idempotencyKey, { ...partialResponse, items }, false);
        continue;
      }
      const attempt = confirmPublication(
        database,
        dispatchItem.draftId,
        `${idempotencyKey}:${storeId}:confirm`,
        { confirmed: true, openEditor: true },
        now,
      );
      items.push({ storeId, ok: true, attemptId: attempt.attemptId, issues: [] });
    } catch (error) {
      if (error instanceof PublishingRequestError) {
        items.push({ storeId, ok: false, code: error.code, detail: error.message, issues: [] });
      } else {
        items.push({
          storeId,
          ok: false,
          code: "publication_orchestration_failed",
          detail: "This store could not be queued for publication.",
          issues: [],
        });
      }
      persistPublicationProgress(database, idempotencyKey, { ...partialResponse, items }, false);
    }
  }
  const response = { draftId, revisionId: expectedRevisionId, items };
  persistPublicationProgress(database, idempotencyKey, response, true);
  return { response, idempotent: false };
}

function persistPublicationProgress(
  database: DatabaseSync,
  idempotencyKey: string,
  response: unknown,
  completed: boolean,
): void {
  database.prepare(`
    UPDATE platform_draft_publication_idempotency
    SET response_json = ?, completed = ?
    WHERE idempotency_key = ?
  `).run(JSON.stringify(response), completed ? 1 : 0, idempotencyKey);
}

function parseStoreIds(body: unknown): string[] {
  const raw = (body as { storeIds?: unknown })?.storeIds;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100 ||
    raw.some((storeId) => typeof storeId !== "string" || !storeId.trim())) {
    throw new PublishingRequestError("invalid_request", "Choose between one and 100 target stores.", 400);
  }
  return [...new Set(raw.map((storeId) => String(storeId).trim()))];
}

/**
 * 发布确认必须复用发布历史页面用的同一套资格规则，而不是另写一份“按草稿 +
 * 店铺”的判断；否则历史页说“不可发布”，实际提交却能建出第二条有效尝试。
 */
function assertPublicationEligible(
  database: DatabaseSync,
  draft: ReturnType<typeof getPlatformProduct>,
  storeId: string,
): void {
  const [result] = evaluateStorePublicationEligibility(database, {
    productCode: draft.content.productCode?.value ?? "",
    platform: draft.platform,
    storeIds: [storeId],
  });
  if (!result || result.state === "available") return;
  throw new PublishingRequestError(result.code, result.reason, 409);
}

function validatePlatformDraftStore(database: DatabaseSync, platform: string, storeId: string): void {
  const store = database.prepare(`
    SELECT platform, connection_status AS connectionStatus
    FROM target_stores WHERE store_id = ?
  `).get(storeId) as { platform: string; connectionStatus: string } | undefined;
  if (!store) throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
  if (store.platform !== platform) {
    throw new PublishingRequestError(
      "platform_mismatch",
      "A publishing draft can only use rules from a store on the same platform.",
      409,
    );
  }
  if (store.connectionStatus !== "connected") {
    throw new PublishingRequestError("store_connection_required", "Reconnect this store first.", 409);
  }
}

function evaluateStoreIssues(
  draft: ReturnType<typeof getPlatformProduct>,
  rules: PlatformRuleSet,
  dynamicFields: PlatformProductDynamicFields = draft.content.dynamicFields,
): string[] {
  const issues = [...draft.validationIssues, ...evaluateComplianceIssues(dynamicFields, rules)];
  // 与草稿就绪校验一致：平台字段方案里没有品牌字段的店铺（没有授权品牌）不要求品牌。
  // 与草稿就绪校验一致：平台字段方案里没有品牌字段的店铺（没有授权品牌）不要求品牌。
  if ((rules.fields ?? []).some((field) => field.id === "brand")
    && dynamicFields.brand?.value !== "no-brand") {
    issues.push("field:brand:no-brand-required");
  }
  for (const field of rules.fields ?? []) {
    const conditionsMet = (field.conditions ?? []).every(({ fieldId, equals }) =>
      dynamicFields[fieldId]?.value === equals);
    const value = dynamicFields[field.id]?.value;
    if (field.required && conditionsMet && !hasFieldValue(value)) {
      issues.push(`field:${field.id}:required`);
      continue;
    }
    const optionIds = fieldOptionIds(value);
    if (hasFieldValue(value) && field.options?.length &&
      (!optionIds.length || optionIds.some((optionId) => !field.options!.includes(optionId)))) {
      issues.push(`field:${field.id}:option`);
    }
    if (field.constraints?.ratioTotal !== undefined &&
      ratioTotal(value) !== field.constraints.ratioTotal) issues.push(`field:${field.id}:ratio-total`);
  }
  const media = draft.content.media;
  if (media.some((asset) => asset.width < (rules.media?.minimumWidth ?? 1) ||
    asset.height < (rules.media?.minimumHeight ?? 1))) {
    issues.push("media:dimensions");
  }
  if (rules.media?.maximumCount !== undefined && media.length > rules.media.maximumCount) {
    issues.push("media:maximum-count");
  }
  return [...new Set(issues)];
}

/** 预检问题里的动态字段中文名来自店铺规则，回传界面后不必再显示原始字段 ID。 */
function issueFieldLabels(rules: PlatformRuleSet, issues: string[]) {
  return Object.fromEntries((rules.fields ?? []).flatMap((field) =>
    field.label && issues.some((issue) => issue.startsWith(`field:${field.id}:`))
      ? [[field.id, field.label] as const]
      : []));
}

type PlatformProductDynamicFields = Record<
  string,
  { value: unknown; source: string; evidenceRef?: string }
>;

function hasFieldValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "" &&
    (!Array.isArray(value) || value.length > 0);
}

function fieldOptionIds(value: unknown): string[] {
  if (!Array.isArray(value)) return hasFieldValue(value) ? [String(value)] : [];
  return value.flatMap((item) => {
    if (typeof item === "string" || typeof item === "number") return [String(item)];
    if (item && typeof item === "object" && "optionId" in item) {
      const optionId = (item as { optionId?: unknown }).optionId;
      return typeof optionId === "string" || typeof optionId === "number" ? [String(optionId)] : [];
    }
    return [];
  });
}

function ratioTotal(value: unknown): number | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const ratios = value.map((item) => item && typeof item === "object" && "ratio" in item
    ? Number((item as { ratio?: unknown }).ratio)
    : NaN);
  return ratios.every(Number.isFinite) ? ratios.reduce((total, ratio) => total + ratio, 0) : undefined;
}
