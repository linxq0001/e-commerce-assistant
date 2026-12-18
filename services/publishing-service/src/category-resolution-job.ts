import type { AsyncDatabaseQueryable } from "@commerce/service-runtime";
import { requeuePersistedJob } from "./persisted-job.js";

export const CATEGORY_RESOLUTION_JOB_KIND = "platform_product_category_resolution";
export const CATEGORY_RESOLUTION_JOB_VERSION = 1;

export function categoryResolutionJobId(platformProductId: string): string {
  return `${CATEGORY_RESOLUTION_JOB_KIND}:${platformProductId}:v${CATEGORY_RESOLUTION_JOB_VERSION}`;
}

export async function enqueueCategoryResolutionJob(
  database: AsyncDatabaseQueryable,
  platformProductId: string,
  now: Date,
): Promise<void> {
  const payload = {
    platformProductId,
    attempts: 0,
    nextAttemptAt: now.toISOString(),
  };
  await requeuePersistedJob(
    database, categoryResolutionJobId(platformProductId), CATEGORY_RESOLUTION_JOB_KIND, payload, now,
  );
}
