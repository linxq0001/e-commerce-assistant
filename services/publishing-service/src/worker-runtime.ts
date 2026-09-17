import { randomUUID } from "node:crypto";
import {
  createLocalWorker,
  openServiceDatabase,
  type LocalWorker,
  type LocalWorkerOptions,
} from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { migrateTargetStores } from "./target-store.js";
import { migratePublishingWorkflow } from "./publishing-migrations.js";
import {
  migratePublicationLifecycle,
  processPublicationBatch,
  recoverInterruptedPublications,
} from "./publication-lifecycle.js";
import {
  unavailablePublishingAdapters,
  type PublishingAdapters,
} from "./publishing-browser.js";
import { migratePublishingAi } from "./publishing-ai.js";
import { migratePublishingOperationLog } from "./publishing-operation-log.js";
import type { CollectionServiceConnection } from "./collection-service-import.js";
import {
  enqueueMissingMediaColorJobs,
  enqueueMissingMediaColorVisionJobs,
  processMediaColorBackfill,
  processMediaColorVisionBackfill,
} from "./media-color-backfill.js";
import {
  enqueueMissingCategoryResolutionJobs,
  processCategoryResolution,
} from "./platform-category-resolution.js";
import { processCategoryCollectionJob } from "./platform-rule-prefetch.js";
import type { PlatformDraftAiBoundary } from "./platform-draft-ai.js";
import { processDraftCopyJobs } from "./draft-copy-job.js";
import { createDraftCopyAi, type DraftCopyAiBoundary } from "./draft-copy-ai.js";
import { readDraftCopyAiConfig } from "./draft-copy-ai-config.js";
import { recoverAwaitingConnectionPublications } from "./store-connection-recovery.js";
import {
  createStoreServiceClient,
  type StoreConnectionRecoveryBoundary,
  type StoreServiceConnection,
} from "./store-service-client.js";

export interface PublishingWorkerOptions extends LocalWorkerOptions {
  adapters?: PublishingAdapters;
  collectionService?: CollectionServiceConnection;
  /** 店铺连接恢复的权威来源；没配置时等待连接的任务不会被自动恢复。 */
  storeService?: StoreServiceConnection | StoreConnectionRecoveryBoundary;
  now?: () => Date;
  pollIntervalMs?: number;
  categoryAi?: PlatformDraftAiBoundary;
  draftCopyAi?: DraftCopyAiBoundary;
}

export interface PublishingWorker extends LocalWorker {
  runOnce(): Promise<boolean>;
  runUntilIdle(): Promise<void>;
}

export function createPublishingWorker(
  options: PublishingWorkerOptions,
): PublishingWorker {
  const heartbeat = createLocalWorker(publishingServiceDefinition, options);
  const database = openServiceDatabase(publishingServiceDefinition, options, (openedDatabase) => {
    migrateTargetStores(openedDatabase);
    migratePublishingWorkflow(openedDatabase);
    migratePublicationLifecycle(openedDatabase);
    migratePublishingAi(openedDatabase);
    migratePublishingOperationLog(openedDatabase);
  });
  recoverInterruptedPublications(database);
  const adapters = options.adapters ?? unavailablePublishingAdapters();
  const now = options.now ?? (() => new Date());
  // 没注入替身时按环境变量建边界；没有配置就保持未定义，作业会记录可见的失败原因。
  const draftCopyAi = options.draftCopyAi ?? createDraftCopyAi();
  const draftCopyConfig = readDraftCopyAiConfig();
  const draftCopyMaxAttempts = draftCopyConfig?.maxAttempts;
  const draftCopyConcurrency = draftCopyConfig?.concurrency ?? 2;
  const storeService = options.storeService
    ? ("startConnectionRecovery" in options.storeService
      ? options.storeService
      : createStoreServiceClient(options.storeService))
    : undefined;
  // 每个 worker 进程一个稳定的 claim owner，便于区分存活工作与被遗弃的工作。
  const claimOwner = `worker-${randomUUID()}`;
  let closed = false;
  let running = false;
  enqueueMissingMediaColorJobs(database, now());
  enqueueMissingMediaColorVisionJobs(database, now());
  enqueueMissingCategoryResolutionJobs(database, now());
  const runOnce = async () => {
    if (closed || running) return false;
    running = true;
    try {
      const cycleNow = now();
      // 连接恢复是业务关键路径：先让店铺服务确认登录并把原任务放回队列，
      // 同一周期里的领取才能立刻从保留的当前步骤继续。
      const recovered = storeService
        ? await recoverAwaitingConnectionPublications({
          database, boundary: storeService, now: cycleNow,
        })
        : false;
      if (await processPublicationBatch(
        database, options.dataDir, adapters, cycleNow, claimOwner,
      )) return true;
      if (await processDraftCopyJobs(
        database, draftCopyAi, options.collectionService, cycleNow,
        draftCopyConcurrency, draftCopyMaxAttempts,
      )) return true;
      if (await processCategoryResolution(
        database, options.dataDir, adapters, options.collectionService, cycleNow, options.categoryAi,
      )) return true;
      if (await processMediaColorVisionBackfill(
        database, options.collectionService, options.dataDir, cycleNow,
      )) return true;
      if (await processMediaColorBackfill(database, options.collectionService, options.dataDir, cycleNow)) return true;
      // 采集作业只由 Settings 页显式排队，启动时不会自动生成。
      if (await processCategoryCollectionJob(database, options.dataDir, adapters, cycleNow)) return true;
      return recovered;
    } finally { running = false; }
  };
  const polling = options.pollIntervalMs
    ? setInterval(() => void runOnce().catch(() => undefined), options.pollIntervalMs)
    : undefined;
  return {
    runOnce,
    runUntilIdle: async () => { while (await runOnce()) { /* bounded durable work */ } },
    close: () => {
      if (closed) return;
      closed = true;
      if (polling) clearInterval(polling);
      heartbeat.close();
      database.close();
    },
  };
}
