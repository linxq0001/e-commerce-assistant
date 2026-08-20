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
  confirmCollectionItemCategory,
  createCollectionBatch,
  getCollectionBatch,
  listCollectionBatches,
  migrateCollectionStore,
  retryCollectionItem,
} from "./collection-store.js";
import {
  getActiveSnapshotPackageData,
  getSharedProduct,
  getSnapshotPackageData,
  listSharedProducts,
} from "./shared-product-store.js";
import { readSnapshotAsset } from "./snapshot-builder.js";
import {
  CollectionBackupError,
  createCollectionBackup,
  restoreCollectionBackup,
} from "./collection-backup.js";
import {
  archiveSharedProduct,
  compareSnapshots,
  createCorrectiveCollection,
  decideDuplicateHint,
  listDuplicateHints,
  listSnapshotHistory,
} from "./shared-product-management.js";
import { listCollectionOperations } from "./operation-log.js";
import { extendCollectionOpenApi } from "./collection-openapi.js";
import { matchCollectionRoute } from "./collection-route-directory.js";
import { sendSnapshotPackage } from "./snapshot-package-response.js";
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

      if (route.id === "confirmCollectionItemCategory") {
        try {
          const body = (await readRequestJson(request)) as {
            standardCategoryId?: unknown;
          };
          confirmCollectionItemCategory(
            database,
            decodeURIComponent(route.parameters.itemId!),
            body?.standardCategoryId,
            dependencies.now(),
          );
          sendJson(response, 202, { status: "queued" });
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

      if (route.id === "createCorrectiveCollection") {
        const idempotencyKey = request.headers["idempotency-key"];
        if (typeof idempotencyKey !== "string" || !idempotencyKey.trim()) {
          sendProblem(response, {
            type: "urn:commerce-assistant:problem:idempotency-key-required",
            title: "Idempotency key required",
            status: 400,
            code: "idempotency_key_required",
            detail: "Provide Idempotency-Key for corrective collection.",
            retryable: false,
          });
          return true;
        }
        try {
          const body = (await readRequestJson(request)) as { reason?: unknown };
          const result = createCorrectiveCollection(
            database,
            decodeURIComponent(route.parameters.sourceProductId!),
            body?.reason,
            idempotencyKey,
            dependencies.now(),
          );
          sendJson(response, result.idempotent ? 200 : 202, result);
        } catch (error) {
          sendCollectionError(response, error);
        }
        return true;
      }

      if (route.id === "listSnapshotHistory") {
        const sourceProductId = decodeURIComponent(
          route.parameters.sourceProductId!,
        );
        if (!getSharedProduct(database, sourceProductId)) {
          sendNotFound(response, "The shared product does not exist.");
        } else {
          sendJson(response, 200, {
            items: listSnapshotHistory(database, sourceProductId),
          });
        }
        return true;
      }

      if (route.id === "compareSnapshots") {
        const from = url.searchParams.get("from");
        const to = url.searchParams.get("to");
        const comparison =
          from && to
            ? compareSnapshots(
                database,
                decodeURIComponent(route.parameters.sourceProductId!),
                from,
                to,
              )
            : undefined;
        if (comparison) sendJson(response, 200, comparison);
        else
          sendNotFound(
            response,
            "Both snapshots must belong to the shared product.",
          );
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

      if (route.id === "exportSnapshotPackage") {
        const packageData = getActiveSnapshotPackageData(
          database,
          decodeURIComponent(route.parameters.sourceProductId!),
        );
        if (!packageData) {
          sendNotFound(response, "The shared product does not exist.");
          return true;
        }
        sendSnapshotPackage(response, packageData, dependencies);
        return true;
      }

      if (route.id === "exportHistoricalSnapshotPackage") {
        const packageData = getSnapshotPackageData(
          database,
          decodeURIComponent(route.parameters.snapshotId!),
        );
        if (!packageData) {
          sendNotFound(response, "The product snapshot does not exist.");
        } else {
          sendSnapshotPackage(response, packageData, dependencies);
        }
        return true;
      }

      if (route.id === "getSharedProductAsset") {
        const packageData = getActiveSnapshotPackageData(
          database,
          decodeURIComponent(route.parameters.sourceProductId!),
        );
        const assetRef = url.searchParams.get("ref");
        const asset = packageData?.assets.find(
          (candidate) =>
            candidate.assetRef === assetRef &&
            candidate.kind === "original-media",
        );
        if (!asset) {
          sendNotFound(response, "The original media does not exist.");
        } else {
          response.writeHead(200, {
            "content-type": asset.mimeType,
            "cache-control": "private, max-age=3600",
          });
          response.end(
            readSnapshotAsset(dependencies.dataDir, asset.storagePath),
          );
        }
        return true;
      }

      if (route.id === "getSharedProduct") {
        const product = getSharedProduct(
          database,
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
