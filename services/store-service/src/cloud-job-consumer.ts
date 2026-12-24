import {
  claimNextPersistedJob,
  completePersistedJob,
  failPersistedJob,
  pausePersistedJobForAuth,
  resolveWorkerIdentity,
  type AsyncServiceDatabase,
} from "@commerce/service-runtime";
import type { BrowserProvider, StoreAdapter, StoreAdapters } from "./store-browser.js";
import { requireBrowserAction } from "./store-browser-actions.js";
import type { StoreLaneQueue } from "./store-lanes.js";
import { startStoreConnectionRecovery } from "./store-recovery.js";
import {
  CLOUD_STORE_CONFIRM_AUTH_JOB_KIND,
  CLOUD_STORE_CONNECT_JOB_KIND,
  CLOUD_STORE_MARKET_ANALYSIS_JOB_KIND,
} from "./store-routes.js";
import {
  getActiveBrowserProvider,
  getStore,
  getStoreBrowserBinding,
  setStoreConnectionStatus,
  storeProfileDirectory,
  StoreRequestError,
  type StorePlatform,
} from "./stores.js";

export interface ProcessCloudStoreJobsOptions {
  dataDir: string;
  providerAdapters: Partial<Record<BrowserProvider, Partial<StoreAdapters>>>;
  lanes: StoreLaneQueue;
  now: () => Date;
  workerId?: string;
  capabilities?: string[];
}

export async function processCloudStoreJobs(
  database: AsyncServiceDatabase,
  options: ProcessCloudStoreJobsOptions,
): Promise<boolean> {
  const identity = resolveWorkerIdentity();
  const job = await claimNextPersistedJob<Record<string, unknown>>(database, {
    workerId: options.workerId ?? identity.workerId,
    capabilities: options.capabilities ?? identity.capabilities,
    kinds: [
      CLOUD_STORE_CONNECT_JOB_KIND,
      CLOUD_STORE_CONFIRM_AUTH_JOB_KIND,
      CLOUD_STORE_MARKET_ANALYSIS_JOB_KIND,
    ],
    now: options.now(),
  });
  if (!job) return false;

  try {
    const storeId = String(job.payload.storeId ?? "");
    const store = await getStore(database, storeId);
    const provider = await getActiveBrowserProvider(database);
    const adapter = providerAdapter(options.providerAdapters, provider, store.platform);
    const binding = provider === "ziniao"
      ? await requireBinding(database, store.storeId, provider)
      : undefined;
    const input = {
      storeId: store.storeId,
      platformStoreId: store.platformStoreId,
      profileDirectory: storeProfileDirectory(options.dataDir, store.platform, store.platformStoreId),
      visible: job.kind === CLOUD_STORE_CONNECT_JOB_KIND,
      ...(store.proxyUrl ? { proxyUrl: store.proxyUrl } : {}),
      ...(binding ? {
        externalStoreId: binding.externalStoreId,
        externalStoreName: binding.externalStoreName,
      } : {}),
    };

    if (job.kind === CLOUD_STORE_CONNECT_JOB_KIND) {
      const status = await options.lanes.run(store.storeId, () => adapter.connect(input));
      await setStoreConnectionStatus(database, store.storeId, status === "store_mismatch" ? "needs_login" : status);
      if (status === "store_mismatch") {
        await startStoreConnectionRecovery(database, store.storeId, options.now());
        await failPersistedJob(database, job.jobId, "The logged-in SHEIN store does not match this store.", options.now());
        return true;
      }
      if (status !== "connected") {
        await startStoreConnectionRecovery(database, store.storeId, options.now());
        await pausePersistedJobForAuth(database, job.jobId, {
          checkpoint: { stage: "connect", storeId: store.storeId, status },
          reason: "Complete login in the visible browser.",
          now: options.now(),
        });
        return true;
      }
      await completePersistedJob(database, job.jobId, { storeId: store.storeId, status }, options.now());
      return true;
    }

    if (job.kind === CLOUD_STORE_CONFIRM_AUTH_JOB_KIND) {
      const challengeId = String(job.payload.challengeId ?? "");
      requireBrowserAction(adapter, "confirmAuthorization");
      const result = await options.lanes.run(store.storeId, () => adapter.confirmAuthorization({
        ...input,
        visible: false,
        challengeId,
      }));
      await completePersistedJob(database, job.jobId, result as Record<string, unknown>, options.now());
      return true;
    }

    if (job.kind === CLOUD_STORE_MARKET_ANALYSIS_JOB_KIND) {
      const analysisKind = String(job.payload.analysisKind ?? "keywords");
      const query = (job.payload.query && typeof job.payload.query === "object"
        ? job.payload.query
        : { category: "women_shoes", site: "US", limit: 200 }) as {
        category: "women_shoes" | "women_apparel" | "women_bags";
        site: "US";
        limit: number;
      };
      const result = analysisKind === "trending_products"
        ? await (() => {
            requireBrowserAction(adapter, "fetchSheinTrendingProducts");
            return options.lanes.run(store.storeId, () => adapter.fetchSheinTrendingProducts({
              ...input,
              visible: false,
              ...query,
            }));
          })()
        : await (() => {
            requireBrowserAction(adapter, "fetchSheinMarketKeywords");
            return options.lanes.run(store.storeId, () => adapter.fetchSheinMarketKeywords({
              ...input,
              visible: false,
              ...query,
            }));
          })();
      await completePersistedJob(database, job.jobId, result as unknown as Record<string, unknown>, options.now());
      return true;
    }

    await failPersistedJob(database, job.jobId, `Unsupported store job kind: ${job.kind}`, options.now());
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof StoreRequestError && error.code === "store_connection_required") {
      const storeId = typeof job.payload.storeId === "string" ? job.payload.storeId : "";
      if (storeId) {
        await setStoreConnectionStatus(database, storeId, "needs_login").catch(() => undefined);
      }
      await pausePersistedJobForAuth(database, job.jobId, {
        checkpoint: { stage: job.kind, storeId },
        reason: message,
        now: options.now(),
      });
      return true;
    }
    if (/login|captcha|ziniao|browser_binding_required|browser_provider_unavailable/i.test(message)) {
      await pausePersistedJobForAuth(database, job.jobId, {
        checkpoint: { stage: job.kind },
        reason: message,
        now: options.now(),
      });
      return true;
    }
    await failPersistedJob(database, job.jobId, message, options.now());
    return true;
  }
}

function providerAdapter(
  providerAdapters: Partial<Record<BrowserProvider, Partial<StoreAdapters>>>,
  provider: BrowserProvider,
  platform: StorePlatform,
): StoreAdapter {
  const adapter = providerAdapters[provider]?.[platform];
  if (!adapter) {
    throw new StoreRequestError("browser_provider_unavailable", "The active browser provider is unavailable.", 409);
  }
  return adapter;
}

async function requireBinding(
  database: AsyncServiceDatabase,
  storeId: string,
  provider: "ziniao",
) {
  const binding = await getStoreBrowserBinding(database, storeId, provider);
  if (!binding) throw new StoreRequestError("browser_binding_required", "Bind this store to Ziniao first.", 409);
  return binding;
}
