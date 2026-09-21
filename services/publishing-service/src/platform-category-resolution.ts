import type { DatabaseSync } from "node:sqlite";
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
  completePersistedJob,
  nextPersistedJob,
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

export function enqueueMissingCategoryResolutionJobs(database: DatabaseSync, now: Date): void {
  const rows = database.prepare(`
    SELECT p.platform_product_id AS platformProductId, p.platform,
      r.content_json AS contentJson
    FROM platform_products p
    JOIN platform_product_revisions r ON r.revision_id = p.current_revision_id
  `).all() as Array<{ platformProductId: string; platform: string; contentJson: string }>;
  for (const row of rows) {
    const content = JSON.parse(row.contentJson) as PlatformProductContent;
    if (content.categoryId) continue;
    // 已经结束（成功、无候选或失败）的识别会重新排队：本地类目目录补齐或店铺恢复连接后
    // 无需人工再点一次识别，相同的识别结果不会重复写入草稿修订。
    enqueueCategoryResolutionJob(database, row.platformProductId, now);
  }
}

export async function processCategoryResolution(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  collectionService: CollectionServiceConnection | undefined,
  now: Date,
  ai?: PlatformDraftAiBoundary,
): Promise<boolean> {
  const job = nextPersistedJob<CategoryResolutionPayload>(database, CATEGORY_RESOLUTION_JOB_KIND, now);
  if (!job) return false;
  try {
    const result = await resolveCategoryForPlatformProduct(
      database, dataDir, adapters, collectionService, job.payload.platformProductId, now, ai,
    );
    completePersistedJob(database, job.jobId,
      result.resolution.selectedCategoryId ? "resolved" : "no-candidate", now);
  } catch (error) {
    if (error instanceof PublishingRequestError && [
      "collection_service_unavailable",
      "collected_product_unavailable",
      "store_connection_required",
      "category_catalog_unavailable",
    ].includes(error.code)) {
      retryPersistedJob(database, job, now);
    } else if (error instanceof PublishingRequestError && error.code === "not_found") {
      completePersistedJob(database, job.jobId, "missing_platform_product", now);
    } else {
      completePersistedJob(database, job.jobId, "failed", now);
    }
  }
  return true;
}

export async function resolveCategoryForPlatformProduct(
  database: DatabaseSync,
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
    /** 商家点“重新识别”时重算自动结果；商家手工选定的类目保持不变。 */
    rerun?: boolean;
  } = {},
): Promise<{
  resolution: CategoryResolution;
  catalogVersionId: string;
  changed: boolean;
  localCategoryCount: number;
  catalogSyncedAt?: string;
}> {
  const platformProduct = getPlatformProduct(database, platformProductId);
  const content = platformProduct.content as PlatformProductContent;
  const product = await readCollectedProduct(collectionService, platformProduct.sourceProductId);
  // 已保存的类目只在它由自动识别写入、且商家明确要求重跑时才重新评估；
  // 商家手工填写或选定的类目始终保持，不会被重新识别覆盖。
  if (content.categoryId && !(options.rerun === true && content.categoryResolution)) {
    return {
      resolution: toResolution(content.categoryResolution, content.categoryId),
      catalogVersionId: content.categoryResolution?.catalogVersionId ?? "",
      changed: false,
      localCategoryCount: localPlatformCategoryCatalog(database, platformProduct.platform).categories.length,
    };
  }
  // 类目匹配只读本地目录。只有本地目录缺失或过期（或显式要求刷新）时才打开平台页面同步一次。
  const localCatalog = options.catalog ?? localPlatformCategoryCatalog(database, platformProduct.platform);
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
  const evidence = evidenceOf(product);
  const scoped = {
    ...catalog,
    categories: scopeCatalogForEvidence(catalog.categories, evidence),
  };
  const resolution = await resolvePlatformCategoryWithAi(scoped, evidence, ai);
  const record: CategoryResolutionRecord = {
    resolvedAt: now.toISOString(),
    confidence: resolution.confidence,
    source: resolution.evidence.includes("ai-ranked") ? "ai" : "rules",
    ...(resolution.selectedCategoryId ? { selectedCategoryId: resolution.selectedCategoryId } : {}),
    evidence: resolution.evidence,
    candidates: resolution.candidates,
  };
  const categoryId = resolution.selectedCategoryId ?? content.categoryId;
  const unchanged = !resolutionOutcomeChanged(content.categoryResolution, record)
    && content.categoryId === categoryId;
  if (!unchanged) {
    savePlatformProductRevision(database, platformProductId, {
      ...content,
      categoryId,
      categoryResolution: record,
    }, now);
  }
  // 类目确定后立刻用 AI 在平台枚举内补齐必填属性，商家只需要复核结果。
  if (resolution.selectedCategoryId) {
    try {
      await fillMissingRequiredFieldsWithAi(
        database, dataDir, adapters, collectionService, platformProductId, now, ai,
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

function evidenceOf(product: CollectedProduct): CategoryResolutionEvidence {
  return {
    title: product.title.text,
    ...(product.standardCategoryId ? { standardCategoryId: product.standardCategoryId } : {}),
    ...(product.sourceCategory?.name ? { sourceCategoryName: product.sourceCategory.name } : {}),
    ...(product.sourceCategory?.path?.length
      ? { sourceCategoryPath: product.sourceCategory.path }
      : {}),
    ...(product.attributes?.length
      ? { sourceAttributeNames: product.attributes.map((attribute) => attribute.name) }
      : {}),
  };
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
