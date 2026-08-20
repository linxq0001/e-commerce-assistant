const bearerSecurity = [{ bearerAuth: [] }];
const identifierParameter = (name: string) => ({
  name,
  in: "path",
  required: true,
  schema: { type: "string" },
});
const idempotencyParameter = {
  name: "Idempotency-Key",
  in: "header",
  required: true,
  schema: { type: "string", minLength: 1 },
};
const queryParameter = (name: string, schema: object) => ({
  name,
  in: "query",
  required: false,
  schema,
});
const binaryResponse = (description: string, mediaType = "application/zip") => ({
  description,
  content: { [mediaType]: { schema: { type: "string", format: "binary" } } },
});
const jsonBody = (schema: object) => ({
  required: true,
  content: { "application/json": { schema } },
});

function operation(
  operationId: string,
  responses: Record<string, { description: string; content?: Record<string, unknown> }>,
  extra: Record<string, unknown> = {},
) {
  const documentedResponses: Record<
    string,
    { description: string; content?: Record<string, unknown> }
  > = {
    ...responses,
    "401": { description: "Authentication is required." },
  };
  return {
    operationId,
    security: bearerSecurity,
    responses: Object.fromEntries(
      Object.entries(documentedResponses).map(([status, response]) => [
        status,
        response.content
          ? response
          : {
              ...response,
              content: status.startsWith("2")
                ? { "application/json": { schema: { type: "object" } } }
                : { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } },
            },
      ]),
    ),
    ...extra,
  };
}

export function extendCollectionOpenApi(document: Record<string, unknown>): void {
  const paths = document.paths as Record<string, unknown>;
  const components = document.components as Record<string, unknown>;
  components.schemas = {
    ...((components.schemas as Record<string, unknown> | undefined) ?? {}),
    Problem: {
      type: "object",
      required: ["type", "title", "status", "code", "detail", "retryable"],
      properties: {
        type: { type: "string", format: "uri" },
        title: { type: "string" },
        status: { type: "integer" },
        code: { type: "string" },
        detail: { type: "string" },
        retryable: { type: "boolean" },
      },
    },
  };
  paths["/v1/collection-connections"] = {
    get: operation("listCollectionConnections", {
      "200": { description: "Collection connections returned." },
    }),
  };
  paths["/v1/collection-connections/{platform}"] = {
    post: operation(
      "connectCollectionSource",
      {
        "200": { description: "Collection source verified." },
        "409": { description: "Profile is in use or needs login." },
        "422": { description: "Source platform is unsupported." },
      },
      { parameters: [identifierParameter("platform")] },
    ),
  };
  paths["/v1/collection-batches"] = {
    get: operation(
      "listCollectionBatches",
      { "200": { description: "Collection batches returned." } },
      { parameters: [queryParameter("limit", { type: "integer", minimum: 0, maximum: 100 })] },
    ),
    post: operation(
      "createCollectionBatch",
      {
        "200": { description: "Existing idempotent batch returned." },
        "201": { description: "Collection batch created." },
        "400": { description: "Request or idempotency key is invalid." },
        "409": { description: "Idempotency key conflicts." },
        "422": { description: "A source URL is unsupported." },
      },
      {
        parameters: [idempotencyParameter],
        requestBody: jsonBody({
          oneOf: [
            {
              type: "object",
              required: ["urls"],
              properties: {
                urls: { type: "array", minItems: 1, maxItems: 100, items: { type: "string", format: "uri" } },
              },
            },
            {
              type: "object",
              required: ["listUrl"],
              properties: { listUrl: { type: "string", format: "uri" } },
            },
          ],
        }),
      },
    ),
  };
  paths["/v1/collection-batches/{batchId}"] = {
    get: operation(
      "getCollectionBatch",
      {
        "200": { description: "Collection batch returned." },
        "404": { description: "Collection batch not found." },
      },
      { parameters: [identifierParameter("batchId")] },
    ),
  };
  for (const [suffix, operationId, description] of [
    ["retry", "retryCollectionItem", "Collection item queued for retry."],
    ["cancel", "cancelCollectionItem", "Collection item cancelled."],
  ] as const) {
    paths[`/v1/collection-items/{itemId}/${suffix}`] = {
      post: operation(
        operationId,
        {
          "200": { description },
          "202": { description },
          "404": { description: "Collection item not found." },
          "409": { description: "Collection item is not eligible for this action." },
        },
        { parameters: [identifierParameter("itemId")] },
      ),
    };
  }
  paths["/v1/collection-items/{itemId}/standard-category"] = {
    post: operation(
      "confirmCollectionItemCategory",
      {
        "202": { description: "Category confirmed and collection requeued." },
        "400": { description: "Category is unsupported." },
        "404": { description: "Collection item not found." },
        "409": { description: "Collection item is not waiting for a category." },
      },
      {
        parameters: [identifierParameter("itemId")],
        requestBody: jsonBody({
          type: "object",
          required: ["standardCategoryId"],
          properties: { standardCategoryId: { type: "string" } },
        }),
      },
    ),
  };
  paths["/v1/shared-products"] = {
    get: operation(
      "listSharedProducts",
      { "200": { description: "Filtered shared products returned." } },
      { parameters: [
        queryParameter("platform", { enum: ["1688", "shein", "aliexpress"] }),
        queryParameter("standardCategoryId", { type: "string" }),
        queryParameter("qualityIssue", { type: "string" }),
        queryParameter("archived", { type: "boolean" }),
        queryParameter("limit", { type: "integer", minimum: 0, maximum: 1_000 }),
        queryParameter("offset", { type: "integer", minimum: 0, maximum: 1_000_000 }),
      ] },
    ),
  };
  paths["/v1/shared-products/{sourceProductId}"] = {
    get: operation(
      "getSharedProduct",
      {
        "200": { description: "Shared product returned." },
        "404": { description: "Shared product not found." },
      },
      { parameters: [identifierParameter("sourceProductId")] },
    ),
  };
  paths["/v1/shared-products/{sourceProductId}/snapshot-package"] = {
    get: operation(
      "exportSnapshotPackage",
      {
        "200": binaryResponse("Validated snapshot ZIP package returned."),
        "404": { description: "Shared product not found." },
      },
      { parameters: [identifierParameter("sourceProductId")] },
    ),
  };
  paths["/v1/product-snapshots/{snapshotId}/snapshot-package"] = {
    get: operation(
      "exportHistoricalSnapshotPackage",
      {
        "200": binaryResponse("Historical snapshot ZIP package returned."),
        "404": { description: "Snapshot not found." },
      },
      { parameters: [identifierParameter("snapshotId")] },
    ),
  };
  paths["/v1/shared-products/{sourceProductId}/corrections"] = {
    post: operation(
      "createCorrectiveCollection",
      {
        "200": { description: "Existing idempotent correction returned." },
        "202": { description: "Corrective collection queued." },
        "400": { description: "Correction reason is invalid." },
        "404": { description: "Shared product not found." },
        "409": { description: "Correction overlaps or idempotency conflicts." },
      },
      {
        parameters: [identifierParameter("sourceProductId"), idempotencyParameter],
        requestBody: jsonBody({
          type: "object",
          required: ["reason"],
          properties: { reason: { type: "string", minLength: 1 } },
        }),
      },
    ),
  };
  paths["/v1/shared-products/{sourceProductId}/snapshots"] = {
    get: operation(
      "listSnapshotHistory",
      {
        "200": { description: "Snapshot history returned." },
        "404": { description: "Shared product not found." },
      },
      { parameters: [identifierParameter("sourceProductId")] },
    ),
  };
  paths["/v1/shared-products/{sourceProductId}/snapshot-comparison"] = {
    get: operation(
      "compareSnapshots",
      {
        "200": { description: "Snapshot comparison returned." },
        "404": { description: "Snapshots do not belong to this product." },
      },
      {
        parameters: [
          identifierParameter("sourceProductId"),
          { name: "from", in: "query", required: true, schema: { type: "string" } },
          { name: "to", in: "query", required: true, schema: { type: "string" } },
        ],
      },
    ),
  };
  paths["/v1/shared-products/{sourceProductId}/archive"] = {
    post: operation(
      "archiveSharedProduct",
      {
        "200": { description: "Shared product archived." },
        "404": { description: "Shared product not found." },
      },
      { parameters: [identifierParameter("sourceProductId")] },
    ),
  };
  paths["/v1/shared-products/{sourceProductId}/assets"] = {
    get: operation(
      "getSharedProductAsset",
      {
        "200": binaryResponse("Original media returned.", "image/*"),
        "404": { description: "Original media not found." },
      },
      {
        parameters: [
          identifierParameter("sourceProductId"),
          { name: "ref", in: "query", required: true, schema: { type: "string" } },
        ],
      },
    ),
  };
  paths["/v1/duplicate-hints"] = {
    get: operation(
      "listDuplicateHints",
      { "200": { description: "Duplicate hints returned." } },
      { parameters: [
        queryParameter("limit", { type: "integer", minimum: 0, maximum: 100 }),
        queryParameter("offset", { type: "integer", minimum: 0, maximum: 10_000 }),
      ] },
    ),
  };
  paths["/v1/duplicate-hints/{hintId}"] = {
    post: operation(
      "decideDuplicateHint",
      {
        "200": { description: "Duplicate hint decision saved." },
        "400": { description: "Decision is invalid." },
      },
      {
        parameters: [identifierParameter("hintId")],
        requestBody: jsonBody({
          type: "object",
          required: ["decision"],
          properties: { decision: { enum: ["reviewed", "ignored"] } },
        }),
      },
    ),
  };
  paths["/v1/backups"] = {
    get: operation("createCollectionBackup", {
      "200": binaryResponse("Collection backup ZIP returned."),
    }),
  };
  paths["/v1/restores"] = {
    post: operation(
      "restoreCollectionBackup",
      {
        "200": { description: "Collection backup restored; connections need login." },
        "409": { description: "Restore target is not empty." },
        "415": { description: "Backup must be a ZIP archive." },
        "422": { description: "Backup package is invalid." },
      },
      {
        requestBody: {
          required: true,
          content: { "application/zip": { schema: { type: "string", format: "binary" } } },
        },
      },
    ),
  };
  paths["/v1/operations"] = {
    get: operation(
      "listCollectionOperations",
      { "200": { description: "Sanitized collection operations returned." } },
      { parameters: [queryParameter("limit", { type: "integer", minimum: 0, maximum: 500 })] },
    ),
  };
}
