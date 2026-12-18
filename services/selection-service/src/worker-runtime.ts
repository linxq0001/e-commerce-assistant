import {
  createAsyncLocalWorker,
  openAsyncServiceDatabase,
  type LocalWorker,
  type LocalWorkerOptions,
} from "@commerce/service-runtime";
import type { CollectionServiceClient, PublishingServiceClient } from "./collection-service-client.js";
import { selectionServiceDefinition } from "./definition.js";
import { processAutoSelectionRuns } from "./auto-selection-runner.js";
import type { SelectionVlmReviewer } from "./auto-selection-vlm.js";
import { migrateProductSelections, processProductSelectionPublishing } from "./product-selection.js";

export interface SelectionWorkerOptions extends LocalWorkerOptions {
  collectionService: CollectionServiceClient;
  publishingService: PublishingServiceClient;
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
  let running = false;
  const runOnce = async () => {
    if (closed || running) return false;
    running = true;
    try {
      const publishingAdvanced = await processProductSelectionPublishing(
        database,
        now(),
        options.collectionService,
        options.publishingService,
      );
      const autoSelectionAdvanced = await processAutoSelectionRuns(
        database,
        now(),
        options.collectionService,
        {
          ...(options.autoSelectionThrottleMs !== undefined
            ? { throttleMs: options.autoSelectionThrottleMs }
            : {}),
          ...(options.vlmReviewer !== undefined ? { vlmReviewer: options.vlmReviewer } : {}),
        },
      );
      return publishingAdvanced || autoSelectionAdvanced;
    } finally {
      running = false;
    }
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
