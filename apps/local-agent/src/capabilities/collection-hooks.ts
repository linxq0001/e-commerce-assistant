import { createHash } from "node:crypto";
import type { CollectionCapabilityHooks } from "./collection.js";
import { FatalJobError, PausedAuthError } from "../errors.js";
import { WorkerApiError } from "../worker-client.js";
import {
  CompetitorImageUnavailableError,
  enrich1688SuppliersDetails,
  search1688ByImage,
  type AlibabaSupplierCandidate,
  type CoreSizeConfig,
} from "../scrapers/alibaba-image-search.js";
import { SourceLoginRequiredError } from "../scrapers/errors.js";
import { searchSheinCompetitors } from "../scrapers/shein-search-discovery.js";
import {
  createSourceAdapters,
  type SourcePlatform,
} from "../scrapers/source-adapters.js";

function normalizeSizeConfig(
  raw: { coreSizes?: string[] | undefined; sizePattern?: string | undefined } | undefined,
): CoreSizeConfig | undefined {
  if (!raw) return undefined;
  return {
    ...(raw.coreSizes !== undefined ? { coreSizes: raw.coreSizes } : {}),
    ...(raw.sizePattern !== undefined ? { sizePattern: raw.sizePattern } : {}),
  };
}

function isSourcePlatform(value: string): value is SourcePlatform {
  return value === "1688" || value === "shein" || value === "aliexpress";
}

function isClosedBrowserError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Target page, context or browser has been closed|Browser has been closed/i.test(message);
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]!, index);
      }
    }),
  );
  return results;
}

/**
 * Creates real CloakBrowser-backed collection hooks for local-agent.
 */
export function createRealCollectionHooks(): CollectionCapabilityHooks {
  const sourceAdapters = createSourceAdapters();

  return {
    async onConnect(ctx, payload) {
      return await ctx.locks.runExclusive("browser:cloak", async () => {
        await ctx.reportProgress({ phase: "opening_profile", platform: payload.platform });
        const visible = payload.forceVisible !== false;
        const session = await ctx.browsers.acquireSession({
          profileKey: `collection-${payload.platform}`,
          provider: "cloak",
          headless: visible ? false : ctx.config.headless,
        });
        if (!session.context) {
          throw new FatalJobError("browser_context_unavailable", "CloakBrowser context is unavailable.");
        }
        const adapter = sourceAdapters[payload.platform];
        const status = await adapter.connect(session.context, {
          waitForLogin: visible,
          ...(payload.recoveryUrl !== undefined ? { recoveryUrl: payload.recoveryUrl } : {}),
        });
        if (status === "needs_login") {
          const screenshotBytes = await session.screenshot().catch(() => undefined);
          throw new PausedAuthError({
            reason: `${payload.platform} session requires manual login or verification`,
            code: "collection_login_required",
            ...(payload.recoveryUrl !== undefined ? { recoveryUrl: payload.recoveryUrl } : {}),
            ...(screenshotBytes ? { screenshotBytes } : {}),
            metadata: { platform: payload.platform },
          });
        }
        return {
          platform: payload.platform,
          status: "connected",
          verifiedAt: new Date().toISOString(),
        };
      });
    },

    async onBatchItem(ctx, item) {
      if (!isSourcePlatform(item.platform)) {
        return {
          status: "failed",
          errorCode: "unsupported_source_platform",
          errorDetail: `Unsupported source platform: ${item.platform}`,
        };
      }
      const platform = item.platform;
      const adapter = sourceAdapters[platform];

      return await ctx.locks.runExclusive("browser:cloak", async () => {
        let session = await ctx.browsers.acquireSession({
          profileKey: `collection-${platform}`,
          provider: "cloak",
          headless: ctx.config.headless,
        });
        if (!session.context) {
          throw new FatalJobError("browser_context_unavailable", "CloakBrowser context is unavailable.");
        }

        try {
          let captured;
          try {
            captured = await adapter.captureProduct(session.context, item.submittedUrl);
          } catch (error) {
            if (!isClosedBrowserError(error)) {
              throw error;
            }
            await session.close().catch(() => undefined);
            session = await ctx.browsers.acquireSession({
              profileKey: `collection-${platform}`,
              provider: "cloak",
              headless: ctx.config.headless,
            });
            if (!session.context) {
              throw new FatalJobError("browser_context_unavailable", "CloakBrowser context is unavailable.");
            }
            captured = await adapter.captureProduct(session.context, item.submittedUrl);
          }

          const sha256Of = (bytes: Uint8Array): string =>
            createHash("sha256").update(bytes).digest("hex");

          const imageHashes = captured.mediaCandidates.map((m) => sha256Of(m.body));
          const videoHashes = (captured.videoCandidates ?? []).map((v) => sha256Of(v.body));
          const evidenceHash = sha256Of(captured.rawEvidence);
          const existingMedia = ctx.workerApi.precheckMedia
            ? await ctx.workerApi
                .precheckMedia([...imageHashes, ...videoHashes, evidenceHash])
                .catch(() => ({} as Record<string, { mediaId: string }>))
            : ({} as Record<string, { mediaId: string }>);

          const uploadedImages = await mapWithConcurrency(
            captured.mediaCandidates,
            4,
            async (media, index) => {
              const hash = imageHashes[index]!;
              const hit = existingMedia[hash];
              if (hit) {
                return {
                  url: media.url,
                  role: media.role,
                  width: media.width,
                  height: media.height,
                  mimeType: media.mimeType,
                  mediaId: hit.mediaId,
                  ...(media.logicalId !== undefined ? { logicalId: media.logicalId } : {}),
                  ...(media.skcId !== undefined ? { skcId: media.skcId } : {}),
                };
              }
              const ext =
                media.mimeType === "image/png"
                  ? "png"
                  : media.mimeType === "image/webp"
                    ? "webp"
                    : "jpg";
              const uploaded = await ctx.workerApi.uploadMedia({
                bytes: media.body,
                mimeType: media.mimeType,
                filename: `image-${index + 1}.${ext}`,
                scope: "collection-media",
              });
              return {
                url: media.url,
                role: media.role,
                width: media.width,
                height: media.height,
                mimeType: media.mimeType,
                mediaId: uploaded.mediaId,
                ...(media.logicalId !== undefined ? { logicalId: media.logicalId } : {}),
                ...(media.skcId !== undefined ? { skcId: media.skcId } : {}),
              };
            },
          );

          const uploadedVideos = await mapWithConcurrency(
            captured.videoCandidates ?? [],
            2,
            async (video, index) => {
              const hash = videoHashes[index]!;
              const hit = existingMedia[hash];
              if (hit) {
                return {
                  url: video.url,
                  mimeType: video.mimeType,
                  mediaId: hit.mediaId,
                  ...(video.skcId !== undefined ? { skcId: video.skcId } : {}),
                };
              }
              const ext = video.mimeType === "video/webm" ? "webm" : "mp4";
              const uploaded = await ctx.workerApi.uploadMedia({
                bytes: video.body,
                mimeType: video.mimeType,
                filename: `video-${index + 1}.${ext}`,
                scope: "collection-video",
              });
              return {
                url: video.url,
                mimeType: video.mimeType,
                mediaId: uploaded.mediaId,
                ...(video.skcId !== undefined ? { skcId: video.skcId } : {}),
              };
            },
          );

          const evidenceUpload = existingMedia[evidenceHash]
            ?? (await ctx.workerApi.uploadMedia({
              bytes: captured.rawEvidence,
              mimeType: captured.rawEvidenceMimeType ?? "text/html; charset=utf-8",
              filename: `evidence.${captured.rawEvidenceExtension ?? "html"}`,
              scope: "collection-evidence",
            }));

          const submitted = await ctx.workerApi.submitCollectedProduct({
            itemId: item.itemId,
            platform,
            submittedUrl: item.submittedUrl,
            parserVersion: adapter.parserVersion,
            product: {
              productId: captured.productId,
              canonicalUrl: captured.canonicalUrl,
              title: captured.title,
              ...(captured.sourceCategory ? { sourceCategory: captured.sourceCategory } : {}),
              ...(captured.standardCategoryId
                ? { standardCategoryId: captured.standardCategoryId }
                : {}),
              attributes: captured.attributes,
              variants: captured.variants,
              priceCandidates: captured.priceCandidates,
              ...(captured.package ? { package: captured.package } : {}),
              mediaCandidates: uploadedImages,
              ...(uploadedVideos.length > 0 ? { videoCandidates: uploadedVideos } : {}),
              rawEvidenceMediaId: evidenceUpload.mediaId,
              ...(captured.rawEvidenceKind ? { rawEvidenceKind: captured.rawEvidenceKind } : {}),
              ...(captured.rawEvidenceMimeType
                ? { rawEvidenceMimeType: captured.rawEvidenceMimeType }
                : {}),
              ...(captured.rawEvidenceExtension
                ? { rawEvidenceExtension: captured.rawEvidenceExtension }
                : {}),
            },
          });

          return {
            status: submitted.duplicate ? "duplicate" : "succeeded",
            sourceProductId: submitted.sourceProductId,
          };
        } catch (error) {
          if (error instanceof SourceLoginRequiredError) {
            const screenshotBytes = await session.screenshot().catch(() => undefined);
            throw new PausedAuthError({
              reason: error.message,
              code: "collection_auth_challenge",
              recoveryUrl: error.url,
              ...(screenshotBytes ? { screenshotBytes } : {}),
              metadata: { platform, itemId: item.itemId },
            });
          }
          if (error instanceof PausedAuthError) {
            throw error;
          }
          if (error instanceof WorkerApiError) {
            return {
              status: "failed",
              errorCode: error.code,
              errorDetail: error.message,
            };
          }
          return {
            status: "failed",
            errorCode: "collection_capture_failed",
            errorDetail: error instanceof Error ? error.message : String(error),
          };
        }
      });
    },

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
