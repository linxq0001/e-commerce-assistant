import { sendJson, sendProblem, type AsyncLocalServiceExtension } from "@commerce/service-runtime";
import { SourceLoginRequiredError, sourcePlatforms, type SourcePlatform } from "./browser-session.js";
import {
  connectCollectionSource,
  listCollectionConnections,
  migrateCollectionConnections,
  withCollectionProfile,
  type CollectionConnectionDependencies,
} from "./collection-connections.js";
import { search1688ByImage } from "./alibaba-image-search.js";
import { searchSheinCompetitors, type SheinDiscoveryChannel } from "./shein-search-discovery.js";
import {
  cancelCollectionItem,
  CollectionRequestError,
  createCollectionBatch,
  getCollectionBatch,
  listCollectionBatches,
  migrateCollectionStore,
  retryCollectionItem,
} from "./collection-store.js";
import {
  getSharedProduct,
  getSharedProductResource,
  listSharedProducts,
} from "./shared-product-store.js";
import { readCollectedResource } from "./collected-product-store.js";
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
            const body = readCollectedResource(dependencies.dataDir, asset.storagePath);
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
          sendCollectionError(response, error);
        }
        return true;
      }

      if (route.id === "discover1688ImageSearch") {
        try {
          const body = await readRequestJson(request) as {
            imageUrl?: unknown; limit?: unknown;
          };
          const imageUrl = typeof body.imageUrl === "string" ? body.imageUrl.trim() : "";
          if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) {
            throw new CollectionRequestError("invalid_request", "A valid imageUrl is required.", 400);
          }
          const rawLimit = body.limit === undefined ? 5 : Number(body.limit);
          if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 20) {
            throw new CollectionRequestError("invalid_request", "Limit must be between 1 and 20.", 400);
          }
          const lease = await withCollectionProfile(
            database,
            "1688",
            dependencies,
            false,
            (context) => search1688ByImage(context, dependencies.adapters["1688"], {
              imageUrl,
              limit: rawLimit,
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
          sendCollectionError(response, error);
        }
        return true;
      }
      return false;
    },
  };
}
