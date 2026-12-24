import { timingSafeEqual } from "node:crypto";
import { enqueuePersistedJob, sendJson, sendProblem, type AsyncLocalServiceExtension } from "@commerce/service-runtime";
import { CLOUD_COLLECTION_CONNECT_JOB_KIND } from "./cloud-job-consumer.js";
import { SourceLoginRequiredError, sourcePlatforms, type SourcePlatform } from "./browser-session.js";
import {
  connectCollectionSource,
  listCollectionConnections,
  migrateCollectionConnections,
  withCollectionProfile,
  type CollectionConnectionDependencies,
} from "./collection-connections.js";
import {
  applyCached1688Detail,
  enrich1688SuppliersDetails,
  read1688DetailCacheBatch,
  read1688ImageSearchCache,
  search1688ByImage,
  CompetitorImageUnavailableError,
  type AlibabaSupplierCandidate,
  type CoreSizeConfig,
} from "./alibaba-image-search.js";
import { searchSheinCompetitors, type SheinDiscoveryChannel } from "./shein-search-discovery.js";
import {
  cancelCollectionItem,
  CollectionRequestError,
  createCollectionBatch,
  getCollectionBatch,
  getCollectionBatches,
  listCollectionBatches,
  migrateCollectionStore,
  retryCollectionItem,
} from "./collection-store.js";
import {
  getSharedProduct,
  getSharedProductResource,
  listSharedProducts,
  listSharedProductSummaries,
} from "./shared-product-store.js";
import {
  CollectionValidationError,
  readOrFetchCollectedResource,
  writeCollectedMediaBlob,
} from "./collected-product-store.js";
import {
  CollectionBackupError,
  createCollectionBackup,
  restoreCollectionBackup,
} from "./collection-backup.js";
import {
  archiveSharedProduct,
  decideDuplicateHint,
  deleteSharedProducts,
  listDuplicateHints,
} from "./shared-product-management.js";
import { listCollectionOperations } from "./operation-log.js";
import { extendCollectionOpenApi } from "./collection-openapi.js";
import { matchCollectionRoute } from "./collection-route-directory.js";
import {
  parseBoundedInteger,
  readRequestBody,
  readRequestJson,
  sendCollectionError,
  sendNotFound,
} from "./collection-http.js";

export function createCollectionServiceExtension(
  dependencies: CollectionConnectionDependencies,
): AsyncLocalServiceExtension {
  return {
    migrateDatabase: async (database) => {
      await migrateCollectionConnections(database);
      await migrateCollectionStore(database);
    },
    extendOpenApi: extendCollectionOpenApi,
    handleRequest: async (request, response, database) => {
      const url = new URL(request.url ?? "/", "http://collection-service.local");
      if (request.method === "POST" && url.pathname === "/v1/internal/media-cache") {
        const expectedInternal = process.env.INTERNAL_API_TOKEN?.trim() ?? "";
        if (expectedInternal) {
          const header = request.headers["x-internal-token"];
          const raw = Array.isArray(header) ? header[0] : header;
          const valid = typeof raw === "string"
            && raw.length > 0
            && Buffer.byteLength(raw) === Buffer.byteLength(expectedInternal)
            && timingSafeEqual(Buffer.from(raw), Buffer.from(expectedInternal));
          if (!valid) {
            sendProblem(response, {
              type: "urn:commerce-assistant:problem:internal-authentication-required",
              title: "Internal authentication required",
              status: 401,
              code: "internal_authentication_required",
              detail: "Provide a valid internal API token for this endpoint.",
              retryable: false,
            });
            return true;
          }
        }
        try {
          const body = await readRequestJson(request, 50 * 1024 * 1024) as {
            storagePath?: unknown;
            base64?: unknown;
            items?: Array<{ storagePath?: unknown; base64?: unknown }>;
          } | null;
          const items = Array.isArray(body?.items)
            ? body.items
            : body && typeof body.storagePath === "string" && typeof body.base64 === "string"
              ? [{ storagePath: body.storagePath, base64: body.base64 }]
              : [];
          if (items.length === 0) {
            throw new CollectionRequestError("invalid_request", "Provide media items to cache.", 400);
          }
          const paths: string[] = [];
          for (const item of items) {
            if (typeof item?.storagePath !== "string" || typeof item?.base64 !== "string" || !item.base64) {
              throw new CollectionRequestError("invalid_request", "Each item requires storagePath and base64.", 400);
            }
            const bytes = Buffer.from(item.base64, "base64");
            const stored = writeCollectedMediaBlob(dependencies.dataDir, item.storagePath, bytes);
            paths.push(stored.storagePath);
          }
          sendJson(response, 200, { uploaded: paths.length, paths });
        } catch (error) {
          if (error instanceof CollectionValidationError) {
            sendCollectionError(response, new CollectionRequestError("invalid_request", error.message, 400));
          } else {
            sendCollectionError(response, error);
          }
        }
        return true;
      }
      const route = matchCollectionRoute(request.method, url.pathname);
      if (!route) return false;
      if (route.id === "listCollectionConnections") {
        sendJson(response, 200, { items: await listCollectionConnections(database) });
        return true;
      }

      if (route.id === "createCollectionBatch") {
        const idempotencyKey = request.headers["idempotency-key"];
        if (typeof idempotencyKey !== "string" || !idempotencyKey.trim()) {
          sendProblem(response, {
            type: "urn:commerce-assistant:problem:idempotency-key-required",
            title: "Idempotency key required",
            status: 400,
            code: "idempotency_key_required",
            detail: "Provide Idempotency-Key when creating a collection batch.",
            retryable: false,
          });
          return true;
        }
        try {
          const result = await createCollectionBatch(
            database,
            await readRequestJson(request),
            idempotencyKey,
            dependencies.now(),
          );
          sendJson(response, result.idempotent ? 200 : 201, result);
        } catch (error) {
          sendCollectionError(response, error);
        }
        return true;
      }

      if (route.id === "lookupCollectionBatches") {
        try {
          const body = await readRequestJson(request) as { batchIds?: unknown } | null;
          if (!body || !Array.isArray(body.batchIds) || body.batchIds.length > 200 || body.batchIds.some((id) => typeof id !== "string" || !id)) {
            throw new CollectionRequestError("invalid_request", "Provide up to 200 batch IDs.", 400);
          }
          sendJson(response, 200, { items: await getCollectionBatches(database, body.batchIds as string[]) });
        } catch (error) { sendCollectionError(response, error); }
        return true;
      }

      if (route.id === "listCollectionBatches") {
        sendJson(response, 200, {
          items: await listCollectionBatches(
            database,
            parseBoundedInteger(url.searchParams.get("limit"), 20, 100),
          ),
        });
        return true;
      }

      if (route.id === "getCollectionBatch") {
        const batch = await getCollectionBatch(
          database,
          decodeURIComponent(route.parameters.batchId!),
        );
        if (batch) sendJson(response, 200, batch);
        else sendNotFound(response, "The collection batch does not exist.");
        return true;
      }

      if (route.id === "retryCollectionItem") {
        try {
          await retryCollectionItem(
            database,
            decodeURIComponent(route.parameters.itemId!),
            dependencies.now(),
          );
          sendJson(response, 202, { status: "queued" });
        } catch (error) {
          sendCollectionError(response, error);
        }
        return true;
      }

      if (route.id === "cancelCollectionItem") {
        try {
          await cancelCollectionItem(
            database,
            decodeURIComponent(route.parameters.itemId!),
            dependencies.now(),
          );
          sendJson(response, 200, { status: "cancelled" });
        } catch (error) {
          sendCollectionError(response, error);
        }
        return true;
      }

      if (route.id === "listSharedProducts") {
        sendJson(response, 200, {
          items: await listSharedProducts(database, {
            poolView: url.searchParams.get("view") === "pool",
            platform: url.searchParams.get("platform"),
            platformProductId: url.searchParams.get("platformProductId"),
            standardCategoryId: url.searchParams.get("standardCategoryId"),
            qualityIssue: url.searchParams.get("qualityIssue"),
            archived: url.searchParams.get("archived"),
            limit: parseBoundedInteger(
              url.searchParams.get("limit"),
              100,
              1_000,
            ),
            offset: parseBoundedInteger(
              url.searchParams.get("offset"),
              0,
              1_000_000,
            ),
          }),
        });
        return true;
      }

      if (route.id === "listSharedProductSummaries") {
        try {
          const body = (await readRequestJson(request)) as {
            sourceProductIds?: unknown;
          };
          const sourceProductIds = body?.sourceProductIds;
          if (
            !Array.isArray(sourceProductIds) ||
            sourceProductIds.length > 500 ||
            sourceProductIds.some((id) => typeof id !== "string")
          ) {
            throw new CollectionRequestError(
              "invalid_request",
              "Provide a sourceProductIds string array with at most 500 items.",
              400,
            );
          }
          sendJson(response, 200, {
            items: await listSharedProductSummaries(database, sourceProductIds),
          });
        } catch (error) {
          sendCollectionError(response, error);
        }
        return true;
      }

      if (route.id === "listDuplicateHints") {
        sendJson(response, 200, {
          items: await listDuplicateHints(database, {
            limit: parseBoundedInteger(url.searchParams.get("limit"), 20, 100),
            offset: parseBoundedInteger(
              url.searchParams.get("offset"),
              0,
              10_000,
            ),
          }),
        });
        return true;
      }

      if (route.id === "listCollectionOperations") {
        sendJson(response, 200, {
          items: await listCollectionOperations(
            database,
            {
              limit: parseBoundedInteger(url.searchParams.get("limit"), 100, 500),
              service: url.searchParams.get("service"),
              action: url.searchParams.get("action"),
              from: url.searchParams.get("from"),
              to: url.searchParams.get("to"),
              result: url.searchParams.get("result"),
            },
          ),
        });
        return true;
      }

      if (route.id === "createCollectionBackup") {
        const archive = await createCollectionBackup(
          database,
          dependencies.dataDir,
          dependencies.now(),
        );
        response.writeHead(200, {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="collection-backup-${dependencies.now().toISOString().slice(0, 10)}.zip"`,
        });
        response.end(archive);
        return true;
      }

      if (route.id === "restoreCollectionBackup") {
        if (!request.headers["content-type"]?.startsWith("application/zip")) {
          sendProblem(response, {
            type: "urn:commerce-assistant:problem:unsupported-media-type",
            title: "Unsupported media type",
            status: 415,
            code: "unsupported_media_type",
            detail: "Upload a collection service backup ZIP archive.",
            retryable: false,
          });
          return true;
        }
        try {
          await restoreCollectionBackup(
            database,
            dependencies.dataDir,
            await readRequestBody(request),
          );
          sendJson(response, 200, {
            restored: true,
            connections: "needs_login",
          });
        } catch (error) {
          if (!(error instanceof CollectionBackupError)) throw error;
          sendProblem(response, {
            type: `urn:commerce-assistant:problem:${error.code}`,
            title:
              error.status === 422
                ? "Invalid backup package"
                : "Restore conflict",
            status: error.status,
            code: error.code,
            detail: error.message,
            retryable: false,
          });
        }
        return true;
      }

      if (route.id === "decideDuplicateHint") {
        try {
          const body = (await readRequestJson(request)) as {
            decision?: unknown;
          };
          await decideDuplicateHint(
            database,
            decodeURIComponent(route.parameters.hintId!),
            body?.decision,
            dependencies.now(),
          );
          sendJson(response, 200, { decision: body.decision });
        } catch (error) {
          sendCollectionError(response, error);
        }
        return true;
      }

      if (route.id === "archiveSharedProduct") {
        const archived = await archiveSharedProduct(
          database,
          decodeURIComponent(route.parameters.sourceProductId!),
        );
        if (archived) sendJson(response, 200, { archived: true });
        else sendNotFound(response, "The shared product does not exist.");
        return true;
      }

      if (route.id === "deleteSharedProducts") {
        try {
          const body = (await readRequestJson(request)) as {
            sourceProductIds?: unknown;
          };
          const sourceProductIds = body?.sourceProductIds;
          if (
            !Array.isArray(sourceProductIds) ||
            sourceProductIds.length === 0 ||
            sourceProductIds.some((id) => typeof id !== "string" || !id.trim())
          ) {
            throw new CollectionRequestError(
              "invalid_request",
              "Provide a non-empty sourceProductIds array.",
              400,
            );
          }
          sendJson(
            response,
            200,
            await deleteSharedProducts(
              database,
              dependencies.dataDir,
              sourceProductIds.map((id) => (id as string).trim()),
              dependencies.now(),
            ),
          );
        } catch (error) {
          sendCollectionError(response, error);
        }
        return true;
      }

      if (route.id === "getSharedProductAsset") {
        const sourceProductId = decodeURIComponent(route.parameters.sourceProductId!);
        const assetRef = url.searchParams.get("ref");
        const asset = assetRef ? await getSharedProductResource(
          database,
          sourceProductId,
          assetRef,
        ) : undefined;
        if (!asset) {
          sendNotFound(response, "The collected resource does not exist.");
        } else {
          try {
            const body = await readOrFetchCollectedResource(
              dependencies.dataDir,
              asset.storagePath,
              asset.sourceUrl,
            );
            response.writeHead(200, {
              "content-type": asset.mimeType,
              "cache-control": "private, max-age=3600",
            });
            response.end(body);
          } catch {
            sendNotFound(response, "The collected resource file does not exist.");
          }
        }
        return true;
      }

      if (route.id === "getSharedProduct") {
        const product = await getSharedProduct(
          database,
          dependencies.dataDir,
          decodeURIComponent(route.parameters.sourceProductId!),
        );
        if (product) sendJson(response, 200, product);
        else sendNotFound(response, "The shared product does not exist.");
        return true;
      }

      if (route.id === "connectCollectionSource") {
        const platform = decodeURIComponent(route.parameters.platform!);
        if (!sourcePlatforms.includes(platform as SourcePlatform)) {
          sendProblem(response, {
            type: "urn:commerce-assistant:problem:unsupported-source-platform",
            title: "Unsupported source platform",
            status: 422,
            code: "unsupported_source_platform",
            detail: "Use 1688, shein, or aliexpress.",
            retryable: false,
          });
          return true;
        }
        const rawBody = Buffer.from(await readRequestBody(request)).toString("utf8").trim();
        let forceVisible = false;
        let recoveryUrl: string | undefined;
        if (rawBody) {
          try {
            const parsed = JSON.parse(rawBody) as { forceVisible?: unknown; recoveryUrl?: unknown };
            forceVisible = parsed.forceVisible === true;
            if (typeof parsed.recoveryUrl === "string" && /^https?:\/\//i.test(parsed.recoveryUrl.trim())) {
              recoveryUrl = parsed.recoveryUrl.trim();
            }
          } catch {
            // 兼容空请求体或非 JSON 表单提交，忽略无效扩展参数
          }
        }
        if (isCloudCollectionMode()) {
          const job = await enqueuePersistedJob(database, {
            kind: CLOUD_COLLECTION_CONNECT_JOB_KIND,
            payload: {
              platform,
              ...(forceVisible ? { forceVisible: true } : {}),
              ...(recoveryUrl ? { recoveryUrl } : {}),
            },
            requiredCapabilities: [platform],
            now: dependencies.now(),
          });
          sendJson(response, 202, {
            queued: true,
            jobId: job.jobId,
            platform,
            status: job.status,
            requiredCapabilities: job.requiredCapabilities,
          });
          return true;
        }
        await connectCollectionSource(
          database,
          response,
          platform as SourcePlatform,
          dependencies,
          {
            ...(forceVisible ? { forceVisible: true } : {}),
            ...(recoveryUrl ? { recoveryUrl } : {}),
          },
        );
        return true;
      }

      if (route.id === "discoverSheinSearch") {
        if (isCloudCollectionMode()) return sendLocalExecutionRequired(response);
        try {
          const body = await readRequestJson(request) as {
            keyword?: unknown;
            channel?: unknown;
            category?: unknown;
            categoryUrl?: unknown;
            promoSlug?: unknown;
            categoryId?: unknown;
            sort?: unknown;
            page?: unknown;
            limit?: unknown;
            forceCleanSession?: unknown;
          };
          const channelRaw = body.channel === undefined ? "keyword" : body.channel;
          if (
            channelRaw !== "keyword" &&
            channelRaw !== "new_arrivals" &&
            channelRaw !== "promotions" &&
            channelRaw !== "bestsellers"
          ) {
            throw new CollectionRequestError(
              "invalid_request",
              "Channel must be keyword, new_arrivals, promotions, or bestsellers.",
              400,
            );
          }
          const channel: SheinDiscoveryChannel = channelRaw;
          const keyword = typeof body.keyword === "string" ? body.keyword.trim() : "";
          if (channel === "keyword" && !keyword) {
            throw new CollectionRequestError("invalid_request", "Keyword is required.", 400);
          }
          const category = typeof body.category === "string" && body.category.trim()
            ? body.category.trim()
            : "women_shoes";
          const categoryUrl = typeof body.categoryUrl === "string" && /^https?:\/\//i.test(body.categoryUrl.trim())
            ? body.categoryUrl.trim()
            : undefined;
          const promoSlug = typeof body.promoSlug === "string" && body.promoSlug.trim()
            ? body.promoSlug.trim()
            : undefined;
          const categoryId = typeof body.categoryId === "string" && body.categoryId.trim()
            ? body.categoryId.trim()
            : undefined;
          const defaultSort = channel === "bestsellers" || channel === "promotions" ? "bestselling" : "newest";
          const sort = body.sort === undefined ? defaultSort : body.sort;
          if (sort !== "newest" && sort !== "recommend" && sort !== "bestselling") {
            throw new CollectionRequestError("invalid_request", "Sort must be newest, recommend, or bestselling.", 400);
          }
          const rawPage = body.page === undefined ? 1 : Number(body.page);
          if (!Number.isInteger(rawPage) || rawPage < 1 || rawPage > 20) {
            throw new CollectionRequestError("invalid_request", "Page must be between 1 and 20.", 400);
          }
          const rawLimit = body.limit === undefined ? 25 : Number(body.limit);
          if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
            throw new CollectionRequestError("invalid_request", "Limit must be between 1 and 100.", 400);
          }
          const forceCleanSession = body.forceCleanSession === true;
          const lease = await withCollectionProfile(
            database,
            "shein",
            dependencies,
            false,
            (context) => searchSheinCompetitors(context, {
              ...(keyword ? { keyword } : {}),
              channel,
              category,
              ...(categoryUrl ? { categoryUrl } : {}),
              ...(promoSlug ? { promoSlug } : {}),
              ...(categoryId ? { categoryId } : {}),
              sort,
              page: rawPage,
              limit: rawLimit,
              ...(forceCleanSession ? { forceCleanSession: true } : {}),
            }),
          );
          if (!lease.acquired) {
            sendJson(response, 409, {
              code: "source_profile_busy",
              platform: "shein",
              detail: "The shein collection profile is currently in use.",
            });
            return true;
          }
          sendJson(response, 200, { items: lease.value ?? [] });
        } catch (error) {
          if (error instanceof SourceLoginRequiredError) {
            sendJson(response, 409, {
              code: "source_auth_required",
              platform: error.platform,
              recoveryUrl: error.recoveryUrl ?? null,
              detail: error.message,
            });
            return true;
          }
          if (error instanceof CollectionRequestError) {
            sendCollectionError(response, error);
          } else {
            const detail = error instanceof Error && error.message.trim()
              ? error.message.trim()
              : "Collection discovery failed.";
            sendProblem(response, {
              type: "urn:commerce-assistant:problem:collection-discovery-failed",
              title: "Collection Discovery Failed",
              status: 502,
              code: "collection_discovery_failed",
              detail,
              retryable: true,
            });
          }
        }
        return true;
      }

      if (route.id === "discover1688ImageSearch") {
        if (isCloudCollectionMode()) return sendLocalExecutionRequired(response);
        try {
          const body = await readRequestJson(request) as {
            imageUrl?: unknown;
            limit?: unknown;
            enrichDetails?: unknown;
            maxDetailEnrich?: unknown;
            sizeConfig?: unknown;
            bypassCache?: unknown;
          };
          const imageUrl = typeof body.imageUrl === "string" ? body.imageUrl.trim() : "";
          if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) {
            throw new CollectionRequestError("invalid_request", "A valid imageUrl is required.", 400);
          }
          const rawLimit = body.limit === undefined ? 5 : Number(body.limit);
          if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 20) {
            throw new CollectionRequestError("invalid_request", "Limit must be between 1 and 20.", 400);
          }
          const sizeConfig = parseSizeConfig(body.sizeConfig);
          const enrichDetails = body.enrichDetails !== false;
          const maxDetailEnrich = body.maxDetailEnrich === undefined
            ? undefined
            : Math.max(0, Math.min(5, Math.trunc(Number(body.maxDetailEnrich))));
          const now = dependencies.now();
          if (body.bypassCache !== true && enrichDetails === false) {
            const cached = await read1688ImageSearchCache(database, imageUrl, now, sizeConfig, rawLimit);
            if (cached) {
              sendJson(response, 200, { items: cached, warnings: [], cached: true });
              return true;
            }
          }
          const lease = await withCollectionProfile(
            database,
            "1688",
            dependencies,
            false,
            (context) => search1688ByImage(
              context,
              dependencies.adapters["1688"],
              {
                imageUrl,
                limit: rawLimit,
                enrichDetails,
                ...(maxDetailEnrich !== undefined && Number.isFinite(maxDetailEnrich) ? { maxDetailEnrich } : {}),
                ...(sizeConfig ? { sizeConfig } : {}),
                ...(body.bypassCache === true ? { bypassCache: true } : {}),
              },
              { database, now },
            ),
          );
          if (!lease.acquired) {
            sendJson(response, 409, {
              code: "source_profile_busy",
              platform: "1688",
              detail: "The 1688 collection profile is currently in use.",
            });
            return true;
          }
          const items = lease.value ?? [];
          const warnings = Array.from(new Set(items.flatMap((item) => item.warnings ?? [])));
          sendJson(response, 200, { items, warnings });
        } catch (error) {
          if (error instanceof SourceLoginRequiredError) {
            sendJson(response, 409, {
              code: "source_auth_required",
              platform: error.platform,
              recoveryUrl: error.recoveryUrl ?? null,
              detail: error.message,
            });
            return true;
          }
          if (error instanceof CompetitorImageUnavailableError) {
            sendProblem(response, {
              type: "urn:commerce-assistant:problem:competitor-image-unavailable",
              title: "Competitor Image Unavailable",
              status: 422,
              code: "competitor_image_unavailable",
              detail: error.message,
              retryable: true,
            });
            return true;
          }
          if (error instanceof CollectionRequestError) {
            sendCollectionError(response, error);
          } else {
            const detail = error instanceof Error && error.message.trim()
              ? error.message.trim()
              : "Collection discovery failed.";
            sendProblem(response, {
              type: "urn:commerce-assistant:problem:collection-discovery-failed",
              title: "Collection Discovery Failed",
              status: 502,
              code: "collection_discovery_failed",
              detail,
              retryable: true,
            });
          }
        }
        return true;
      }

      if (route.id === "enrich1688Details") {
        if (isCloudCollectionMode()) return sendLocalExecutionRequired(response);
        try {
          const body = await readRequestJson(request) as {
            candidates?: unknown;
            sizeConfig?: unknown;
            bypassCache?: unknown;
          };
          if (!Array.isArray(body.candidates) || body.candidates.length === 0) {
            throw new CollectionRequestError("invalid_request", "candidates array is required.", 400);
          }
          const candidates = body.candidates
            .filter((item): item is AlibabaSupplierCandidate =>
              Boolean(item && typeof item === "object" && typeof (item as { productId?: unknown }).productId === "string"),
            )
            .slice(0, 5);
          if (candidates.length === 0) {
            throw new CollectionRequestError("invalid_request", "Valid supplier candidates are required.", 400);
          }
          const sizeConfig = parseSizeConfig(body.sizeConfig);
          const bypassCache = body.bypassCache === true;
          const now = dependencies.now();

          if (!bypassCache) {
            const cachedMap = await read1688DetailCacheBatch(
              database,
              candidates.map((c) => c.productId),
              now,
            );
            if (cachedMap.size === candidates.length) {
              const items = candidates.map((c) => applyCached1688Detail(c, cachedMap.get(c.productId)!, sizeConfig));
              sendJson(response, 200, { items, warnings: [] });
              return true;
            }
          }

          const lease = await withCollectionProfile(
            database,
            "1688",
            dependencies,
            false,
            (context) => enrich1688SuppliersDetails(context, candidates, {
              database,
              now,
              ...(sizeConfig ? { sizeConfig } : {}),
              bypassCache,
            }),
          );
          if (!lease.acquired) {
            sendJson(response, 409, {
              code: "source_profile_busy",
              platform: "1688",
              detail: "The 1688 collection profile is currently in use.",
            });
            return true;
          }
          sendJson(response, 200, lease.value ?? { items: candidates, warnings: [] });
        } catch (error) {
          if (error instanceof SourceLoginRequiredError) {
            sendJson(response, 409, {
              code: "source_auth_required",
              platform: error.platform,
              recoveryUrl: error.recoveryUrl ?? null,
              detail: error.message,
            });
            return true;
          }
          if (error instanceof CollectionRequestError) {
            sendCollectionError(response, error);
          } else {
            const detail = error instanceof Error && error.message.trim()
              ? error.message.trim()
              : "Collection discovery failed.";
            sendProblem(response, {
              type: "urn:commerce-assistant:problem:collection-discovery-failed",
              title: "Collection Discovery Failed",
              status: 502,
              code: "collection_discovery_failed",
              detail,
              retryable: true,
            });
          }
        }
        return true;
      }
      return false;
    },
  };
}

function parseSizeConfig(raw: unknown): CoreSizeConfig | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const coreSizes = Array.isArray(rec.coreSizes)
    ? rec.coreSizes.filter((s): s is string => typeof s === "string" && s.trim().length > 0).map((s) => s.trim())
    : undefined;
  const sizePattern = typeof rec.sizePattern === "string" && rec.sizePattern.trim()
    ? rec.sizePattern.trim()
    : undefined;
  if (coreSizes === undefined && sizePattern === undefined) return undefined;
  return {
    ...(coreSizes !== undefined ? { coreSizes } : {}),
    ...(sizePattern !== undefined ? { sizePattern } : {}),
  };
}

function isCloudCollectionMode(): boolean {
  const mode = (process.env.COLLECTION_SERVICE_MODE ?? process.env.DEPLOYMENT_MODE ?? "").trim().toLowerCase();
  return mode === "cloud";
}

function sendLocalExecutionRequired(response: Parameters<typeof sendProblem>[0]): true {
  sendProblem(response, {
    type: "urn:commerce-assistant:problem:local-execution-required",
    title: "Local execution required",
    status: 501,
    code: "local_execution_required",
    detail: "该采集发现接口需要本地浏览器执行面（COLLECTION_SERVICE_MODE=local 或 all）。",
    retryable: false,
  });
  return true;
}
