import { createAsyncLocalService, type LocalService, type LocalServiceOptions } from "@commerce/service-runtime";
import { storeServiceDefinition } from "./definition.js";
import { createStoreServiceExtension } from "./store-routes.js";
import type { BrowserProvider, StoreAdapters } from "./store-browser.js";
import type { StoreConnectionRecoveryOptions } from "./store-recovery.js";
import type { SheinOpenApiClient } from "./shein-openapi.js";

export interface StoreServiceOptions extends LocalServiceOptions {
  adapters: StoreAdapters;
  providerAdapters?: Partial<Record<BrowserProvider, StoreAdapters>>;
  sheinOpenApi?: SheinOpenApiClient;
  now?: () => Date;
  /** 后台连接恢复的调度间隔；设成 0 时只保留手动 tick，测试用它驱动虚拟时间。 */
  recoveryIntervalMs?: number;
  /** 发起恢复后是否立刻跑一次检查；测试关掉它以便手动驱动调度。 */
  kickRecoveryOnStart?: boolean;
  recovery?: StoreConnectionRecoveryOptions;
}

export interface StoreService extends LocalService {
  /** 驱动一次连接恢复调度；自动间隔只是它的默认触发方式。 */
  tickRecoveries: () => Promise<boolean>;
}

export async function createStoreService(options: StoreServiceOptions): Promise<StoreService> {
  const extension = createStoreServiceExtension({
    dataDir: options.dataDir,
    adapters: options.adapters,
    providerAdapters: { cloak: options.adapters, ...options.providerAdapters },
    ...(options.sheinOpenApi ? { sheinOpenApi: options.sheinOpenApi } : {}),
    now: options.now ?? (() => new Date()),
    ...(options.kickRecoveryOnStart === undefined
      ? {}
      : { kickRecoveryOnStart: options.kickRecoveryOnStart }),
    ...(options.recovery ? { recovery: options.recovery } : {}),
  });
  const service = await createAsyncLocalService(storeServiceDefinition, options, extension);
  const intervalMs = options.recoveryIntervalMs
    ?? Number(process.env.STORE_RECOVERY_INTERVAL_MS ?? 2_000);
  const poller = intervalMs > 0
    ? setInterval(() => void extension.tickRecoveries().catch(() => undefined), intervalMs)
    : undefined;
  poller?.unref?.();
  return {
    server: service.server,
    tickRecoveries: extension.tickRecoveries,
    close: async () => {
      if (poller) clearInterval(poller);
      await service.close();
    },
  };
}
