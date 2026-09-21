import { sendJson, sendProblem, type LocalServiceExtension } from "@commerce/service-runtime";
import { sourcePlatforms, type SourcePlatform } from "./browser-session.js";
import {
  connectCollectionSource,
  listCollectionConnections,
  migrateCollectionConnections,
  type CollectionConnectionDependencies,
} from "./collection-connections.js";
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
): LocalServiceExtension {
  return {
    migrateDatabase: (database) => {
      migrateCollectionConnections(database);
      migrateCollectionStore(database);
    },
    extendOpenApi: extendCollectionOpenApi,
    handleRequest: async (request, response, database) => {
      const url = new URL(request.url ?? "/", "http://collection-service.local");
      const route = matchCollectionRoute(request.method, url.pathname);
      if (!route) return false;
      if (route.id === "listCollectionConnections") {
        sendJson(response, 200, { items: listCollectionConnections(database) });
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
          const result = createCollectionBatch(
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
          items: listCollectionBatches(
            database,
            parseBoundedInteger(url.searchParams.get("limit"), 20, 100),
          ),
        });
        return true;
      }

      if (route.id === "getCollectionBatch") {
        const batch = getCollectionBatch(
          database,
          decodeURIComponent(route.parameters.batchId!),
        );
        if (batch) sendJson(response, 200, batch);
        else sendNotFound(response, "The collection batch does not exist.");
        return true;
      }

      if (route.id === "retryCollectionItem") {
        try {
          retryCollectionItem(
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
          cancelCollectionItem(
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
          items: listSharedProducts(database, {
            platform: url.searchParams.get("platform"),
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
          items: listDuplicateHints(database, {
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
          items: listCollectionOperations(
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
          restoreCollectionBackup(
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
          decideDuplicateHint(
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
        const archived = archiveSharedProduct(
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
            deleteSharedProducts(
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
        const asset = assetRef ? getSharedProductResource(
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
        const product = getSharedProduct(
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
        await connectCollectionSource(
          database,
          response,
          platform as SourcePlatform,
          dependencies,
        );
        return true;
      }
      return false;
    },
  };
}
