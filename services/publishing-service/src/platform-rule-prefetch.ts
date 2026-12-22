import type { AsyncServiceDatabase } from "@commerce/service-runtime";
import {
  completePersistedJob,
  enqueuePersistedJob,
  nextPersistedJob,
  retryPersistedJob,
  type PersistedJobPayload,
} from "./persisted-job.js";
import {
  localPlatformCategoryCatalog,
  type CatalogCategory,
} from "./platform-category-catalog.js";
import { publicationScopeForName, scopeLeaves } from "./platform-category-resolver.js";
import type { PublishingAdapters, TargetPlatform } from "./publishing-browser.js";
import { PublishingRequestError, readTargetStoreRules, type StoreOpenApiLookup } from "./target-store.js";

export const CATEGORY_COLLECTION_JOB_KIND = "platform_category_field_collection";

interface CategoryCollectionPayload extends PersistedJobPayload {
  platform: string;
  storeId: string;
  categoryId: string;
  /** 本地类目树里的类目名称，采集时直接写回字段方案。 */
  categoryLabel?: string;
  /** 重新采集时忽略本地已有缓存。 */
  refresh?: boolean;
}

export interface CategoryCollectionPlan {
  /** 本次请求覆盖的末级类目数量。 */
  leafCount: number;
  /** 新排队等待读取字段方案的末级类目数量。 */
  queuedCount: number;
  /** 本地已有字段方案、本次跳过的末级类目数量。 */
  collectedCount: number;
}

export interface CategoryCollectionProgress {
  leafCount: number;
  collectedCount: number;
  pendingCount: number;
  failedCount: number;
}

export function categoryCollectionJobId(
  platform: string,
  storeId: string,
  categoryId: string,
): string {
  return `${CATEGORY_COLLECTION_JOB_KIND}:${platform}:${storeId}:${categoryId}`;
}

/**
 * 解析本次要采集的末级类目：留空代表全部末级类目，填写类目 ID 或名称时只取该类目及其下级末级类目，
 * 填写发布范围名（女鞋、女装）时取该范围的全部末级类目。
 * 匹配只依赖本地类目树和本地范围词表，读到什么就以什么为准，不做模糊猜测的兜底。
 */
export async function categoryCollectionLeaves(
  database: AsyncServiceDatabase,
  platform: string,
  categoryQuery?: string,
): Promise<CatalogCategory[]> {
  const catalog = await localPlatformCategoryCatalog(database, platform);
  const leaves = catalog.categories.filter((category) => category.leaf !== false);
  const query = categoryQuery?.trim();
  if (!query) return leaves;
  const needle = normalizeScopeText(query);
  const matched = catalog.categories.filter((category) =>
    category.id === query
    || normalizeScopeText(category.label) === needle
    || normalizeScopeText(category.label).includes(needle));
  if (!matched.length) {
    // 「女鞋」「女装」不是平台类目名，而是内部发布范围名：按范围取该家族的末级类目。
    const scope = publicationScopeForName(query);
    if (scope) return scopeLeaves(catalog.categories, scope);
    throw new PublishingRequestError(
      "category_not_found",
      `The local category tree has no category named "${query}". Sync the catalog or use the category ID.`,
      404,
    );
  }
  const scopes = matched
    .map((category) => (category.path?.length ? category.path : [{ label: category.label }])
      .map((segment) => normalizeScopeText(segment.label)))
    .filter((labels) => labels.some((label) => label.length > 0));
  return leaves.filter((leaf) => scopes.some((labels) => matchesScope(leaf, labels)));
}

/** 为本次请求的末级类目排队采集字段方案：每个类目一个作业，读到的字段方案立即写入本地库。 */
export async function enqueueCategoryCollectionJobs(
  database: AsyncServiceDatabase,
  platform: string,
  options: { storeId: string; category?: string; refresh?: boolean },
  now: Date,
): Promise<CategoryCollectionPlan> {
  const leaves = await categoryCollectionLeaves(database, platform, options.category);
  const collected = await collectedCategoryIds(database, platform);
  let queued = 0;
  let skipped = 0;
  for (const category of leaves) {
    // refresh 表示重新采集本地已有缓存的类目，用于升级旧解析器存下的字段方案。
    if (!options.refresh && collected.has(category.id)) {
      skipped += 1;
      continue;
    }
    const jobId = categoryCollectionJobId(platform, options.storeId, category.id);
    const before = await database.queryOne<{ status: string }>(
      "SELECT status FROM persisted_jobs WHERE job_id = $1",
      [jobId],
    );
    const payload: CategoryCollectionPayload = {
      platform,
      storeId: options.storeId,
      categoryId: category.id,
      categoryLabel: category.label,
      ...(options.refresh ? { refresh: true } : {}),
      attempts: 0,
      nextAttemptAt: now.toISOString(),
    };
    await enqueuePersistedJob(database, jobId, CATEGORY_COLLECTION_JOB_KIND, payload, now);
    // 之前失败或取消过的类目重新提交时再排一次。
    if (before && before.status === "completed") {
      // 完成后的 payload 只剩结果字段，必须写回完整的排队信息，否则调度器读不到 nextAttemptAt。
      await database.execute(
        "UPDATE persisted_jobs SET status = 'queued', payload_json = $1, updated_at = $2 WHERE job_id = $3",
        [JSON.stringify(payload), now.toISOString(), jobId],
      );
    }
    if (before?.status === "queued") skipped += 1;
    else queued += 1;
  }
  return {
    leafCount: leaves.length,
    queuedCount: queued,
    collectedCount: skipped,
  };
}

/** 停掉排队中的采集作业；已经写进本地库的字段方案保留。 */
export async function cancelCategoryCollectionJobs(
  database: AsyncServiceDatabase,
  platform: string,
  now: Date,
): Promise<number> {
  const jobs = await database.query<{ jobId: string }>(`
    SELECT job_id AS "jobId" FROM persisted_jobs
    WHERE kind = $1 AND status = 'queued' AND job_id LIKE $2
  `, [CATEGORY_COLLECTION_JOB_KIND, `${CATEGORY_COLLECTION_JOB_KIND}:${platform}:%`]);
  for (const job of jobs) await completePersistedJob(database, job.jobId, "cancelled", now);
  return jobs.length;
}

export async function processCategoryCollectionJob(
  database: AsyncServiceDatabase,
  dataDir: string,
  adapters: PublishingAdapters,
  now: Date,
  storeService?: StoreOpenApiLookup,
): Promise<boolean> {
  const job = await nextPersistedJob<CategoryCollectionPayload>(
    database, CATEGORY_COLLECTION_JOB_KIND, now,
  );
  if (!job) return false;
  const platform = job.payload.platform as TargetPlatform;
  if (!job.payload.refresh && (await collectedCategoryIds(database, platform)).has(job.payload.categoryId)) {
    await completePersistedJob(database, job.jobId, "already-collected", now);
    return true;
  }
  try {
    await readTargetStoreRules(
      database, dataDir, adapters, job.payload.storeId, job.payload.categoryId, now,
      {
        scope: "catalog",
        ...(job.payload.categoryLabel ? { categoryLabel: job.payload.categoryLabel } : {}),
        ...(storeService ? { storeService } : {}),
      },
    );
    await completePersistedJob(database, job.jobId, "collected", now);
  } catch (error) {
    if (error instanceof PublishingRequestError && [
      "store_connection_required",
      "store_profile_busy",
      "store_profile_lease_lost",
      "store_proxy_unavailable",
      "browser_binding_required",
      "browser_provider_unavailable",
      "ziniao_cli_failed",
    ].includes(error.code)) {
      // 采集是长任务：退避封顶 90 秒，避免一个类目把整条队列拖成几小时。
      await retryPersistedJob(database, job, now, 40, { maxDelayMs: 90_000 });
    } else if (error instanceof PublishingRequestError
      && error.code === "platform_rules_unrecognized") {
      // 页面偶尔没渲染完子类：按用户经验刷新重选，这里给两次补救机会。
      await retryPersistedJob(database, job, now, 2);
    } else if (!(error instanceof PublishingRequestError)) {
      // 服务重启、连接中断这类意外错误给有限次重试，一次抖动不该让类目永久失败。
      await retryPersistedJob(database, job, now, 3);
    } else {
      // 该末级类目页面读不出来（例如已被平台下架）时不无限重试，改为失败。
      await completePersistedJob(database, job.jobId, `failed:${error instanceof PublishingRequestError
        ? error.code
        : "unknown"}`, now);
    }
  }
  return true;
}

export async function categoryCollectionProgress(
  database: AsyncServiceDatabase,
  platform: string,
): Promise<CategoryCollectionProgress> {
  const catalog = await localPlatformCategoryCatalog(database, platform);
  const leaves = catalog.categories.filter((category) => category.leaf !== false);
  const collected = await collectedCategoryIds(database, platform);
  const jobs = await database.query<{ status: string; payloadJson: string }>(`
    SELECT status, payload_json AS "payloadJson" FROM persisted_jobs
    WHERE kind = $1 AND job_id LIKE $2
  `, [CATEGORY_COLLECTION_JOB_KIND, `${CATEGORY_COLLECTION_JOB_KIND}:${platform}:%`]);
  const failedCount = jobs.filter((job) => job.status === "completed"
    && (JSON.parse(job.payloadJson) as { result?: string }).result?.startsWith("failed") === true).length;
  return {
    leafCount: leaves.length,
    collectedCount: leaves.filter((category) => collected.has(category.id)).length,
    pendingCount: jobs.filter((job) => job.status === "queued").length,
    failedCount,
  };
}

/** 本地已经存过字段方案的末级类目；同一平台的所有店铺共用一份，避免重复读同一张页面。 */
async function collectedCategoryIds(database: AsyncServiceDatabase, platform: string): Promise<Set<string>> {
  const rows = await database.query<{ categoryId: string }>(`
    SELECT DISTINCT rule.category_id AS "categoryId"
    FROM platform_rule_versions rule
    JOIN target_stores store ON store.store_id = rule.store_id
    WHERE store.platform = $1
  `, [platform]);
  return new Set(rows.map((row) => row.categoryId));
}

function matchesScope(category: CatalogCategory, scopeLabels: string[]): boolean {
  const pathLabels = (category.path?.length ? category.path : [{ label: category.label }])
    .map((segment) => normalizeScopeText(segment.label));
  const prefix = pathLabels.slice(0, scopeLabels.length);
  if (prefix.length === scopeLabels.length
    && prefix.every((label, index) => label === scopeLabels[index])) {
    return true;
  }
  // 目录里没有记录父级路径的节点只能按名称兜底匹配。
  return scopeLabels.length === 1 && pathLabels.includes(scopeLabels[0]!);
}

function normalizeScopeText(value: string): string {
  return value.trim().toLowerCase().replace(/[\s\u3000]+/g, "");
}
