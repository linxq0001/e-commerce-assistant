import { runDraftGeneration } from "./persisted-job.js";
import { type SchemaDatabase } from "../../db/schema-db.js";
import {
  CATEGORY_RESOLUTION_JOB_KIND,
  categoryResolutionJobId,
  enqueueCategoryResolutionJob,
} from "./category-resolution-job.js";
import {
  readCollectedProduct,
  type CollectionServiceConnection,
  type CollectedProduct,
} from "./collection-service-import.js";
import {
  claimPersistedJob,
  completePersistedJob,
  retryPersistedJob,
  type PersistedJobPayload,
} from "./persisted-job.js";
import {
  ensurePlatformCategoryCatalog,
  localPlatformCategoryCatalog,
  type LocalPlatformCategoryCatalog,
} from "./platform-category-catalog.js";
import {
  resolvePlatformCategoryWithAi,
  scopeCatalogForEvidence,
  type CategoryResolution,
  type CategoryResolutionEvidence,
} from "./platform-category-resolver.js";
import type { PlatformDraftAiBoundary } from "./platform-draft-ai.js";
import { fillMissingRequiredFieldsWithAi } from "./platform-attribute-resolution.js";
import {
  getPlatformProduct,
  savePlatformProductRevision,
  type CategoryResolutionRecord,
  type PlatformProductContent,
} from "./platform-products.js";
import type { PublishingAdapters, TargetPlatform } from "./publishing-browser.js";
import { PublishingRequestError } from "./target-store.js";

export { CATEGORY_RESOLUTION_JOB_KIND, categoryResolutionJobId };

interface CategoryResolutionPayload extends PersistedJobPayload {
  platformProductId: string;
}

export async function enqueueMissingCategoryResolutionJobs(
  database: SchemaDatabase,
  now: Date,
): Promise<void> {
  const rows = await database.query<{
    platformProductId: string;
    platform: string;
    contentJson: string;
  }>(`
    SELECT p.platform_product_id AS "platformProductId", p.platform,
      r.content_json AS "contentJson"
    FROM platform_products p
    JOIN platform_product_revisions r ON r.revision_id = p.current_revision_id WHERE p.shoe_store_id=''
  `);
  for (const row of rows) {
    const content = JSON.parse(row.contentJson) as PlatformProductContent;
    if (content.categoryId) continue;
    // 已经结束（成功、无候选或失败）的识别会重新排队：本地类目目录补齐或店铺恢复连接后
    // 无需人工再点一次识别，相同的识别结果不会重复写入草稿修订。
    await enqueueCategoryResolutionJob(database, row.platformProductId, now);
  }
}

const categoryResolutionRunningLeaseMs = 10 * 60_000;

export async function processCategoryResolution(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  collectionService: CollectionServiceConnection | undefined,
  now: Date,
  ai?: PlatformDraftAiBoundary,
  limit = 5,
): Promise<boolean> {
  const staleBefore = new Date(now.getTime() - categoryResolutionRunningLeaseMs).toISOString();
  await database.execute(`
    UPDATE persisted_jobs SET status = 'queued', updated_at = $1
    WHERE kind = $2 AND status = 'running' AND updated_at <= $3
  `, [now.toISOString(), CATEGORY_RESOLUTION_JOB_KIND, staleBefore]);
  const rows = await database.query<{ jobId: string; payloadJson: string }>(`
    SELECT job_id AS "jobId", payload_json AS "payloadJson"
    FROM persisted_jobs
    WHERE kind = $1 AND status = 'queued'
    ORDER BY created_at, job_id
  `, [CATEGORY_RESOLUTION_JOB_KIND]);
  const claimed: Array<{ jobId: string; payload: CategoryResolutionPayload }> = [];
  for (const row of rows) {
    if (claimed.length >= limit) break;
    const payload = JSON.parse(row.payloadJson) as CategoryResolutionPayload;
    if (Date.parse(payload.nextAttemptAt) > now.getTime()) continue;
    if (await claimPersistedJob(database, row.jobId, now)) {
      claimed.push({ jobId: row.jobId, payload });
    }
  }
  if (!claimed.length) return false;
  await Promise.all(claimed.map(async (job) => {
    try {
      const result = await resolveCategoryForPlatformProduct(
        database, dataDir, adapters, collectionService, job.payload.platformProductId, now, ai,
        { syncCatalog: false },
      );
      await completePersistedJob(database, job.jobId,
        result.resolution.selectedCategoryId ? "resolved" : "no-candidate", now);
    } catch (error) {
      if (error instanceof PublishingRequestError && [
        "collection_service_unavailable",
        "collected_product_unavailable",
        "store_connection_required",
        "category_catalog_unavailable",
      ].includes(error.code)) {
        await retryPersistedJob(database, job, now);
      } else if (error instanceof PublishingRequestError
        && ["not_found", "category_catalog_not_cached"].includes(error.code)) {
        await completePersistedJob(database, job.jobId, error.code, now);
      } else {
        await completePersistedJob(database, job.jobId, "failed", now);
      }
    }
  }));
  return true;
}

export async function resolveCategoryForPlatformProduct(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  collectionService: CollectionServiceConnection | undefined,
  platformProductId: string,
  now: Date,
  ai?: PlatformDraftAiBoundary,
  options: {
    refreshCatalog?: boolean;
    catalog?: LocalPlatformCategoryCatalog;
    syncCatalog?: boolean;
    /** 商家点“重新识别”时重算自动结果；商家手工选定的类目在非 force 模式下保持不变。 */
    rerun?: boolean;
    /** 商家在页面显式点击“重新识别”时强制重算，即使当前类目曾由手工修改或缺少旧识别记录。 */
    force?: boolean;
  } = {},
): Promise<{
  resolution: CategoryResolution;
  catalogVersionId: string;
  changed: boolean;
  localCategoryCount: number;
  catalogSyncedAt?: string;
}> {
  const resolved = await runDraftGeneration(database, platformProductId, "category", async () => {
    const draft = await getPlatformProduct(database, platformProductId);
    const { content } = draft;
    const rerun = options.rerun === true && content.categoryResolution;
    if (options.force !== true && !rerun && (content.categoryId || content.categoryResolution)) return undefined;
    return identifyPlatformProductCategory(database, dataDir, adapters, collectionService, draft, now, ai, options);
  });
  if (resolved) return resolved;
  const draft = await getPlatformProduct(database, platformProductId);
  return {
    resolution: toResolution(draft.content.categoryResolution, draft.content.categoryId),
    catalogVersionId: draft.content.categoryResolution?.catalogVersionId ?? "",
    changed: false,
    localCategoryCount: (await localPlatformCategoryCatalog(database, draft.platform)).categories.length,
  };
}

async function identifyPlatformProductCategory(
  database: SchemaDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  collectionService: CollectionServiceConnection | undefined,
  platformProduct: Awaited<ReturnType<typeof getPlatformProduct>>,
  now: Date,
  ai: PlatformDraftAiBoundary | undefined,
  options: NonNullable<Parameters<typeof resolveCategoryForPlatformProduct>[7]>,
) {
  const platformProductId = platformProduct.platformProductId;
  const content = platformProduct.content as PlatformProductContent;
  const product = await readCollectedProduct(collectionService, platformProduct.sourceProductId);
  // 本地识别只读缓存；只有显式刷新才需要同步平台目录。
  const localCatalog = options.catalog ?? await localPlatformCategoryCatalog(database, platformProduct.platform);
  if (options.syncCatalog === false && !localCatalog.categories.length) {
    throw new PublishingRequestError(
      "category_catalog_not_cached",
      "The platform category catalog has not been saved locally yet.",
      409,
    );
  }
  const catalog = options.syncCatalog === false
    ? localCatalog
    : await ensurePlatformCategoryCatalog(
      database,
      dataDir,
      adapters,
      platformProduct.platform as TargetPlatform,
      now,
      options.refreshCatalog !== undefined ? { refresh: options.refreshCatalog } : {},
    );
  const evidence = evidenceOf(product, content);
  const scoped = {
    ...catalog,
    categories: scopeCatalogForEvidence(catalog.categories, evidence),
  };
  const platformApiResolution = await tryResolveWithPlatformApi(
    database,
    adapters,
    platformProduct.platform as TargetPlatform,
    catalog,
    product,
    content,
  );
  const resolution = platformApiResolution
    ?? await resolvePlatformCategoryWithAi(scoped, evidence, ai);
  const record: CategoryResolutionRecord = {
    resolvedAt: now.toISOString(),
    confidence: resolution.confidence,
    source: resolution.evidence.includes("shein-image-category-suggestion")
      ? "platform_api"
      : resolution.evidence.includes("ai-ranked")
        ? "ai"
        : "rules",
    ...(resolution.selectedCategoryId ? { selectedCategoryId: resolution.selectedCategoryId } : {}),
    evidence: resolution.evidence,
    candidates: resolution.candidates,
  };
  const latest = await getPlatformProduct(database, platformProductId);
  if (latest.content.categoryId !== content.categoryId) {
    return {
      resolution: toResolution(latest.content.categoryResolution, latest.content.categoryId),
      catalogVersionId: latest.content.categoryResolution?.catalogVersionId ?? "",
      changed: false,
      localCategoryCount: scoped.categories.length,
    };
  }
  const categoryId = resolution.selectedCategoryId ?? content.categoryId;
  const unchanged = !resolutionOutcomeChanged(content.categoryResolution, record)
    && content.categoryId === categoryId;
  if (!unchanged) {
    // 只提交类目与识别结果，避免并发文案或媒体更新被旧快照覆盖。
    await savePlatformProductRevision(database, platformProductId, {
    baseRevisionId: latest.revisionId,
      categoryId,
      categoryResolution: record,
    }, now);
  }
  // 类目确定后立刻用 AI 在平台枚举内补齐必填属性，商家只需要复核结果。
  if (resolution.selectedCategoryId) {
    try {
      await fillMissingRequiredFieldsWithAi(
        database, dataDir, adapters, collectionService, platformProductId, now, ai,
        { localOnly: options.syncCatalog === false, product },
      );
    } catch {
      // 属性候选失败不影响已经写入的类目识别结果，草稿仍可人工补充。
    }
  }
  return {
    resolution,
    catalogVersionId: catalog.syncedAt ?? "",
    changed: !unchanged,
    localCategoryCount: scoped.categories.length,
    ...(catalog.syncedAt ? { catalogSyncedAt: catalog.syncedAt } : {}),
  };
}

async function tryResolveWithPlatformApi(
  database: SchemaDatabase,
  adapters: PublishingAdapters,
  platform: TargetPlatform,
  catalog: LocalPlatformCategoryCatalog,
  product: CollectedProduct,
  content: PlatformProductContent,
): Promise<CategoryResolution | undefined> {
  const suggestCategories = adapters[platform]?.suggestCategories;
  if (!suggestCategories) return undefined;
  const storeId = await resolveStoreIdForCategorySuggestion(database, platform, catalog.sourceStoreId);
  if (!storeId) return undefined;

  const primaryImage = pickPrimaryCategoryImage(product);
  const productInfo = buildPlatformProductInfo(product, content);
  if (!primaryImage?.url && !primaryImage?.localPath && !productInfo) return undefined;

  let suggestions;
  try {
    suggestions = await suggestCategories({
      storeId,
      ...(primaryImage?.url ? { url: primaryImage.url } : {}),
      ...(primaryImage?.localPath ? { imagePath: primaryImage.localPath } : {}),
      ...(productInfo ? { productInfo } : {}),
    });
  } catch {
    return undefined;
  }
  if (!suggestions.length) return undefined;

  const catalogById = new Map(catalog.categories.map((entry) => [entry.id, entry]));
  const candidates = suggestions.flatMap((item, index) => {
    const matched = catalogById.get(item.categoryId);
    if (!matched) return [];
    const path = (matched.path?.map((segment) => segment.label) ?? []).filter(Boolean);
    const pathLabels = path.length ? path : [matched.label];
    const score = item.vote !== undefined ? item.vote : Math.max(1, 10 - (item.order ?? index + 1));
    const details = [
      ...(item.order !== undefined ? [`排序 #${item.order}`] : []),
      ...(item.vote !== undefined ? [`相似值 ${item.vote}`] : []),
    ];
    return [{
      categoryId: matched.id,
      label: matched.label,
      path: pathLabels,
      score,
      reason: details.length
        ? `SHEIN 图文类目识别（${details.join("，")}）`
        : "SHEIN 图文类目识别",
    }];
  });
  if (!candidates.length) return undefined;

  const topSuggestion = suggestions.find((item) => item.categoryId === candidates[0]!.categoryId);
  const secondSuggestion = candidates[1]
    ? suggestions.find((item) => item.categoryId === candidates[1]!.categoryId)
    : undefined;
  const isHighConfidence = catalog.truncated !== true
    && (
      candidates.length === 1
      || (
        topSuggestion?.order === 1
        && (
          topSuggestion.vote === undefined
          || secondSuggestion?.vote === undefined
          || topSuggestion.vote >= Math.max(5, secondSuggestion.vote * 2)
        )
      )
    );

  return {
    confidence: isHighConfidence ? "high" : "medium",
    selectedCategoryId: candidates[0]!.categoryId,
    candidates: candidates.slice(0, 5),
    evidence: [
      ...(primaryImage?.url ? ["shein-image-url"] : primaryImage?.localPath ? ["shein-image-upload"] : []),
      ...(productInfo ? ["shein-product-info"] : []),
      "shein-image-category-suggestion",
    ],
  };
}

async function resolveStoreIdForCategorySuggestion(
  database: SchemaDatabase,
  platform: TargetPlatform,
  preferredStoreId?: string,
): Promise<string | undefined> {
  if (preferredStoreId) {
    const preferred = await database.queryOne<{ storeId: string }>(
      `SELECT store_id AS "storeId" FROM target_stores WHERE store_id = $1 AND platform = $2`,
      [preferredStoreId, platform],
    );
    if (preferred) return preferred.storeId;
  }
  const connected = await database.queryOne<{ storeId: string }>(`
    SELECT store_id AS "storeId"
    FROM target_stores
    WHERE platform = $1 AND connection_status = 'connected'
    ORDER BY created_at, store_id LIMIT 1
  `, [platform]);
  if (connected) return connected.storeId;
  const anyStore = await database.queryOne<{ storeId: string }>(`
    SELECT store_id AS "storeId"
    FROM target_stores
    WHERE platform = $1
    ORDER BY created_at, store_id LIMIT 1
  `, [platform]);
  return anyStore?.storeId;
}

function pickPrimaryCategoryImage(
  product: CollectedProduct,
): { url?: string; localPath?: string } | undefined {
  const rank = (role: string | null): number => {
    if (role === "main") return 0;
    if (role === "sku") return 1;
    if (role === "detail") return 2;
    if (role === "gallery") return 3;
    return 4;
  };
  const images = [...product.resources]
    .filter((resource) => resource.kind === "image" && (Boolean(resource.sourceUrl) || Boolean(resource.localPath)))
    .sort((left, right) => rank(left.role) - rank(right.role));
  const best = images[0];
  if (!best) return undefined;
  const url = /^https?:\/\//i.test(best.sourceUrl ?? "") ? best.sourceUrl : undefined;
  const localPath = best.localPath || undefined;
  return {
    ...(url ? { url } : {}),
    ...(localPath ? { localPath } : {}),
  };
}

function buildPlatformProductInfo(
  product: CollectedProduct,
  content: PlatformProductContent,
): string {
  const parts = [
    content.title.value?.trim() || product.title.text?.trim(),
    content.visualStyleTags?.productPositioning?.trim(),
    product.sourceCategory?.path?.length
      ? product.sourceCategory.path.join(" > ")
      : product.sourceCategory?.name?.trim(),
  ].filter((part): part is string => Boolean(part));
  return [...new Set(parts)].join(" | ").slice(0, 1000);
}

// 相同的识别结果不重复生成草稿修订；只有候选、置信度或采用类目变化时才写入。
function resolutionOutcomeChanged(
  previous: CategoryResolutionRecord | undefined,
  next: CategoryResolutionRecord,
): boolean {
  if (!previous) return true;
  return (previous.selectedCategoryId ?? "") !== (next.selectedCategoryId ?? "")
    || previous.confidence !== next.confidence
    || previous.candidates.map((candidate) => candidate.categoryId).join(",")
      !== next.candidates.map((candidate) => candidate.categoryId).join(",");
}

function evidenceOf(
  product: CollectedProduct,
  content: PlatformProductContent,
): CategoryResolutionEvidence {
  const imagePaths = pickCategoryImagePaths(product);
  const visualBrief = content.visualStyleTags
    ? {
        ...(content.visualStyleTags.productPositioning
          ? { productPositioning: content.visualStyleTags.productPositioning }
          : {}),
        ...(content.visualStyleTags.tags?.length ? { tags: content.visualStyleTags.tags } : {}),
        ...(content.visualStyleTags.silhouetteAndDetails?.length
          ? { silhouetteAndDetails: content.visualStyleTags.silhouetteAndDetails }
          : {}),
        ...(content.visualStyleTags.wearingOccasions?.length
          ? { wearingOccasions: content.visualStyleTags.wearingOccasions }
          : {}),
        ...(content.visualStyleTags.misleadingSourceTerms?.length
          ? { misleadingSourceTerms: content.visualStyleTags.misleadingSourceTerms }
          : {}),
      }
    : undefined;
  return {
    title: product.title.text,
    ...(product.standardCategoryId ? { standardCategoryId: product.standardCategoryId } : {}),
    ...(product.sourceCategory?.name ? { sourceCategoryName: product.sourceCategory.name } : {}),
    ...(product.sourceCategory?.path?.length
      ? { sourceCategoryPath: product.sourceCategory.path }
      : {}),
    ...(product.attributes?.length
      ? {
          sourceAttributeNames: product.attributes.map((attribute) => attribute.name),
          sourceAttributeValues: product.attributes
            .filter((attribute) => attribute.name && attribute.value && attribute.value !== "其他")
            .map((attribute) => `${attribute.name}=${attribute.value}`),
        }
      : {}),
    ...(imagePaths.length ? { imagePaths } : {}),
    ...(visualBrief ? { visualBrief } : {}),
  };
}

function pickCategoryImagePaths(product: CollectedProduct): string[] {
  const rank = (role: string | null): number => {
    if (role === "main") return 0;
    if (role === "sku") return 1;
    if (role === "detail") return 2;
    if (role === "gallery") return 3;
    return 4;
  };
  const seen = new Set<string>();
  return [...product.resources]
    .filter((resource) => resource.kind === "image" && Boolean(resource.localPath))
    .sort((left, right) => rank(left.role) - rank(right.role))
    .map((resource) => resource.localPath)
    .filter((path) => {
      if (seen.has(path)) return false;
      seen.add(path);
      return true;
    })
    .slice(0, 3);
}

function toResolution(
  record: CategoryResolutionRecord | undefined,
  categoryId: string,
): CategoryResolution {
  return {
    confidence: record?.confidence ?? "none",
    selectedCategoryId: categoryId,
    candidates: record?.candidates ?? [],
    evidence: record?.evidence ?? [],
  };
}
