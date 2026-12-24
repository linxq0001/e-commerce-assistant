import {
  createAsyncLocalWorker,
  openAsyncServiceDatabase,
  type LocalWorker,
  type LocalWorkerOptions,
} from "@commerce/service-runtime";
import {
  createBrowserContextBoundary,
  createBrowserLogisticsAutomation,
  resolveShopmellVisible,
} from "./browser-automation.js";
import { processCloudLogisticsJobs } from "./cloud-job-consumer.js";
import { logisticsServiceDefinition } from "./definition.js";
import { createLogisticsRefreshController } from "./logistics-schedule.js";
import { getLogisticsSettings, migrateLogistics } from "./logistics-store.js";
import type { LogisticsAutomation, ProcurementLogisticsClient } from "./logistics-types.js";
import {
  createMiaoshouOpenApiConfigFromEnv,
  createProcurementLogisticsClient,
  resolveMiaoshouSourceMode,
} from "./miaoshou-openapi.js";
import { createShopmellProductWriter } from "./shopmell-product-creation.js";

export interface LogisticsWorkerOptions extends LocalWorkerOptions {
  automation?: LogisticsAutomation;
  logisticsClient?: ProcurementLogisticsClient;
  now?: () => Date;
  pollIntervalMs?: number;
  refreshIntervalMs?: number;
  schedulerPollIntervalMs?: number;
}

export interface LogisticsWorker extends LocalWorker {
  runOnce: () => Promise<boolean>;
}

export async function createLogisticsWorker(
  options: LogisticsWorkerOptions,
): Promise<LogisticsWorker> {
  const heartbeat = await createAsyncLocalWorker(logisticsServiceDefinition, options);
  const database = await openAsyncServiceDatabase(
    logisticsServiceDefinition,
    options,
    async (openedDatabase) => {
      await migrateLogistics(openedDatabase);
    },
  );
  const now = options.now ?? (() => new Date());
  let shopmellHeadless = !resolveShopmellVisible();
  const initialSettings = await getLogisticsSettings(database, shopmellHeadless);
  shopmellHeadless = initialSettings.shopmellHeadless;

  const automation = options.automation ?? createBrowserLogisticsAutomation(
    createBrowserContextBoundary(options.dataDir),
    {
      isShopmellVisible: () => !shopmellHeadless,
      productWriter: createShopmellProductWriter(options.dataDir),
    },
  );
  const logisticsClient = options.logisticsClient ?? createProcurementLogisticsClient({
    mode: resolveMiaoshouSourceMode(),
    openApiConfig: createMiaoshouOpenApiConfigFromEnv(),
    automation,
    now,
  });
  const refreshController = createLogisticsRefreshController({
    database: () => (closed ? undefined : database),
    logisticsClient,
    automation,
    now,
    ...(options.refreshIntervalMs !== undefined ? { refreshIntervalMs: options.refreshIntervalMs } : {}),
  });

  let closed = false;
  let running = false;

  const runOnce = async () => {
    if (closed || running) return false;
    running = true;
    try {
      const settings = await getLogisticsSettings(database, shopmellHeadless).catch(() => undefined);
      if (settings) shopmellHeadless = settings.shopmellHeadless;
      return await processCloudLogisticsJobs(database, {
        dataDir: options.dataDir,
        automation,
        logisticsClient,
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

  const schedulerIntervalMs = options.schedulerPollIntervalMs
    ?? parseNonNegativeInt(process.env.LOGISTICS_SCHEDULER_POLL_INTERVAL_MS, 30_000);
  const refreshPoller = schedulerIntervalMs > 0
    ? setInterval(() => {
      if (!closed) {
        void refreshController.tick().catch(() => undefined);
      }
    }, Math.min(schedulerIntervalMs, 60_000))
    : undefined;
  refreshPoller?.unref?.();

  return {
    runOnce,
    close: async () => {
      if (closed) return;
      closed = true;
      if (polling) clearInterval(polling);
      if (refreshPoller) clearInterval(refreshPoller);
      await refreshController.close();
      await heartbeat.close();
      await database.close();
    },
  };
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}
