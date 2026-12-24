import {
  createAsyncLocalWorker,
  openAsyncServiceDatabase,
  type LocalWorker,
  type LocalWorkerOptions,
} from "@commerce/service-runtime";
import { processCloudStoreJobs } from "./cloud-job-consumer.js";
import { storeServiceDefinition } from "./definition.js";
import { createCloakStoreBrowserSessions, createSheinStoreAdapter, type BrowserProvider, type StoreAdapters } from "./store-browser.js";
import { createStoreLaneQueue } from "./store-lanes.js";
import { createStoreConnectionRecoveryRunner, migrateStoreRecoveries, type StoreConnectionRecoveryOptions } from "./store-recovery.js";
import {
  getActiveBrowserProvider,
  getStore,
  getStoreBrowserBinding,
  migrateStores,
  storeProfileDirectory,
  StoreRequestError,
  syncZiniaoStoreCache,
} from "./stores.js";
import { createZiniaoStoreAdapter } from "./ziniao-browser.js";
import { createUploadCoordinator } from "./upload-coordinator.js";

export interface StoreWorkerOptions extends LocalWorkerOptions {
  providerAdapters?: Partial<Record<BrowserProvider, Partial<StoreAdapters>>>;
  now?: () => Date;
  pollIntervalMs?: number;
  recoveryIntervalMs?: number;
  ziniaoSyncIntervalMs?: number;
  recovery?: StoreConnectionRecoveryOptions;
}

export interface StoreWorker extends LocalWorker {
  runOnce: () => Promise<boolean>;
  syncZiniaoStores: () => Promise<number>;
  tickRecoveries: () => Promise<boolean>;
}

export async function createStoreWorker(
  options: StoreWorkerOptions,
): Promise<StoreWorker> {
  const heartbeat = await createAsyncLocalWorker(storeServiceDefinition, options);
  const database = await openAsyncServiceDatabase(
    storeServiceDefinition,
    options,
    async (openedDatabase) => {
      await migrateStores(openedDatabase);
      await migrateStoreRecoveries(openedDatabase);
    },
  );
  const now = options.now ?? (() => new Date());
  const lanes = createStoreLaneQueue();
  const providerAdapters: Partial<Record<BrowserProvider, Partial<StoreAdapters>>> = options.providerAdapters ?? {
    cloak: {
      "shein-us-marketplace": createSheinStoreAdapter(createCloakStoreBrowserSessions()),
    },
    ziniao: {
      "shein-us-marketplace": createZiniaoStoreAdapter(undefined, {
        uploads: createUploadCoordinator(),
      }),
    },
  };

  const recoveries = createStoreConnectionRecoveryRunner({
    database: () => (closed ? undefined : database),
    lanes,
    now,
    resolveBrowser: async (storeId) => {
      const store = await getStore(database, storeId);
      const provider = await getActiveBrowserProvider(database);
      const adapter = providerAdapters[provider]?.[store.platform];
      if (!adapter) {
        throw new StoreRequestError("browser_provider_unavailable", "The active browser provider is unavailable.", 409);
      }
      const binding = provider === "ziniao"
        ? await getStoreBrowserBinding(database, store.storeId, provider)
        : undefined;
      if (provider === "ziniao" && !binding) {
        throw new StoreRequestError("browser_binding_required", "Bind this store to Ziniao first.", 409);
      }
      return {
        adapter,
        input: {
          storeId: store.storeId,
          platformStoreId: store.platformStoreId,
          profileDirectory: storeProfileDirectory(options.dataDir, store.platform, store.platformStoreId),
          visible: true,
          ...(store.proxyUrl ? { proxyUrl: store.proxyUrl } : {}),
          ...(binding ? {
            externalStoreId: binding.externalStoreId,
            externalStoreName: binding.externalStoreName,
          } : {}),
        },
      };
    },
    ...options.recovery,
  });

  let closed = false;
  let running = false;

  const syncZiniaoStores = async (): Promise<number> => {
    const adapter = providerAdapters.ziniao?.["shein-us-marketplace"];
    if (!adapter?.listExternalStores) return 0;
    const stores = await adapter.listExternalStores();
    await syncZiniaoStoreCache(database, stores, now());
    return stores.length;
  };

  // Seed Ziniao store cache once at startup without failing worker startup if Ziniao is closed.
  void syncZiniaoStores().catch(() => 0);

  const runOnce = async () => {
    if (closed || running) return false;
    running = true;
    try {
      return await processCloudStoreJobs(database, {
        dataDir: options.dataDir,
        providerAdapters,
        lanes,
        now,
      });
    } finally {
      running = false;
    }
  };

  const polling = options.pollIntervalMs
    ? setInterval(() => void runOnce().catch(() => undefined), options.pollIntervalMs)
    : undefined;
  polling?.unref?.();

  const recoveryIntervalMs = options.recoveryIntervalMs
    ?? Number(process.env.STORE_RECOVERY_INTERVAL_MS ?? 2_000);
  const recoveryPoller = recoveryIntervalMs > 0
    ? setInterval(() => void recoveries.tick().catch(() => undefined), recoveryIntervalMs)
    : undefined;
  recoveryPoller?.unref?.();

  const ziniaoSyncIntervalMs = options.ziniaoSyncIntervalMs ?? 60_000;
  const ziniaoPoller = ziniaoSyncIntervalMs > 0
    ? setInterval(() => void syncZiniaoStores().catch(() => 0), ziniaoSyncIntervalMs)
    : undefined;
  ziniaoPoller?.unref?.();

  return {
    runOnce,
    syncZiniaoStores,
    tickRecoveries: recoveries.tick,
    close: async () => {
      if (closed) return;
      closed = true;
      if (polling) clearInterval(polling);
      if (recoveryPoller) clearInterval(recoveryPoller);
      if (ziniaoPoller) clearInterval(ziniaoPoller);
      await heartbeat.close();
      await database.close();
    },
  };
}
