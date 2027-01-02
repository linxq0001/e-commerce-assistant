import { libraryPad } from "./pad-library.js";
import { detectEvidenceScope } from "./platform-category-resolver.js";
import { type SchemaDatabase } from "../../db/schema-db.js";
import type { PlatformRuleSet, PublishingAdapters } from "./publishing-browser.js";
import { confirmPublication } from "./publication-lifecycle.js";
import {
  applyPlatformVariantMapping,
  dispatchPlatformProduct,
  getPlatformProduct,
  listPlatformProducts,
} from "./platform-products.js";
import {
  readCollectedProduct,
  type CollectedProduct,
  type CollectionServiceConnection,
} from "./collection-service-import.js";
import { hashJson } from "./json-hash.js";
import { mapSourceParameters } from "./source-parameter-mapping.js";
import {
  isStoreOpenApiReady,
  PublishingRequestError,
  readTargetStoreRules,
  saveTargetStoreRuleVersion,
  type StoreOpenApiLookup,
} from "./target-store.js";
import { deriveVariantAxes } from "./publishing-claims.js";
import { applyAutoConfirmedAiAttributes, countDraftSkcs, evaluateComplianceIssues, evaluateDraftIssues, evaluateRequiredAiDraftFields, evaluateSheinAiReviewIssues, evaluateSheinAiAttributes, exceedsColorLimit, isGalleryMediaRole, issueFieldLabels, sheinAiReviewMode } from "./publishing-draft-readiness.js";
import { merchantDeclarations } from "./merchant-declarations.js";
import { evaluateStorePublicationEligibility } from "./publication-history.js";
import { readFirstListingQuote, type SelectionServiceConnection } from "./selection-service-client.js";
import { firstListingMedia, firstListingSkuTargets, firstListingWarehouse } from "./first-listing-rules.js";
import { getFirstListingStoreSettings, isFirstListingEnabled, type FirstListingPlan } from "./first-listing-workflow.js";
import { getDraft, saveStoreSnapshotRevision } from "./publishing-drafts.js";
import type { DraftContent } from "./publishing-draft-readiness.js";
import type { StorePublishQuotaSnapshot, StoreServiceClient } from "./store-service-client.js";

export type StoreRules = Awaited<ReturnType<typeof readTargetStoreRules>>;

const DEFAULT_PUBLICATION_DISPATCH_CONCURRENCY = 4;

export function publicationDispatchConcurrency(): number {
  const parsed = Number(process.env.PUBLICATION_DISPATCH_CONCURRENCY);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.min(8, Math.trunc(parsed)) : DEFAULT_PUBLICATION_DISPATCH_CONCURRENCY;
}

export async function mapWithPublicationConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!items.length) return [];
  const limit = Math.max(1, Math.min(items.length, Math.trunc(concurrency)));
  const results = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]!, index);
    }
  }));
  return results;
}

/**
 * 一次批量请求里 (店铺, 类目) 只读一次平台页面：单草稿预检本来就会逐店铺读规则，
 * 放大到多草稿时不做缓存会把浏览器读爆。
 */
export interface PlatformDraftPreflightOptions {
  storeRules?: Map<string, Promise<StoreRules>>;
  preferCached?: boolean;
  selectionService?: SelectionServiceConnection | undefined;
  storeService?: StoreServiceClient | undefined;
  firstListingWarehouses?: Map<string, Promise<void>>;
  firstListingQuote?: Map<string, ReturnType<typeof readFirstListingQuote>>;
  checkedFirstListingMedia?: Set<string>;
  publishQuotas?: Map<string, Promise<StorePublishQuotaSnapshot | undefined>>;
  remainingQuotaByStore?: Map<string, number>;
  openApiReadyByStore?: Map<string, Promise<boolean>>;
}

export async function prefetchStorePublishQuotas(
  storeIds: readonly string[],
  storeService?: StoreServiceClient,
  cache: Map<string, Promise<StorePublishQuotaSnapshot | undefined>> = new Map(),
): Promise<Map<string, Promise<StorePublishQuotaSnapshot | undefined>>> {
  const missing = [...new Set(storeIds)].filter((id) => !cache.has(id));
  if (missing.length && storeService?.readPublishQuotas) {
    const batchPromise = storeService.readPublishQuotas(missing).catch(() => []);
    for (const storeId of missing) {
      cache.set(
        storeId,
        batchPromise.then((items) => items.find((item) => item.storeId === storeId)),
      );
    }
  }
  return cache;
}

export async function assertStorePublishQuota(
  storeId: string,
  requiredSkcCount: number,
  storeService?: StoreServiceClient,
  publishQuotas?: Map<string, Promise<StorePublishQuotaSnapshot | undefined>>,
  remainingQuotaByStore?: Map<string, number>,
): Promise<void> {
  const cache = await prefetchStorePublishQuotas([storeId], storeService, publishQuotas);
  let pending = cache.get(storeId);
  if (!pending && storeService?.readPublishQuota) {
    pending = storeService.readPublishQuota(storeId).catch(() => undefined);
    cache.set(storeId, pending);
  }
  const quota = await pending;
  if (!quota || quota.status !== "ok" || !quota.isControlled || quota.availableQuota === null) return;
  const available = remainingQuotaByStore?.has(storeId)
    ? remainingQuotaByStore.get(storeId)!
    : quota.availableQuota;
  if (quota.availableQuota <= 0) {
    throw new PublishingRequestError(
      "publish_quota_exceeded",
      "该店铺今日可发布额度已用完，请刷新额度或明日再试。",
      409,
    );
  }
  if (available < requiredSkcCount) {
    throw new PublishingRequestError(
      "store_quota_insufficient",
      `店铺剩余 SKC 可发布额度不足，不可发布（需要 ${requiredSkcCount}，剩余 ${available}）。`,
      409,
    );
  }
}

export async function preflightPlatformDraft(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  draftId: string,
  body: unknown,
  now: Date,
  collectionService?: CollectionServiceConnection,
  options: PlatformDraftPreflightOptions = {},
) {
  const storeIds = parseStoreIds(body);
  const refreshRules = (body as { refreshRules?: unknown })?.refreshRules === true;
  const publishQuotas = await prefetchStorePublishQuotas(storeIds, options.storeService, options.publishQuotas);
  const effectiveOptions: PlatformDraftPreflightOptions = {
    ...options,
    preferCached: options.preferCached ?? !refreshRules,
    publishQuotas,
    openApiReadyByStore: options.openApiReadyByStore ?? new Map<string, Promise<boolean>>(),
  };
  const draft = await getPlatformProduct(database, draftId);
  const requiredSkcCount = countDraftSkcs(draft.content as DraftContent);
  const product = collectionService
    ? await readCollectedProduct(collectionService, draft.sourceProductId)
    : undefined;
  let openApiRuleReads = Promise.resolve();
  const readRules = async (storeId: string): Promise<StoreRules> => {
    const load = () => readRulesOnce(database, dataDir, adapters, storeId, draft.content.categoryId, now, effectiveOptions);
    if (!effectiveOptions.preferCached || !await isStoreOpenApiReady(
      effectiveOptions.storeService, storeId, effectiveOptions.openApiReadyByStore,
    )) return load();

    // The first store fills the shared category cache before other OpenAPI stores read it.
    const pending = openApiRuleReads.then(load);
    openApiRuleReads = pending.then(() => undefined, () => undefined);
    return pending;
  };
  const items = await mapWithPublicationConcurrency(storeIds, publicationDispatchConcurrency(), async (storeId) => {
    try {
      await validatePlatformDraftStore(database, draft.platform, storeId);
      await assertPublicationEligible(database, draft, storeId);
      await assertStorePublishQuota(
        storeId,
        requiredSkcCount,
        options.storeService,
        publishQuotas,
        options.remainingQuotaByStore,
      );
      const rules = await readRules(storeId);
      const sourceMappedFields = product ? mapSourceParameters(product, rules.fields) : {};
      const effectiveDynamicFields = {
        ...sourceMappedFields,
        ...draft.content.dynamicFields,
        ...merchantDeclarations(draft.platform),
      };
      const defaults = await effectiveStoreDefaults(database, storeId, draft.content.defaults,
        draft.platform === "shein-us-marketplace" && rules.parserVersion.startsWith("shein-openapi"));
      const firstListing = await resolveFirstListing(database, draft, storeId, options.selectionService, effectiveOptions.firstListingQuote);
      if (firstListing) {
        validateFirstListingMedia(draft, rules, dataDir, rules.ruleVersionId, effectiveOptions.checkedFirstListingMedia);
        await assertFirstListingWarehouse(storeId, options.storeService, options.firstListingWarehouses);
        firstListingSkuTargets({
          variantAxes: product && rules.variantAxes?.length
            ? applyPlatformVariantMapping(deriveVariantAxes(product, rules.variantAxes), draft.content.variantAxes) as NonNullable<DraftContent["variantAxes"]>
            : draft.content.variantAxes ?? [],
          skus: draft.content.skus.map((sku) => ({ ...sku, storeSku: sku.sourceSkuId })),
        }, firstListing.quoteCents);
        defaults.warehouse = firstListingWarehouse;
      }
      const issues = evaluateStoreIssues(draft, rules, effectiveDynamicFields, {
        storeId,
        library: Boolean(firstListing && !draft.content.firstListingPadResourceIds?.length),
        defaults,
        ...(product ? { product } : {}),
      });
      return {
        storeId,
        ok: issues.length === 0,
        ...(issues.length ? { code: "draft_not_ready", detail: "The publishing draft is not ready for this store." } : {}),
        issues,
        fieldLabels: issueFieldLabels(rules, issues),
        sourceMappedFieldCount: Object.keys(sourceMappedFields).length,
      };
    } catch (error) {
      if (error instanceof PublishingRequestError) {
        return { storeId, ok: false, code: error.code, detail: error.message, issues: [] };
      }
      return {
        storeId,
        ok: false,
        code: "store_rules_unavailable",
        detail: "The latest platform rules could not be read for this store.",
        issues: [],
      };
    }
  });
  return { draftId: draft.draftId, revisionId: draft.revisionId, items };
}

async function readRulesOnce(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  storeId: string,
  categoryId: string,
  now: Date,
  options: PlatformDraftPreflightOptions,
): Promise<StoreRules> {
  const load = async (): Promise<StoreRules> => {
    const openApiReady = await isStoreOpenApiReady(
      options.storeService, storeId, options.openApiReadyByStore,
    );
    if (options.preferCached) {
      const orderColumn = "ctid";
      const cached = await database.queryOne<{
        ruleVersionId: string;
        contentHash: string;
        rulesJson: string;
        parserVersion: string;
        platform: string;
      }>(`
        SELECT rule.rule_version_id AS "ruleVersionId", rule.content_hash AS "contentHash",
          rule.rules_json AS "rulesJson", rule.parser_version AS "parserVersion",
          store.platform AS platform
        FROM platform_rule_versions rule
        JOIN target_stores store ON store.store_id = rule.store_id
        WHERE rule.store_id = $1 AND rule.category_id = $2
        ORDER BY rule.fetched_at DESC, rule.${orderColumn} DESC
        LIMIT 1
      `, [storeId, categoryId]);
      const broken = cached?.platform === "shein-us-marketplace"
        && ["shein-women-shoes-ziniao-3", "shein-women-shoes-ziniao-4"].includes(cached.parserVersion);
      const replacedByApi = cached?.platform === "shein-us-marketplace"
        && !cached.parserVersion.startsWith("shein-openapi")
        && openApiReady;
      if (cached && !broken && !replacedByApi) {
        return {
          ruleVersionId: cached.ruleVersionId,
          storeId,
          categoryId,
          contentHash: cached.contentHash,
          ...JSON.parse(cached.rulesJson) as PlatformRuleSet,
        };
      }
      if (openApiReady) {
        const shared = await database.queryOne<{ rulesJson: string }>(`
          SELECT rule.rules_json AS "rulesJson"
          FROM platform_rule_versions rule
          JOIN target_stores store ON store.store_id = rule.store_id
          WHERE store.platform = 'shein-us-marketplace'
            AND rule.category_id = $1
            AND rule.parser_version LIKE 'shein-openapi%'
          ORDER BY rule.fetched_at DESC, rule.${orderColumn} DESC
          LIMIT 1
        `, [categoryId]);
        if (shared) {
          const parsed = JSON.parse(shared.rulesJson) as PlatformRuleSet;
          const saved = await saveTargetStoreRuleVersion(database, storeId, categoryId, parsed, now);
          return {
            ruleVersionId: saved.ruleVersionId,
            storeId,
            categoryId,
            contentHash: saved.contentHash,
            ...parsed,
          };
        }
      }
    }
    return await readTargetStoreRules(database, dataDir, adapters, storeId, categoryId, now, {
      skipProfileLease: openApiReady,
      ...(options.storeService ? { storeService: options.storeService } : {}),
      ...(options.openApiReadyByStore ? { openApiReadyByStore: options.openApiReadyByStore } : {}),
      ...(!openApiReady ? { waitForLeaseMs: 8_000 } : {}),
    });
  };
  const cache = options.storeRules;
  if (!cache) return await load();
  const key = `${storeId}:${categoryId}`;
  const cached = cache.get(key);
  if (cached) return await cached;
  const pending = load();
  cache.set(key, pending);
  return await pending;
}

// SHEIN OpenAPI 会将鞋类款式和材质等属性统一标为普通项。只扩展可由图片或来源参数支持的枚举。
const sheinOptionalAiFields = new Set([
  "25", "31", "47", "77", "101", "128", "1000437", "1001137", "109", "106", "99", "45", "146",
  "160", "112", "1000003", "51", "68",
]);

export async function preparePlatformDraftFieldSchema(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  draftId: string,
  categoryId: string | undefined,
  now: Date,
  collectionService?: CollectionServiceConnection,
  options: { localOnly?: boolean; apiOnly?: boolean; storeService?: StoreOpenApiLookup } = {},
) {
  const draft = await getPlatformProduct(database, draftId);
  const { describe } = await loadPlatformDraftFieldSchema(database, dataDir, adapters, draft, categoryId, now, collectionService, options);
  return describe(draft);
}

export async function loadPlatformDraftFieldSchema(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  draft: Awaited<ReturnType<typeof getPlatformProduct>>,
  categoryId: string | undefined,
  now: Date,
  collectionService?: CollectionServiceConnection,
  options: { localOnly?: boolean; apiOnly?: boolean; storeService?: StoreOpenApiLookup; product?: CollectedProduct } = {},
) {
  const selectedCategoryId = categoryId?.trim() || draft.content.categoryId;
  if (!selectedCategoryId) {
    throw new PublishingRequestError("category_required", "Choose a terminal platform category first.", 400);
  }
  const cached = await database.queryOne<{
    ruleVersionId: string; storeId: string; contentHash: string; rulesJson: string;
    parserVersion: string;
  }>(`
    SELECT rule.rule_version_id AS "ruleVersionId", rule.store_id AS "storeId",
      rule.content_hash AS "contentHash", rule.rules_json AS "rulesJson",
      rule.parser_version AS "parserVersion"
    FROM platform_rule_versions rule
    JOIN target_stores store ON store.store_id = rule.store_id
    WHERE store.platform = $1 AND rule.category_id = $2
    ORDER BY rule.fetched_at DESC, rule.rule_version_id DESC
    LIMIT 1
  `, [draft.platform, selectedCategoryId]);
  const cacheHasKnownBrokenControlDetection = draft.platform === "shein-us-marketplace"
    && ["shein-women-shoes-ziniao-3", "shein-women-shoes-ziniao-4"].includes(cached?.parserVersion ?? "");
  let rulesSource: "local-cache" | "platform-page" | "shein-api" = "local-cache";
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
    const stores = await database.query<{ storeId: string }>(`
      SELECT store_id AS "storeId"
      FROM target_stores
      WHERE platform = $1 AND connection_status = 'connected'
      ORDER BY created_at, store_id
    `, [draft.platform]);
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
          {
            ...(options.apiOnly ? { apiOnly: true } : {}),
            ...(options.storeService ? { storeService: options.storeService } : {}),
          },
        );
        if (rules.parserVersion.startsWith("shein-openapi")) rulesSource = "shein-api";
        break;
      } catch (error) {
        lastReadError = error;
        if (error instanceof PublishingRequestError &&
          !["shein_openapi_authorization_required", "store_connection_required", "store_proxy_unavailable", "browser_binding_required",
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
  const product = options.product ?? (collectionService
    ? await readCollectedProduct(collectionService, draft.sourceProductId)
    : undefined);
  const fieldRules = rules;
  const sourceMappedFields = product ? mapSourceParameters(product, fieldRules.fields) : {};
  const sourceAxes = product ? deriveVariantAxes(product, fieldRules.variantAxes ?? []) : [];
  const fieldIds = new Set(fieldRules.fields.map((field) => field.id));
  const platformDefaults = fieldRules.fields.some((field) => field.id === "brand")
    ? { brand: { value: "no-brand", source: "platform_rule" } }
    : {};
  const describe = (draft: Awaited<ReturnType<typeof getPlatformProduct>>) => {
    const currentFields = Object.fromEntries(Object.entries(draft.content.dynamicFields)
      .filter(([fieldId]) => fieldIds.has(fieldId)));
    const baseDynamicFields = { ...platformDefaults, ...sourceMappedFields, ...currentFields, ...merchantDeclarations(draft.platform) };
    const dynamicFields = draft.platform === "shein-us-marketplace"
      ? applyAutoConfirmedAiAttributes(baseDynamicFields, fieldRules, sheinAiReviewMode())
      : baseDynamicFields;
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
      ruleVersionId: fieldRules.ruleVersionId,
      rulesSource,
      fields: fieldRules.fields,
      // 平台规格轴用于把来源规格映射成 SHEIN 的规格轴/值；没有读到时不返回空数组。
      variantAxes: fieldRules.variantAxes ?? [],
      // 商家看到的是“实际会用的映射”：系统自动匹配结果 + 草稿里已确认的人工覆盖。
      variantAxisMapping: applyPlatformVariantMapping(
        sourceAxes,
        draft.content.variantAxes,
      ),
      dynamicFields,
      issues: evaluateStoreIssues(schemaDraft, fieldRules, dynamicFields),
      optionalAiFieldIds: draft.platform === "shein-us-marketplace"
        ? fieldRules.fields.filter((field) => !field.required && field.requirement !== "recommended"
          && field.options?.length && sheinOptionalAiFields.has(field.id)).map((field) => field.id)
        : [],
      sourceMappedFieldIds: Object.keys(sourceMappedFields),
    };
  };
  return { product, describe };
}

export async function publishPlatformDraft(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  collectionService: CollectionServiceConnection | undefined,
  draftId: string,
  body: unknown,
  idempotencyKey: string,
  now: Date,
  selectionService?: SelectionServiceConnection,
  storeService?: StoreServiceClient,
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
  const preflightIfNeeded = (body as { preflightIfNeeded?: unknown }).preflightIfNeeded === true;
  const immediateListingByStore = parseImmediateListingByStore(body);
  const immediateListingHash = immediateListingByStore
    ? Object.fromEntries(
        [...storeIds].sort()
          .filter((storeId) => storeId in immediateListingByStore)
          .map((storeId) => [storeId, immediateListingByStore[storeId]!]),
      )
    : undefined;
  const requestHash = hashJson({
    draftId, revisionId: expectedRevisionId, storeIds: [...storeIds].sort(), confirmed: true,
    ...(preflightIfNeeded ? { preflightIfNeeded } : {}),
    ...(immediateListingHash && Object.keys(immediateListingHash).length ? { immediateListingByStore: immediateListingHash } : {}),
  });
  const replay = await database.queryOne<{
    requestHash: string;
    responseJson: string;
    completed: number;
  }>(`
    SELECT request_hash AS "requestHash", response_json AS "responseJson", completed
    FROM platform_draft_publication_idempotency WHERE idempotency_key = $1
  `, [idempotencyKey]);
  if (replay) {
    if (replay.requestHash !== requestHash) {
      throw new PublishingRequestError("idempotency_key_reused", "The idempotency key was reused.", 409);
    }
    if (replay.completed) {
      return { response: JSON.parse(replay.responseJson), idempotent: true };
    }
  }
  const draft = await getPlatformProduct(database, draftId);
  if (expectedRevisionId !== draft.revisionId) {
    throw new PublishingRequestError(
      "draft_revision_changed",
      "The publishing draft changed. Refresh it before opening the editor.",
      409,
    );
  }
  const partialResponse = replay
    ? JSON.parse(replay.responseJson) as { draftId: string; revisionId: string; items: PublicationItem[] }
    : { draftId, revisionId: expectedRevisionId, items: [] as PublicationItem[] };
  if (!replay) {
    await database.execute(`
      INSERT INTO platform_draft_publication_idempotency (
        idempotency_key, request_hash, response_json, completed
      ) VALUES ($1, $2, $3, 0)
    `, [idempotencyKey, requestHash, JSON.stringify(partialResponse)]);
  }
  const items = [...partialResponse.items];
  const pendingStoreIds = storeIds.filter((storeId) => !items.some((item) => item.storeId === storeId));
  const publishQuotas = await prefetchStorePublishQuotas(pendingStoreIds, storeService);
  let persistChain = Promise.resolve();
  const recordItem = (item: PublicationItem) => {
    persistChain = persistChain.then(async () => {
      items.push(item);
      await persistPublicationProgress(database, idempotencyKey, { ...partialResponse, items }, false);
    });
    return persistChain;
  };
  const firstListingWarehouses = new Map<string, Promise<void>>();
  const firstListingQuote = new Map<string, ReturnType<typeof readFirstListingQuote>>();
  const checkedFirstListingMedia = new Set<string>();
  const confirmStore = async (storeId: string): Promise<PublicationItem> => {
    try {
      return await confirmPlatformDraftStore(
        database, dataDir, collectionService, draftId, expectedRevisionId, storeId, idempotencyKey, now,
        selectionService, storeService, {
          publishQuotas, firstListingWarehouses, firstListingQuote, checkedFirstListingMedia,
          ...(immediateListingByStore && storeId in immediateListingByStore
            ? { immediateListing: immediateListingByStore[storeId]! }
            : {}),
        },
      );
    } catch (error) {
      if (error instanceof PublishingRequestError) {
        return { storeId, ok: false, code: error.code, detail: error.message, issues: [] };
      }
      return {
        storeId,
        ok: false,
        code: "publication_orchestration_failed",
        detail: "This store could not be queued for publication.",
        issues: [],
      };
    }
  };
  const requiresPreflight = await mapWithPublicationConcurrency(
    pendingStoreIds, publicationDispatchConcurrency(), async (storeId) => {
      const item = await confirmStore(storeId);
      if (preflightIfNeeded && item.code === "preflight_required") return storeId;
      await recordItem(item);
      return null;
    },
  );
  const uncheckedStores = requiresPreflight.filter((storeId) => storeId !== null);
  if (uncheckedStores.length) {
    const checked = await preflightPlatformDraft(
      database, dataDir, adapters, draftId, { storeIds: uncheckedStores }, now, collectionService,
      { selectionService, storeService, publishQuotas, firstListingWarehouses, firstListingQuote, checkedFirstListingMedia },
    );
    await mapWithPublicationConcurrency(checked.items, publicationDispatchConcurrency(), async (item) => {
      await recordItem(item.ok ? await confirmStore(item.storeId) : item);
    });
  }
  await persistChain;
  const order = new Map(storeIds.map((id, index) => [id, index]));
  items.sort((a, b) => (order.get(a.storeId) ?? 0) - (order.get(b.storeId) ?? 0));
  const response = { draftId, revisionId: expectedRevisionId, items };
  await persistPublicationProgress(database, idempotencyKey, response, true);
  return { response, idempotent: false };
}

export async function queueAutoReviewedSheinDrafts(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  collectionService: CollectionServiceConnection | undefined,
  now: Date,
  options: PlatformDraftPreflightOptions,
): Promise<boolean> {
  const configuredIds = [...new Set(process.env.SHEIN_AUTO_PUBLISH_STORE_IDS?.split(",").map((id) => id.trim()).filter(Boolean))];
  if (!configuredIds.length || !collectionService) return false;
  const drafts = await listPlatformProducts(database, "shein-us-marketplace");
  const manualOnly = new Set((await database.query<{id:string}>(
    "SELECT platform_product_id AS id FROM platform_products WHERE shoe_selection_id<>''"
  )).map(row=>row.id));
  const cachedRules: PlatformDraftPreflightOptions = { ...options, storeRules: new Map() };
  const stores = await database.query<{ storeId: string }>(`
    SELECT store_id AS "storeId" FROM target_stores
    WHERE platform = 'shein-us-marketplace' AND connection_status = 'connected' AND store_id = ANY($1::text[])
  `, [configuredIds]);
  let queued = false;
  for (const { storeId } of stores) {
    // 严格审核店铺仍可由运营从现有发布入口提交。
    if (sheinAiReviewMode(storeId) !== "auto") continue;
    for (const draft of drafts) {
      if (manualOnly.has(draft.draftId)) continue;
      const category = draft.content.categoryResolution;
      const copy = draft.copyGeneration ?? draft.content.copyGeneration;
      if (category?.selectedCategoryId !== draft.content.categoryId
        || (category?.confidence !== "high" && category?.confidence !== "medium")
        || !(copy?.status === "auto_confirmed" || copy?.status === "manual_confirmed" || copy?.qualityPassed === true)
        || draft.validationIssues.some((issue) => issue !== "copy:ai-pending" && !issue.startsWith("field:"))) continue;
      const previous = await database.queryOne(`
        SELECT 1 FROM publication_attempts attempt
        JOIN publishing_drafts snapshot ON snapshot.draft_id = attempt.draft_id
        JOIN placement_tasks task ON task.task_id = snapshot.task_id
        WHERE task.platform_product_id = $1 AND task.store_id = $2
        LIMIT 1
      `, [draft.draftId, storeId]);
      if (previous) continue;
      try {
        const rules = await readRulesOnce(database, dataDir, adapters, storeId, draft.content.categoryId, now,
          { ...cachedRules, preferCached: true });
        if (!rules.parserVersion.startsWith("shein-openapi")) continue;
        const preflight = await preflightPlatformDraft(database, dataDir, adapters, draft.draftId, { storeIds: [storeId] },
          now, collectionService, cachedRules);
        if (preflight.revisionId !== draft.revisionId || !preflight.items[0]?.ok) continue;
        const routeKey = `shein-auto-review:${draft.draftId}:${draft.revisionId}:${storeId}`;
        const result = await confirmPlatformDraftStore(database, dataDir, collectionService,
          draft.draftId, draft.revisionId, storeId, routeKey, now, options.selectionService, options.storeService);
        if (result.ok) queued = true;
      } catch (error) {
        if (!(error instanceof PublishingRequestError)) throw error;
      }
    }
  }
  return queued;
}

export interface PublicationItem {
  storeId: string;
  ok: boolean;
  attemptId?: string;
  code?: string;
  detail?: string;
  issues: string[];
  fieldLabels?: Record<string, string>;
}

export async function findConfirmedPlatformDraftStore(
  database: SchemaDatabase,
  draftId: string,
  storeId: string,
  idempotencyKey: string,
): Promise<string | undefined> {
  const row = await database.queryOne<{ attemptId: string }>(`
    SELECT attempt.attempt_id AS "attemptId"
    FROM publication_attempts attempt
    JOIN publishing_drafts snapshot ON snapshot.draft_id = attempt.draft_id
    JOIN placement_tasks task ON task.task_id = snapshot.task_id
    WHERE attempt.idempotency_key = $1 AND task.platform_product_id = $2
      AND attempt.store_id = $3
  `, [`${idempotencyKey}:${storeId}:confirm`, draftId, storeId]);
  return row?.attemptId;
}

export async function confirmPlatformDraftStore(
  database: SchemaDatabase,
  dataDir: string,
  collectionService: CollectionServiceConnection | undefined,
  draftId: string,
  revisionId: string,
  storeId: string,
  idempotencyKey: string,
  now: Date,
  selectionService?: SelectionServiceConnection,
  storeService?: StoreServiceClient,
  options?: Pick<PlatformDraftPreflightOptions,
    "firstListingWarehouses" | "firstListingQuote" | "checkedFirstListingMedia" | "publishQuotas" | "remainingQuotaByStore"> & {
      immediateListing?: boolean;
      shoeOperatorConfirmed?: boolean;
    },
): Promise<PublicationItem> {
  if (!options?.shoeOperatorConfirmed && await database.queryOne(
    "SELECT 1 FROM platform_products WHERE platform_product_id=$1 AND shoe_selection_id<>''",[draftId],
  )) throw new PublishingRequestError("publication_confirmation_required","请在已入选商品中逐店预检并确认发布",409);
  const recoveredAttemptId = await findConfirmedPlatformDraftStore(database, draftId, storeId, idempotencyKey);
  if (recoveredAttemptId) return { storeId, ok: true, attemptId: recoveredAttemptId, issues: [] };
  const draft = await getPlatformProduct(database, draftId);
  if (draft.revisionId !== revisionId) {
    throw new PublishingRequestError("draft_revision_changed", "The publishing draft changed. Refresh it before opening the editor.", 409);
  }
  await validatePlatformDraftStore(database, draft.platform, storeId);
  await assertPublicationEligible(database, draft, storeId);
  const requiredSkcCount = countDraftSkcs(draft.content as DraftContent);
  await assertStorePublishQuota(
    storeId,
    requiredSkcCount,
    storeService,
    options?.publishQuotas,
    options?.remainingQuotaByStore,
  );
  // 正式提交复用预检缓存的平台规则，首次上架的目标仓库单独复核。
  const orderColumn = "ctid";
  const cachedRules = await database.queryOne<{ ruleVersionId: string; rulesJson: string; parserVersion: string }>(`
    SELECT rule_version_id AS "ruleVersionId", rules_json AS "rulesJson", parser_version AS "parserVersion"
    FROM platform_rule_versions WHERE store_id = $1 AND category_id = $2
    ORDER BY fetched_at DESC, ${orderColumn} DESC LIMIT 1
  `, [storeId, draft.content.categoryId]);
  const apiRules = cachedRules?.parserVersion.startsWith("shein-openapi") === true;
  if (!cachedRules || (!apiRules && draft.platform === "shein-us-marketplace"
    && (await storeService?.readConnectionRecovery(storeId))?.openApiReady)) {
    throw new PublishingRequestError(
      "preflight_required", "Run store preflight for this draft before confirming the publication.", 409,
    );
  }
  const rules = JSON.parse(cachedRules.rulesJson) as PlatformRuleSet;
  const sheinApi = apiRules && draft.platform === "shein-us-marketplace";
  if (draft.platform === "shein-us-marketplace") {
    const issues = sheinApi
      ? evaluateStoreIssues(draft, rules, draft.content.dynamicFields, { storeId })
          .filter((issue) => !issue.startsWith("field:") || issue.endsWith(":ai-review"))
      : storeAiReview(draft, rules, draft.content.dynamicFields, storeId).issues;
    if (issues.length) return { storeId, ok: false, code: "draft_not_ready", issues, fieldLabels: issueFieldLabels(rules, issues) };
  }
  const quote = await resolveFirstListing(database, draft, storeId, selectionService, options?.firstListingQuote);
  if (quote) {
    validateFirstListingMedia(draft, rules, dataDir, cachedRules.ruleVersionId, options?.checkedFirstListingMedia);
    await assertFirstListingWarehouse(storeId, storeService, options?.firstListingWarehouses);
  }
  const queueSnapshot = async (): Promise<PublicationItem> => {
    if (quote) {
      const sameRequest = await findConfirmedPlatformDraftStore(database, draftId, storeId, idempotencyKey);
      if (sameRequest) return { storeId, ok: true, attemptId: sameRequest, issues: [] };
      await assertPublicationEligible(database, draft, storeId);
      if (!await isFirstListingEnabled(database, storeId)) {
        throw new PublishingRequestError("first_listing_disabled", "店铺首次上架流程已暂停，请重新预检。", 409);
      }
    }
    const dispatched = await dispatchPlatformProduct(
      database, draftId,
      { storeId, categoryId: draft.content.categoryId, revisionId },
      `${idempotencyKey}:${storeId}:dispatch`, now, dataDir, collectionService,
    );
    const dispatchItem = dispatched.items[0] as { ok: boolean; draftId?: string; code?: string; detail?: string };
    if (!dispatchItem.ok || !dispatchItem.draftId) {
      return {
        storeId, ok: false, code: dispatchItem.code ?? "draft_creation_failed",
        detail: dispatchItem.detail ?? "The store publishing snapshot could not be created.", issues: [],
      };
    }
    let firstListing: FirstListingPlan | undefined;
    if (draft.platform === "shein-us-marketplace") {
      const snapshot = (await getDraft(database, dispatchItem.draftId)).revision.content as DraftContent;
      const defaults = await effectiveStoreDefaults(database, storeId, draft.content.defaults, sheinApi);
      const review = storeAiReview(draft, rules, snapshot.dynamicFields, storeId);
      let content: DraftContent = { ...snapshot, dynamicFields: review.fields, defaults: { ...snapshot.defaults, ...defaults } };
      if (quote) {
        const prepared = prepareFirstListingSnapshot(draft, content, quote, dataDir, rules, options?.shoeOperatorConfirmed);
        content = prepared.content;
        firstListing = prepared.plan;
      }
      const saved = hashJson(snapshot) !== hashJson(content)
        ? await saveStoreSnapshotRevision(database, dispatchItem.draftId, content, now)
        : undefined;
      const issues = [
        ...review.issues,
        ...(sheinApi
          ? saved?.validationIssues ?? await evaluateDraftIssues(database, dispatchItem.draftId, content, rules)
          : evaluateRequiredAiDraftFields(review.fields, rules)),
      ];
      if (issues.length) return { storeId, ok: false, code: "draft_not_ready", issues, fieldLabels: issueFieldLabels(rules, issues) };
    }
    const effectiveImmediateListing = firstListing
      ? (options?.immediateListing ?? (await getFirstListingStoreSettings(database, storeId)).immediateListing)
      : true;
    const attempt = await confirmPublication(
      database, dispatchItem.draftId, `${idempotencyKey}:${storeId}:confirm`,
      { confirmed: true, openEditor: !apiRules }, now, firstListing, sheinApi, effectiveImmediateListing,
    );
    return { storeId, ok: true, attemptId: attempt.attemptId, issues: [] };
  };
  return await queueSnapshot();
}

function isNonShoeDraft(draft: Awaited<ReturnType<typeof getPlatformProduct>>): boolean {
  const activeCategoryId = draft.content.categoryId ?? draft.content.categoryResolution?.selectedCategoryId;
  const candidate = activeCategoryId
    ? draft.content.categoryResolution?.candidates?.find((item) => item.categoryId === activeCategoryId)
    : undefined;
  const scope = detectEvidenceScope({
    title: draft.content.sourceTitle ?? draft.content.title?.value ?? "",
    ...(candidate?.label ? { sourceCategoryName: candidate.label } : {}),
    ...(candidate?.path ? { sourceCategoryPath: candidate.path } : {}),
  });
  return scope === "women-accessories" || scope === "women-apparel";
}

async function resolveFirstListing(
  database: SchemaDatabase, draft: Awaited<ReturnType<typeof getPlatformProduct>>,
  storeId: string, connection: SelectionServiceConnection | undefined,
  cache?: Map<string, ReturnType<typeof readFirstListingQuote>>,
) {
  const scope = await database.queryOne<{store:string;selection:string}>(`
    SELECT shoe_store_id AS store, shoe_selection_id AS selection FROM platform_products
    WHERE platform_product_id=$1 AND shoe_selection_id<>''`,[draft.draftId]);
  if (scope) {
    if (scope.store!==storeId) throw new PublishingRequestError("shoe_store_mismatch","草稿与目标店铺不符",409);
    if (await database.queryOne(`SELECT 1 FROM placement_tasks WHERE source_product_id=$1 AND store_id=$2
      AND platform_product_id IS DISTINCT FROM $3`,[draft.sourceProductId,storeId,draft.draftId]))
      throw new PublishingRequestError("shoe_placement_conflict","该店已有其他同货源任务，请先核对发布记录",409);
    if(await database.queryOne(`SELECT 1 FROM platform_products child JOIN platform_products base
      ON child.shoe_selection_id=base.shoe_selection_id AND base.shoe_store_id=''
      WHERE child.platform_product_id=$1 AND child.shoe_parent_revision IS DISTINCT FROM base.current_revision_id`,[draft.draftId]))
      throw new PublishingRequestError("draft_revision_changed","共用稿已更新，等待同步后重新预检",409);
    const verified = await readFirstListingQuote(connection,draft.draftId,draft.sourceProductId);
    if (!verified || verified.selectionId!==scope.selection || draft.content.defaults.currency!=="USD"
      || draft.content.skus.some(s=>s.enabled && Number(s.price?.amount)!==verified.quoteCents/100))
      throw new PublishingRequestError("shoe_price_changed","请核对原货代和65折报价",409);
  }
  if (draft.platform !== "shein-us-marketplace" || !await isFirstListingEnabled(database, storeId)) return undefined;
  // 首次上架（CN 单码 / 32 & 48 / 垫图 / JFK 仓）仅适用于女鞋；胸针等配饰和女装走常规发布流程。
  if (isNonShoeDraft(draft)) return undefined;
  const key = draft.revisionId;
  const pending = cache?.get(key)
    ?? readFirstListingQuote(connection, draft.draftId, draft.sourceProductId, draft.content.productCode?.value);
  cache?.set(key, pending);
  const quote = await pending;
  if (!quote && draft.content.firstListingPadResourceIds?.length) {
    throw new PublishingRequestError("first_listing_selection_unavailable", "已选择垫图，无法确认对应的女鞋选品和报价，请先核对选品。", 409);
  }
  return quote;
}

function validateFirstListingMedia(
  draft: Awaited<ReturnType<typeof getPlatformProduct>>,
  rules: PlatformRuleSet,
  dataDir: string,
  ruleVersionId: string,
  checked?: Set<string>,
) {
  const key = `${draft.revisionId}:${ruleVersionId}`;
  if (checked?.has(key)) return;
  if (!draft.content.firstListingPadResourceIds?.length) {
    const { pad, error } = libraryPad(dataDir, draft);
    if (!pad || pad.width < (rules.media?.minimumWidth ?? 1) || pad.height < (rules.media?.minimumHeight ?? 1)) {
      throw new PublishingRequestError("first_listing_media_invalid", error ?? "垫图尺寸不符合平台要求。", 409);
    }
  } else {
    const { initial, final } = firstListingMedia(draft.content.media, draft.content.firstListingPadResourceIds);
    if (!final.length || (rules.media?.maximumCount !== undefined && exceedsColorLimit(initial, rules.media.maximumCount))
      || final.some((photo) => photo.width < (rules.media?.minimumWidth ?? 1)
        || photo.height < (rules.media?.minimumHeight ?? 1))) {
      throw new PublishingRequestError("first_listing_media_invalid", "首次提交和移除垫图后的图库都须符合平台图片规则。", 409);
    }
  }
  checked?.add(key);
}

async function assertFirstListingWarehouse(
  storeId: string, storeService?: StoreServiceClient,
  cache?: Map<string, Promise<void>>,
) {
  const cached = cache?.get(storeId);
  if (cached) return await cached;
  const verified = (async () => {
    const check = storeService?.verifyFirstListingWarehouse;
    if (!check) throw new PublishingRequestError("first_listing_warehouse_unverified", "店铺服务暂时无法核验 JFK 仓库。", 409);
    if (!await check(storeId)) {
      throw new PublishingRequestError("first_listing_warehouse_missing", `该店铺缺少可用仓库「${firstListingWarehouse}」。`, 409);
    }
  })();
  cache?.set(storeId, verified);
  await verified;
}

function prepareFirstListingSnapshot(
  draft: Awaited<ReturnType<typeof getPlatformProduct>>, snapshot: DraftContent,
  quote: NonNullable<Awaited<ReturnType<typeof readFirstListingQuote>>>, dataDir: string, rules: PlatformRuleSet,
  keepVerifiedQuote = false,
) {
  let padResourceIds = draft.content.firstListingPadResourceIds ?? [];
  let media = snapshot.media ?? [];
  if (!padResourceIds.length) {
    const { pad, error } = libraryPad(dataDir, draft);
    if (!pad) throw new PublishingRequestError("first_listing_media_invalid", error ?? "垫图库不可用。", 409);
    const maxColorMedia = rules.media?.maximumCount
      ?? (draft.platform === "shein-us-marketplace" ? SHEIN_DEFAULT_MAX_COLOR_MEDIA : undefined);
    const prepared = prepareLibraryMedia(snapshot, pad, maxColorMedia);
    media = prepared.media;
    padResourceIds = prepared.ids;
  }
  const { initial } = firstListingMedia(media, padResourceIds);
  const skus = firstListingSkuTargets(snapshot, quote.quoteCents, keepVerifiedQuote);
  const content = {
    ...snapshot,
    media: initial,
    firstListingPadResourceIds: padResourceIds,
    defaults: { ...snapshot.defaults, warehouse: firstListingWarehouse },
    skus: (snapshot.skus ?? []).map((sku) => sku.enabled === true ? { ...sku, inventory: 0, inventorySource: "manual" } : sku),
  };
  return { content, plan: { ...quote, padResourceIds, skus } };
}

async function persistPublicationProgress(
  database: SchemaDatabase,
  idempotencyKey: string,
  response: unknown,
  completed: boolean,
): Promise<void> {
  await database.execute(`
    UPDATE platform_draft_publication_idempotency
    SET response_json = $1, completed = $2
    WHERE idempotency_key = $3
  `, [JSON.stringify(response), completed ? 1 : 0, idempotencyKey]);
}

export function parseImmediateListingByStore(body: unknown): Record<string, boolean> | undefined {
  const raw = (body as { immediateListingByStore?: unknown })?.immediateListingByStore;
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new PublishingRequestError("invalid_request", "immediateListingByStore must be an object mapping storeId to boolean.", 400);
  }
  const result: Record<string, boolean> = {};
  for (const [storeId, value] of Object.entries(raw as Record<string, unknown>)) {
    const trimmed = storeId.trim();
    if (!trimmed || typeof value !== "boolean") {
      throw new PublishingRequestError("invalid_request", "Each immediateListingByStore entry must map a storeId to a boolean.", 400);
    }
    result[trimmed] = value;
  }
  return result;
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
async function assertPublicationEligible(
  database: SchemaDatabase,
  draft: Awaited<ReturnType<typeof getPlatformProduct>>,
  storeId: string,
): Promise<void> {
  const [result] = await evaluateStorePublicationEligibility(database, {
    productCode: draft.content.productCode?.value ?? "",
    platform: draft.platform,
    storeIds: [storeId],
  });
  if (!result || result.state === "available") return;
  throw new PublishingRequestError(result.code, result.reason, 409);
}

async function validatePlatformDraftStore(
  database: SchemaDatabase,
  platform: string,
  storeId: string,
): Promise<void> {
  const store = await database.queryOne<{ platform: string; connectionStatus: string }>(`
    SELECT platform, connection_status AS "connectionStatus"
    FROM target_stores WHERE store_id = $1
  `, [storeId]);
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

function storeAiReview(
  draft: Awaited<ReturnType<typeof getPlatformProduct>>,
  rules: PlatformRuleSet,
  fields: DraftContent["dynamicFields"],
  storeId?: string,
) {
  if (draft.platform !== "shein-us-marketplace") return { fields: fields ?? {}, issues: [] };
  const mode = sheinAiReviewMode(storeId);
  const review = evaluateSheinAiAttributes(fields, rules, mode);
  return {
    fields: review.fields,
    issues: [...evaluateSheinAiReviewIssues(draft.content, draft.copyGeneration ?? draft.content.copyGeneration, mode), ...review.issues],
  };
}

function evaluateStoreIssues(
  draft: Awaited<ReturnType<typeof getPlatformProduct>>,
  rules: PlatformRuleSet,
  dynamicFields: PlatformProductDynamicFields = draft.content.dynamicFields,
  context: { defaults?: Record<string, unknown>; product?: CollectedProduct; library?: boolean; storeId?: string } = {},
): string[] {
  const review = storeAiReview(draft, rules, dynamicFields, context.storeId);
  const issues = [
    ...draft.validationIssues.filter((issue) => issue !== "copy:ai-pending" && issue !== "category:ai-review"
      && !issue.startsWith("field:")),
    ...review.issues,
    ...evaluateComplianceIssues(review.fields, rules),
  ];
  // 与草稿就绪校验一致：平台字段方案里没有品牌字段的店铺（没有授权品牌）不要求品牌。
  if ((rules.fields ?? []).some((field) => field.id === "brand")
    && review.fields.brand?.value !== "no-brand") {
    issues.push("field:brand:no-brand-required");
  }
  // 店铺发布快照会要求币种和仓库，预检必须用同一口径。
  if (context.defaults && (!context.defaults.currency || !context.defaults.warehouse)) {
    issues.push("defaults:incomplete");
  }
  // 规格轴映射：用和店铺快照相同的「自动匹配 + 草稿中已确认的覆盖」结果判断是否完整。
  if (context.product && rules.variantAxes?.length) {
    const effective = applyPlatformVariantMapping(
      deriveVariantAxes(context.product, rules.variantAxes),
      draft.content.variantAxes,
    ) as Array<{
      axisCode?: string; platformAttributeId?: string;
      values?: Array<{ valueId?: string; platformValueId?: string; platformValueLabel?: string; platformValueSource?: string }>;
    }>;
    const incomplete = effective.some((axis) => !axis.platformAttributeId || !axis.values?.length ||
      axis.values.some((value) => !value.platformValueId &&
        !(value.platformValueSource === "custom" && value.platformValueLabel?.trim())));
    if (incomplete) issues.push("variants:incomplete");
  }
  for (const field of rules.fields ?? []) {
    const conditionsMet = (field.conditions ?? []).every(({ fieldId, equals }) =>
      review.fields[fieldId]?.value === equals);
    const value = review.fields[field.id]?.value;
    if (field.required && conditionsMet && !hasFieldValue(value)) {
      if (!issues.includes(`field:${field.id}:ai-review`)) issues.push(`field:${field.id}:required`);
      continue;
    }
    const optionIds = fieldOptionIds(value);
    if (hasFieldValue(value) && field.options?.length &&
      (!optionIds.length || optionIds.some((optionId) => !field.options!.includes(optionId)))) {
      issues.push(`field:${field.id}:option`);
    }
    if (hasFieldValue(value) && field.constraints?.ratioTotal !== undefined &&
      ratioTotal(value) !== field.constraints.ratioTotal) issues.push(`field:${field.id}:ratio-total`);
  }
  const media = draft.content.media;
  if (media.some((asset) => asset.width < (rules.media?.minimumWidth ?? 1) ||
    asset.height < (rules.media?.minimumHeight ?? 1))) {
    issues.push("media:dimensions");
  }
  if (rules.media?.maximumCount !== undefined && exceedsColorLimit(media, rules.media.maximumCount)) {
    issues.push("media:maximum-count");
  }
  return [...new Set(issues)];
}

/** 店铺默认值与草稿里已填的发布配置合并（草稿优先，空字符串不算填写），和店铺快照一致。 */
async function effectiveStoreDefaults(
  database: SchemaDatabase,
  storeId: string,
  draftDefaults: Record<string, unknown> | undefined,
  sheinApi: boolean,
): Promise<Record<string, unknown>> {
  const row = await database.queryOne<{ defaultsJson: string }>(
    "SELECT defaults_json AS \"defaultsJson\" FROM target_stores WHERE store_id = $1",
    [storeId],
  );
  const merged: Record<string, unknown> = row ? JSON.parse(row.defaultsJson) as Record<string, unknown> : {};
  for (const [key, value] of Object.entries(draftDefaults ?? {})) {
    if (typeof value === "string" && value.trim()) merged[key] = value;
  }
  if (sheinApi) {
    if (!merged.currency) merged.currency = "USD";
    if (!merged.warehouse) merged.warehouse = firstListingWarehouse;
  }
  return merged;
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

const SHEIN_DEFAULT_MAX_COLOR_MEDIA = 11;

function mediaDedupeKey(assetRef: unknown): string {
  const value = String(assetRef ?? "").trim();
  if (!value) return "";
  const segment = value.split(/[/\\]/).pop() ?? "";
  return /^[0-9a-f]{64}\.[a-z0-9]+$/i.test(segment) ? `hash:${segment.toLowerCase()}` : value;
}

export function prepareLibraryMedia(snapshot: DraftContent, pad: { assetRef: string; width: number; height: number }, limit?: number) {
  const axis = snapshot.variantAxes?.find(a => String(a.platformAttributeId) === "27" || /^(color|colour|颜色|颜色分类)$/i.test(String(a.axisCode)));
  const colors = new Set(snapshot.skus?.filter(s => s.enabled).flatMap(s =>
    s.selections?.filter(v => axis && v.axisCode === axis.axisCode).map(v => String(v.valueId)) ?? []));
  const originals = (snapshot.media ?? [])
    .filter((item) => !String(item.sourceResourceId ?? "").startsWith("library:"))
    .map((item) => {
      if (!("restoreAfterPads" in item)) return item;
      const rest = { ...item } as typeof item & { restoreAfterPads?: unknown };
      delete rest.restoreAfterPads;
      return rest;
    });
  const pads = [...colors].flatMap((colorValueId, index) => [0, 1, 2].map(slot => ({
    assetRef: pad.assetRef, width: pad.width, height: pad.height, colorValueId, sourceRole: "detail",
    sourceResourceId: `library:${index}:${slot}`,
  })));
  const keptCounts = new Map<string, number>();
  const seenByColor = new Map<string, Set<string>>();
  const media = originals.flatMap((item) => {
    const color = String(item.colorValueId);
    if (!colors.has(color) || !isGalleryMediaRole(item.sourceRole)) return [item];
    const key = mediaDedupeKey(item.assetRef);
    if (key) {
      let seen = seenByColor.get(color);
      if (!seen) {
        seen = new Set<string>();
        seenByColor.set(color, seen);
      }
      if (seen.has(key)) return [];
      seen.add(key);
    }
    const nextCount = (keptCounts.get(color) ?? 0) + 1;
    if (limit && nextCount > limit - 3) return [];
    keptCounts.set(color, nextCount);
    return [item];
  });
  if (!colors.size || (limit !== undefined && limit < 4) || [...colors].some((color) => (keptCounts.get(color) ?? 0) < 1)) {
    throw new PublishingRequestError("first_listing_media_invalid", "颜色或图片数量无法满足首次上架要求。", 409);
  }
  return { media: [...pads, ...media], ids: pads.map(m => m.sourceResourceId) };
}
