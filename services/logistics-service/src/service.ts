import { createAsyncLocalService, type LocalService, type LocalServiceOptions } from "@commerce/service-runtime";
import { logisticsServiceDefinition } from "./definition.js";
import {
  createLogisticsServiceExtension,
  parseLogisticsServiceMode,
  type LogisticsServiceMode,
} from "./logistics-routes.js";
import type { LogisticsAutomation, ProcurementLogisticsClient } from "./logistics-types.js";

export interface LogisticsServiceOptions extends LocalServiceOptions {
  mode?: LogisticsServiceMode;
  automation?: LogisticsAutomation;
  logisticsClient?: ProcurementLogisticsClient;
  now?: () => Date;
  refreshIntervalMs?: number;
  schedulerPollIntervalMs?: number;
}

export interface LogisticsService extends LocalService {
  tickLogisticsRefresh(): Promise<boolean>;
}

function createCloudLogisticsAutomation(): LogisticsAutomation {
  return {
    async connect() {
      return "needs_login";
    },
    async collectMiaoshou() {
      throw new Error("Local browser execution is required for Miaoshou browser collection.");
    },
  };
}

export async function createLogisticsService(options: LogisticsServiceOptions): Promise<LogisticsService> {
  const mode = options.mode ?? parseLogisticsServiceMode();
  let shopmellHeadless = true;
  let automation: LogisticsAutomation;

  if (options.automation) {
    automation = options.automation;
  } else if (mode === "cloud") {
    automation = createCloudLogisticsAutomation();
  } else {
    const [
      { createBrowserContextBoundary, createBrowserLogisticsAutomation, resolveShopmellVisible },
      { createShopmellProductWriter },
    ] = await Promise.all([
      import("./browser-automation.js"),
      import("./shopmell-product-creation.js"),
    ]);
    shopmellHeadless = !resolveShopmellVisible();
    automation = createBrowserLogisticsAutomation(
      createBrowserContextBoundary(options.dataDir),
      {
        isShopmellVisible: () => !shopmellHeadless,
        productWriter: createShopmellProductWriter(options.dataDir),
      },
    );
  }

  const now = options.now ?? (() => new Date());
  const extension = createLogisticsServiceExtension(
    automation,
    now,
    {
      mode,
      dataDir: options.dataDir,
      onShopmellHeadlessChange: (next) => {
        shopmellHeadless = next;
      },
      ...(options.logisticsClient ? { logisticsClient: options.logisticsClient } : {}),
      ...(options.refreshIntervalMs !== undefined ? { refreshIntervalMs: options.refreshIntervalMs } : {}),
    },
  );
  const service = await createAsyncLocalService(logisticsServiceDefinition, options, extension);
  const pollIntervalMs = mode === "cloud"
    ? 0
    : (options.schedulerPollIntervalMs
      ?? parseNonNegativeInt(process.env.LOGISTICS_SCHEDULER_POLL_INTERVAL_MS, 30_000));
  let closed = false;
  const poller = pollIntervalMs > 0
    ? setInterval(() => {
      if (!closed) {
        void extension.controller.tickRefresh().catch(() => undefined);
      }
    }, Math.min(pollIntervalMs, 60_000))
    : undefined;
  poller?.unref?.();
  if (pollIntervalMs > 0) {
    queueMicrotask(() => {
      if (!closed) {
        void extension.controller.tickRefresh().catch(() => undefined);
      }
    });
  }
  return {
    server: service.server,
    tickLogisticsRefresh: () => extension.controller.tickRefresh(),
    async close() {
      closed = true;
      if (poller) clearInterval(poller);
      await extension.controller.close();
      await service.close();
    },
  };
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}
