import { type IncomingMessage } from "node:http";
import {
  sendJson,
  sendProblem,
  type LocalServiceExtension,
} from "@commerce/service-runtime";
import {
  getImportedProduct,
  importSnapshotPackage,
  listImportedProducts,
  migrateSnapshotImports,
  PackageImportError,
  readImportedAsset,
} from "./snapshot-package-import.js";

export function createPublishingServiceExtension(
  dataDir: string,
): LocalServiceExtension {
  return {
    migrateDatabase: migrateSnapshotImports,
    extendOpenApi: (document) => {
      const paths = document.paths as Record<string, unknown>;
      paths["/v1/imports/snapshot-packages"] = {
        post: {
          operationId: "importSnapshotPackage",
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: "Idempotency-Key",
              in: "header",
              required: true,
              schema: { type: "string" },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/zip": {
                schema: { type: "string", format: "binary" },
              },
            },
          },
          responses: {
            "201": { description: "Snapshot package imported." },
            "200": { description: "Existing import returned idempotently." },
            "409": { description: "Idempotency or package conflict." },
            "422": { description: "Snapshot package validation failed." },
          },
        },
      };
      paths["/v1/imported-products"] = {
        get: { operationId: "listImportedProducts", security: [{ bearerAuth: [] }] },
      };
      paths["/v1/imported-products/{importedProductId}"] = {
        get: {
          operationId: "getImportedProduct",
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: "importedProductId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
        },
      };
      paths["/v1/imported-products/{importedProductId}/assets"] = {
        get: {
          operationId: "getImportedProductAsset",
          security: [{ bearerAuth: [] }],
        },
      };
    },
    handleRequest: async (request, response, database) => {
      const url = new URL(request.url ?? "/", "http://publishing-service.local");

      if (request.method === "POST" && url.pathname === "/v1/imports/snapshot-packages") {
        await handleSnapshotPackageImport(request, response, database, dataDir);
        return true;
      }

      if (request.method === "GET" && url.pathname === "/v1/imported-products") {
        sendJson(response, 200, { items: listImportedProducts(database) });
        return true;
      }

      const match = /^\/v1\/imported-products\/([^/]+)$/.exec(url.pathname);
      if (request.method === "GET" && match) {
        const importedProduct = getImportedProduct(
          database,
          decodeURIComponent(match[1]!),
        );
        if (!importedProduct) {
          sendProblem(response, notFoundProblem());
        } else {
          sendJson(response, 200, importedProduct);
        }
        return true;
      }

      const assetMatch = /^\/v1\/imported-products\/([^/]+)\/assets$/.exec(
        url.pathname,
      );
      if (request.method === "GET" && assetMatch) {
        const assetRef = url.searchParams.get("ref");
        const asset = assetRef
          ? readImportedAsset(
              database,
              dataDir,
              decodeURIComponent(assetMatch[1]!),
              assetRef,
            )
          : undefined;
        if (!asset) {
          sendProblem(response, notFoundProblem());
        } else {
          response.writeHead(200, { "content-type": asset.mimeType });
          response.end(asset.body);
        }
        return true;
      }

      return false;
    },
  };
}

async function handleSnapshotPackageImport(
  request: IncomingMessage,
  response: Parameters<NonNullable<LocalServiceExtension["handleRequest"]>>[1],
  database: Parameters<NonNullable<LocalServiceExtension["handleRequest"]>>[2],
  dataDir: string,
): Promise<void> {
  if (!request.headers["content-type"]?.startsWith("application/zip")) {
    sendProblem(response, {
      type: "urn:commerce-assistant:problem:unsupported-media-type",
      title: "Unsupported media type",
      status: 415,
      code: "unsupported_media_type",
      detail: "Upload a ProductSnapshotPackageV1 ZIP archive.",
      retryable: false,
    });
    return;
  }
  const idempotencyKey = request.headers["idempotency-key"];
  if (typeof idempotencyKey !== "string" || idempotencyKey.length === 0) {
    sendProblem(response, {
      type: "urn:commerce-assistant:problem:idempotency-key-required",
      title: "Idempotency key required",
      status: 400,
      code: "idempotency_key_required",
      detail: "Provide Idempotency-Key when importing a snapshot package.",
      retryable: false,
    });
    return;
  }

  try {
    const result = importSnapshotPackage(
      database,
      dataDir,
      await readRequestBody(request),
      idempotencyKey,
    );
    sendJson(response, result.idempotent ? 200 : 201, result);
  } catch (error) {
    if (error instanceof PackageImportError) {
      sendProblem(response, {
        type: `urn:commerce-assistant:problem:${error.code}`,
        title: error.status === 422 ? "Invalid snapshot package" : "Import conflict",
        status: error.status,
        code: error.code,
        detail: error.message,
        retryable: false,
      });
      return;
    }
    throw error;
  }
}

async function readRequestBody(request: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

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
