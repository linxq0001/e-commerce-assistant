import {
  createLocalWorker,
  openServiceDatabase,
  type LocalWorker,
  type LocalWorkerOptions,
} from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { migrateSnapshotImports } from "./snapshot-package-import.js";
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

export interface PublishingWorkerOptions extends LocalWorkerOptions {
  adapters?: PublishingAdapters;
  now?: () => Date;
}

export interface PublishingWorker extends LocalWorker {
  runOnce(): Promise<boolean>;
  runUntilIdle(): Promise<void>;
}

export function createPublishingWorker(
  options: PublishingWorkerOptions,
): PublishingWorker {
  const heartbeat = createLocalWorker(publishingServiceDefinition, options);
  const database = openServiceDatabase(publishingServiceDefinition, options);
  migrateSnapshotImports(database);
  migrateTargetStores(database);
  migratePublishingWorkflow(database);
  migratePublicationLifecycle(database);
  migratePublishingAi(database);
  migratePublishingOperationLog(database);
  recoverInterruptedPublications(database);
  const adapters = options.adapters ?? unavailablePublishingAdapters();
  const now = options.now ?? (() => new Date());
  let closed = false;
  let running = false;
  const runOnce = async () => {
    if (closed || running) return false;
    running = true;
    try {
      return await processPublicationBatch(database, options.dataDir, adapters, now());
    } finally { running = false; }
  };
  return {
    runOnce,
    runUntilIdle: async () => { while (await runOnce()) { /* bounded durable work */ } },
    close: () => {
      if (closed) return;
      closed = true;
      heartbeat.close();
      database.close();
    },
  };
}
