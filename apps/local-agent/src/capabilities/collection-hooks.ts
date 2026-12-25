import type { CollectionCapabilityHooks } from "./collection.js";
import { FatalJobError, PausedAuthError } from "../errors.js";
import {
  CompetitorImageUnavailableError,
  enrich1688SuppliersDetails,
  search1688ByImage,
  type AlibabaSupplierCandidate,
  type CoreSizeConfig,
} from "../scrapers/alibaba-image-search.js";
import { SourceLoginRequiredError } from "../scrapers/errors.js";
import { searchSheinCompetitors } from "../scrapers/shein-search-discovery.js";

function normalizeSizeConfig(
  raw: { coreSizes?: string[] | undefined; sizePattern?: string | undefined } | undefined,
): CoreSizeConfig | undefined {
  if (!raw) return undefined;
  return {
    ...(raw.coreSizes !== undefined ? { coreSizes: raw.coreSizes } : {}),
    ...(raw.sizePattern !== undefined ? { sizePattern: raw.sizePattern } : {}),
  };
}

/**
 * Creates real CloakBrowser-backed collection discovery hooks for local-agent.
 */
export function createRealCollectionHooks(): CollectionCapabilityHooks {
  return {
    async onSheinSearch(ctx, payload) {
      return await ctx.locks.runExclusive("browser:cloak", async () => {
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
        if (!session.context) {
          throw new FatalJobError("browser_context_unavailable", "CloakBrowser context is unavailable.");
        }
        try {
          const items = await searchSheinCompetitors(session.context, {
            channel: payload.channel,
            category: payload.category,
            sort: payload.sort,
            page: payload.page,
            limit: payload.limit,
            ...(payload.keyword !== undefined ? { keyword: payload.keyword } : {}),
            ...(payload.categoryUrl !== undefined ? { categoryUrl: payload.categoryUrl } : {}),
            ...(payload.promoSlug !== undefined ? { promoSlug: payload.promoSlug } : {}),
            ...(payload.categoryId !== undefined ? { categoryId: payload.categoryId } : {}),
            ...(payload.forceCleanSession !== undefined
              ? { forceCleanSession: payload.forceCleanSession }
              : {}),
          });
          return {
            channel: payload.channel,
            category: payload.category,
            keyword: payload.keyword ?? null,
            items,
          };
        } catch (error) {
          if (error instanceof SourceLoginRequiredError) {
            const screenshotBytes = await session.screenshot().catch(() => undefined);
            throw new PausedAuthError({
              reason: error.message,
              code: "shein_captcha_required",
              recoveryUrl: error.url,
              ...(screenshotBytes ? { screenshotBytes } : {}),
              metadata: { channel: payload.channel, keyword: payload.keyword ?? null },
            });
          }
          throw error;
        }
      });
    },

    async on1688ImageSearch(ctx, payload) {
      return await ctx.locks.runExclusive("browser:cloak", async () => {
        await ctx.reportProgress({
          phase: "1688_image_search",
          imageUrl: payload.imageUrl,
        });
        const session = await ctx.browsers.acquireSession({
          profileKey: "collection-1688",
          provider: "cloak",
          headless: ctx.config.headless,
        });
        if (!session.context) {
          throw new FatalJobError("browser_context_unavailable", "CloakBrowser context is unavailable.");
        }
        try {
          const sizeConfig = normalizeSizeConfig(payload.sizeConfig);
          const items = await search1688ByImage(session.context, {
            imageUrl: payload.imageUrl,
            limit: payload.limit,
            enrichDetails: payload.enrichDetails,
            ...(payload.maxDetailEnrich !== undefined
              ? { maxDetailEnrich: payload.maxDetailEnrich }
              : {}),
            ...(sizeConfig !== undefined ? { sizeConfig } : {}),
            ...(payload.bypassCache !== undefined ? { bypassCache: payload.bypassCache } : {}),
          });
          return {
            imageUrl: payload.imageUrl,
            limit: payload.limit,
            items,
          };
        } catch (error) {
          if (error instanceof SourceLoginRequiredError) {
            const screenshotBytes = await session.screenshot().catch(() => undefined);
            throw new PausedAuthError({
              reason: error.message,
              code: "1688_auth_required",
              recoveryUrl: error.url,
              ...(screenshotBytes ? { screenshotBytes } : {}),
              metadata: { imageUrl: payload.imageUrl },
            });
          }
          if (error instanceof CompetitorImageUnavailableError) {
            throw new FatalJobError("competitor_image_unavailable", error.message);
          }
          throw error;
        }
      });
    },

    async on1688EnrichDetails(ctx, payload) {
      return await ctx.locks.runExclusive("browser:cloak", async () => {
        await ctx.reportProgress({
          phase: "1688_enrich_details",
          candidateCount: payload.candidates.length,
        });
        const session = await ctx.browsers.acquireSession({
          profileKey: "collection-1688",
          provider: "cloak",
          headless: ctx.config.headless,
        });
        if (!session.context) {
          throw new FatalJobError("browser_context_unavailable", "CloakBrowser context is unavailable.");
        }
        try {
          const sizeConfig = normalizeSizeConfig(payload.sizeConfig);
          const result = await enrich1688SuppliersDetails(
            session.context,
            payload.candidates as unknown as AlibabaSupplierCandidate[],
            {
              ...(sizeConfig !== undefined ? { sizeConfig } : {}),
              ...(payload.bypassCache !== undefined ? { bypassCache: payload.bypassCache } : {}),
            },
          );
          return result as unknown as Record<string, unknown>;
        } catch (error) {
          if (error instanceof SourceLoginRequiredError) {
            const screenshotBytes = await session.screenshot().catch(() => undefined);
            throw new PausedAuthError({
              reason: error.message,
              code: "1688_auth_required",
              recoveryUrl: error.url,
              ...(screenshotBytes ? { screenshotBytes } : {}),
            });
          }
          throw error;
        }
      });
    },
  };
}
