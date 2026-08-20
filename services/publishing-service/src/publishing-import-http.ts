import { sendJson, sendProblem } from "@commerce/service-runtime";
import {
  getImportedProduct,
  importSnapshotPackage,
  listImportedProducts,
  PackageImportError,
  readImportedAsset,
} from "./snapshot-package-import.js";
import { importCollectionSnapshot } from "./collection-service-import.js";
import { recordPublishingOperation } from "./publishing-operation-log.js";
import {
  readRequestBody,
  readRequestJson,
  requestProblem,
  sendPublishingError,
  type PublishingHttpHandler,
} from "./publishing-http.js";

export const handlePublishingImports: PublishingHttpHandler = async ({
  request, response, database, url, dependencies,
}) => {
  if (request.method === "POST" && url.pathname === "/v1/imports/collection-snapshot") {
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || !idempotencyKey) {
      sendProblem(response, requestProblem("idempotency_key_required", "Provide Idempotency-Key.", 400));
      return true;
    }
    try {
      const result = await importCollectionSnapshot(
        database,
        dependencies.dataDir,
        dependencies.collectionService,
        await readRequestJson(request),
        idempotencyKey,
      );
      recordPublishingOperation(database, "snapshot_imported", "imported_product", result.importedProductId, {
        source: "collection_service", idempotent: result.idempotent,
      }, dependencies.now());
      sendJson(response, result.idempotent ? 200 : 201, result);
    } catch (error) { sendPublishingError(response, error); }
    return true;
  }

  if (request.method === "POST" && url.pathname === "/v1/imports/snapshot-packages") {
    await handleOfflineImport({ request, response, database, url, dependencies });
    return true;
  }
  if (request.method === "GET" && url.pathname === "/v1/imported-products") {
    sendJson(response, 200, { items: listImportedProducts(database) });
    return true;
  }
  const productMatch = /^\/v1\/imported-products\/([^/]+)$/.exec(url.pathname);
  if (request.method === "GET" && productMatch) {
    const product = getImportedProduct(database, decodeURIComponent(productMatch[1]!));
    if (product) sendJson(response, 200, product);
    else sendProblem(response, notFoundProblem());
    return true;
  }
  const assetMatch = /^\/v1\/imported-products\/([^/]+)\/assets$/.exec(url.pathname);
  if (request.method === "GET" && assetMatch) {
    const assetRef = url.searchParams.get("ref");
    const asset = assetRef ? readImportedAsset(
      database,
      dependencies.dataDir,
      decodeURIComponent(assetMatch[1]!),
      assetRef,
    ) : undefined;
    if (!asset) sendProblem(response, notFoundProblem());
    else {
      response.writeHead(200, { "content-type": asset.mimeType });
      response.end(asset.body);
    }
    return true;
  }
  return false;
};

const handleOfflineImport: PublishingHttpHandler = async ({
  request, response, database, dependencies,
}) => {
  if (!request.headers["content-type"]?.startsWith("application/zip")) {
    sendProblem(response, {
      type: "urn:commerce-assistant:problem:unsupported-media-type",
      title: "Unsupported media type",
      status: 415,
      code: "unsupported_media_type",
      detail: "Upload a ProductSnapshotPackageV1 ZIP archive.",
      retryable: false,
    });
    return true;
  }
  const idempotencyKey = request.headers["idempotency-key"];
  if (typeof idempotencyKey !== "string" || !idempotencyKey) {
    sendProblem(response, requestProblem(
      "idempotency_key_required",
      "Provide Idempotency-Key when importing a snapshot package.",
      400,
    ));
    return true;
  }
  try {
    const result = importSnapshotPackage(
      database,
      dependencies.dataDir,
      await readRequestBody(request),
      idempotencyKey,
    );
    recordPublishingOperation(database, "snapshot_imported", "imported_product", result.importedProductId, {
      source: "offline_package", idempotent: result.idempotent,
    }, dependencies.now());
    sendJson(response, result.idempotent ? 200 : 201, result);
  } catch (error) {
    if (!(error instanceof PackageImportError)) throw error;
    sendProblem(response, {
      type: `urn:commerce-assistant:problem:${error.code}`,
      title: error.status === 422 ? "Invalid snapshot package" : "Import conflict",
      status: error.status,
      code: error.code,
      detail: error.message,
      retryable: false,
    });
  }
  return true;
};

function notFoundProblem() {
  return {
    type: "urn:commerce-assistant:problem:not-found",
    title: "Not found",
    status: 404,
    code: "not_found",
    detail: "The requested imported product resource does not exist.",
    retryable: false,
  } as const;
}
