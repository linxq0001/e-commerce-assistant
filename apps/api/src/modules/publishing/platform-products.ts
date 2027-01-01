import { saveShoeContent } from "./shoe-content.js";
import type { ShoeScope } from "../selection/shoe-publishing.js";
import { libraryPad } from "./pad-library.js";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { type SchemaQueryable, type SchemaDatabase } from "../../db/schema-db.js";
import { productMediaDir } from "../collection/media-helpers.js";
import { hashJson } from "./json-hash.js";
import {
  collectedProductCode,
  readCollectedProduct,
  type CollectedProduct,
  type CollectionServiceConnection,
} from "./collection-service-import.js";
import {
  readSelectionPrefill,
  type SelectionPrefill,
  type SelectionServiceConnection,
} from "./selection-service-client.js";
import {
  classifyProductMediaByColor,
  isColorAxis,
  MEDIA_COLOR_CLASSIFIER_VERSION,
  type MediaClassification,
  type MediaColorClassificationResult,
} from "./media-color-classifier.js";
import { resolveClassifiedMedia } from "./media-image-dedup.js";
import {
  VISION_CLASSIFIER_JOB_KIND,
  pendingVisionMediaResult,
  visionClassifierJobId,
  visionClassificationRequired,
} from "./vision-media-color-classifier.js";
import { readVisionClassifierConfig } from "./vision-classifier-config.js";
import {
  extractSwatchesForProduct,
  GENERATED_SKC_MEDIA_VERSION,
  generateSkcMedia,
  generatedSkcMediaDirectory,
  writeSolidSwatchImage,
  type GeneratedSkcImage,
  type GeneratedSkcMedia,
} from "./generated-skc-media.js";
import { claimCollectedProducts } from "./publishing-claims.js";
import { draftCopyTitleLength, maxDraftCopyTitleLength, normalizeSearchKeywords } from "./draft-copy-ai.js";
import { enqueueDraftCopyJob } from "./draft-copy-job.js";
import type { VisualStyleTagsResult } from "./draft-copy-vision.js";
import { enqueueCategoryResolutionJob } from "./category-resolution-job.js";
import { getDraft, saveStoreSnapshotRevision } from "./publishing-drafts.js";
import { applyAutoConfirmedAiAttributes, countDraftSkcs, evaluateRequiredAiDraftFields, evaluateSheinAiAttributes, evaluateSheinAiReviewIssues, exceedsColorLimit, issueFieldLabels, sheinAiReviewMode, type DraftContent, type RuleContent } from "./publishing-draft-readiness.js";
import { PublishingRequestError } from "./target-store.js";
import { merchantDeclarations } from "./merchant-declarations.js";

export const MANUAL_DETAIL_MEDIA_PREFIX = "manual-detail:";
export const AI_GENERATED_MEDIA_PREFIX = "ai-gen:";

function safeMediaSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

/** 平台发布草稿本地上传详情图的存储目录；删除草稿时按同一路径清理。 */
export function platformDraftMediaDirectory(dataDir: string, platformProductId: string): string {
  return join(productMediaDir(dataDir, "publishing"), "platform-draft-media", safeMediaSegment(platformProductId));
}

/** AI 生成商品候选图的存储目录；删除草稿时按同一路径清理。 */
export function aiGeneratedMediaDirectory(dataDir: string, platformProductId: string): string {
  return join(productMediaDir(dataDir, "publishing"), "ai-generated-media", safeMediaSegment(platformProductId));
}
import {
  defaultPackage,
  isCompletePackage,
  normalizePackageSnapshot,
  resolvePackage,
  resolveSnapshotPackage,
  type ResolvedPackage,
} from "./package-field-defaults.js";

// 新草稿直接带上可发布的默认售价与库存，商家按实际采购价和备货再调整。
const defaultSkuPrice = "99";
const defaultSkuInventory = 0;

export type PlatformProductMedia = {
  assetRef: string;
  sourceAssetRef: string;
  sourceResourceId: string;
  sourceRole: string | null;
  width: number;
  height: number;
  colorValueId?: string;
  origin?: "collected" | "manual_upload" | "ai_generated";
  aiTemplate?: "studio_cleanup" | "model_wear";
};

export interface AiGeneratedMediaCandidate {
  candidateId: string;
  colorValueId: string;
  sourceResourceId: string;
  template: "studio_cleanup" | "model_wear";
  targetSlot: "detail" | "square";
  status: "queued" | "running" | "pending_review" | "applied" | "discarded" | "failed";
  assetRef?: string;
  width?: number;
  height?: number;
  provider?: string;
  model?: string;
  reason?: string;
  createdAt: string;
  updatedAt: string;
}

export type PlatformProductContent = {
  productCode?: { value: string; source: string };
  title: { value: string; source: string };
  description: { value: string; source: string };
  searchKeywords?: { value: string[]; source: string };
  visualStyleTags?: VisualStyleTagsResult;
  sourceTitle: string;
  categoryId: string;
  dynamicFields: Record<string, {
    value: unknown;
    source: string;
    evidenceRef?: string;
    confidence?: "high" | "medium" | "low";
    reason?: string;
  }>;
  categoryResolution?: CategoryResolutionRecord;
  defaults: {
    shipFrom: string;
    warehouse: string;
    currency: string;
    logisticsTemplate: string;
    serviceTemplate: string;
  };
  variantAxes?: Array<{
    axisCode: string;
    sourceName: string;
    platformAttributeId?: string;
    platformAttributeLabel?: string;
    values: Array<{
      valueId: string;
      sourceLabel: string;
      platformValueId?: string;
      platformValueLabel?: string;
      /** custom 表示用平台自定义值，platformValueLabel 是要填进页面的文本。 */
      platformValueSource?: "enum" | "custom";
    }>;
  }>;
  skus: Array<{
    sourceSkuId: string;
    name: string;
    nameSource: string;
    enabled: boolean;
    inventory: number;
    price: { amount: string; confirmed: boolean } | null;
    selections?: Array<{ axisCode: string; valueId: string }>;
  }>;
  media: PlatformProductMedia[];
  firstListingPadResourceIds?: string[];
  /** 商品级包装数据：发布时按同一组数值填进每个 SKU 的包装字段。 */
  package?: ResolvedPackage;
  mediaClassification?: MediaClassification;
  /** 按 SKC 生成的方块图/色块图；店铺上传优先用它们填方形图和色块图槽位。 */
  generatedSkcMedia?: GeneratedSkcMedia;
  /** AI 文案的生成与确认状态；没有启用文案生成的手工草稿不带这个字段。 */
  copyGeneration?: PlatformCopyGeneration;
};

export interface PlatformCopyGeneration {
  status: "queued" | "running" | "pending_confirmation" | "confirmed" | "auto_confirmed" | "manual_confirmed" | "failed" | "stale";
  provider?: string;
  model?: string;
  promptVersion?: string;
  generatedAt?: string;
  baseRevisionId?: string;
  reason?: string;
  confirmedAt?: string;
  qualityPassed?: boolean;
  updatedAt?: string;
}

// 类目识别结果随草稿修订保存，复核界面据此显示置信度、证据和备选类目。
export type CategoryResolutionRecord = {
  resolvedAt: string;
  confidence: "high" | "medium" | "low" | "none";
  source: "rules" | "ai" | "platform_api";
  catalogVersionId?: string;
  selectedCategoryId?: string;
  evidence: string[];
  candidates: Array<{
    categoryId: string;
    label: string;
    path: string[];
    score: number;
    reason: string;
  }>;
};

export type PlatformDraftRecord = {
  platformProductId: string;
  draftId: string;
  sourceProductId: string;
  platform: string;
  createdAt: string;
  revisionId: string;
  version: number;
  contentHash: string;
  revisionCreatedAt: string;
  content: PlatformProductContent;
  status: "ready" | "needs_input";
  validationIssues: string[];
  fieldLabels?: Record<string, string>;
  hasPublishedAttempts?: boolean;
  copyGeneration?: PlatformCopyGeneration;
  aiGeneratedMedia?: AiGeneratedMediaCandidate[];
};

export async function claimPlatformProducts(
  database: SchemaDatabase,
  body: unknown,
  idempotencyKey: string,
  now: Date,
  dataDir: string,
  collectionService: CollectionServiceConnection | undefined,
  selectionService?: SelectionServiceConnection,
  scope?: ShoeScope,
) {
  const input = body as { sourceProductIds?: unknown; platform?: unknown };
  if (!Array.isArray(input.sourceProductIds) || !input.sourceProductIds.length || input.sourceProductIds.length > 1_000 ||
    typeof input.platform !== "string" || !input.platform || input.platform.includes("/")) {
    throw new PublishingRequestError("invalid_request", "Provide source product IDs and a target platform.", 400);
  }
  const sourceProductIds = [...new Set(input.sourceProductIds)];
  const platform = String(input.platform);
  if (sourceProductIds.some((id) => typeof id !== "string" || !id || id.includes("/"))) {
    throw new PublishingRequestError("invalid_request", "Every source product ID is required.", 400);
  }
  const requestHash = hashJson({ sourceProductIds, platform: input.platform, ...(scope ? {scope} : {}) });
  const replay = await database.queryOne<{ requestHash: string; responseJson: string }>(
    `SELECT request_hash AS "requestHash", response_json AS "responseJson"
     FROM platform_product_idempotency WHERE idempotency_key = $1`,
    [idempotencyKey],
  );
  if (replay) {
    if (replay.requestHash !== requestHash) throw new PublishingRequestError("idempotency_key_reused", "The idempotency key was reused.", 409);
    return { ...JSON.parse(replay.responseJson), idempotent: true };
  }
  const visionConfig = readVisionClassifierConfig();
  const products = await mapWithConcurrency(sourceProductIds, 6, async (sourceProductId) => {
    const product = await readCollectedProduct(collectionService, sourceProductId);
    if (scope && (product.source.platform !== "1688" || product.source.productId !== scope.offerId))
      throw new PublishingRequestError("shoe_source_mismatch", "实际采集货源与核验的1688商品不一致", 409);
    if (scope) {
      const axes = [/颜色|色系|colou?r/i, /尺码|鞋码|尺寸|size/i].map(pattern =>
        product.variants.axes.find(axis => pattern.test(axis.code) || pattern.test(axis.name ?? "")));
      const enabled = product.variants.skus.filter(s => s.enabled);
      if (!enabled.length || enabled.some(sku => axes.some(axis => !axis || !sku.selections?.some(
        sel => sel.axisCode === axis.code && axis.values.some(value => value.valueId === sel.valueId && value.label.trim()),
      )))) throw new PublishingRequestError("shoe_sku_missing", "缺少可用颜色或尺码，请核对货源规格", 409);
    }
    const selectionPrefill = scope ? undefined : await readSelectionPrefill(selectionService, product);
    // 云端模式认领不猜色：写入 pending，由 worker 用视觉模型精修后再派发。
    const mediaClassification = visionConfig
      ? pendingVisionMediaResult(now, visionConfig)
      : await classifyProductMediaByColor(product, now);
    const media = await resolveClassifiedMedia(product, mediaClassification, {
      maxColorMedia: sheinDefaultMaxColorMedia,
    });
    return {
      sourceProductId,
      product,
      selectionPrefill,
      mediaClassification,
      media,
      // 视觉模式下这时还没有颜色归属，方块图和色块图由视觉精修作业生成。
      generatedSkcMedia: mediaClassification.classification.status === "ready"
        ? await generateSkcMedia(product, mediaClassification, dataDir, now)
        : undefined,
    };
  });
  return database.transaction(async (tx) => {
    const items = [];
    for (const { sourceProductId, product, selectionPrefill, mediaClassification, media, generatedSkcMedia } of products) {
      const item = await claimOne(
        tx, sourceProductId, platform, product, mediaClassification, media, generatedSkcMedia, now, selectionPrefill, scope,
      );
      if (!item.existing) libraryPad(dataDir, { ...item, sourceCategory: product.sourceCategory?.name });
      items.push(item);
    }
    // 认领时只排队，worker 用已保存的本地类目目录识别；目录同步须由商家显式发起。
    for (const raw of items) {
      const item = raw as unknown as { existing?: boolean; platformProductId: string; content: PlatformProductContent };
      if (item.existing || item.content.categoryId) continue;
      await enqueueCategoryResolutionJob(tx, item.platformProductId, now);
    }
    if (visionConfig) {
      for (const raw of items) {
        const item = raw as unknown as { existing?: boolean; platformProductId: string };
        if (item.existing) continue;
        const platformProductId = item.platformProductId;
        const payload = JSON.stringify({
          platformProductId,
          attempts: 0,
          nextAttemptAt: now.toISOString(),
        });
        await tx.execute(`INSERT INTO persisted_jobs (
          job_id, kind, status, payload_json, created_at, updated_at
        ) VALUES ($1, $2, 'queued', $3, $4, $5) ON CONFLICT(job_id) DO NOTHING`, [
          visionClassifierJobId(platformProductId, visionConfig),
          VISION_CLASSIFIER_JOB_KIND,
          payload,
          now.toISOString(),
          now.toISOString(),
        ]);
      }
    }
    const response = { items };
    await tx.execute(
      `INSERT INTO platform_product_idempotency (idempotency_key, request_hash, response_json)
       VALUES ($1, $2, $3)`,
      [idempotencyKey, requestHash, JSON.stringify(response)],
    );
    return { ...response, idempotent: false };
  });
}

const platformDraftReadinessRules = `(
  SELECT rule.rules_json FROM platform_rule_versions rule
  JOIN target_stores store ON store.store_id = rule.store_id
  WHERE p.platform = 'shein-us-marketplace' AND store.platform = p.platform
    AND rule.category_id = (r.content_json::jsonb ->> 'categoryId')
  ORDER BY rule.fetched_at DESC, rule.ctid DESC LIMIT 1
) AS "readinessRulesJson"`;

const platformDraftHasPublishedAttempts = `EXISTS (
  SELECT 1
  FROM publication_attempts a
  LEFT JOIN publishing_drafts snapshot ON snapshot.draft_id = a.draft_id
  LEFT JOIN placement_tasks placement ON placement.task_id = snapshot.task_id
  WHERE COALESCE(placement.platform_product_id, a.draft_id) = p.platform_product_id
    AND a.status <> 'cancelled'
    AND COALESCE(a.control_state, 'active') <> 'cancelled'
) AS "hasPublishedAttempts"`;

export async function listPlatformProductClaims(
  database: SchemaDatabase,
  platform?: string | null,
): Promise<Array<{ sourceProductId: string; platformProductId: string }>> {
  return await database.query<{ sourceProductId: string; platformProductId: string }>(
    `
      SELECT source_product_id AS "sourceProductId", platform_product_id AS "platformProductId"
      FROM platform_products
      ${platform ? "WHERE platform = $1" : ""}
      ORDER BY created_at DESC, ctid DESC
    `,
    platform ? [platform] : [],
  );
}

export async function listPlatformProductListItems(
  database: SchemaDatabase,
  platform?: string | null,
) {
  const drafts = await listPlatformProducts(database, platform);
  return drafts.map((draft) => {
    const copyStatus = draft.copyGeneration?.status ?? draft.content.copyGeneration?.status;
    const enabledSkus = draft.content.skus.filter((sku) => sku.enabled);
    const representativeSku = enabledSkus[0] ?? draft.content.skus[0];
    const firstMedia = draft.content.media[0];
    return {
      platformProductId: draft.platformProductId,
      draftId: draft.draftId,
      sourceProductId: draft.sourceProductId,
      platform: draft.platform,
      version: draft.version,
      revisionId: draft.revisionId,
      createdAt: draft.createdAt,
      revisionCreatedAt: draft.revisionCreatedAt,
      status: draft.status,
      validationIssues: draft.validationIssues,
      hasPublishedAttempts: draft.hasPublishedAttempts,
      skcCount: countDraftSkcs(draft.content as unknown as DraftContent),
      ...(draft.fieldLabels ? { fieldLabels: draft.fieldLabels } : {}),
      ...(copyStatus ? { copyGeneration: { status: copyStatus } } : {}),
      content: {
        ...(draft.content.sourceTitle ? { sourceTitle: draft.content.sourceTitle } : {}),
        ...(draft.content.productCode ? { productCode: { value: draft.content.productCode.value } } : {}),
        title: { value: draft.content.title.value },
        categoryId: draft.content.categoryId,
        media: firstMedia ? [{ sourceAssetRef: firstMedia.sourceAssetRef }] : [],
        skus: representativeSku
          ? [{
              sourceSkuId: representativeSku.sourceSkuId,
              enabled: representativeSku.enabled,
              inventory: representativeSku.inventory,
              price: representativeSku.price,
            }]
          : [],
      },
    };
  });
}

export async function listPlatformProductSummaries(
  database: SchemaDatabase,
  platform?: string | null,
) {
  const drafts = await listPlatformProducts(database, platform);
  return drafts.map((draft) => {
    const copyStatus = draft.copyGeneration?.status ?? draft.content.copyGeneration?.status;
    return {
      platformProductId: draft.platformProductId,
      draftId: draft.draftId,
      sourceProductId: draft.sourceProductId,
      platform: draft.platform,
      status: draft.status,
      ...(copyStatus ? { copyGeneration: { status: copyStatus } } : {}),
      content: copyStatus ? { copyGeneration: { status: copyStatus } } : {},
    };
  });
}

export async function listPlatformProducts(
  database: SchemaDatabase,
  platform?: string | null,
): Promise<PlatformDraftRecord[]> {
  const rows = await database.query<
    Omit<PlatformDraftRecord, "draftId" | "content" | "status" | "validationIssues" | "hasPublishedAttempts">
    & { contentJson: string; copyGenerationJson: string | null; aiGeneratedMediaJson: string | null }
  >(`
    SELECT p.platform_product_id AS "platformProductId", p.source_product_id AS "sourceProductId",
      p.platform, p.created_at AS "createdAt", r.revision_id AS "revisionId", r.version,
      r.content_hash AS "contentHash", r.content_json AS "contentJson", r.created_at AS "revisionCreatedAt",
      p.copy_generation_json AS "copyGenerationJson",
      p.ai_generated_media_json AS "aiGeneratedMediaJson"
    FROM platform_products p
    JOIN platform_product_revisions r ON r.revision_id = p.current_revision_id
    ${platform ? "WHERE p.platform = $1" : ""}
    ORDER BY p.created_at DESC, p.platform_product_id DESC
  `, platform ? [platform] : []);
  if (!rows.length) return [];

  const parsedRows = rows.map(({ contentJson, copyGenerationJson, aiGeneratedMediaJson, ...row }) => ({
    row,
    copyGenerationJson,
    aiGeneratedMediaJson,
    content: normalizeStoredContent(JSON.parse(String(contentJson))),
  }));

  const sheinCategoryIds = [...new Set(
    parsedRows
      .filter(({ row, content }) => row.platform === "shein-us-marketplace" && content.categoryId)
      .map(({ content }) => content.categoryId),
  )];
  const productIds = parsedRows.map(({ row }) => row.platformProductId);

  const [ruleRows, publishedRows] = await Promise.all([
    sheinCategoryIds.length
      ? database.query<{ categoryId: string; rulesJson: string }>(`
          SELECT DISTINCT ON (rule.category_id)
            rule.category_id AS "categoryId",
            rule.rules_json AS "rulesJson"
          FROM platform_rule_versions rule
          JOIN target_stores store ON store.store_id = rule.store_id
          WHERE store.platform = 'shein-us-marketplace'
            AND rule.category_id = ANY($1::text[])
          ORDER BY rule.category_id, rule.fetched_at DESC, rule.rule_version_id DESC
        `, [sheinCategoryIds])
      : Promise.resolve([]),
    database.query<{ platformProductId: string }>(`
      SELECT DISTINCT COALESCE(placement.platform_product_id, a.draft_id) AS "platformProductId"
      FROM publication_attempts a
      LEFT JOIN publishing_drafts snapshot ON snapshot.draft_id = a.draft_id
      LEFT JOIN placement_tasks placement ON placement.task_id = snapshot.task_id
      WHERE a.status <> 'cancelled'
        AND COALESCE(a.control_state, 'active') <> 'cancelled'
        AND COALESCE(placement.platform_product_id, a.draft_id) = ANY($1::text[])
    `, [productIds]),
  ]);

  const parsedRulesByCategory = new Map<string, RuleContent>();
  for (const ruleRow of ruleRows) {
    parsedRulesByCategory.set(ruleRow.categoryId, JSON.parse(ruleRow.rulesJson) as RuleContent);
  }
  const publishedSet = new Set(publishedRows.map((item) => item.platformProductId));

  return parsedRows.map(({ row, copyGenerationJson, aiGeneratedMediaJson, content }) => presentPlatformDraft({
    ...row,
    hasPublishedAttempts: publishedSet.has(row.platformProductId),
    ...optionalCopyGeneration(copyGenerationJson),
    ...optionalAiGeneratedMedia(aiGeneratedMediaJson),
    content,
  }, row.platform === "shein-us-marketplace" && content.categoryId
    ? parsedRulesByCategory.get(content.categoryId) ?? null
    : null));
}

export async function getPlatformProduct(
  database: SchemaQueryable,
  platformProductId: string,
): Promise<PlatformDraftRecord> {
  const [product] = await listPlatformProductsById(database, platformProductId);
  if (!product) throw new PublishingRequestError("not_found", "The platform product does not exist.", 404);
  const { copyGenerationJson, aiGeneratedMediaJson, readinessRulesJson, ...rest } = product;
  return presentPlatformDraft({
    ...rest,
    content: normalizeStoredContent(product.content as PlatformProductContent),
    ...optionalCopyGeneration(copyGenerationJson),
    ...optionalAiGeneratedMedia(aiGeneratedMediaJson),
  }, readinessRulesJson);
}

/** exactOptionalPropertyTypes 下不能用 undefined 占位，所以只在该有值时才带上字段。 */
function optionalCopyGeneration(value: unknown): { copyGeneration?: PlatformCopyGeneration } {
  const generation = readCopyGeneration(value);
  return generation ? { copyGeneration: generation } : {};
}

function optionalAiGeneratedMedia(value: unknown): { aiGeneratedMedia?: AiGeneratedMediaCandidate[] } {
  const items = parseAiGeneratedMedia(value);
  return items.length ? { aiGeneratedMedia: items } : {};
}

function parseAiGeneratedMedia(value: unknown): AiGeneratedMediaCandidate[] {
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed as AiGeneratedMediaCandidate[] : [];
  } catch {
    return [];
  }
}

export async function listAiGeneratedMedia(
  database: SchemaQueryable,
  platformProductId: string,
): Promise<AiGeneratedMediaCandidate[]> {
  const row = await database.queryOne<{ aiGeneratedMediaJson: string | null }>(
    `SELECT ai_generated_media_json AS "aiGeneratedMediaJson" FROM platform_products WHERE platform_product_id = $1`,
    [platformProductId],
  );
  return parseAiGeneratedMedia(row?.aiGeneratedMediaJson ?? null);
}

export async function upsertAiGeneratedMediaCandidate(
  database: SchemaQueryable,
  platformProductId: string,
  candidate: AiGeneratedMediaCandidate,
): Promise<void> {
  const current = await listAiGeneratedMedia(database, platformProductId);
  const index = current.findIndex((item) => item.candidateId === candidate.candidateId);
  const next = index >= 0
    ? current.map((item, idx) => (idx === index ? candidate : item))
    : [...current, candidate];
  await database.execute(
    "UPDATE platform_products SET ai_generated_media_json = $1 WHERE platform_product_id = $2",
    [JSON.stringify(next), platformProductId],
  );
}

export async function updateAiGeneratedMediaCandidate(
  database: SchemaQueryable,
  platformProductId: string,
  candidateId: string,
  patch: Partial<AiGeneratedMediaCandidate>,
): Promise<AiGeneratedMediaCandidate | undefined> {
  const current = await listAiGeneratedMedia(database, platformProductId);
  let updated: AiGeneratedMediaCandidate | undefined;
  const next = current.map((item) => {
    if (item.candidateId !== candidateId) return item;
    updated = { ...item, ...patch };
    return updated;
  });
  if (!updated) return undefined;
  await database.execute(
    "UPDATE platform_products SET ai_generated_media_json = $1 WHERE platform_product_id = $2",
    [JSON.stringify(next), platformProductId],
  );
  return updated;
}

export async function applyAiGeneratedMediaCandidate(
  database: SchemaDatabase,
  platformProductId: string,
  candidateId: string,
  now: Date,
  options: { targetSlot?: "detail" | "square"; position?: "first" | "append" } = {},
): Promise<PlatformDraftRecord> {
  const current = await getPlatformProduct(database, platformProductId);
  const candidates = await listAiGeneratedMedia(database, platformProductId);
  const target = candidates.find((item) => item.candidateId === candidateId);
  if (!target) throw new PublishingRequestError("not_found", "The AI image candidate does not exist.", 404);
  if (!target.assetRef || (target.status !== "pending_review" && target.status !== "applied")) {
    throw new PublishingRequestError(
      "ai_image_not_ready",
      "The AI image candidate is not ready to apply yet.",
      409,
    );
  }
  const slot = options.targetSlot ?? target.targetSlot;
  let nextContent: PlatformProductContent = { ...current.content };
  if (slot === "square") {
    const existingColors = current.content.generatedSkcMedia?.colors ?? [];
    const squareImage = {
      assetRef: target.assetRef,
      width: target.width ?? 1024,
      height: target.height ?? 1024,
      sourceResourceId: `${AI_GENERATED_MEDIA_PREFIX}${target.candidateId}`,
    };
    const foundColor = existingColors.some((entry) => entry.colorValueId === target.colorValueId);
    const updatedColors = foundColor
      ? existingColors.map((entry) =>
          entry.colorValueId === target.colorValueId ? { ...entry, square: squareImage } : entry)
      : [...existingColors, { colorValueId: target.colorValueId, square: squareImage }];
    nextContent = {
      ...nextContent,
      generatedSkcMedia: {
        version: current.content.generatedSkcMedia?.version ?? 1,
        generatedAt: now.toISOString(),
        colors: updatedColors,
      },
    };
  } else {
    const resourceId = `${AI_GENERATED_MEDIA_PREFIX}${target.candidateId}`;
    const alreadyExists = nextContent.media.some((item) => item.sourceResourceId === resourceId);
    if (!alreadyExists) {
      const entry: PlatformProductMedia = {
        assetRef: target.assetRef,
        sourceAssetRef: `ai-generated-media/${safeMediaSegment(platformProductId)}/${target.candidateId}`,
        sourceResourceId: resourceId,
        sourceRole: "detail",
        width: target.width ?? 1024,
        height: target.height ?? 1024,
        ...(target.colorValueId !== "default" ? { colorValueId: target.colorValueId } : {}),
        origin: "ai_generated",
        aiTemplate: target.template,
      };
      if (options.position === "first") {
        const firstColorIdx = nextContent.media.findIndex((item) =>
          (item.colorValueId ?? "default") === target.colorValueId);
        nextContent.media = firstColorIdx >= 0
          ? [
              ...nextContent.media.slice(0, firstColorIdx),
              entry,
              ...nextContent.media.slice(firstColorIdx),
            ]
          : [entry, ...nextContent.media];
      } else {
        nextContent.media = [...nextContent.media, entry];
      }
    }
  }
  await writePlatformProductRevision(database, platformProductId, nextContent, Number(current.version) + 1, now);
  await updateAiGeneratedMediaCandidate(database, platformProductId, candidateId, {
    status: "applied",
    targetSlot: slot,
    updatedAt: now.toISOString(),
  });
  return getPlatformProduct(database, platformProductId);
}

export async function updatePlatformDraftSwatch(
  database: SchemaDatabase,
  dataDir: string,
  platformProductId: string,
  body: unknown,
  now: Date,
  collectionService?: CollectionServiceConnection,
) {
  const input = (body && typeof body === "object" ? body : {}) as {
    colorValueId?: unknown;
    color?: unknown;
    regenerate?: unknown;
  };
  const colorValueId = typeof input.colorValueId === "string" ? input.colorValueId.trim() : "";
  if (!colorValueId) {
    throw new PublishingRequestError("invalid_request", "Choose a color variant first.", 400);
  }
  const current = await getPlatformProduct(database, platformProductId);
  const directory = generatedSkcMediaDirectory(dataDir, current.sourceProductId);
  let swatch: GeneratedSkcImage | undefined;
  if (typeof input.color === "string" && input.color.trim()) {
    const rawColor = input.color.trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(rawColor)) {
      throw new PublishingRequestError("invalid_request", "Color must be a 6-digit hex value like #1a1716.", 400);
    }
    swatch = await writeSolidSwatchImage(directory, colorValueId, rawColor.toLowerCase(), "manual:swatch");
  } else {
    const product = await resolveSwatchSourceProduct(current, collectionService);
    const result = buildClassificationResultFromProduct(current.content, product);
    const extracted = await extractSwatchesForProduct(product, result, dataDir);
    swatch = extracted.get(colorValueId);
    if (!swatch) {
      throw new PublishingRequestError("swatch_source_missing", "该颜色没有可用于取色的商品图片。", 409);
    }
  }
  const existingColors = current.content.generatedSkcMedia?.colors ?? [];
  const nextColors = existingColors.some((entry) => entry.colorValueId === colorValueId)
    ? existingColors.map((entry) =>
      entry.colorValueId === colorValueId ? { ...entry, swatch } : entry)
    : [...existingColors, { colorValueId, swatch }];
  const nextContent: PlatformProductContent = {
    ...current.content,
    generatedSkcMedia: {
      version: GENERATED_SKC_MEDIA_VERSION,
      generatedAt: now.toISOString(),
      colors: nextColors,
    },
  };
  await writePlatformProductRevision(database, platformProductId, nextContent, Number(current.version) + 1, now);
  return {
    draft: await getPlatformProduct(database, platformProductId),
    colorValueId,
    swatch,
  };
}

export async function refreshStalePlatformProductSwatches(
  database: SchemaDatabase,
  dataDir: string,
  platformProductId: string,
  now: Date,
  collectionService?: CollectionServiceConnection,
): Promise<boolean> {
  const current = await getPlatformProduct(database, platformProductId);
  if (current.content.mediaClassification?.status !== "ready") return false;
  if ((current.content.generatedSkcMedia?.version ?? 0) >= GENERATED_SKC_MEDIA_VERSION) return false;
  const product = await resolveSwatchSourceProduct(current, collectionService);
  const result = buildClassificationResultFromProduct(current.content, product);
  const extracted = await extractSwatchesForProduct(product, result, dataDir);
  const existingColors = current.content.generatedSkcMedia?.colors ?? [];
  const existingByColor = new Map(existingColors.map((entry) => [entry.colorValueId, entry]));
  const colorAxis = product.variants.axes.find(isColorAxis);
  const orderedIds = colorAxis
    ? colorAxis.values.map((value) => value.valueId)
    : [...new Set([...existingByColor.keys(), ...extracted.keys()])];
  const nextColors = orderedIds.flatMap((colorValueId) => {
    const previous = existingByColor.get(colorValueId);
    const keepManual = previous?.swatch?.sourceResourceId === "manual:swatch";
    const swatch = keepManual ? previous.swatch : (extracted.get(colorValueId) ?? previous?.swatch);
    if (!previous?.square && !swatch) return [];
    return [{
      colorValueId,
      ...(previous?.square ? { square: previous.square } : {}),
      ...(swatch ? { swatch } : {}),
    }];
  });
  const nextContent: PlatformProductContent = {
    ...current.content,
    generatedSkcMedia: {
      version: GENERATED_SKC_MEDIA_VERSION,
      generatedAt: now.toISOString(),
      colors: nextColors,
    },
  };
  await writePlatformProductRevision(database, platformProductId, nextContent, Number(current.version) + 1, now);
  return true;
}

async function resolveSwatchSourceProduct(
  current: Awaited<ReturnType<typeof getPlatformProduct>>,
  collectionService?: CollectionServiceConnection,
): Promise<CollectedProduct> {
  if (collectionService) {
    try {
      return await readCollectedProduct(collectionService, current.sourceProductId);
    } catch {
      // 来源商品暂时不可达时退回到当前草稿已保存的本地媒体。
    }
  }
  const colorAxis = (current.content.variantAxes ?? []).find((axis) =>
    /color|colour|颜色/i.test(`${axis.sourceName ?? ""} ${axis.axisCode ?? ""}`));
  return {
    sourceProductId: current.sourceProductId,
    archived: false,
    source: { platform: "1688", productId: current.sourceProductId, canonicalUrl: "" },
    title: { language: "zh-CN", text: current.content.sourceTitle || current.content.title.value },
    variants: {
      axes: colorAxis ? [{
        code: colorAxis.axisCode,
        ...(colorAxis.sourceName ? { name: colorAxis.sourceName } : {}),
        values: (colorAxis.values ?? []).map((value) => ({
          valueId: value.valueId,
          label: value.sourceLabel,
        })),
      }] : [],
      skus: [],
    },
    resources: current.content.media
      .filter((item) => Boolean(item.assetRef && item.sourceResourceId))
      .map((item) => ({
        resourceId: item.sourceResourceId,
        kind: "image",
        role: item.sourceRole ?? "detail",
        skcId: item.colorValueId ?? null,
        sourceUrl: "",
        resourceRef: item.sourceAssetRef,
        localPath: item.assetRef,
        mimeType: "image/jpeg",
        sha256: item.sourceResourceId,
        byteSize: 1,
        width: item.width,
        height: item.height,
      })),
  };
}

function buildClassificationResultFromProduct(
  content: PlatformProductContent,
  product: CollectedProduct,
): MediaColorClassificationResult {
  const assignments = new Map<string, string>();
  for (const media of content.media) {
    if (media.sourceResourceId && media.colorValueId) {
      assignments.set(media.sourceResourceId, media.colorValueId);
    }
  }
  for (const resource of product.resources) {
    if (!assignments.has(resource.resourceId) && resource.role === "sku" && resource.skcId) {
      assignments.set(resource.resourceId, resource.skcId);
    }
  }
  return {
    assignments,
    classification: content.mediaClassification ?? {
      version: MEDIA_COLOR_CLASSIFIER_VERSION,
      status: "ready",
      completedAt: new Date().toISOString(),
    },
  };
}

export async function discardAiGeneratedMediaCandidate(
  database: SchemaDatabase,
  platformProductId: string,
  candidateId: string,
  now: Date,
): Promise<PlatformDraftRecord> {
  const updated = await updateAiGeneratedMediaCandidate(database, platformProductId, candidateId, {
    status: "discarded",
    updatedAt: now.toISOString(),
  });
  if (!updated) throw new PublishingRequestError("not_found", "The AI image candidate does not exist.", 404);
  if (updated.assetRef) rmSync(updated.assetRef, { force: true });
  return getPlatformProduct(database, platformProductId);
}

export async function writePlatformProductRevision(
  database: SchemaDatabase,
  platformProductId: string,
  content: PlatformProductContent,
  version: number,
  now: Date,
  copyGeneration?: PlatformCopyGeneration,
): Promise<string> {
  const scoped = await database.queryOne<{selection:string;revision:string}>(`
    SELECT shoe_selection_id AS selection,current_revision_id AS revision FROM platform_products
    WHERE platform_product_id=$1 AND shoe_selection_id<>''`,[platformProductId]);
  if (scoped) {
    const current = await getPlatformProduct(database,platformProductId);
    if (current.version+1!==version) throw new PublishingRequestError("shoe_draft_locked","草稿已更新，请刷新",409);
    await saveShoeContent(database,scoped.selection,now,{id:platformProductId,revision:scoped.revision,
      content,follow:[],...(copyGeneration?{copy:JSON.stringify(copyGeneration)}:{})});
    return (await getPlatformProduct(database,platformProductId)).revisionId;
  }
  const revisionId = randomUUID();
  await database.transaction(async (tx) => {
    await tx.execute(`INSERT INTO platform_product_revisions (
      revision_id, platform_product_id, version, content_hash, content_json, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6)`, [
      revisionId, platformProductId, version, hashJson(content), JSON.stringify(content), now.toISOString(),
    ]);
    await tx.execute(
      "UPDATE platform_products SET current_revision_id = $1 WHERE platform_product_id = $2",
      [revisionId, platformProductId],
    );
    if (copyGeneration) await setPlatformCopyGeneration(tx, platformProductId, copyGeneration, now);
  });
  return revisionId;
}

export async function setPlatformCopyGeneration(
  database: SchemaQueryable,
  platformProductId: string,
  generation: PlatformCopyGeneration,
  now: Date,
): Promise<void> {
  await database.execute(`
    UPDATE platform_products SET copy_generation_json = $1 WHERE platform_product_id = $2
  `, [JSON.stringify({ ...generation, updatedAt: now.toISOString() }), platformProductId]);
}

/**
 * 判断延迟返回的 AI 文案是否还能应用到当前草稿：
 * 类目识别、AI 补属性、图片视觉分色和手动上传细节图也会递增 revisionId，
 * 只要标题和描述文本本身相对起算修订没有变化，且未被人工接管（除非强制重新生成），
 * 就把 AI 生成的英文标题与描述合并到最新修订上，而不是整份标记为 stale。
 */
export async function canApplyGeneratedPlatformCopy(
  database: SchemaQueryable,
  current: PlatformDraftRecord,
  baseRevisionId: string,
  options: { force?: boolean } = {},
): Promise<{ ok: true } | { ok: false; reason: "draft_revision_changed" | "human_edited" }> {
  const humanEdited = current.content.title.source === "manual" || current.content.description.source === "manual";
  if (current.revisionId === baseRevisionId) {
    if (!options.force && humanEdited) return { ok: false, reason: "human_edited" };
    return { ok: true };
  }
  const baseRow = await database.queryOne<{ contentJson: string }>(`
    SELECT content_json AS "contentJson" FROM platform_product_revisions
    WHERE revision_id = $1 AND platform_product_id = $2
  `, [baseRevisionId, current.platformProductId]);
  if (!baseRow) return { ok: false, reason: "draft_revision_changed" };
  let baseContent: PlatformProductContent | undefined;
  try {
    baseContent = JSON.parse(String(baseRow.contentJson)) as PlatformProductContent;
  } catch {
    return { ok: false, reason: "draft_revision_changed" };
  }
  const baseTitle = baseContent.title?.value ?? "";
  const baseDescription = baseContent.description?.value ?? "";
  if (
    current.content.title.value !== baseTitle
    || current.content.description.value !== baseDescription
    || (!options.force && humanEdited)
  ) {
    return { ok: false, reason: "draft_revision_changed" };
  }
  return { ok: true };
}

/**
 * 迟到的 AI 结果合并到最新修订上：只有标题/描述被改写或变成人工编辑值时，
 * 作业才不覆盖当前内容，并记录一条过期候选。
 */
export async function applyGeneratedPlatformCopy(
  database: SchemaDatabase,
  platformProductId: string,
  copy: {
    title: string;
    description: string;
    searchKeywords?: string[];
    provider: string;
    model: string;
    promptVersion: string;
  },
  baseRevisionId: string,
  now: Date,
  options: {
    force?: boolean;
    visualStyleTags?: PlatformProductContent["visualStyleTags"];
    qualityIssues?: string[];
  } = {},
): Promise<{ applied: boolean; revisionId?: string; reason?: string }> {
  const current = await getPlatformProduct(database, platformProductId);
  const eligibility = await canApplyGeneratedPlatformCopy(database, current, baseRevisionId, options);
  if (!eligibility.ok) {
    await setPlatformCopyGeneration(database, platformProductId, {
      status: "stale",
      provider: copy.provider,
      model: copy.model,
      promptVersion: copy.promptVersion,
      baseRevisionId,
      reason: eligibility.reason,
    }, now);
    return { applied: false, reason: eligibility.reason };
  }
  const generatedAt = now.toISOString();
  const normalizedKeywords = normalizeSearchKeywords(copy.searchKeywords ?? []);
  const preserveManualKeywords = !options.force && current.content.searchKeywords?.source === "manual";
  const nextSearchKeywords = preserveManualKeywords
    ? current.content.searchKeywords
    : normalizedKeywords.length
      ? { value: normalizedKeywords, source: "ai_suggestion" }
      : current.content.searchKeywords;
  const generation: PlatformCopyGeneration = {
    status: options.qualityIssues?.length === 0 && sheinAiReviewMode() === "auto"
      ? "auto_confirmed" : "pending_confirmation",
    provider: copy.provider,
    model: copy.model,
    promptVersion: copy.promptVersion,
    generatedAt,
    baseRevisionId,
    ...(options.qualityIssues?.length ? { reason: options.qualityIssues.join("；") } : {}),
    ...(options.qualityIssues?.length === 0 ? { qualityPassed: true } : {}),
    ...(options.qualityIssues?.length === 0 && sheinAiReviewMode() === "auto" ? { confirmedAt: generatedAt } : {}),
  };
  const content: PlatformProductContent = {
    ...current.content,
    title: { value: copy.title, source: "ai_suggestion" },
    description: { value: copy.description, source: "ai_suggestion" },
    ...(nextSearchKeywords ? { searchKeywords: nextSearchKeywords } : {}),
    ...(options.visualStyleTags ? { visualStyleTags: options.visualStyleTags } : {}),
    copyGeneration: generation,
  };
  const revisionId = await writePlatformProductRevision(
    database, platformProductId, content, Number(current.version) + 1, now, generation,
  );
  return { applied: true, revisionId };
}

/** 运营人员确认 AI 文案后才形成新的修订；字段来源保持 ai_suggestion，确认状态另行记录。 */
export async function confirmPlatformDraftCopy(
  database: SchemaDatabase,
  platformProductId: string,
  now: Date,
  includeAttributes = false,
) {
  const current = await getPlatformProduct(database, platformProductId);
  const generation = current.content.copyGeneration;
  const confirmCopy = generation?.status === "pending_confirmation"
    || (includeAttributes && generation?.status === "auto_confirmed");
  const hasAttributes = includeAttributes && Object.values(current.content.dynamicFields)
    .some((field) => field.source === "ai_suggestion" || field.source === "auto_confirmed");
  if (!confirmCopy && !hasAttributes) {
    if (includeAttributes && (generation?.status === "manual_confirmed" || generation?.status === "confirmed")) return current;
    throw new PublishingRequestError("draft_copy_not_pending", "没有待采纳的 AI 建议。", 409);
  }
  if (confirmCopy && (!current.content.title.value.trim() || !current.content.description.value.trim()
    || draftCopyTitleLength(current.content.title.value) > maxDraftCopyTitleLength)) {
    throw new PublishingRequestError("draft_copy_invalid", "请先补齐英文标题和描述，并将标题控制在 150 字符内。", 422);
  }
  const confirmed: PlatformCopyGeneration | undefined = confirmCopy
    ? { ...generation, status: "manual_confirmed", confirmedAt: now.toISOString() }
    : undefined;
  const content: PlatformProductContent = {
    ...current.content,
    ...(confirmed ? { copyGeneration: confirmed } : {}),
    dynamicFields: hasAttributes
      ? Object.fromEntries(Object.entries(current.content.dynamicFields).map(([id, field]) => [
        id, field.source === "ai_suggestion" || field.source === "auto_confirmed"
          ? { ...field, source: "manual_confirmed" } : field,
      ]))
      : current.content.dynamicFields,
  };
  await writePlatformProductRevision(database, platformProductId, content, Number(current.version) + 1, now, confirmed);
  return getPlatformProduct(database, platformProductId);
}

/** 批量确认处于 pending_confirmation 且正文合格的 AI 文案。 */
export async function batchConfirmPlatformDraftCopy(
  database: SchemaDatabase,
  body: unknown,
  now: Date,
): Promise<{
  items: Array<{ draftId: string; ok: boolean; code?: string; detail?: string }>;
  summary: { confirmed: number; skipped: number; total: number };
}> {
  const input = (body && typeof body === "object" ? body : {}) as { draftIds?: unknown; includeAttributes?: unknown };
  if (!Array.isArray(input.draftIds) || !input.draftIds.length || input.draftIds.length > 100) {
    throw new PublishingRequestError("invalid_request", "Choose between one and 100 publishing drafts.", 400);
  }
  const draftIds = [...new Set(input.draftIds
    .filter((id): id is string => typeof id === "string" && Boolean(id.trim()))
    .map((id) => id.trim()))];
  if (!draftIds.length) {
    throw new PublishingRequestError("invalid_request", "Choose between one and 100 publishing drafts.", 400);
  }
  const items: Array<{ draftId: string; ok: boolean; code?: string; detail?: string }> = [];
  for (const draftId of draftIds) {
    try {
      const current = await getPlatformProduct(database, draftId);
      if (!current.content.title.value || draftCopyTitleLength(current.content.title.value) > maxDraftCopyTitleLength) {
        items.push({ draftId, ok: false, code: "title_invalid", detail: "The title is empty or exceeds the length limit." });
        continue;
      }
      if (!current.content.description.value) {
        items.push({ draftId, ok: false, code: "description_required", detail: "The description is empty." });
        continue;
      }
      const status = current.copyGeneration?.status ?? current.content.copyGeneration?.status;
      if (input.includeAttributes !== true && (status === "confirmed" || status === "manual_confirmed" || status === "auto_confirmed")) {
        items.push({ draftId, ok: true });
        continue;
      }
      await confirmPlatformDraftCopy(database, draftId, now, input.includeAttributes === true);
      items.push({ draftId, ok: true });
    } catch (error) {
      if (error instanceof PublishingRequestError) {
        items.push({ draftId, ok: false, code: error.code, detail: error.message });
      } else {
        items.push({ draftId, ok: false, code: "confirm_failed", detail: "Could not confirm AI copy." });
      }
    }
  }
  const confirmed = items.filter((item) => item.ok).length;
  return { items, summary: { confirmed, skipped: items.length - confirmed, total: items.length } };
}

export function readCopyGeneration(value: unknown): PlatformCopyGeneration | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    return JSON.parse(value) as PlatformCopyGeneration;
  } catch {
    return undefined;
  }
}

export async function savePlatformProductRevision(
  database: SchemaDatabase,
  platformProductId: string,
  body: unknown,
  now: Date,
) {
  const current = await getPlatformProduct(database, platformProductId);
  const content = normalizeContent(body, current.content);
  content.dynamicFields = { ...content.dynamicFields, ...merchantDeclarations(current.platform) };
  // 商家已经改写了全部 AI 文案：待确认状态随之解除，列表不再显示「AI 文案待确认」。
  let confirmedGeneration: PlatformCopyGeneration | undefined;
  const pendingGeneration = current.copyGeneration ?? content.copyGeneration;
  if ((pendingGeneration?.status === "pending_confirmation" || pendingGeneration?.status === "auto_confirmed") &&
    content.title.source === "manual" && content.description.source === "manual") {
    confirmedGeneration = { ...pendingGeneration, status: "manual_confirmed", confirmedAt: now.toISOString() };
    content.copyGeneration = confirmedGeneration;
  }
  const scope = await database.queryOne<{id:string}>("SELECT shoe_selection_id AS id FROM platform_products WHERE platform_product_id=$1 AND shoe_selection_id<>''",[platformProductId]);
  if(scope){
    const input=body as {baseRevisionId?:string;follow?:string[]};
    const report=await saveShoeContent(database,scope.id,now,{id:platformProductId,revision:input.baseRevisionId??"",
      content,follow:Array.isArray(input.follow)?input.follow:[],...(confirmedGeneration?{copy:JSON.stringify(confirmedGeneration)}:{})});
    return {...await getPlatformProduct(database,platformProductId),report};
  }
  const revisionId = randomUUID();
  await database.transaction(async (tx) => {
    await tx.execute(`INSERT INTO platform_product_revisions (
      revision_id, platform_product_id, version, content_hash, content_json, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6)`, [
      revisionId, platformProductId, Number(current.version) + 1,
      hashJson(content), JSON.stringify(content), now.toISOString(),
    ]);
    await tx.execute(
      "UPDATE platform_products SET current_revision_id = $1 WHERE platform_product_id = $2",
      [revisionId, platformProductId],
    );
  });
  if (confirmedGeneration) await setPlatformCopyGeneration(database, platformProductId, confirmedGeneration, now);
  return getPlatformProduct(database, platformProductId);
}

export async function deletePlatformProduct(
  database: SchemaDatabase,
  platformProductId: string,
  dataDir?: string,
) {
  // getPlatformProduct 同时负责不存在时抛 not_found，并给出清理生成图需要的来源商品 ID。
  const platformProduct = await getPlatformProduct(database, platformProductId);
  const deleteJobSql = "DELETE FROM persisted_jobs WHERE (payload_json::jsonb ->> 'platformProductId') = $1";
  const { mediaPaths, retained } = await database.transaction(async (tx) => {
    const placements = await tx.query<Placement>(`
      SELECT task.task_id AS "taskId", draft.draft_id AS "draftId"
      FROM placement_tasks task LEFT JOIN publishing_drafts draft ON draft.task_id = task.task_id
      WHERE task.platform_product_id = $1
    `, [platformProductId]);
    const mediaPaths: string[] = [];
    let retained = false;
    for (const placement of placements) {
      const paths = await removeUnusedPlacement(tx, placement);
      if (paths) mediaPaths.push(...paths);
      else {
        // 发布任务仍需使用店铺快照和图片，只解除与草稿池的关联。
        retained = true;
        await tx.execute(`
          UPDATE placement_tasks SET platform_product_id = NULL, platform_product_revision_id = NULL
          WHERE task_id = $1
        `, [placement.taskId]);
      }
    }
    await tx.execute(deleteJobSql, [platformProductId]);
    await tx.execute("DELETE FROM platform_product_revisions WHERE platform_product_id = $1", [platformProductId]);
    await tx.execute("DELETE FROM platform_products WHERE platform_product_id = $1", [platformProductId]);
    return { mediaPaths, retained };
  });
  if (dataDir) removeStoreMediaFiles(dataDir, mediaPaths);
  if (dataDir && !retained) {
    if (!await database.queryOne("SELECT 1 FROM platform_products WHERE source_product_id = $1", [platformProduct.sourceProductId])) {
      rmSync(generatedSkcMediaDirectory(dataDir, platformProduct.sourceProductId), { recursive: true, force: true });
    }
    rmSync(platformDraftMediaDirectory(dataDir, platformProductId), { recursive: true, force: true });
    rmSync(aiGeneratedMediaDirectory(dataDir, platformProductId), { recursive: true, force: true });
  }
  return { deleted: true, platformProductId };
}

export async function deletePlatformProductPlacement(
  database: SchemaDatabase,
  dataDir: string,
  platformProductId: string,
  storeId: string,
) {
  const placement = await database.queryOne<Placement>(`
    SELECT task.task_id AS "taskId", draft.draft_id AS "draftId"
    FROM placement_tasks task
    LEFT JOIN publishing_drafts draft ON draft.task_id = task.task_id
    WHERE task.platform_product_id = $1 AND task.store_id = $2
  `, [platformProductId, storeId]);
  if (!placement) throw new PublishingRequestError("not_found", "The pre-publish store does not exist.", 404);
  const mediaPaths = await database.transaction(tx => removeUnusedPlacement(tx, placement));
  if (!mediaPaths) {
    throw new PublishingRequestError(
      "placement_has_publication_history",
      "A store draft with publication history cannot be removed.",
      409,
    );
  }
  removeStoreMediaFiles(dataDir, mediaPaths);
  return { deleted: true, platformProductId, storeId };
}

type Placement = { taskId: string; draftId: string | null };

async function removeUnusedPlacement(tx: SchemaQueryable, placement: Placement) {
  if (placement.draftId && await tx.queryOne("SELECT 1 FROM publication_attempts WHERE draft_id = $1 LIMIT 1", [placement.draftId])) {
    return null;
  }
  const mediaPaths = placement.draftId
    ? (await tx.query<{ storagePath: string }>("SELECT storage_path AS \"storagePath\" FROM store_media WHERE draft_id = $1", [placement.draftId])).map(({ storagePath }) => storagePath)
    : [];
  if (placement.draftId) {
    await tx.execute("DELETE FROM ai_suggestions WHERE draft_id = $1", [placement.draftId]);
    await tx.execute("DELETE FROM store_media WHERE draft_id = $1", [placement.draftId]);
    await tx.execute("DELETE FROM draft_revisions WHERE draft_id = $1", [placement.draftId]);
    await tx.execute("DELETE FROM publishing_drafts WHERE draft_id = $1", [placement.draftId]);
  }
  await tx.execute("DELETE FROM placement_tasks WHERE task_id = $1", [placement.taskId]);
  return mediaPaths;
}

function removeStoreMediaFiles(dataDir: string, mediaPaths: string[]) {
  for (const storagePath of mediaPaths) {
    rmSync(join(productMediaDir(dataDir, "publishing"), storagePath), { force: true });
  }
}

export async function dispatchPlatformProduct(
  database: SchemaDatabase,
  platformProductId: string,
  body: unknown,
  idempotencyKey: string,
  now: Date,
  dataDir: string,
  collectionService: CollectionServiceConnection | undefined,
) {
  const input = body as { storeId?: unknown; categoryId?: unknown; revisionId?: unknown };
  if (typeof input.storeId !== "string" || !input.storeId) {
    throw new PublishingRequestError("invalid_request", "Target store ID is required.", 400);
  }
  const platformProduct = await getPlatformProduct(database, platformProductId) as {
    sourceProductId: string; platform: string; revisionId: string; content: PlatformProductContent;
  };
  if (typeof input.revisionId === "string" && input.revisionId !== platformProduct.revisionId) {
    throw new PublishingRequestError(
      "draft_revision_changed",
      "The publishing draft changed after preflight. Run preflight again before publishing.",
      409,
    );
  }
  if (await database.queryOne("SELECT 1 FROM platform_products WHERE platform_product_id=$1 AND shoe_selection_id<>'' AND shoe_store_id<>$2",
    [platformProductId,input.storeId])) throw new PublishingRequestError("shoe_store_mismatch","该草稿已绑定其他店铺",409);
  const store = await database.queryOne<{ platform: string }>("SELECT platform FROM target_stores WHERE store_id = $1", [input.storeId]);
  if (!store) throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
  if (store.platform !== platformProduct.platform) {
    throw new PublishingRequestError("platform_mismatch", "A platform product can only be dispatched to a store on the same platform.", 409);
  }
  const visionConfig = readVisionClassifierConfig();
  if (visionClassificationRequired(platformProduct.content.mediaClassification, visionConfig)) {
    throw new PublishingRequestError(
      "media_classification_pending",
      "Platform product media color classification is still running; retry after the refined color groups are ready.",
      409,
    );
  }
  const result = await claimCollectedProducts(database, {
    targets: [{ sourceProductId: platformProduct.sourceProductId, storeId: input.storeId,
      ...(typeof input.categoryId === "string" && input.categoryId ? { categoryId: input.categoryId } : {}) }],
  }, idempotencyKey, now, dataDir, collectionService);
  if (typeof input.revisionId === "string" &&
    (await getPlatformProduct(database, platformProductId)).revisionId !== input.revisionId) {
    throw new PublishingRequestError(
      "draft_revision_changed",
      "The publishing draft changed after preflight. Run preflight again before publishing.",
      409,
    );
  }
  const item = result.items[0] as { ok: boolean; taskId?: string; draftId?: string; code?: string; detail?: string };
  if (!item.ok || !item.taskId) return result;
  const previousPlacement = await database.queryOne<{ platformProductRevisionId: string | null }>(`
    SELECT platform_product_revision_id AS "platformProductRevisionId"
    FROM placement_tasks WHERE task_id = $1
  `, [item.taskId]);
  await database.execute(`
    UPDATE placement_tasks
    SET platform_product_id = $1, category_id = $2
    WHERE task_id = $3
  `, [
    platformProductId,
    platformProduct.content.categoryId || (typeof input.categoryId === "string" ? input.categoryId : ""),
    item.taskId,
  ]);
  if (item.draftId && previousPlacement?.platformProductRevisionId !== platformProduct.revisionId) {
    await applyPlatformContentToDraft(database, item.draftId, platformProduct.content, now);
  }
  if (item.draftId) {
    await completeStoreSnapshotPackage(
      database, item.draftId, platformProduct.sourceProductId, collectionService, now,
    );
  }
  // 修订标记最后写：前面任一步中断后，重试仍会重新同步内容，不会留下「标记已更新、快照未更新」的半成品。
  await database.execute(
    "UPDATE placement_tasks SET platform_product_revision_id = $1 WHERE task_id = $2",
    [platformProduct.revisionId, item.taskId],
  );
  return { ...result, platformProductId };
}

/**
 * 店铺发布快照的包装数据必须完整，否则发布时只能读到空值。
 * 草稿页显示的是「显示期兜底」：内容里没有 package 时，页面用来源商品的采集值、
 * 再退到系统默认值渲染，但这份兜底只在运营人员保存表单时才写回。包装字段上线前
 * 创建的旧草稿因此一直是空的——页面上看得到数值，发布时却读不到。
 * 这里在生成店铺快照时补一次并写成新的快照修订，让页面显示的值和发布填入的值
 * 来自同一份持久数据；已经有完整件重尺时不动它。
 */
async function completeStoreSnapshotPackage(
  database: SchemaDatabase,
  draftId: string,
  sourceProductId: string,
  collectionService: CollectionServiceConnection | undefined,
  now: Date,
): Promise<void> {
  const draft = await getDraft(database, draftId);
  const content = draft.revision.content as Record<string, unknown>;
  if (isCompletePackage(content.package)) return;
  const product = collectionService
    ? await readCollectedProduct(collectionService, sourceProductId).catch(() => undefined)
    : undefined;
  await saveStoreSnapshotRevision(
    database,
    draftId,
    { ...content, package: resolveSnapshotPackage(content.package, product) } as DraftContent,
    now,
  );
}

async function claimOne(
  database: SchemaQueryable,
  sourceProductId: string,
  platform: string,
  product: CollectedProduct,
  mediaClassification: MediaColorClassificationResult,
  media: PlatformProductMedia[],
  generatedSkcMedia: GeneratedSkcMedia | undefined,
  now: Date,
  selectionPrefill?: SelectionPrefill,
  scope?: ShoeScope,
) {
  const existing = await database.queryOne<{ platformProductId: string }>(
    `SELECT platform_product_id AS "platformProductId" FROM platform_products
     WHERE source_product_id = $1 AND platform = $2 AND shoe_selection_id=$3 AND shoe_store_id=$4`,
    [sourceProductId, platform, scope?.selectionId ?? "", scope?.storeId ?? ""],
  );
  if (existing) return { ...(await getPlatformProduct(database, existing.platformProductId)), existing: true };
  const platformProductId = randomUUID();
  const revisionId = randomUUID();
  const content = initialContent(product, mediaClassification, media, generatedSkcMedia, selectionPrefill);
  if (scope) {
    if (!media.length && mediaClassification.classification.status === "ready")
      throw new PublishingRequestError("shoe_media_missing", "货源缺少可用图片", 409);
    content.package!.weightGrams = scope.weightGrams;
    content.defaults.currency = "USD";
    for (const sku of content.skus) sku.price = { amount: scope.quoteUsd.toFixed(2), confirmed: true };
  }
  content.dynamicFields = { ...content.dynamicFields, ...merchantDeclarations(platform) };
  await database.execute(`INSERT INTO platform_products (
    platform_product_id, source_product_id, platform, current_revision_id, created_at, shoe_selection_id, shoe_store_id
  ) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [platformProductId, sourceProductId, platform, revisionId, now.toISOString(),
    scope?.selectionId ?? "", scope?.storeId ?? ""]);
  await database.execute(`INSERT INTO platform_product_revisions (
    revision_id, platform_product_id, version, content_hash, content_json, created_at
  ) VALUES ($1, $2, 1, $3, $4, $5)`, [revisionId, platformProductId, hashJson(content), JSON.stringify(content), now.toISOString()]);
  // 新认领的 SHEIN 草稿立刻排队生成英文文案，但领取请求本身不等模型。
  if (platform === "shein-us-marketplace") {
    await enqueueDraftCopyJob(database, platformProductId, revisionId, now);
  }
  return { ...(await getPlatformProduct(database, platformProductId)), existing: false };
}

async function listPlatformProductsById(
  database: SchemaQueryable,
  platformProductId: string,
): Promise<Array<
  Omit<PlatformDraftRecord, "draftId" | "status" | "validationIssues">
  & { copyGenerationJson: string | null; aiGeneratedMediaJson: string | null; readinessRulesJson: string | null }
>> {
  const rows = await database.query<Record<string, unknown>>(`
    SELECT p.platform_product_id AS "platformProductId", p.source_product_id AS "sourceProductId",
      p.platform, p.created_at AS "createdAt", r.revision_id AS "revisionId", r.version,
      r.content_hash AS "contentHash", r.content_json AS "contentJson", r.created_at AS "revisionCreatedAt",
      p.copy_generation_json AS "copyGenerationJson",
      p.ai_generated_media_json AS "aiGeneratedMediaJson",
      p.shoe_selection_id AS "shoeSelectionId", p.shoe_store_id AS "shoeStoreId", p.shoe_overrides AS "shoeOverrides",
      ${platformDraftReadinessRules},
      ${platformDraftHasPublishedAttempts}
    FROM platform_products p JOIN platform_product_revisions r ON r.revision_id = p.current_revision_id
    WHERE p.platform_product_id = $1
  `, [platformProductId]);
  return rows.map((row) => {
    const { contentJson, copyGenerationJson, aiGeneratedMediaJson, hasPublishedAttempts, ...rest } = row;
    return {
      ...rest,
      hasPublishedAttempts: Boolean(hasPublishedAttempts),
      content: JSON.parse(String(contentJson)),
      copyGenerationJson: (copyGenerationJson ?? null) as string | null,
      aiGeneratedMediaJson: (aiGeneratedMediaJson ?? null) as string | null,
    } as Omit<PlatformDraftRecord, "draftId" | "status" | "validationIssues">
      & { copyGenerationJson: string | null; aiGeneratedMediaJson: string | null; readinessRulesJson: string | null };
  });
}

function initialContent(
  product: CollectedProduct,
  result: MediaColorClassificationResult,
  media: PlatformProductMedia[],
  generatedSkcMedia?: GeneratedSkcMedia,
  selectionPrefill?: SelectionPrefill,
): PlatformProductContent {
  const resolvedPkg = resolvePackage(product);
  const effectivePackage = selectionPrefill?.weightGrams && resolvedPkg.weightSource === "generated"
    ? { ...resolvedPkg, weightGrams: selectionPrefill.weightGrams }
    : resolvedPkg;
  return {
    productCode: { value: collectedProductCode(product), source: "collected_product" },
    title: { value: product.title.text, source: "collected_product" },
    description: { value: "", source: "collected_product" },
    sourceTitle: product.title.text,
    categoryId: "",
    dynamicFields: {},
    defaults: {
      shipFrom: "",
      warehouse: "",
      currency: "",
      logisticsTemplate: "",
      serviceTemplate: "",
    },
    variantAxes: product.variants.axes.map((axis) => ({
      axisCode: axis.code,
      sourceName: axis.name ?? axis.code,
      values: axis.values.map((value) => ({ valueId: value.valueId, sourceLabel: value.label })),
    })),
    skus: product.variants.skus.map((sku) => ({
      sourceSkuId: sku.sourceSkuId,
      name: "",
      nameSource: "collected_product",
      enabled: sku.enabled,
      inventory: defaultSkuInventory,
      price: { amount: defaultSkuPrice, confirmed: true },
      selections: sku.selections ?? [],
    })),
    media,
    package: effectivePackage,
    mediaClassification: result.classification,
    ...(generatedSkcMedia ? { generatedSkcMedia } : {}),
  };
}

function normalizeStoredContent(content: PlatformProductContent): PlatformProductContent {
  const storedDefaults = content.defaults as Partial<PlatformProductContent["defaults"]> | undefined;
  return {
    ...content,
    categoryId: typeof content.categoryId === "string" ? content.categoryId : "",
    dynamicFields: content.dynamicFields ?? {},
    defaults: {
      shipFrom: "",
      warehouse: "",
      currency: "",
      logisticsTemplate: "",
      serviceTemplate: "",
      ...storedDefaults,
    },
    skus: normalizeStoredSkus(content.skus),
  };
}

// 售价和库存按商品统一填写：各行一致时沿用，否则回到草稿默认值。
// 商品池的售价/库存列和草稿页读的是同一份内容，这里归一后两边显示同一组数值。
function normalizeStoredSkus(skus: PlatformProductContent["skus"]): PlatformProductContent["skus"] {
  // 只以参与发布的规格判断是否一致：被停用的规格有不同取值不应把全部规格重置回默认值。
  const enabled = skus.filter((sku) => sku.enabled);
  const basis = enabled.length ? enabled : skus;
  const price = agreedSkuValue(basis.map((sku) => sku.price?.amount));
  const inventory = agreedSkuValue(basis.map((sku) => sku.inventory));
  return skus.map((sku) => ({
    ...sku,
    inventory: inventory ?? defaultSkuInventory,
    price: price === undefined ? { amount: defaultSkuPrice, confirmed: true } : sku.price ?? null,
  }));
}

function agreedSkuValue<T>(values: Array<T | undefined>): T | undefined {
  const first = values[0];
  if (first === undefined || (typeof first === "string" && !first.trim())) return undefined;
  return values.some((value) => value !== first) ? undefined : first;
}

const sheinDefaultMaxColorMedia = 11;

function presentPlatformDraft<T extends { platformProductId?: unknown; platform?: string; content: PlatformProductContent }>(draft: T, readinessRules: string | RuleContent | null) {
  const copyGeneration = (draft as { copyGeneration?: PlatformCopyGeneration }).copyGeneration
    ?? draft.content.copyGeneration;
  const validationIssues = evaluatePlatformDraftIssues(draft.content, draft.platform);
  let fieldLabels: Record<string, string> | undefined;
  let content = draft.content;
  if (draft.platform === "shein-us-marketplace") {
    const mode = sheinAiReviewMode();
    validationIssues.push(...evaluateSheinAiReviewIssues(draft.content, copyGeneration, mode));
    if (readinessRules) {
      const rules = typeof readinessRules === "string"
        ? JSON.parse(readinessRules) as RuleContent
        : readinessRules;
      const review = evaluateSheinAiAttributes(draft.content.dynamicFields, rules, mode);
      validationIssues.push(...review.issues);
      if (draft.content.categoryResolution) {
        validationIssues.push(...evaluateRequiredAiDraftFields(review.fields, rules).filter((issue) =>
          !issue.endsWith(":required") || !review.issues.includes(issue.replace(/:required$/, ":ai-review"))));
      }
      fieldLabels = issueFieldLabels(rules, validationIssues);
      if (mode === "auto") {
        content = {
          ...draft.content,
          dynamicFields: applyAutoConfirmedAiAttributes(draft.content.dynamicFields, rules, mode),
        };
      }
    } else if (mode === "manual") {
      for (const [id, field] of Object.entries(draft.content.dynamicFields)) {
        if (field.source === "ai_suggestion" || field.source === "auto_confirmed") validationIssues.push(`field:${id}:ai-review`);
      }
    }
  }
  return {
    ...draft,
    content,
    draftId: String(draft.platformProductId ?? ""),
    status: validationIssues.length ? "needs_input" as const : "ready" as const,
    validationIssues,
    ...(fieldLabels && Object.keys(fieldLabels).length ? { fieldLabels } : {}),
  };
}

function evaluatePlatformDraftIssues(
  content: PlatformProductContent,
  platform?: string,
): string[] {
  const issues: string[] = [];
  if (!content.productCode?.value) issues.push("product-code:required");
  if (!content.title.value) issues.push("title:required");
  // 标题上限对 AI 和人工一视同仁：批量发布也不能绕过去。
  if (content.title.value && draftCopyTitleLength(content.title.value) > maxDraftCopyTitleLength) {
    issues.push("title:too-long");
  }
  if (!content.description.value) issues.push("description:required");
  if (!content.categoryId) issues.push("category:required");
  const enabled = content.skus.filter((sku) => sku.enabled);
  if (!enabled.length || enabled.some((sku) => !Number.isInteger(sku.inventory) || sku.inventory < 0 ||
    !sku.price?.confirmed || !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(sku.price.amount) || Number(sku.price.amount) <= 0)) {
    issues.push("skus:incomplete");
  }
  if (!content.media.length) issues.push("media:required");
  if (platform === "shein-us-marketplace" && exceedsColorLimit(content.media, sheinDefaultMaxColorMedia)) {
    issues.push("media:maximum-count");
  }
  if (content.mediaClassification?.status === "pending") issues.push("media:classification-pending");
  return issues;
}

function normalizeContent(value: unknown, current: PlatformProductContent): PlatformProductContent {
  const candidate = value as Partial<PlatformProductContent>;
  const field = (name: "title" | "description") => {
    const next = candidate[name];
    if (!next || typeof next.value !== "string") return current[name];
    // 值没有变化时保留原字段来源：只是保存表单不能把 AI 文案悄悄变成「人工已确认」。
    if (next.value.trim() === current[name].value) return current[name];
    if (name === "title" && draftCopyTitleLength(next.value.trim()) > maxDraftCopyTitleLength) {
      throw new PublishingRequestError(
        "title_too_long",
        `The title must be at most ${maxDraftCopyTitleLength} characters.`,
        400,
      );
    }
    return { value: next.value.trim(), source: "manual" };
  };
  const skuChanges = new Map((Array.isArray(candidate.skus) ? candidate.skus : []).flatMap((sku) => {
    if (!sku || typeof sku.sourceSkuId !== "string") return [];
    return [[sku.sourceSkuId, sku]] as const;
  }));
  const defaultKeys = [
    "shipFrom", "warehouse", "currency", "logisticsTemplate", "serviceTemplate",
  ] as const;
  const candidateDefaults = candidate.defaults && typeof candidate.defaults === "object"
    ? candidate.defaults
    : undefined;
  const defaults = Object.fromEntries(defaultKeys.map((key) => [
    key,
    typeof candidateDefaults?.[key] === "string"
      ? candidateDefaults[key].trim()
      : current.defaults[key],
  ])) as PlatformProductContent["defaults"];
  const dynamicFields = candidate.dynamicFields && typeof candidate.dynamicFields === "object"
    ? Object.fromEntries(Object.entries(candidate.dynamicFields).flatMap(([fieldId, fieldValue]) => {
      if (!fieldValue || typeof fieldValue !== "object" || !("value" in fieldValue)) return [];
      const source = typeof fieldValue.source === "string" ? fieldValue.source : "manual";
      const evidenceRef = typeof fieldValue.evidenceRef === "string" && fieldValue.evidenceRef.trim()
        ? fieldValue.evidenceRef.trim()
        : undefined;
      const confidence = fieldValue.confidence === "high" || fieldValue.confidence === "medium"
        || fieldValue.confidence === "low"
        ? fieldValue.confidence
        : undefined;
      const reason = typeof fieldValue.reason === "string" && fieldValue.reason.trim()
        ? fieldValue.reason.trim()
        : undefined;
      return [[fieldId, {
        value: fieldValue.value,
        source,
        ...(evidenceRef ? { evidenceRef } : {}),
        ...(confidence ? { confidence } : {}),
        ...(reason ? { reason } : {}),
      }]];
    }))
    : current.dynamicFields;
  // 人工改过的件重尺写进商品级包装数据；原样回传不改变字段来源，空提交也不清掉已有值。
  const packageContent = normalizePackageSnapshot(
    candidate.package,
    current.package ?? defaultPackage(),
  );
  const productCode = candidate.productCode && typeof candidate.productCode.value === "string"
    ? {
        value: candidate.productCode.value.trim(),
        source: typeof candidate.productCode.source === "string"
          ? candidate.productCode.source
          : current.productCode?.source ?? "manual",
      }
    : current.productCode;
  const searchKeywords = normalizeDraftSearchKeywords(candidate.searchKeywords, current.searchKeywords);
  const media = normalizeMediaSelection(candidate.media, current.media);
  const padResourceIds = candidate.firstListingPadResourceIds ?? current.firstListingPadResourceIds;
  const firstListingPadResourceIds = Array.isArray(padResourceIds)
    ? [...new Set(padResourceIds.filter((id) => media.some((item) => item.sourceResourceId === id)))].slice(0, 3)
    : [];
  const variantAxes = normalizeVariantAxisMapping(candidate.variantAxes, current.variantAxes);
  const providedCategoryId = typeof candidate.categoryId === "string"
    ? candidate.categoryId.trim()
    : undefined;
  const categoryId = providedCategoryId ?? current.categoryId;
  // 人工在表单里改成别的类目后，旧识别结果不再描述当前类目，避免复核界面误导。
  const categoryResolution = candidate.categoryResolution !== undefined
    ? candidate.categoryResolution
    : providedCategoryId !== undefined && providedCategoryId !== current.categoryId
      ? undefined
      : current.categoryResolution;
  const rest = { ...current };
  delete rest.categoryResolution;
  return {
    ...rest,
    ...(productCode ? { productCode } : {}),
    title: field("title"),
    description: field("description"),
    ...(searchKeywords ? { searchKeywords } : {}),
    categoryId,
    ...(categoryResolution ? { categoryResolution } : {}),
    dynamicFields,
    media,
    ...(padResourceIds !== undefined ? { firstListingPadResourceIds } : {}),
    ...(packageContent ? { package: packageContent } : {}),
    ...(variantAxes ? { variantAxes } : {}),
    defaults,
    skus: current.skus.map((sku) => {
      const next = skuChanges.get(sku.sourceSkuId) as Partial<PlatformProductContent["skus"][number]> | undefined;
      if (!next) return sku;
      const price = next.price === null
        ? null
        : next.price && typeof next.price.amount === "string"
          ? { amount: next.price.amount.trim(), confirmed: next.price.confirmed === true }
          : sku.price;
      return {
        ...sku,
        ...(typeof next.name === "string" ? { name: next.name } : {}),
        ...(typeof next.enabled === "boolean" ? { enabled: next.enabled } : {}),
        ...(typeof next.inventory === "number" ? { inventory: next.inventory } : {}),
        price,
        nameSource: "manual",
      };
    }),
  };
}

/**
 * 商家可以在发布草稿里确认来源规格轴/值到平台规格的映射。这里只接受已存在的轴和值，
 * 不允许通过保存修订新增规格；未提交的部分保留原值，提交空字符串表示清回未映射。
 */
function normalizeVariantAxisMapping(
  value: unknown,
  current: PlatformProductContent["variantAxes"],
): PlatformProductContent["variantAxes"] {
  if (!Array.isArray(value) || !current?.length) return current;
  const submitted = new Map(value.flatMap((axis) => {
    const entry = axis as { axisCode?: unknown } | null;
    return typeof entry?.axisCode === "string" ? [[entry.axisCode, entry] as const] : [];
  }));
  return current.map((axis) => {
    const entry = submitted.get(axis.axisCode) as {
      platformAttributeId?: unknown; platformAttributeLabel?: unknown; values?: unknown;
    } | undefined;
    if (!entry) return axis;
    const values = new Map(((Array.isArray(entry.values) ? entry.values : []) as Array<{
      valueId?: unknown; platformValueId?: unknown; platformValueLabel?: unknown;
      platformValueSource?: unknown;
    }>).flatMap((item) =>
      typeof item.valueId === "string" ? [[item.valueId, item] as const] : []));
    return {
      ...axis,
      platformAttributeId: stringOrEmpty(entry.platformAttributeId, axis.platformAttributeId),
      platformAttributeLabel: stringOrEmpty(entry.platformAttributeLabel, axis.platformAttributeLabel),
      values: axis.values.map((item) => {
        const mapped = values.get(item.valueId);
        const mappedSource = mapped?.platformValueSource === "custom" ? "custom" as const
          : mapped?.platformValueSource === "enum" ? "enum" as const : undefined;
        return mapped ? {
          ...item,
          platformValueId: stringOrEmpty(mapped.platformValueId, item.platformValueId),
          platformValueLabel: stringOrEmpty(mapped.platformValueLabel, item.platformValueLabel),
          ...(mappedSource ? { platformValueSource: mappedSource } : {}),
        } : item;
      }),
    };
  });
}

function stringOrEmpty(value: unknown, fallback: string | undefined): string {
  return typeof value === "string" ? value.trim() : fallback ?? "";
}

function normalizeDraftSearchKeywords(
  submitted: unknown,
  current: PlatformProductContent["searchKeywords"],
): PlatformProductContent["searchKeywords"] {
  if (!submitted || typeof submitted !== "object" || !("value" in submitted)) return current;
  const rawValue = (submitted as { value?: unknown }).value;
  const rawList = Array.isArray(rawValue)
    ? rawValue
    : typeof rawValue === "string"
      ? rawValue.split(/[\r\n,，]+/)
      : undefined;
  if (!rawList) return current;
  const next = normalizeSearchKeywords(rawList);
  const previous = current?.value ?? [];
  if (next.length === previous.length && next.every((item, index) => item === previous[index])) {
    return current;
  }
  return { value: next, source: "manual" };
}

function normalizeMediaSelection(value: unknown, current: PlatformProductMedia[]): PlatformProductMedia[] {
  if (!Array.isArray(value)) return current;
  const currentByResourceId = new Map(current.map((media) => [media.sourceResourceId, media]));
  const seen = new Set<string>();
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const sourceResourceId = (item as { sourceResourceId?: unknown }).sourceResourceId;
    if (typeof sourceResourceId !== "string" || seen.has(sourceResourceId)) return [];
    const media = currentByResourceId.get(sourceResourceId);
    if (!media) return [];
    seen.add(sourceResourceId);
    const rawColor = (item as { colorValueId?: unknown }).colorValueId;
    const colorValueId = typeof rawColor === "string" && rawColor.trim() ? rawColor.trim() : undefined;
    return [colorValueId ? { ...media, colorValueId } : media];
  });
}

async function applyPlatformContentToDraft(
  database: SchemaDatabase,
  draftId: string,
  content: PlatformProductContent,
  now: Date,
): Promise<void> {
  const draft = await getDraft(database, draftId);
  const current = draft.revision.content as Record<string, unknown>;
  const currentDynamicFields = current.dynamicFields && typeof current.dynamicFields === "object"
    ? current.dynamicFields as Record<string, unknown>
    : {};
  const skuBySourceId = new Map(content.skus.map((sku) => [sku.sourceSkuId, sku]));
  await saveStoreSnapshotRevision(database, draftId, {
    ...current,
    productCode: content.productCode ?? current.productCode,
    title: content.title,
    description: content.description,
    ...(content.searchKeywords ? { searchKeywords: content.searchKeywords } : {}),
    sourceTitle: content.sourceTitle,
    dynamicFields: { ...currentDynamicFields, ...content.dynamicFields },
    // 包装数据是商品级的一组数值，平台草稿是它的来源；草稿里已有的取值不被空值覆盖。
    package: content.package ?? current.package,
    // 平台商品池里的发布配置优先；草稿里没填的项沿用店铺默认值，空字符串不算填写。
    defaults: mergeStoreDefaults(current.defaults, content.defaults),
    variantAxes: applyPlatformVariantMapping(
      Array.isArray(current.variantAxes) ? current.variantAxes : content.variantAxes ?? [],
      content.variantAxes,
    ),
    media: content.media.map(({ assetRef, sourceAssetRef, sourceResourceId, sourceRole, width, height, colorValueId }) => ({
      assetRef, sourceAssetRef, sourceResourceId, sourceRole, width, height,
      ...(colorValueId ? { colorValueId } : {}),
    })),
    ...(content.generatedSkcMedia ? { generatedSkcMedia: content.generatedSkcMedia } : {}),
    skus: Array.isArray(current.skus) ? current.skus.map((sku) => {
      const poolSku = sku && typeof sku === "object" ? skuBySourceId.get((sku as { sourceSkuId?: string }).sourceSkuId ?? "") : undefined;
      return poolSku ? {
        ...(sku as Record<string, unknown>),
        name: poolSku.name,
        nameSource: poolSku.nameSource,
        enabled: poolSku.enabled,
        inventory: poolSku.inventory,
        inventorySource: "manual",
        price: poolSku.price,
        priceSource: "manual",
        selections: poolSku.selections ?? (sku as { selections?: unknown }).selections ?? [],
      } : sku;
    }) : current.skus,
  } as unknown as DraftContent, now);
}

/**
 * 平台商品池的发布配置优先，草稿里没填的项沿用店铺默认值（空字符串不算填写）。
 */
function mergeStoreDefaults(storeDefaults: unknown, platformDefaults: unknown): unknown {
  const merged = { ...(storeDefaults as Record<string, unknown> ?? {}) };
  for (const [key, value] of Object.entries(platformDefaults as Record<string, unknown> ?? {})) {
    if (typeof value === "string" && value.trim()) merged[key] = value;
  }
  return merged;
}

/**
 * 平台规格映射是平台级内容：商家在发布草稿里确认过的轴/值映射要覆盖店铺草稿的自动匹配结果。
 * 店铺草稿自己的门店级数据（价格、库存、店铺 SKU）不受影响。
 */
export function applyPlatformVariantMapping(storeAxes: unknown, poolAxes: unknown): unknown {
  if (!Array.isArray(storeAxes) || !Array.isArray(poolAxes) || !poolAxes.length) return storeAxes;
  const poolByAxisCode = new Map(poolAxes.flatMap((axis) => {
    const entry = axis as {
      axisCode?: unknown; values?: unknown;
      platformAttributeId?: unknown; platformAttributeLabel?: unknown;
    } | null;
    return typeof entry?.axisCode === "string" ? [[entry.axisCode, entry] as const] : [];
  }));
  return storeAxes.map((axis) => {
    const entry = axis as {
      axisCode?: unknown; values?: unknown;
      platformAttributeId?: unknown; platformAttributeLabel?: unknown;
    };
    const pool = poolByAxisCode.get(String(entry.axisCode ?? ""));
    if (!pool) return axis;
    const poolValues = new Map(((Array.isArray(pool.values) ? pool.values : []) as Array<{
      valueId?: unknown; platformValueId?: unknown; platformValueLabel?: unknown;
      platformValueSource?: unknown;
    }>).flatMap((value) =>
      typeof value.valueId === "string" ? [[value.valueId, value] as const] : []));
    const storeValues = (Array.isArray(entry.values) ? entry.values : []) as Array<{
      valueId?: unknown; platformValueId?: unknown; platformValueLabel?: unknown;
      platformValueSource?: unknown;
    }>;
    return {
      ...entry,
      platformAttributeId: nonEmptyString(pool.platformAttributeId) ?? entry.platformAttributeId ?? "",
      platformAttributeLabel: nonEmptyString(pool.platformAttributeLabel) ?? entry.platformAttributeLabel ?? "",
      values: storeValues.map((value) => {
        const mapped = poolValues.get(String(value.valueId ?? ""));
        const base = {
          ...value,
          platformValueId: nonEmptyString(mapped?.platformValueId) ?? value.platformValueId ?? "",
          platformValueLabel: nonEmptyString(mapped?.platformValueLabel) ?? value.platformValueLabel ?? "",
        };
        if (mapped?.platformValueSource !== "custom") return base;
        // 自定义值没有枚举 ID，必须清掉店铺草稿里的旧枚举，否则页面会去点一个不同的颜色。
        return {
          ...base,
          platformValueId: "",
          platformValueSource: "custom" as const,
        };
      }),
    };
  });
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export async function savePlatformProductMediaClassification(
  database: SchemaDatabase,
  platformProductId: string,
  product: CollectedProduct,
  result: MediaColorClassificationResult,
  generatedSkcMedia: GeneratedSkcMedia | undefined,
  now: Date,
) {
  const nextMedia = await resolveClassifiedMedia(product, result, {
    maxColorMedia: sheinDefaultMaxColorMedia,
  });
  await database.transaction(async (tx) => {
    const current = await getPlatformProduct(tx, platformProductId);
    const retainedMedia = current.content.media.filter((item) =>
      item.sourceResourceId.startsWith(MANUAL_DETAIL_MEDIA_PREFIX)
      || item.sourceResourceId.startsWith(AI_GENERATED_MEDIA_PREFIX));
    const content: PlatformProductContent = {
      ...current.content,
      media: [...nextMedia, ...retainedMedia],
      mediaClassification: result.classification,
    };
    // 生成图必须跟着当前颜色归属走：新一轮分类没有产出时清掉旧图，避免上传出错色方块图。
    if (generatedSkcMedia) content.generatedSkcMedia = generatedSkcMedia;
    else delete content.generatedSkcMedia;
    const revisionId = randomUUID();
    await tx.execute(`INSERT INTO platform_product_revisions (
      revision_id, platform_product_id, version, content_hash, content_json, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6)`, [
      revisionId,
      platformProductId,
      Number(current.version) + 1,
      hashJson(content),
      JSON.stringify(content),
      now.toISOString(),
    ]);
    await tx.execute(
      "UPDATE platform_products SET current_revision_id = $1 WHERE platform_product_id = $2",
      [revisionId, platformProductId],
    );
  });
  return getPlatformProduct(database, platformProductId);
}

export async function savePlatformProductMediaClassificationStatus(
  database: SchemaDatabase,
  platformProductId: string,
  classification: MediaClassification,
  now: Date,
) {
  await database.transaction(async (tx) => {
    const current = await getPlatformProduct(tx, platformProductId);
    const content = { ...current.content, mediaClassification: classification };
    const revisionId = randomUUID();
    await tx.execute(`INSERT INTO platform_product_revisions (
      revision_id, platform_product_id, version, content_hash, content_json, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6)`, [
      revisionId,
      platformProductId,
      Number(current.version) + 1,
      hashJson(content),
      JSON.stringify(content),
      now.toISOString(),
    ]);
    await tx.execute(
      "UPDATE platform_products SET current_revision_id = $1 WHERE platform_product_id = $2",
      [revisionId, platformProductId],
    );
  });
  return getPlatformProduct(database, platformProductId);
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  operation: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await operation(values[index]!);
    }
  }));
  return results;
}
