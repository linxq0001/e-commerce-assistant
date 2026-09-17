import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { productMediaDir } from "@commerce/service-runtime";
import { hashJson } from "./json-hash.js";
import {
  collectedProductCode,
  readCollectedProduct,
  type CollectedProduct,
  type CollectionServiceConnection,
} from "./collection-service-import.js";
import {
  classifyProductMediaByColor,
  type MediaClassification,
  type MediaColorClassificationResult,
} from "./media-color-classifier.js";
import {
  VISION_CLASSIFIER_JOB_KIND,
  pendingVisionMediaResult,
  visionClassifierJobId,
  visionClassificationRequired,
} from "./vision-media-color-classifier.js";
import { readVisionClassifierConfig } from "./vision-classifier-config.js";
import {
  generateSkcMedia,
  generatedSkcMediaDirectory,
  type GeneratedSkcMedia,
} from "./generated-skc-media.js";
import { claimCollectedProducts } from "./publishing-claims.js";
import { draftCopyTitleLength, maxDraftCopyTitleLength } from "./draft-copy-ai.js";
import { enqueueDraftCopyJob } from "./draft-copy-job.js";
import { enqueueCategoryResolutionJob } from "./category-resolution-job.js";
import { getDraft, saveStoreSnapshotRevision } from "./publishing-drafts.js";
import type { DraftContent } from "./publishing-draft-readiness.js";
import { PublishingRequestError } from "./target-store.js";
import { merchantDeclarations } from "./merchant-declarations.js";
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
};

export type PlatformProductContent = {
  productCode?: { value: string; source: string };
  title: { value: string; source: string };
  description: { value: string; source: string };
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
  /** 商品级包装数据：发布时按同一组数值填进每个 SKU 的包装字段。 */
  package?: ResolvedPackage;
  mediaClassification?: MediaClassification;
  /** 按 SKC 生成的方块图/色块图；店铺上传优先用它们填方形图和色块图槽位。 */
  generatedSkcMedia?: GeneratedSkcMedia;
  /** AI 文案的生成与确认状态；没有启用文案生成的手工草稿不带这个字段。 */
  copyGeneration?: PlatformCopyGeneration;
};

export interface PlatformCopyGeneration {
  status: "queued" | "running" | "pending_confirmation" | "confirmed" | "failed" | "stale";
  provider?: string;
  model?: string;
  promptVersion?: string;
  generatedAt?: string;
  baseRevisionId?: string;
  reason?: string;
  confirmedAt?: string;
  updatedAt?: string;
}

// 类目识别结果随草稿修订保存，复核界面据此显示置信度、证据和备选类目。
export type CategoryResolutionRecord = {
  resolvedAt: string;
  confidence: "high" | "medium" | "low" | "none";
  source: "rules" | "ai";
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
  copyGeneration?: PlatformCopyGeneration;
};

export async function claimPlatformProducts(
  database: DatabaseSync,
  body: unknown,
  idempotencyKey: string,
  now: Date,
  dataDir: string,
  collectionService: CollectionServiceConnection | undefined,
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
  const requestHash = hashJson({ sourceProductIds, platform: input.platform });
  const replay = database.prepare(`SELECT request_hash AS requestHash, response_json AS responseJson
    FROM platform_product_idempotency WHERE idempotency_key = ?`).get(idempotencyKey) as
    | { requestHash: string; responseJson: string } | undefined;
  if (replay) {
    if (replay.requestHash !== requestHash) throw new PublishingRequestError("idempotency_key_reused", "The idempotency key was reused.", 409);
    return { ...JSON.parse(replay.responseJson), idempotent: true };
  }
  const visionConfig = readVisionClassifierConfig();
  const products = await mapWithConcurrency(sourceProductIds, 2, async (sourceProductId) => {
    const product = await readCollectedProduct(collectionService, sourceProductId);
    // 云端模式认领不猜色：写入 pending，由 worker 用视觉模型精修后再派发。
    const mediaClassification = visionConfig
      ? pendingVisionMediaResult(now, visionConfig)
      : await classifyProductMediaByColor(product, now);
    return {
      sourceProductId,
      product,
      mediaClassification,
      // 视觉模式下这时还没有颜色归属，方块图和色块图由视觉精修作业生成。
      generatedSkcMedia: mediaClassification.classification.status === "ready"
        ? await generateSkcMedia(product, mediaClassification, dataDir, now)
        : undefined,
    };
  });
  database.exec("BEGIN IMMEDIATE;");
  try {
    const items = products.map(({ sourceProductId, product, mediaClassification, generatedSkcMedia }) =>
      claimOne(database, sourceProductId, platform, product, mediaClassification, generatedSkcMedia, now));
    // 认领时只排队，类目识别在 worker 里读平台类目目录并写入草稿，避免认领被浏览器读取阻塞。
    for (const raw of items) {
      const item = raw as unknown as { existing?: boolean; platformProductId: string; content: PlatformProductContent };
      if (item.existing || item.content.categoryId) continue;
      enqueueCategoryResolutionJob(database, item.platformProductId, now);
    }
    if (visionConfig) {
      const insertJob = database.prepare(`INSERT OR IGNORE INTO persisted_jobs (
        job_id, kind, status, payload_json, created_at, updated_at
      ) VALUES (?, ?, 'queued', ?, ?, ?)`);
      for (const raw of items) {
        const item = raw as unknown as { existing?: boolean; platformProductId: string };
        if (item.existing) continue;
        const platformProductId = item.platformProductId;
        const payload = JSON.stringify({
          platformProductId,
          attempts: 0,
          nextAttemptAt: now.toISOString(),
        });
        insertJob.run(
          visionClassifierJobId(platformProductId, visionConfig),
          VISION_CLASSIFIER_JOB_KIND,
          payload,
          now.toISOString(),
          now.toISOString(),
        );
      }
    }
    const response = { items };
    database.prepare(`INSERT INTO platform_product_idempotency (idempotency_key, request_hash, response_json)
      VALUES (?, ?, ?)`).run(idempotencyKey, requestHash, JSON.stringify(response));
    database.exec("COMMIT;");
    return { ...response, idempotent: false };
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
}

export function listPlatformProducts(database: DatabaseSync, platform?: string | null): PlatformDraftRecord[] {
  const rows = database.prepare(`
    SELECT p.platform_product_id AS platformProductId, p.source_product_id AS sourceProductId,
      p.platform, p.created_at AS createdAt, r.revision_id AS revisionId, r.version,
      r.content_hash AS contentHash, r.content_json AS contentJson, r.created_at AS revisionCreatedAt,
      p.copy_generation_json AS copyGenerationJson
    FROM platform_products p
    JOIN platform_product_revisions r ON r.revision_id = p.current_revision_id
    ${platform ? "WHERE p.platform = ?" : ""}
    ORDER BY p.created_at DESC, p.rowid DESC
  `).all(...(platform ? [platform] : [])) as unknown as Array<
    Omit<PlatformDraftRecord, "draftId" | "content" | "status" | "validationIssues">
    & { contentJson: string; copyGenerationJson: string | null }
  >;
  return rows.map(({ contentJson, copyGenerationJson, ...row }) => presentPlatformDraft({
    ...row,
    ...optionalCopyGeneration(copyGenerationJson),
    content: normalizeStoredContent(JSON.parse(String(contentJson))),
  }));
}

export function getPlatformProduct(database: DatabaseSync, platformProductId: string): PlatformDraftRecord {
  const [product] = listPlatformProductsById(database, platformProductId);
  if (!product) throw new PublishingRequestError("not_found", "The platform product does not exist.", 404);
  const { copyGenerationJson, ...rest } = product;
  return presentPlatformDraft({
    ...rest,
    content: normalizeStoredContent(product.content as PlatformProductContent),
    ...optionalCopyGeneration(copyGenerationJson),
  });
}

/** exactOptionalPropertyTypes 下不能用 undefined 占位，所以只在该有值时才带上字段。 */
function optionalCopyGeneration(value: unknown): { copyGeneration?: PlatformCopyGeneration } {
  const generation = readCopyGeneration(value);
  return generation ? { copyGeneration: generation } : {};
}

export function writePlatformProductRevision(
  database: DatabaseSync,
  platformProductId: string,
  content: PlatformProductContent,
  version: number,
  now: Date,
): string {
  const revisionId = randomUUID();
  database.exec("BEGIN IMMEDIATE;");
  try {
    database.prepare(`INSERT INTO platform_product_revisions (
      revision_id, platform_product_id, version, content_hash, content_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)`).run(
      revisionId, platformProductId, version, hashJson(content), JSON.stringify(content), now.toISOString(),
    );
    database.prepare("UPDATE platform_products SET current_revision_id = ? WHERE platform_product_id = ?")
      .run(revisionId, platformProductId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  return revisionId;
}

export function setPlatformCopyGeneration(
  database: DatabaseSync,
  platformProductId: string,
  generation: PlatformCopyGeneration,
  now: Date,
): void {
  database.prepare(`
    UPDATE platform_products SET copy_generation_json = ? WHERE platform_product_id = ?
  `).run(JSON.stringify({ ...generation, updatedAt: now.toISOString() }), platformProductId);
}

/**
 * 迟到的 AI 结果只能落在它开始时的那个修订上：修订已经变化、或者标题描述已经
 * 成为人工编辑值时，作业不许覆盖当前内容，只记录一条过期候选。
 */
export function applyGeneratedPlatformCopy(
  database: DatabaseSync,
  platformProductId: string,
  copy: { title: string; description: string; provider: string; model: string; promptVersion: string },
  baseRevisionId: string,
  now: Date,
): { applied: boolean; revisionId?: string; reason?: string } {
  const current = getPlatformProduct(database, platformProductId);
  if (current.revisionId !== baseRevisionId) {
    setPlatformCopyGeneration(database, platformProductId, {
      status: "stale",
      provider: copy.provider,
      model: copy.model,
      promptVersion: copy.promptVersion,
      baseRevisionId,
      reason: "draft_revision_changed",
    }, now);
    return { applied: false, reason: "draft_revision_changed" };
  }
  if (current.content.title.source === "manual" || current.content.description.source === "manual") {
    setPlatformCopyGeneration(database, platformProductId, {
      status: "stale",
      provider: copy.provider,
      model: copy.model,
      promptVersion: copy.promptVersion,
      baseRevisionId,
      reason: "human_edited",
    }, now);
    return { applied: false, reason: "human_edited" };
  }
  const generatedAt = now.toISOString();
  const content: PlatformProductContent = {
    ...current.content,
    title: { value: copy.title, source: "ai_suggestion" },
    description: { value: copy.description, source: "ai_suggestion" },
    copyGeneration: {
      status: "pending_confirmation",
      provider: copy.provider,
      model: copy.model,
      promptVersion: copy.promptVersion,
      generatedAt,
      baseRevisionId,
    },
  };
  const revisionId = writePlatformProductRevision(database, platformProductId, content, Number(current.version) + 1, now);
  setPlatformCopyGeneration(database, platformProductId, {
    status: "pending_confirmation",
    provider: copy.provider,
    model: copy.model,
    promptVersion: copy.promptVersion,
    generatedAt,
    baseRevisionId,
  }, now);
  return { applied: true, revisionId };
}

/** 运营人员确认 AI 文案后才形成新的修订；字段来源保持 ai_suggestion，确认状态另行记录。 */
export function confirmPlatformDraftCopy(
  database: DatabaseSync,
  platformProductId: string,
  now: Date,
) {
  const current = getPlatformProduct(database, platformProductId);
  const generation = current.content.copyGeneration;
  if (!generation || generation.status !== "pending_confirmation") {
    throw new PublishingRequestError(
      "draft_copy_not_pending",
      "There is no pending AI copy to confirm.",
      409,
    );
  }
  const content: PlatformProductContent = {
    ...current.content,
    copyGeneration: { ...generation, status: "confirmed", confirmedAt: now.toISOString() },
  };
  writePlatformProductRevision(database, platformProductId, content, Number(current.version) + 1, now);
  setPlatformCopyGeneration(database, platformProductId, {
    ...generation,
    status: "confirmed",
    confirmedAt: now.toISOString(),
  }, now);
  return getPlatformProduct(database, platformProductId);
}

export function readCopyGeneration(value: unknown): PlatformCopyGeneration | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    return JSON.parse(value) as PlatformCopyGeneration;
  } catch {
    return undefined;
  }
}

export function savePlatformProductRevision(database: DatabaseSync, platformProductId: string, body: unknown, now: Date) {
  const current = getPlatformProduct(database, platformProductId);
  const content = normalizeContent(body, current.content);
  content.dynamicFields = { ...content.dynamicFields, ...merchantDeclarations(current.platform) };
  const revisionId = randomUUID();
  database.exec("BEGIN IMMEDIATE;");
  try {
    database.prepare(`INSERT INTO platform_product_revisions (
      revision_id, platform_product_id, version, content_hash, content_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)`).run(
      revisionId, platformProductId, Number(current.version) + 1,
      hashJson(content), JSON.stringify(content), now.toISOString(),
    );
    database.prepare("UPDATE platform_products SET current_revision_id = ? WHERE platform_product_id = ?")
      .run(revisionId, platformProductId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  return getPlatformProduct(database, platformProductId);
}

export function deletePlatformProduct(database: DatabaseSync, platformProductId: string, dataDir?: string) {
  // getPlatformProduct 同时负责不存在时抛 not_found，并给出清理生成图需要的来源商品 ID。
  const platformProduct = getPlatformProduct(database, platformProductId);
  if (database.prepare("SELECT 1 FROM placement_tasks WHERE platform_product_id = ? LIMIT 1").get(platformProductId)) {
    throw new PublishingRequestError(
      "platform_product_has_placements",
      "Remove every pre-publish store before deleting the platform product.",
      409,
    );
  }
  database.exec("BEGIN IMMEDIATE;");
  try {
    database.prepare("DELETE FROM persisted_jobs WHERE json_extract(payload_json, '$.platformProductId') = ?").run(platformProductId);
    database.prepare("DELETE FROM platform_product_revisions WHERE platform_product_id = ?").run(platformProductId);
    database.prepare("DELETE FROM platform_products WHERE platform_product_id = ?").run(platformProductId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  if (dataDir) {
    rmSync(generatedSkcMediaDirectory(dataDir, platformProduct.sourceProductId), { recursive: true, force: true });
  }
  return { deleted: true, platformProductId };
}

export function deletePlatformProductPlacement(
  database: DatabaseSync,
  dataDir: string,
  platformProductId: string,
  storeId: string,
) {
  const placement = database.prepare(`
    SELECT task.task_id AS taskId, draft.draft_id AS draftId
    FROM placement_tasks task
    LEFT JOIN publishing_drafts draft ON draft.task_id = task.task_id
    WHERE task.platform_product_id = ? AND task.store_id = ?
  `).get(platformProductId, storeId) as { taskId: string; draftId: string | null } | undefined;
  if (!placement) throw new PublishingRequestError("not_found", "The pre-publish store does not exist.", 404);
  if (placement.draftId && database.prepare("SELECT 1 FROM publication_attempts WHERE draft_id = ? LIMIT 1").get(placement.draftId)) {
    throw new PublishingRequestError(
      "placement_has_publication_history",
      "A store draft with publication history cannot be removed.",
      409,
    );
  }
  const mediaPaths = placement.draftId
    ? (database.prepare("SELECT storage_path AS storagePath FROM store_media WHERE draft_id = ?").all(placement.draftId) as Array<{ storagePath: string }>).map(({ storagePath }) => storagePath)
    : [];
  database.exec("BEGIN IMMEDIATE;");
  try {
    if (placement.draftId) {
      database.prepare("DELETE FROM ai_suggestions WHERE draft_id = ?").run(placement.draftId);
      database.prepare("DELETE FROM store_media WHERE draft_id = ?").run(placement.draftId);
      database.prepare("DELETE FROM draft_revisions WHERE draft_id = ?").run(placement.draftId);
      database.prepare("DELETE FROM publishing_drafts WHERE draft_id = ?").run(placement.draftId);
    }
    database.prepare("DELETE FROM placement_tasks WHERE task_id = ?").run(placement.taskId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  for (const storagePath of mediaPaths) {
    rmSync(join(productMediaDir(dataDir, "publishing"), storagePath), { force: true });
  }
  return { deleted: true, platformProductId, storeId };
}

export async function dispatchPlatformProduct(
  database: DatabaseSync,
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
  const platformProduct = getPlatformProduct(database, platformProductId) as {
    sourceProductId: string; platform: string; revisionId: string; content: PlatformProductContent;
  };
  if (typeof input.revisionId === "string" && input.revisionId !== platformProduct.revisionId) {
    throw new PublishingRequestError(
      "draft_revision_changed",
      "The publishing draft changed after preflight. Run preflight again before publishing.",
      409,
    );
  }
  const store = database.prepare("SELECT platform FROM target_stores WHERE store_id = ?").get(input.storeId) as { platform: string } | undefined;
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
    getPlatformProduct(database, platformProductId).revisionId !== input.revisionId) {
    throw new PublishingRequestError(
      "draft_revision_changed",
      "The publishing draft changed after preflight. Run preflight again before publishing.",
      409,
    );
  }
  const item = result.items[0] as { ok: boolean; taskId?: string; draftId?: string; code?: string; detail?: string };
  if (!item.ok || !item.taskId) return result;
  const previousPlacement = database.prepare(`
    SELECT platform_product_revision_id AS platformProductRevisionId
    FROM placement_tasks WHERE task_id = ?
  `).get(item.taskId) as { platformProductRevisionId: string | null } | undefined;
  database.prepare(`
    UPDATE placement_tasks
    SET platform_product_id = ?, platform_product_revision_id = ?, category_id = ?
    WHERE task_id = ?
  `).run(
    platformProductId,
    platformProduct.revisionId,
    platformProduct.content.categoryId || (typeof input.categoryId === "string" ? input.categoryId : ""),
    item.taskId,
  );
  if (item.draftId && previousPlacement?.platformProductRevisionId !== platformProduct.revisionId) {
    applyPlatformContentToDraft(database, item.draftId, platformProduct.content, now);
  }
  if (item.draftId) {
    await completeStoreSnapshotPackage(
      database, item.draftId, platformProduct.sourceProductId, collectionService, now,
    );
  }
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
  database: DatabaseSync,
  draftId: string,
  sourceProductId: string,
  collectionService: CollectionServiceConnection | undefined,
  now: Date,
): Promise<void> {
  const draft = getDraft(database, draftId);
  const content = draft.revision.content as Record<string, unknown>;
  if (isCompletePackage(content.package)) return;
  const product = collectionService
    ? await readCollectedProduct(collectionService, sourceProductId).catch(() => undefined)
    : undefined;
  saveStoreSnapshotRevision(
    database,
    draftId,
    { ...content, package: resolveSnapshotPackage(content.package, product) } as DraftContent,
    now,
  );
}

function claimOne(
  database: DatabaseSync,
  sourceProductId: string,
  platform: string,
  product: CollectedProduct,
  mediaClassification: MediaColorClassificationResult,
  generatedSkcMedia: GeneratedSkcMedia | undefined,
  now: Date,
) {
  const existing = database.prepare(`SELECT platform_product_id AS platformProductId FROM platform_products
    WHERE source_product_id = ? AND platform = ?`).get(sourceProductId, platform) as { platformProductId: string } | undefined;
  if (existing) return { ...getPlatformProduct(database, existing.platformProductId), existing: true };
  const platformProductId = randomUUID();
  const revisionId = randomUUID();
  const content = initialContent(product, mediaClassification, generatedSkcMedia);
  content.dynamicFields = { ...content.dynamicFields, ...merchantDeclarations(platform) };
  database.prepare(`INSERT INTO platform_products (
    platform_product_id, source_product_id, platform, current_revision_id, created_at
  ) VALUES (?, ?, ?, ?, ?)`).run(platformProductId, sourceProductId, platform, revisionId, now.toISOString());
  database.prepare(`INSERT INTO platform_product_revisions (
    revision_id, platform_product_id, version, content_hash, content_json, created_at
  ) VALUES (?, ?, 1, ?, ?, ?)`).run(revisionId, platformProductId, hashJson(content), JSON.stringify(content), now.toISOString());
  // 新认领的 SHEIN 草稿立刻排队生成英文文案，但领取请求本身不等模型。
  if (platform === "shein-us-marketplace") {
    enqueueDraftCopyJob(database, platformProductId, revisionId, now);
  }
  return { ...getPlatformProduct(database, platformProductId), existing: false };
}

function listPlatformProductsById(
  database: DatabaseSync,
  platformProductId: string,
): Array<Omit<PlatformDraftRecord, "draftId" | "status" | "validationIssues"> & { copyGenerationJson: string | null }> {
  return database.prepare(`
    SELECT p.platform_product_id AS platformProductId, p.source_product_id AS sourceProductId,
      p.platform, p.created_at AS createdAt, r.revision_id AS revisionId, r.version,
      r.content_hash AS contentHash, r.content_json AS contentJson, r.created_at AS revisionCreatedAt,
      p.copy_generation_json AS copyGenerationJson
    FROM platform_products p JOIN platform_product_revisions r ON r.revision_id = p.current_revision_id
    WHERE p.platform_product_id = ?
  `).all(platformProductId).map((row: Record<string, unknown>) => {
    const { contentJson, copyGenerationJson, ...rest } = row;
    return {
      ...rest,
      content: JSON.parse(String(contentJson)),
      copyGenerationJson: (copyGenerationJson ?? null) as string | null,
    } as Omit<PlatformDraftRecord, "draftId" | "status" | "validationIssues">
      & { copyGenerationJson: string | null };
  });
}

function initialContent(
  product: CollectedProduct,
  result: MediaColorClassificationResult,
  generatedSkcMedia?: GeneratedSkcMedia,
): PlatformProductContent {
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
    media: classifiedMedia(product, result),
    package: resolvePackage(product),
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
  const price = agreedSkuValue(skus.map((sku) => sku.price?.amount));
  const inventory = agreedSkuValue(skus.map((sku) => sku.inventory));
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

function presentPlatformDraft<T extends { platformProductId?: unknown; content: PlatformProductContent }>(draft: T) {
  const copyGeneration = (draft as { copyGeneration?: PlatformCopyGeneration }).copyGeneration
    ?? draft.content.copyGeneration;
  const validationIssues = evaluatePlatformDraftIssues(draft.content, copyGeneration);
  return {
    ...draft,
    draftId: String(draft.platformProductId ?? ""),
    status: validationIssues.length ? "needs_input" as const : "ready" as const,
    validationIssues,
  };
}

function evaluatePlatformDraftIssues(
  content: PlatformProductContent,
  copyGeneration?: PlatformCopyGeneration,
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
  if (content.mediaClassification?.status === "pending") issues.push("media:classification-pending");
  // 生成中和生成失败只是可见状态（copyGeneration），不算待完善：外部模型变慢或
  // 不可用不能挡住发布业务。只有已经落地的 AI 文案等待确认时才阻断发布。
  const copyStatus = copyGeneration?.status ?? content.copyGeneration?.status;
  if (
    (content.title.source === "ai_suggestion" || content.description.source === "ai_suggestion") &&
    copyStatus !== "confirmed"
  ) {
    // AI 文案是待确认内容，不是事实来源：确认或改完才能发布。
    issues.push("copy:ai-pending");
  }
  return issues;
}

function normalizeContent(value: unknown, current: PlatformProductContent): PlatformProductContent {
  const candidate = value as Partial<PlatformProductContent>;
  const field = (name: "title" | "description") => {
    const next = candidate[name];
    if (!next || typeof next.value !== "string") return current[name];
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
  const media = normalizeMediaSelection(candidate.media, current.media);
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
    categoryId,
    ...(categoryResolution ? { categoryResolution } : {}),
    dynamicFields,
    media,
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
    return [media];
  });
}

function applyPlatformContentToDraft(database: DatabaseSync, draftId: string, content: PlatformProductContent, now: Date) {
  const draft = getDraft(database, draftId);
  const current = draft.revision.content as Record<string, unknown>;
  const currentDynamicFields = current.dynamicFields && typeof current.dynamicFields === "object"
    ? current.dynamicFields as Record<string, unknown>
    : {};
  const skuBySourceId = new Map(content.skus.map((sku) => [sku.sourceSkuId, sku]));
  saveStoreSnapshotRevision(database, draftId, {
    ...current,
    productCode: content.productCode ?? current.productCode,
    title: content.title,
    description: content.description,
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

export function savePlatformProductMediaClassification(
  database: DatabaseSync,
  platformProductId: string,
  product: CollectedProduct,
  result: MediaColorClassificationResult,
  generatedSkcMedia: GeneratedSkcMedia | undefined,
  now: Date,
) {
  database.exec("BEGIN IMMEDIATE;");
  try {
    const current = getPlatformProduct(database, platformProductId);
    const content: PlatformProductContent = {
      ...current.content,
      media: classifiedMedia(product, result),
      mediaClassification: result.classification,
    };
    // 生成图必须跟着当前颜色归属走：新一轮分类没有产出时清掉旧图，避免上传出错色方块图。
    if (generatedSkcMedia) content.generatedSkcMedia = generatedSkcMedia;
    else delete content.generatedSkcMedia;
    const revisionId = randomUUID();
    database.prepare(`INSERT INTO platform_product_revisions (
      revision_id, platform_product_id, version, content_hash, content_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)`).run(
      revisionId,
      platformProductId,
      Number(current.version) + 1,
      hashJson(content),
      JSON.stringify(content),
      now.toISOString(),
    );
    database.prepare("UPDATE platform_products SET current_revision_id = ? WHERE platform_product_id = ?")
      .run(revisionId, platformProductId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  return getPlatformProduct(database, platformProductId);
}

export function savePlatformProductMediaClassificationStatus(
  database: DatabaseSync,
  platformProductId: string,
  classification: MediaClassification,
  now: Date,
) {
  database.exec("BEGIN IMMEDIATE;");
  try {
    const current = getPlatformProduct(database, platformProductId);
    const content = { ...current.content, mediaClassification: classification };
    const revisionId = randomUUID();
    database.prepare(`INSERT INTO platform_product_revisions (
      revision_id, platform_product_id, version, content_hash, content_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)`).run(
      revisionId,
      platformProductId,
      Number(current.version) + 1,
      hashJson(content),
      JSON.stringify(content),
      now.toISOString(),
    );
    database.prepare("UPDATE platform_products SET current_revision_id = ? WHERE platform_product_id = ?")
      .run(revisionId, platformProductId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  return getPlatformProduct(database, platformProductId);
}

function classifiedMedia(
  product: CollectedProduct,
  result: MediaColorClassificationResult,
): PlatformProductMedia[] {
  return product.resources.filter((resource) => resource.kind === "image").map((resource) => {
    const colorValueId = result.assignments.get(resource.resourceId) ??
      (resource.role === "sku" && resource.skcId ? resource.skcId : undefined);
    return {
      assetRef: resource.localPath,
      sourceAssetRef: resource.resourceRef,
      sourceResourceId: resource.resourceId,
      sourceRole: resource.role,
      width: resource.width ?? 0,
      height: resource.height ?? 0,
      ...(colorValueId ? { colorValueId } : {}),
    };
  });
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
