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
      if (request.method === "GET" && url.pathname === "/v1/collection-connections") {
        sendJson(response, 200, { items: listCollectionConnections(database) });
        return true;
      }

      if (request.method === "POST" && url.pathname === "/v1/collection-batches") {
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

      if (request.method === "GET" && url.pathname === "/v1/collection-batches") {
        sendJson(response, 200, {
          items: listCollectionBatches(
            database,
            parseBoundedInteger(url.searchParams.get("limit"), 20, 100),
          ),
        });
        return true;
      }

      const batchMatch = /^\/v1\/collection-batches\/([^/]+)$/.exec(url.pathname);
      if (request.method === "GET" && batchMatch) {
        const batch = getCollectionBatch(database, decodeURIComponent(batchMatch[1]!));
        if (batch) sendJson(response, 200, batch);
        else sendNotFound(response, "The collection batch does not exist.");
        return true;
      }

      const retryMatch = /^\/v1\/collection-items\/([^/]+)\/retry$/.exec(url.pathname);
      if (request.method === "POST" && retryMatch) {
        try {
          retryCollectionItem(
            database,
            decodeURIComponent(retryMatch[1]!),
            dependencies.now(),
          );
          sendJson(response, 202, { status: "queued" });
        } catch (error) {
          sendCollectionError(response, error);
        }
        return true;
      }

      const cancelMatch = /^\/v1\/collection-items\/([^/]+)\/cancel$/.exec(url.pathname);
      if (request.method === "POST" && cancelMatch) {
        try {
          cancelCollectionItem(
            database,
            decodeURIComponent(cancelMatch[1]!),
            dependencies.now(),
          );
          sendJson(response, 200, { status: "cancelled" });
        } catch (error) {
          sendCollectionError(response, error);
        }
        return true;
      }

      const categoryMatch = /^\/v1\/collection-items\/([^/]+)\/standard-category$/.exec(
        url.pathname,
      );
      if (request.method === "POST" && categoryMatch) {
        try {
          const body = (await readRequestJson(request)) as {
            standardCategoryId?: unknown;
          };
          confirmCollectionItemCategory(
            database,
            decodeURIComponent(categoryMatch[1]!),
            body?.standardCategoryId,
            dependencies.now(),
          );
          sendJson(response, 202, { status: "queued" });
        } catch (error) {
          sendCollectionError(response, error);
        }
        return true;
      }

      if (request.method === "GET" && url.pathname === "/v1/shared-products") {
        sendJson(response, 200, {
          items: listSharedProducts(database, {
            platform: url.searchParams.get("platform"),
            standardCategoryId: url.searchParams.get("standardCategoryId"),
            qualityIssue: url.searchParams.get("qualityIssue"),
            archived: url.searchParams.get("archived"),
            limit: parseBoundedInteger(url.searchParams.get("limit"), 100, 1_000),
            offset: parseBoundedInteger(url.searchParams.get("offset"), 0, 1_000_000),
          }),
        });
        return true;
      }

      if (request.method === "GET" && url.pathname === "/v1/duplicate-hints") {
        sendJson(response, 200, {
          items: listDuplicateHints(database, {
            limit: parseBoundedInteger(url.searchParams.get("limit"), 20, 100),
            offset: parseBoundedInteger(url.searchParams.get("offset"), 0, 10_000),
          }),
        });
        return true;
      }

      if (request.method === "GET" && url.pathname === "/v1/operations") {
        sendJson(response, 200, {
          items: listCollectionOperations(
            database,
            parseBoundedInteger(url.searchParams.get("limit"), 100, 500),
          ),
        });
        return true;
      }

      if (request.method === "GET" && url.pathname === "/v1/backups") {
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

      if (request.method === "POST" && url.pathname === "/v1/restores") {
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
          sendJson(response, 200, { restored: true, connections: "needs_login" });
        } catch (error) {
          if (!(error instanceof CollectionBackupError)) throw error;
          sendProblem(response, {
            type: `urn:commerce-assistant:problem:${error.code}`,
            title: error.status === 422 ? "Invalid backup package" : "Restore conflict",
            status: error.status,
            code: error.code,
            detail: error.message,
            retryable: false,
          });
        }
        return true;
      }

      const hintMatch = /^\/v1\/duplicate-hints\/([^/]+)$/.exec(url.pathname);
      if (request.method === "POST" && hintMatch) {
        try {
          const body = (await readRequestJson(request)) as { decision?: unknown };
          decideDuplicateHint(
            database,
            decodeURIComponent(hintMatch[1]!),
            body?.decision,
            dependencies.now(),
          );
          sendJson(response, 200, { decision: body.decision });
        } catch (error) {
          sendCollectionError(response, error);
        }
        return true;
      }

      const correctionMatch = /^\/v1\/shared-products\/([^/]+)\/corrections$/.exec(
        url.pathname,
      );
      if (request.method === "POST" && correctionMatch) {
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
            decodeURIComponent(correctionMatch[1]!),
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

      const historyMatch = /^\/v1\/shared-products\/([^/]+)\/snapshots$/.exec(
        url.pathname,
      );
      if (request.method === "GET" && historyMatch) {
        const sourceProductId = decodeURIComponent(historyMatch[1]!);
        if (!getSharedProduct(database, sourceProductId)) {
          sendNotFound(response, "The shared product does not exist.");
        } else {
          sendJson(response, 200, {
            items: listSnapshotHistory(database, sourceProductId),
          });
        }
        return true;
      }

      const comparisonMatch = /^\/v1\/shared-products\/([^/]+)\/snapshot-comparison$/.exec(
        url.pathname,
      );
      if (request.method === "GET" && comparisonMatch) {
        const from = url.searchParams.get("from");
        const to = url.searchParams.get("to");
        const comparison =
          from && to
            ? compareSnapshots(
                database,
                decodeURIComponent(comparisonMatch[1]!),
                from,
                to,
              )
            : undefined;
        if (comparison) sendJson(response, 200, comparison);
        else sendNotFound(response, "Both snapshots must belong to the shared product.");
        return true;
      }

      const archiveMatch = /^\/v1\/shared-products\/([^/]+)\/archive$/.exec(
        url.pathname,
      );
      if (request.method === "POST" && archiveMatch) {
        const archived = archiveSharedProduct(
          database,
          decodeURIComponent(archiveMatch[1]!),
        );
        if (archived) sendJson(response, 200, { archived: true });
        else sendNotFound(response, "The shared product does not exist.");
        return true;
      }

      const packageMatch = /^\/v1\/shared-products\/([^/]+)\/snapshot-package$/.exec(
        url.pathname,
      );
      if (request.method === "GET" && packageMatch) {
        const packageData = getActiveSnapshotPackageData(
          database,
          decodeURIComponent(packageMatch[1]!),
        );
        if (!packageData) {
          sendNotFound(response, "The shared product does not exist.");
          return true;
        }
        sendSnapshotPackage(response, packageData, dependencies);
        return true;
      }

      const historicalPackageMatch = /^\/v1\/product-snapshots\/([^/]+)\/snapshot-package$/.exec(
        url.pathname,
      );
      if (request.method === "GET" && historicalPackageMatch) {
        const packageData = getSnapshotPackageData(
          database,
          decodeURIComponent(historicalPackageMatch[1]!),
        );
        if (!packageData) {
          sendNotFound(response, "The product snapshot does not exist.");
        } else {
          sendSnapshotPackage(response, packageData, dependencies);
        }
        return true;
      }

      const assetMatch = /^\/v1\/shared-products\/([^/]+)\/assets$/.exec(url.pathname);
      if (request.method === "GET" && assetMatch) {
        const packageData = getActiveSnapshotPackageData(
          database,
          decodeURIComponent(assetMatch[1]!),
        );
        const assetRef = url.searchParams.get("ref");
        const asset = packageData?.assets.find(
          (candidate) => candidate.assetRef === assetRef && candidate.kind === "original-media",
        );
        if (!asset) {
          sendNotFound(response, "The original media does not exist.");
        } else {
          response.writeHead(200, {
            "content-type": asset.mimeType,
            "cache-control": "private, max-age=3600",
          });
          response.end(readSnapshotAsset(dependencies.dataDir, asset.storagePath));
        }
        return true;
      }

      const productMatch = /^\/v1\/shared-products\/([^/]+)$/.exec(url.pathname);
      if (request.method === "GET" && productMatch) {
        const product = getSharedProduct(database, decodeURIComponent(productMatch[1]!));
        if (product) sendJson(response, 200, product);
        else sendNotFound(response, "The shared product does not exist.");
        return true;
      }

      const connectionMatch = /^\/v1\/collection-connections\/([^/]+)$/.exec(
        url.pathname,
      );
      if (request.method === "POST" && connectionMatch) {
        const platform = decodeURIComponent(connectionMatch[1]!);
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
