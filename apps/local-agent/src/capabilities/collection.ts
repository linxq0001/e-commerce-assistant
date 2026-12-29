import { z } from "zod";
import { FatalJobError, PausedAuthError } from "../errors.js";
import type { JobExecutionContext, JobHandlerDefinition } from "../types.js";

const sourcePlatformSchema = z.enum(["1688", "aliexpress", "shein"]);

const collectionConnectPayloadSchema = z.object({
  platform: sourcePlatformSchema,
  forceVisible: z.boolean().optional(),
  recoveryUrl: z.string().min(1).optional(),
});

const collectionBatchRunPayloadSchema = z.object({
  batchId: z.string().min(1),
  platform: sourcePlatformSchema,
  itemId: z.string().min(1).optional(),
});

const sheinSearchPayloadSchema = z.object({
  channel: z.enum(["keyword", "new_arrivals", "promotions", "bestsellers"]).default("keyword"),
  keyword: z.string().optional(),
  category: z.string().default("women_shoes"),
  categoryUrl: z.string().optional(),
  promoSlug: z.string().optional(),
  categoryId: z.string().optional(),
  sort: z.enum(["newest", "recommend", "bestselling"]).default("newest"),
  page: z.number().int().min(1).max(20).default(1),
  limit: z.number().int().min(1).max(100).default(25),
  forceCleanSession: z.boolean().optional(),
});

const alibabaImageSearchPayloadSchema = z.object({
  imageUrl: z.string().min(1),
  limit: z.number().int().min(1).max(20).default(5),
  enrichDetails: z.boolean().default(true),
  maxDetailEnrich: z.number().int().min(0).max(5).optional(),
  sizeConfig: z
    .object({
      coreSizes: z.array(z.string()).optional(),
      sizePattern: z.string().optional(),
    })
    .optional(),
  bypassCache: z.boolean().optional(),
});

const alibabaEnrichDetailsPayloadSchema = z.object({
  candidates: z.array(z.record(z.string(), z.unknown())).min(1).max(5),
  sizeConfig: z
    .object({
      coreSizes: z.array(z.string()).optional(),
      sizePattern: z.string().optional(),
    })
    .optional(),
  bypassCache: z.boolean().optional(),
});

const DEFAULT_PLATFORM_HOSTS: Record<z.infer<typeof sourcePlatformSchema>, string> = {
  "1688": "www.1688.com",
  aliexpress: "www.aliexpress.com",
  shein: "us.shein.com",
};

function buildDefaultPlatformUrl(platform: z.infer<typeof sourcePlatformSchema>): string {
  return `https://${DEFAULT_PLATFORM_HOSTS[platform]}/`;
}

function isAuthChallengeUrl(url: string, title: string): boolean {
  const combined = `${url} ${title}`.toLowerCase();
  return (
    combined.includes("login")
    || combined.includes("captcha")
    || combined.includes("verify")
    || combined.includes("punish")
    || combined.includes("baxia")
  );
}

export interface CollectionCapabilityHooks {
  onConnect?: (
    ctx: JobExecutionContext,
    payload: z.infer<typeof collectionConnectPayloadSchema>,
  ) => Promise<Record<string, unknown>>;
  onBatchItem?: (
    ctx: JobExecutionContext,
    item: { itemId: string; platform: string; canonicalUrl: string; submittedUrl: string },
  ) => Promise<{
    status: "succeeded" | "duplicate" | "failed" | "needs_login";
    sourceProductId?: string;
    errorCode?: string;
    errorDetail?: string;
  }>;
  onSheinSearch?: (
    ctx: JobExecutionContext,
    payload: z.infer<typeof sheinSearchPayloadSchema>,
  ) => Promise<Record<string, unknown>>;
  on1688ImageSearch?: (
    ctx: JobExecutionContext,
    payload: z.infer<typeof alibabaImageSearchPayloadSchema>,
  ) => Promise<Record<string, unknown>>;
  on1688EnrichDetails?: (
    ctx: JobExecutionContext,
    payload: z.infer<typeof alibabaEnrichDetailsPayloadSchema>,
  ) => Promise<Record<string, unknown>>;
}

export function createCollectionHandlers(
  hooks: CollectionCapabilityHooks = {},
): JobHandlerDefinition[] {
  const connectHandler: JobHandlerDefinition = {
    type: "collection.connect",
    capabilities: ["1688", "aliexpress", "shein"],
    async execute(ctx) {
      const payload = collectionConnectPayloadSchema.parse(ctx.job.payload);
      return await ctx.locks.runExclusive(`profile:collection:${payload.platform}`, async () => {
        if (hooks.onConnect) {
          return await hooks.onConnect(ctx, payload);
        }
        await ctx.reportProgress({ phase: "opening_profile", platform: payload.platform });
        const session = await ctx.browsers.acquireSession({
          profileKey: `collection-${payload.platform}`,
          provider: payload.platform === "shein" ? "cloak" : "playwright",
          headless: payload.forceVisible !== false ? false : ctx.config.headless,
        });
        const targetUrl = payload.recoveryUrl ?? buildDefaultPlatformUrl(payload.platform);
        const nav = await session.openUrl(targetUrl);
        if (isAuthChallengeUrl(nav.finalUrl, nav.title)) {
          const screenshotBytes = await session.screenshot().catch(() => undefined);
          throw new PausedAuthError({
            reason: `${payload.platform} session requires manual login or verification`,
            code: "collection_login_required",
            recoveryUrl: nav.finalUrl,
            ...(screenshotBytes ? { screenshotBytes } : {}),
            metadata: { platform: payload.platform, title: nav.title },
          });
        }
        return {
          platform: payload.platform,
          status: "connected",
          finalUrl: nav.finalUrl,
          title: nav.title,
          verifiedAt: new Date().toISOString(),
        };
      });
    },
  };

  const batchRunHandler: JobHandlerDefinition = {
    type: "collection.batch.run",
    capabilities: ["1688", "aliexpress", "shein"],
    async execute(ctx) {
      const payload = collectionBatchRunPayloadSchema.parse(ctx.job.payload);
      return await ctx.locks.runExclusive(`profile:collection:${payload.platform}`, async () => {
        const batch = await ctx.workerApi.getCollectionBatch(payload.batchId);
        const targetItems = batch.items.filter(
          (item) =>
            item.platform === payload.platform
            && (payload.itemId ? item.itemId === payload.itemId : item.status === "queued"),
        );

        const checkpointMeta = ctx.job.checkpoint?.metadata ?? {};
        const completedIds = new Set<string>(
          Array.isArray(checkpointMeta.completedItemIds)
            ? checkpointMeta.completedItemIds.filter((v): v is string => typeof v === "string")
            : [],
        );

        const itemResults: Array<{
          itemId: string;
          status: "succeeded" | "duplicate" | "failed" | "needs_login";
          sourceProductId?: string;
          errorCode?: string;
          errorDetail?: string;
        }> = [];

        const session = hooks.onBatchItem
          ? null
          : await ctx.browsers.acquireSession({
              profileKey: `collection-${payload.platform}`,
              provider: payload.platform === "shein" ? "cloak" : "playwright",
              headless: ctx.config.headless,
            });

        for (let idx = 0; idx < targetItems.length; idx += 1) {
          const item = targetItems[idx]!;
          if (completedIds.has(item.itemId)) {
            continue;
          }
          await ctx.reportProgress({
            phase: "collecting_item",
            batchId: payload.batchId,
            platform: payload.platform,
            itemId: item.itemId,
            processed: idx,
            total: targetItems.length,
          });

          if (hooks.onBatchItem) {
            try {
              const outcome = await hooks.onBatchItem(ctx, item);
              itemResults.push({ itemId: item.itemId, ...outcome });
              if (outcome.status === "succeeded" || outcome.status === "duplicate") {
                completedIds.add(item.itemId);
              }
            } catch (error) {
              if (error instanceof PausedAuthError) {
                throw new PausedAuthError({
                  reason: error.reason,
                  code: error.code,
                  ...(error.challenge ? { challenge: error.challenge } : {}),
                  ...(error.recoveryUrl ? { recoveryUrl: error.recoveryUrl } : {}),
                  ...(error.screenshotBytes ? { screenshotBytes: error.screenshotBytes } : {}),
                  screenshotMimeType: error.screenshotMimeType,
                  screenshotFilename: error.screenshotFilename,
                  metadata: {
                    ...(error.metadata ?? {}),
                    batchId: payload.batchId,
                    platform: payload.platform,
                    pausedItemId: item.itemId,
                    completedItemIds: Array.from(completedIds),
                  },
                });
              }
              throw error;
            }
            continue;
          }

          if (!session) {
            throw new FatalJobError("browser_session_missing", "Browser session unavailable.");
          }
          const nav = await session.openUrl(item.canonicalUrl);
          if (isAuthChallengeUrl(nav.finalUrl, nav.title)) {
            const screenshotBytes = await session.screenshot().catch(() => undefined);
            throw new PausedAuthError({
              reason: `${payload.platform} anti-bot or login challenge encountered during batch collection`,
              code: "collection_auth_challenge",
              recoveryUrl: nav.finalUrl,
              ...(screenshotBytes ? { screenshotBytes } : {}),
              metadata: {
                batchId: payload.batchId,
                platform: payload.platform,
                pausedItemId: item.itemId,
                completedItemIds: Array.from(completedIds),
              },
            });
          }
          completedIds.add(item.itemId);
          itemResults.push({
            itemId: item.itemId,
            status: "succeeded",
          });
        }

        const hasFailed = itemResults.some((item) => item.status === "failed");
        const hasSucceeded = itemResults.some(
          (item) => item.status === "succeeded" || item.status === "duplicate",
        );
        const batchStatus = hasFailed
          ? hasSucceeded
            ? "completed_with_errors"
            : "failed"
          : "succeeded";

        return {
          batchId: payload.batchId,
          platform: payload.platform,
          batchStatus,
          processedCount: itemResults.length,
          items: itemResults,
        };
      });
    },
  };

  const sheinSearchHandler: JobHandlerDefinition = {
    type: "collection.discovery.shein_search",
    capabilities: ["shein"],
    async execute(ctx) {
      const payload = sheinSearchPayloadSchema.parse(ctx.job.payload);
      return await ctx.locks.runExclusive("profile:collection:shein", async () => {
        if (hooks.onSheinSearch) {
          return await hooks.onSheinSearch(ctx, payload);
        }
        await ctx.reportProgress({
          phase: "shein_discovery",
          channel: payload.channel,
          category: payload.category,
        });
        const session = await ctx.browsers.acquireSession({
          profileKey: payload.forceCleanSession ? "collection-shein-clean" : "collection-shein",
          provider: "cloak",
          headless: ctx.config.headless,
        });
        const targetUrl = payload.categoryUrl ?? buildDefaultPlatformUrl("shein");
        const nav = await session.openUrl(targetUrl);
        if (isAuthChallengeUrl(nav.finalUrl, nav.title)) {
          const screenshotBytes = await session.screenshot().catch(() => undefined);
          throw new PausedAuthError({
            reason: "SHEIN discovery requires captcha verification",
            code: "shein_captcha_required",
            recoveryUrl: nav.finalUrl,
            ...(screenshotBytes ? { screenshotBytes } : {}),
            metadata: { channel: payload.channel, keyword: payload.keyword ?? null },
          });
        }
        return {
          channel: payload.channel,
          category: payload.category,
          keyword: payload.keyword ?? null,
          finalUrl: nav.finalUrl,
          items: [],
        };
      });
    },
  };

  const imageSearch1688Handler: JobHandlerDefinition = {
    type: "collection.discovery.1688_image_search",
    capabilities: ["1688"],
    async execute(ctx) {
      const payload = alibabaImageSearchPayloadSchema.parse(ctx.job.payload);
      return await ctx.locks.runExclusive("profile:collection:1688", async () => {
        if (hooks.on1688ImageSearch) {
          return await hooks.on1688ImageSearch(ctx, payload);
        }
        await ctx.reportProgress({ phase: "1688_image_search", imageUrl: payload.imageUrl });
        const session = await ctx.browsers.acquireSession({
          profileKey: "collection-1688",
          provider: "playwright",
          headless: ctx.config.headless,
        });
        const nav = await session.openUrl(buildDefaultPlatformUrl("1688"));
        if (isAuthChallengeUrl(nav.finalUrl, nav.title)) {
          const screenshotBytes = await session.screenshot().catch(() => undefined);
          throw new PausedAuthError({
            reason: "1688 image search requires login or slider verification",
            code: "1688_auth_required",
            recoveryUrl: nav.finalUrl,
            ...(screenshotBytes ? { screenshotBytes } : {}),
            metadata: { imageUrl: payload.imageUrl },
          });
        }
        return {
          imageUrl: payload.imageUrl,
          limit: payload.limit,
          items: [],
        };
      });
    },
  };

  const enrich1688Handler: JobHandlerDefinition = {
    type: "collection.discovery.1688_enrich_details",
    capabilities: ["1688"],
    async execute(ctx) {
      const payload = alibabaEnrichDetailsPayloadSchema.parse(ctx.job.payload);
      return await ctx.locks.runExclusive("profile:collection:1688", async () => {
        if (hooks.on1688EnrichDetails) {
          return await hooks.on1688EnrichDetails(ctx, payload);
        }
        await ctx.reportProgress({
          phase: "1688_enrich_details",
          candidateCount: payload.candidates.length,
        });
        const session = await ctx.browsers.acquireSession({
          profileKey: "collection-1688",
          provider: "playwright",
          headless: ctx.config.headless,
        });
        const nav = await session.openUrl(buildDefaultPlatformUrl("1688"));
        if (isAuthChallengeUrl(nav.finalUrl, nav.title)) {
          const screenshotBytes = await session.screenshot().catch(() => undefined);
          throw new PausedAuthError({
            reason: "1688 detail enrichment requires login or slider verification",
            code: "1688_auth_required",
            recoveryUrl: nav.finalUrl,
            ...(screenshotBytes ? { screenshotBytes } : {}),
          });
        }
        return {
          items: payload.candidates,
          warnings: [],
        };
      });
    },
  };

  return [
    connectHandler,
    batchRunHandler,
    sheinSearchHandler,
    imageSearch1688Handler,
    enrich1688Handler,
  ];
}
