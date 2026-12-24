import { z } from "zod";
import { PausedAuthError } from "../errors.js";
import type { JobExecutionContext, JobHandlerDefinition } from "../types.js";

const connectSystemPayloadSchema = z.object({
  system: z.enum(["miaoshou", "shopmell"]),
});

const syncRunPayloadSchema = z.object({
  runId: z.string().min(1),
  startFromNodeKey: z.string().optional(),
});

const importInboundPayloadSchema = z.object({
  exportId: z.string().min(1),
});

const bindRunPayloadSchema = z.object({
  bindId: z.string().min(1),
  exportId: z.string().optional(),
  orderNos: z.array(z.string()).default([]),
});

const refreshRunPayloadSchema = z.object({
  refreshId: z.string().min(1),
});

export interface LogisticsCapabilityHooks {
  onConnectSystem?: (
    ctx: JobExecutionContext,
    payload: z.infer<typeof connectSystemPayloadSchema>,
  ) => Promise<Record<string, unknown>>;
  onSyncRun?: (
    ctx: JobExecutionContext,
    payload: z.infer<typeof syncRunPayloadSchema>,
  ) => Promise<Record<string, unknown>>;
  onImportInbound?: (
    ctx: JobExecutionContext,
    payload: z.infer<typeof importInboundPayloadSchema>,
  ) => Promise<Record<string, unknown>>;
  onBindRun?: (
    ctx: JobExecutionContext,
    payload: z.infer<typeof bindRunPayloadSchema>,
  ) => Promise<Record<string, unknown>>;
  onRefreshRun?: (
    ctx: JobExecutionContext,
    payload: z.infer<typeof refreshRunPayloadSchema>,
  ) => Promise<Record<string, unknown>>;
}

const SHOPMELL_LOCK_KEY = "profile:logistics:shopmell";

export function createLogisticsHandlers(
  hooks: LogisticsCapabilityHooks = {},
): JobHandlerDefinition[] {
  const connectSystemHandler: JobHandlerDefinition = {
    type: "logistics.connect_system",
    capabilities: ["shopmell"],
    async execute(ctx) {
      const payload = connectSystemPayloadSchema.parse(ctx.job.payload);
      return await ctx.locks.runExclusive(SHOPMELL_LOCK_KEY, async () => {
        if (hooks.onConnectSystem) {
          return await hooks.onConnectSystem(ctx, payload);
        }
        await ctx.reportProgress({ phase: "connecting_logistics_system", system: payload.system });
        const session = await ctx.browsers.acquireSession({
          profileKey: `logistics-${payload.system}`,
          provider: "playwright",
          headless: ctx.config.headless,
        });
        return {
          system: payload.system,
          status: "connected",
          profileDir: session.profileDir,
          verifiedAt: new Date().toISOString(),
        };
      });
    },
  };

  const syncRunHandler: JobHandlerDefinition = {
    type: "logistics.sync_run",
    capabilities: ["shopmell"],
    async execute(ctx) {
      const payload = syncRunPayloadSchema.parse(ctx.job.payload);
      return await ctx.locks.runExclusive(SHOPMELL_LOCK_KEY, async () => {
        if (hooks.onSyncRun) {
          return await hooks.onSyncRun(ctx, payload);
        }
        await ctx.reportProgress({
          phase: "logistics_sync_run",
          runId: payload.runId,
          ...(payload.startFromNodeKey ? { startFromNodeKey: payload.startFromNodeKey } : {}),
        });
        await ctx.browsers.acquireSession({
          profileKey: "logistics-shopmell",
          provider: "playwright",
          headless: ctx.config.headless,
        });
        return {
          runId: payload.runId,
          status: "completed",
          sourceCount: 0,
          linkedCount: 0,
          updatedCount: 0,
          unchangedCount: 0,
          pendingCount: 0,
          errorCount: 0,
        };
      });
    },
  };

  const importInboundHandler: JobHandlerDefinition = {
    type: "logistics.import_inbound",
    capabilities: ["shopmell"],
    async execute(ctx) {
      const payload = importInboundPayloadSchema.parse(ctx.job.payload);
      return await ctx.locks.runExclusive(SHOPMELL_LOCK_KEY, async () => {
        if (hooks.onImportInbound) {
          return await hooks.onImportInbound(ctx, payload);
        }
        const inboundExport = await ctx.workerApi.getLogisticsInboundExport(payload.exportId);
        await ctx.reportProgress({
          phase: "importing_inbound_export",
          exportId: payload.exportId,
          fileName: inboundExport.fileName,
          rowCount: inboundExport.rowCount,
        });
        const session = await ctx.browsers.acquireSession({
          profileKey: "logistics-shopmell",
          provider: "playwright",
          headless: ctx.config.headless,
        });
        if (!session.profileDir) {
          throw new PausedAuthError({
            reason: "ShopMell session requires manual login before importing inbound export",
            code: "shopmell_login_required",
            metadata: { exportId: payload.exportId },
          });
        }
        return {
          exportId: payload.exportId,
          importStatus: "imported",
          detail: `Imported ${inboundExport.rowCount} rows from ${inboundExport.fileName}`,
          rowCount: inboundExport.rowCount,
        };
      });
    },
  };

  const bindRunHandler: JobHandlerDefinition = {
    type: "logistics.bind_run",
    capabilities: ["shopmell"],
    async execute(ctx) {
      const payload = bindRunPayloadSchema.parse(ctx.job.payload);
      return await ctx.locks.runExclusive(SHOPMELL_LOCK_KEY, async () => {
        if (hooks.onBindRun) {
          return await hooks.onBindRun(ctx, payload);
        }
        await ctx.reportProgress({
          phase: "binding_shopmell_products",
          bindId: payload.bindId,
          orderCount: payload.orderNos.length,
        });
        await ctx.browsers.acquireSession({
          profileKey: "logistics-shopmell",
          provider: "playwright",
          headless: ctx.config.headless,
        });
        return {
          bindId: payload.bindId,
          status: "completed",
          items: [],
          orderCount: payload.orderNos.length,
        };
      });
    },
  };

  const refreshRunHandler: JobHandlerDefinition = {
    type: "logistics.refresh_run",
    capabilities: ["shopmell"],
    async execute(ctx) {
      const payload = refreshRunPayloadSchema.parse(ctx.job.payload);
      return await ctx.locks.runExclusive(SHOPMELL_LOCK_KEY, async () => {
        if (hooks.onRefreshRun) {
          return await hooks.onRefreshRun(ctx, payload);
        }
        await ctx.reportProgress({
          phase: "refreshing_shopmell_logistics",
          refreshId: payload.refreshId,
        });
        await ctx.browsers.acquireSession({
          profileKey: "logistics-shopmell",
          provider: "playwright",
          headless: ctx.config.headless,
        });
        return {
          refreshId: payload.refreshId,
          status: "completed",
          checkedExportCount: 0,
          checkedOrderCount: 0,
          updatedOrderCount: 0,
          shopmellUpdatedCount: 0,
          errorCount: 0,
        };
      });
    },
  };

  return [
    connectSystemHandler,
    syncRunHandler,
    importInboundHandler,
    bindRunHandler,
    refreshRunHandler,
  ];
}
