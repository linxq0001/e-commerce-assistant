import { z } from "zod";
import { FatalJobError, PausedAuthError } from "../errors.js";
import type { JobHandlerDefinition } from "../types.js";

const storeConnectPayloadSchema = z.object({
  storeId: z.string().min(1),
  platform: z.string().optional(),
  platformStoreId: z.string().optional(),
  recoveryId: z.string().optional(),
  proxyUrl: z.string().optional(),
  externalStoreId: z.string().optional(),
  externalStoreName: z.string().optional(),
});

const storeOpenPublishingPayloadSchema = z.object({
  storeId: z.string().min(1),
  title: z.string().min(1),
  platform: z.string().optional(),
  platformStoreId: z.string().optional(),
  proxyUrl: z.string().optional(),
  externalStoreId: z.string().optional(),
  externalStoreName: z.string().optional(),
});

const storeConfirmAuthPayloadSchema = z.object({
  storeId: z.string().min(1),
  challengeId: z.string().min(1),
  platform: z.string().optional(),
  platformStoreId: z.string().optional(),
  externalStoreId: z.string().optional(),
  externalStoreName: z.string().optional(),
});

const storeMarketAnalysisPayloadSchema = z.object({
  storeId: z.string().min(1),
  mode: z.enum(["keywords", "trending_products"]).optional(),
  analysisKind: z.enum(["keywords", "trending_products"]).optional(),
  query: z.record(z.string(), z.unknown()).default({}),
  externalStoreId: z.string().optional(),
  externalStoreName: z.string().optional(),
});

const storeProductAnalyticsPayloadSchema = z.object({
  storeId: z.string().min(1),
  storeName: z.string().optional(),
  externalStoreId: z.string().optional(),
  externalStoreName: z.string().optional(),
  dateUs: z.iso.date().optional(),
  maxPages: z.number().int().min(1).max(40).optional(),
});

function resolveStoreLockKey(storeId: string, externalStoreId?: string): string {
  return externalStoreId ? `store:ziniao:${externalStoreId}` : `store:${storeId}`;
}

export function createStoreHandlers(): JobHandlerDefinition[] {
  const connectOrRecover = async (
    ctx: Parameters<JobHandlerDefinition["execute"]>[0],
    isRecovery: boolean,
  ): Promise<Record<string, unknown>> => {
    const payload = storeConnectPayloadSchema.parse(ctx.job.payload);
    const lockKey = resolveStoreLockKey(payload.storeId, payload.externalStoreId);

    return await ctx.locks.runExclusive(lockKey, async () => {
      await ctx.reportProgress({
        phase: isRecovery ? "store_connection_recovery" : "store_connect",
        storeId: payload.storeId,
        capability: ctx.job.capability,
      });

      if (ctx.job.capability === "ziniao") {
        const externalStoreId = payload.externalStoreId ?? payload.storeId;
        const result = isRecovery
          ? await ctx.ziniao.verifyStoreConnection({
              externalStoreId,
              storeId: payload.storeId,
            })
          : await ctx.ziniao.openStore({
              externalStoreId,
              storeId: payload.storeId,
              ...(payload.externalStoreName ? { externalStoreName: payload.externalStoreName } : {}),
            });

        if (!result.connected) {
          throw new PausedAuthError({
            reason: `Ziniao store ${payload.externalStoreName ?? externalStoreId} requires manual login`,
            code: result.detailCode ?? "ziniao_login_required",
            metadata: {
              storeId: payload.storeId,
              externalStoreId,
              ...(payload.recoveryId ? { recoveryId: payload.recoveryId } : {}),
            },
          });
        }

        return {
          storeId: payload.storeId,
          externalStoreId,
          status: "connected",
          ...(result.cdpUrl ? { cdpUrl: result.cdpUrl } : {}),
          verifiedAt: new Date().toISOString(),
        };
      }

      const session = await ctx.browsers.acquireSession({
        profileKey: `store-${payload.storeId}`,
        provider: "cloak",
        ...(payload.proxyUrl ? { proxyUrl: payload.proxyUrl } : {}),
        headless: ctx.config.headless,
      });
      return {
        storeId: payload.storeId,
        profileDir: session.profileDir,
        status: "connected",
        verifiedAt: new Date().toISOString(),
      };
    });
  };

  const storeConnectHandler: JobHandlerDefinition = {
    type: "store.connect",
    capabilities: ["ziniao", "cloak"],
    execute: (ctx) => connectOrRecover(ctx, false),
  };

  const storeRecoveryHandler: JobHandlerDefinition = {
    type: "store.connection.recovery",
    capabilities: ["ziniao", "cloak"],
    execute: (ctx) => connectOrRecover(ctx, true),
  };

  const openPublishingPageHandler: JobHandlerDefinition = {
    type: "store.open_publishing_page",
    capabilities: ["ziniao", "cloak"],
    async execute(ctx) {
      const payload = storeOpenPublishingPayloadSchema.parse(ctx.job.payload);
      const lockKey = resolveStoreLockKey(payload.storeId, payload.externalStoreId);
      return await ctx.locks.runExclusive(lockKey, async () => {
        await ctx.reportProgress({
          phase: "opening_publishing_page",
          storeId: payload.storeId,
          title: payload.title,
        });
        if (ctx.job.capability === "ziniao") {
          const externalStoreId = payload.externalStoreId ?? payload.storeId;
          const result = await ctx.ziniao.openPublishingPage({
            externalStoreId,
            storeId: payload.storeId,
            title: payload.title,
          });
          if (!result.opened) {
            throw new FatalJobError(
              result.detailCode ?? "open_publishing_page_failed",
              `Failed to open publishing page for store ${payload.storeId}.`,
            );
          }
          return {
            storeId: payload.storeId,
            opened: true,
            ...(result.url ? { url: result.url } : {}),
          };
        }

        const session = await ctx.browsers.acquireSession({
          profileKey: `store-${payload.storeId}`,
          provider: "cloak",
          ...(payload.proxyUrl ? { proxyUrl: payload.proxyUrl } : {}),
          headless: false,
        });
        return {
          storeId: payload.storeId,
          opened: true,
          profileDir: session.profileDir,
        };
      });
    },
  };

  const confirmAuthHandler: JobHandlerDefinition = {
    type: "store.confirm_authorization",
    capabilities: ["ziniao", "cloak"],
    async execute(ctx) {
      const payload = storeConfirmAuthPayloadSchema.parse(ctx.job.payload);
      const lockKey = resolveStoreLockKey(payload.storeId, payload.externalStoreId);
      return await ctx.locks.runExclusive(lockKey, async () => {
        await ctx.reportProgress({
          phase: "confirming_authorization",
          storeId: payload.storeId,
          challengeId: payload.challengeId,
        });
        if (ctx.job.capability === "ziniao") {
          const externalStoreId = payload.externalStoreId ?? payload.storeId;
          const result = await ctx.ziniao.confirmAuthorization({
            externalStoreId,
            storeId: payload.storeId,
            challengeId: payload.challengeId,
          });
          return {
            storeId: payload.storeId,
            challengeId: payload.challengeId,
            confirmed: result.confirmed,
            ...(result.detailCode ? { detailCode: result.detailCode } : {}),
          };
        }
        return {
          storeId: payload.storeId,
          challengeId: payload.challengeId,
          confirmed: true,
        };
      });
    },
  };

  const marketAnalysisHandler: JobHandlerDefinition = {
    type: "store.market_analysis",
    capabilities: ["ziniao", "cloak"],
    async execute(ctx) {
      const payload = storeMarketAnalysisPayloadSchema.parse(ctx.job.payload);
      const mode = payload.mode ?? payload.analysisKind ?? "keywords";
      const lockKey = resolveStoreLockKey(payload.storeId, payload.externalStoreId);
      return await ctx.locks.runExclusive(lockKey, async () => {
        await ctx.reportProgress({
          phase: "market_analysis",
          storeId: payload.storeId,
          mode,
        });
        const externalStoreId = payload.externalStoreId ?? payload.storeId;
        const analysis = await ctx.ziniao.runMarketAnalysis({
          externalStoreId,
          storeId: payload.storeId,
          mode,
          query: payload.query,
        });
        return {
          storeId: payload.storeId,
          mode,
          collectedAt: new Date().toISOString(),
          ...analysis,
        };
      });
    },
  };

  const productAnalyticsHandler: JobHandlerDefinition = {
    type: "store.product_analytics",
    capabilities: ["ziniao"],
    async execute(ctx) {
      const payload = storeProductAnalyticsPayloadSchema.parse(ctx.job.payload);
      const lockKey = resolveStoreLockKey(payload.storeId, payload.externalStoreId);
      return await ctx.locks.runExclusive(lockKey, async () => {
        await ctx.reportProgress({
          phase: "product_analytics",
          storeId: payload.storeId,
        });
        if (!ctx.ziniao.runProductAnalytics) {
          throw new FatalJobError(
            "product_analytics_unsupported",
            "Current Ziniao bridge does not support product analytics collection.",
          );
        }
        const externalStoreId = payload.externalStoreId ?? payload.storeId;
        const analytics = await ctx.ziniao.runProductAnalytics({
          externalStoreId,
          storeId: payload.storeId,
          ...(payload.dateUs ? { dateUs: payload.dateUs } : {}),
          ...(payload.maxPages !== undefined ? { maxPages: payload.maxPages } : {}),
        });
        if (analytics.needsLogin) {
          throw new PausedAuthError({
            reason: `Ziniao store ${payload.externalStoreName ?? payload.storeName ?? externalStoreId} requires manual login`,
            code: "ziniao_login_required",
            metadata: {
              storeId: payload.storeId,
              externalStoreId,
            },
          });
        }
        if (payload.dateUs && (analytics.dateUs !== payload.dateUs || analytics.period7dEnd !== payload.dateUs
          || analytics.siteUsed !== "shein-us" || !analytics.items.length
          || Date.parse(payload.dateUs) - Date.parse(analytics.period7dStart) !== 6 * 86400000)) {
          throw new FatalJobError("traffic_incomplete", "美西目标日流量未就绪或窗口不完整，请稍后重试。");
        }
        return {
          storeId: payload.storeId,
          ...(payload.storeName ? { storeName: payload.storeName } : {}),
          externalStoreId,
          dateUs: analytics.dateUs,
          period7dStart: analytics.period7dStart,
          period7dEnd: analytics.period7dEnd,
          siteUsed: analytics.siteUsed,
          totalSkcs: analytics.totalSkcs,
          pageCounts: analytics.pageCounts,
          collectedAt: new Date().toISOString(),
          items: analytics.items,
        };
      });
    },
  };

  return [
    storeConnectHandler,
    storeRecoveryHandler,
    openPublishingPageHandler,
    confirmAuthHandler,
    marketAnalysisHandler,
    productAnalyticsHandler,
  ];
}
