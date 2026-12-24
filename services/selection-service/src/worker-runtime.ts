import {
  createAsyncLocalWorker,
  openAsyncServiceDatabase,
  type LocalWorker,
  type LocalWorkerOptions,
} from "@commerce/service-runtime";
import type { CollectionServiceClient, PublishingServiceClient } from "./collection-service-client.js";
import { selectionServiceDefinition } from "./definition.js";
import { processAutoSelectionRuns } from "./auto-selection-runner.js";
import { triggerScheduledAutoSelectionRuns } from "./auto-selection-store.js";
import type { SelectionVlmReviewer } from "./auto-selection-vlm.js";
import { migrateProductSelections, processProductSelectionPublishing } from "./product-selection.js";
import { processCloudSelectionJobs } from "./cloud-job-consumer.js";
import { processRadarAutomationTick } from "./radar/radar-automation.js";
import type { StoreServiceClient } from "./store-service-client.js";

export interface SelectionWorkerOptions extends LocalWorkerOptions {
  collectionService: CollectionServiceClient;
  publishingService: PublishingServiceClient;
  storeService?: StoreServiceClient;
  now?: () => Date;
  pollIntervalMs?: number;
  autoSelectionThrottleMs?: number;
  vlmReviewer?: SelectionVlmReviewer | null;
}

export interface SelectionWorker extends LocalWorker {
  runOnce(): Promise<boolean>;
  runUntilIdle(): Promise<void>;
}

export async function createSelectionWorker(options: SelectionWorkerOptions): Promise<SelectionWorker> {
  const heartbeat = await createAsyncLocalWorker(selectionServiceDefinition, options);
  const database = await openAsyncServiceDatabase(
    selectionServiceDefinition,
    options,
    migrateProductSelections,
  );
  const now = options.now ?? (() => new Date());
  let closed = false;
  let cloudRunning = false;
  let publishingRunning = false;
  let radarRunning = false;
  let autoSelectionRunning = false;
  const runOnce = async () => {
    if (closed) return false;
    const currentNow = now();
    const runCloud = async (): Promise<boolean> => {
      if (cloudRunning || closed) return false;
      cloudRunning = true;
      try {
        return await processCloudSelectionJobs(database, {
          now: currentNow,
          radarDeps: {
            now: () => currentNow,
            collectionService: options.collectionService,
            ...(options.storeService ? { storeService: options.storeService } : {}),
          },
        });
      } finally {
        cloudRunning = false;
      }
    };
    const runPublishing = async (): Promise<boolean> => {
      if (publishingRunning || closed) return false;
      publishingRunning = true;
      try {
        return await processProductSelectionPublishing(
          database,
          currentNow,
          options.collectionService,
          options.publishingService,
        );
      } finally {
        publishingRunning = false;
      }
    };
    const runRadar = async (): Promise<boolean> => {
      if (radarRunning || closed) return false;
      radarRunning = true;
      try {
        return await processRadarAutomationTick(database, currentNow, {
          collectionService: options.collectionService,
          ...(options.storeService ? { storeService: options.storeService } : {}),
        });
      } finally {
        radarRunning = false;
      }
    };
    const runAutoSelection = async (): Promise<boolean> => {
      if (autoSelectionRunning || closed) return false;
      autoSelectionRunning = true;
      try {
        const scheduledSpawned = await triggerScheduledAutoSelectionRuns(
          database,
          currentNow,
          options.storeService,
        );
        const autoSelectionAdvanced = await processAutoSelectionRuns(
          database,
          currentNow,
          options.collectionService,
          {
            candidateBatchSize: 3,
            ...(options.autoSelectionThrottleMs !== undefined
              ? { throttleMs: options.autoSelectionThrottleMs }
              : {}),
            ...(options.vlmReviewer !== undefined ? { vlmReviewer: options.vlmReviewer } : {}),
          },
        );
        return scheduledSpawned > 0 || autoSelectionAdvanced;
      } finally {
        autoSelectionRunning = false;
      }
    };
    const [cloudAdvanced, publishingAdvanced, radarAdvanced, autoSelectionAdvanced] = await Promise.all([
      runCloud(),
      runPublishing(),
      runRadar(),
      runAutoSelection(),
    ]);
    return cloudAdvanced || publishingAdvanced || radarAdvanced || autoSelectionAdvanced;
  };
  const polling = options.pollIntervalMs
    ? setInterval(() => void runOnce().catch(() => undefined), options.pollIntervalMs)
    : undefined;
  polling?.unref?.();
  return {
    runOnce,
    runUntilIdle: async () => { while (await runOnce()) { /* durable state advances one record at a time */ } },
    close: async () => {
      if (closed) return;
      closed = true;
      if (polling) clearInterval(polling);
      await heartbeat.close();
      await database.close();
    },
  };
}
