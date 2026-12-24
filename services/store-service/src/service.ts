import { createAsyncLocalService, type LocalService, type LocalServiceOptions } from "@commerce/service-runtime";
import { storeServiceDefinition } from "./definition.js";
import { createStoreServiceExtension, type StoreServiceMode } from "./store-routes.js";
import type { BrowserProvider, StoreAdapters } from "./store-browser.js";
import type { StoreConnectionRecoveryOptions } from "./store-recovery.js";
import type { SheinOpenApiClient } from "./shein-openapi.js";

export interface StoreServiceOptions extends LocalServiceOptions {
  mode?: StoreServiceMode;
  adapters?: Partial<StoreAdapters>;
  providerAdapters?: Partial<Record<BrowserProvider, Partial<StoreAdapters>>>;
  sheinOpenApi?: SheinOpenApiClient;
  internalApiToken?: string;
  cloudStoreServiceUrl?: string;
  now?: () => Date;
  /** 后台连接恢复的调度间隔；设成 0 时只保留手动 tick，测试用它驱动虚拟时间。 */
  recoveryIntervalMs?: number;
  /** 发起恢复后是否立刻跑一次检查；测试关掉它以便手动驱动调度。 */
  kickRecoveryOnStart?: boolean;
  recovery?: StoreConnectionRecoveryOptions;
  /** 后台发布额度静默同步间隔；默认 15 分钟，测试可设为 0 后调用 tickPublishQuotas。 */
  quotaSyncIntervalMs?: number;
}

export interface StoreService extends LocalService {
  /** 驱动一次连接恢复调度；自动间隔只是它的默认触发方式。 */
  tickRecoveries: () => Promise<boolean>;
  /** 驱动一次后台店铺发布额度静默同步。 */
  tickPublishQuotas: () => Promise<number>;
}

export async function createStoreService(options: StoreServiceOptions): Promise<StoreService> {
  const mode = options.mode ?? "all";
  const adapters = options.adapters ?? {};
  const extension = createStoreServiceExtension({
    mode,
    dataDir: options.dataDir,
    adapters,
    providerAdapters: mode === "cloud"
      ? {}
      : { ...(options.adapters ? { cloak: options.adapters } : {}), ...options.providerAdapters },
    ...(options.sheinOpenApi ? { sheinOpenApi: options.sheinOpenApi } : {}),
    serviceToken: options.token,
    ...(options.internalApiToken ? { internalApiToken: options.internalApiToken } : {}),
    ...(options.cloudStoreServiceUrl ? { cloudStoreServiceUrl: options.cloudStoreServiceUrl } : {}),
    now: options.now ?? (() => new Date()),
    ...(options.kickRecoveryOnStart === undefined
      ? {}
      : { kickRecoveryOnStart: options.kickRecoveryOnStart }),
    ...(options.recovery ? { recovery: options.recovery } : {}),
  });
  const service = await createAsyncLocalService(storeServiceDefinition, options, extension);
  const intervalMs = options.recoveryIntervalMs
    ?? Number(process.env.STORE_RECOVERY_INTERVAL_MS ?? 2_000);
  const poller = mode !== "cloud" && intervalMs > 0
    ? setInterval(() => void extension.tickRecoveries().catch(() => undefined), intervalMs)
    : undefined;
  poller?.unref?.();
  const quotaIntervalMs = options.quotaSyncIntervalMs
    ?? Number(process.env.STORE_PUBLISH_QUOTA_SYNC_INTERVAL_MS ?? 15 * 60_000);
  const quotaPoller = mode !== "local" && quotaIntervalMs > 0
    ? setInterval(() => void extension.tickPublishQuotas().catch(() => undefined), quotaIntervalMs)
    : undefined;
  quotaPoller?.unref?.();
  return {
    server: service.server,
    tickRecoveries: extension.tickRecoveries,
    tickPublishQuotas: extension.tickPublishQuotas,
    close: async () => {
      if (poller) clearInterval(poller);
      if (quotaPoller) clearInterval(quotaPoller);
      await service.close();
    },
  };
}
