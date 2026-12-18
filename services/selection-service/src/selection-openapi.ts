import { getSelectionRoute, type SelectionRouteId } from "./selection-route-directory.js";

const bearerSecurity = [{ bearerAuth: [] }];
const jsonBody = (schema: object) => ({ required: true, content: { "application/json": { schema } } });
const parameter = (name: string, location: "path" | "query", schema: object, required = false) => ({ name, in: location, required, schema });
const idempotencyParameter = { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", minLength: 1 } };

function operation(operationId: string, responses: Record<string, { description: string }>, extra: Record<string, unknown> = {}) {
  return {
    operationId,
    security: bearerSecurity,
    responses: Object.fromEntries(Object.entries({ ...responses, "401": { description: "Authentication is required." } }).map(([status, response]) => [
      status,
      { ...response, content: status.startsWith("2") ? { "application/json": { schema: { type: "object" } } } : { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } } },
    ])),
    ...extra,
  };
}

function setOperation(paths: Record<string, unknown>, routeId: SelectionRouteId, definition: Record<string, unknown>) {
  const route = getSelectionRoute(routeId);
  const pathItem = (paths[route.path] as Record<string, unknown> | undefined) ?? {};
  pathItem[route.method.toLowerCase()] = definition;
  paths[route.path] = pathItem;
}

export function extendSelectionOpenApi(document: Record<string, unknown>): void {
  const paths = document.paths as Record<string, unknown>;
  const components = document.components as Record<string, unknown>;
  components.schemas = {
    ...((components.schemas as Record<string, unknown> | undefined) ?? {}),
    Problem: {
      type: "object",
      required: ["type", "title", "status", "code", "detail", "retryable"],
      properties: {
        type: { type: "string", format: "uri" }, title: { type: "string" }, status: { type: "integer" },
        code: { type: "string" }, detail: { type: "string" }, retryable: { type: "boolean" },
      },
    },
  };
  setOperation(paths, "previewProductSelection", operation("previewProductSelection", {
    "200": { description: "Product selection evaluation returned without persistence." },
    "400": { description: "Product selection inputs are invalid." },
  }, { requestBody: jsonBody(productSelectionInputSchema()) }));
  setOperation(paths, "createProductSelection", operation("createProductSelection", {
    "200": { description: "Existing idempotent product selection returned." },
    "201": { description: "Merchant-selected product saved." },
    "400": { description: "Product selection inputs or idempotency key are invalid." },
    "409": { description: "Idempotency key conflicts." },
  }, {
    parameters: [idempotencyParameter],
    requestBody: jsonBody(productSelectionInputSchema()),
  }));
  setOperation(paths, "bulkDeleteProductSelections", operation("bulkDeleteProductSelections", {
    "200": { description: "Selected product records deleted." },
    "400": { description: "Selection IDs are invalid." },
  }, {
    requestBody: jsonBody({
      type: "object",
      required: ["selectionIds"],
      properties: { selectionIds: { type: "array", minItems: 1, maxItems: 100, items: { type: "string" } } },
    }),
  }));
  setOperation(paths, "deleteProductSelection", operation("deleteProductSelection", {
    "200": { description: "Product selection deleted." },
    "404": { description: "Product selection not found." },
  }, { parameters: [parameter("selectionId", "path", { type: "string" }, true)] }));
  setOperation(paths, "listProductSelections", operation("listProductSelections", {
    "200": { description: "Paginated merchant-selected products returned." },
  }, { parameters: [
    parameter("limit", "query", { type: "integer", minimum: 1, maximum: 200 }),
    parameter("offset", "query", { type: "integer", minimum: 0, maximum: 1_000_000 }),
    parameter("productCode", "query", { type: "string", minLength: 1 }),
    parameter("exactProductCode", "query", { type: "string", minLength: 1 }),
    parameter("decision", "query", { type: "string", minLength: 1 }),
    parameter("publishingDraftId", "query", { type: "string", minLength: 1 }),
    parameter("category", "query", { enum: ["women_apparel", "women_shoes"] }),
    parameter("recommended", "query", { type: "string", enum: ["true", "false"] }),
    parameter("createdDate", "query", { type: "string", format: "date" }),
  ] }));
  setOperation(paths, "listSelectedSupplierProductIds", operation("listSelectedSupplierProductIds", {
    "200": { description: "Supplier product IDs of every saved selection, for de-duplicating new evaluations." },
  }));
  setOperation(paths, "getProductSelection", operation("getProductSelection", {
    "200": { description: "Merchant-selected product returned with its collection status." },
    "404": { description: "Product selection not found." },
  }, { parameters: [parameter("selectionId", "path", { type: "string" }, true)] }));
  setOperation(paths, "updateProductSelection", operation("updateProductSelection", {
    "200": { description: "Product costs and selected pricing updated; evaluation recalculated." },
    "400": { description: "Product costs, quote, discount, or forwarder are invalid." },
    "404": { description: "Product selection not found." },
  }, {
    parameters: [parameter("selectionId", "path", { type: "string" }, true)],
    requestBody: jsonBody({
      type: "object",
      required: ["supplierPriceCny", "weightKg"],
      properties: {
        supplierPriceCny: { type: "number", exclusiveMinimum: 0 },
        shippingCostCny: { type: "number", minimum: 0 },
        weightKg: { type: "number", exclusiveMinimum: 0 },
        competitorProductUrl: { type: "string", format: "uri" },
        suggestedSalePriceUsd: { type: "number", exclusiveMinimum: 0 },
        marketingDiscountRate: { type: "number", exclusiveMinimum: 0, maximum: 1 },
        forwarderId: { type: ["string", "null"], description: "Explicit forwarder for this record; null follows the primary forwarder." },
      },
    }),
  }));
  const pricingPlanParameters = [
    parameter("selectionId", "path", { type: "string" }, true),
    parameter("forwarderId", "path", { type: "string" }, true),
  ];
  setOperation(paths, "listProductSelectionPricingPlans", operation("listProductSelectionPricingPlans", {
    "200": { description: "Pricing plans for the selected product and forwarder." },
    "404": { description: "Product selection not found." },
  }, { parameters: pricingPlanParameters }));
  setOperation(paths, "changeProductSelectionPricingPlans", operation("changeProductSelectionPricingPlans", {
    "200": { description: "Updated pricing plans and product selection." },
    "400": { description: "Invalid plan data." },
    "404": { description: "Product selection or pricing plan not found." },
    "409": { description: "The forwarder is unconfigured, the name is already used, or the plan is current." },
  }, {
    parameters: pricingPlanParameters,
    requestBody: jsonBody({
      type: "object",
      required: ["action"],
      properties: {
        action: { enum: ["create", "update", "delete", "activate"] },
        planId: { type: "string" },
        name: { type: "string", minLength: 1 },
        quoteUsd: { type: "number", exclusiveMinimum: 0 },
        discountRate: { type: "number", exclusiveMinimum: 0, maximum: 1 },
      },
    }),
  }));
  setOperation(paths, "updateProductSelectionBackupLinks", operation("updateProductSelectionBackupLinks", {
    "200": { description: "Backup 1688 supplier links replaced; the stored backup link list is returned." },
    "400": { description: "Backup supplier links are not a bounded list of 1688 product detail URLs." },
    "404": { description: "Product selection not found." },
  }, {
    parameters: [parameter("selectionId", "path", { type: "string" }, true)],
    requestBody: jsonBody({
      type: "object",
      required: ["backupSupplierProductUrls"],
      properties: {
        backupSupplierProductUrls: {
          type: "array",
          maxItems: 10,
          items: { type: "string", format: "uri" },
        },
      },
    }),
  }));
  setOperation(paths, "collectProductSelection", operation("collectProductSelection", {
    "202": { description: "Supplier product collection queued." },
    "404": { description: "Product selection not found." },
  }, { parameters: [parameter("selectionId", "path", { type: "string" }, true)] }));
  setOperation(paths, "publishProductSelection", operation("publishProductSelection", {
    "202": { description: "Collection queued; the selection worker will create a target-platform publishing draft." },
    "404": { description: "Product selection not found." },
    "409": { description: "Publishing service is unavailable." },
  }, {
    parameters: [parameter("selectionId", "path", { type: "string" }, true)],
    requestBody: jsonBody({
      type: "object",
      required: ["platform"],
      properties: { platform: { type: "string", minLength: 1, maxLength: 100 } },
    }),
  }));
  setOperation(paths, "listForwarders", operation("listForwarders", {
    "200": { description: "Freight forwarder quotes and the primary forwarder returned." },
  }));
  setOperation(paths, "createForwarder", operation("createForwarder", {
    "201": { description: "Freight forwarder created." },
    "400": { description: "Forwarder name or quote values are invalid." },
    "409": { description: "A forwarder with this name already exists." },
  }, { requestBody: jsonBody(forwarderSchema(true)) }));
  setOperation(paths, "updateForwarder", operation("updateForwarder", {
    "200": { description: "Forwarder quote, name, or enabled state updated; saved selections recalculated." },
    "400": { description: "Forwarder name, quote values, or enabled state are invalid." },
    "404": { description: "Forwarder not found." },
    "409": { description: "A forwarder with this name already exists." },
  }, {
    parameters: [parameter("forwarderId", "path", { type: "string" }, true)],
    requestBody: jsonBody(forwarderSchema(false)),
  }));
  setOperation(paths, "setPrimaryForwarder", operation("setPrimaryForwarder", {
    "200": { description: "Primary forwarder updated; saved selections that follow it recalculated." },
    "400": { description: "The chosen forwarder is disabled." },
    "404": { description: "Forwarder not found." },
  }, {
    requestBody: jsonBody({
      type: "object",
      required: ["forwarderId"],
      properties: { forwarderId: { type: "string", minLength: 1 } },
    }),
  }));
  setOperation(paths, "getAutoSelectionKeywords", operation("getAutoSelectionKeywords", {
    "200": { description: "Latest market keyword snapshot and local CSV keywords returned." },
  }));
  setOperation(paths, "refreshAutoSelectionKeywords", operation("refreshAutoSelectionKeywords", {
    "200": { description: "Market analysis keywords refreshed from store." },
    "409": { description: "Store service unavailable or login required." },
  }, {
    requestBody: jsonBody({
      type: "object",
      required: ["storeId"],
      properties: {
        storeId: { type: "string" },
        category: { enum: ["women_shoes", "women_apparel"] },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
    }),
  }));
  setOperation(paths, "createAutoSelectionRun", operation("createAutoSelectionRun", {
    "201": { description: "Auto selection run queued." },
  }, {
    requestBody: jsonBody({
      type: "object",
      required: ["keywords"],
      properties: { keywords: { type: "array" } },
    }),
  }));
  setOperation(paths, "createTrendingProductsRun", operation("createTrendingProductsRun", {
    "201": { description: "Seeded auto selection run created from SHEIN seller center trending products." },
    "409": { description: "Store service unavailable or login required." },
  }, {
    requestBody: jsonBody({
      type: "object",
      required: ["storeId"],
      properties: { storeId: { type: "string" } },
    }),
  }));
  setOperation(paths, "importCompetitorsRun", operation("importCompetitorsRun", {
    "201": { description: "Seeded auto selection run created from imported competitor CSV or list." },
  }, {
    requestBody: jsonBody({
      type: "object",
      properties: {
        csvText: { type: "string" },
        competitors: { type: "array" },
      },
    }),
  }));
  setOperation(paths, "listAutoSelectionRuns", operation("listAutoSelectionRuns", {
    "200": { description: "Auto selection runs returned." },
  }));
  setOperation(paths, "getAutoSelectionRun", operation("getAutoSelectionRun", {
    "200": { description: "Auto selection run returned." },
    "404": { description: "Auto selection run not found." },
  }, { parameters: [parameter("runId", "path", { type: "string" }, true)] }));
  setOperation(paths, "resumeAutoSelectionRun", operation("resumeAutoSelectionRun", {
    "200": { description: "Auto selection run resumed." },
    "409": { description: "Run state cannot be resumed." },
  }, { parameters: [parameter("runId", "path", { type: "string" }, true)] }));
  setOperation(paths, "cancelAutoSelectionRun", operation("cancelAutoSelectionRun", {
    "200": { description: "Auto selection run cancelled." },
  }, { parameters: [parameter("runId", "path", { type: "string" }, true)] }));
  setOperation(paths, "listAutoSelectionCandidates", operation("listAutoSelectionCandidates", {
    "200": { description: "Auto selection candidates returned." },
  }));
  setOperation(paths, "updateAutoSelectionCandidate", operation("updateAutoSelectionCandidate", {
    "200": { description: "Auto selection candidate updated and recalculated." },
  }, {
    parameters: [parameter("candidateId", "path", { type: "string" }, true)],
    requestBody: jsonBody({ type: "object" }),
  }));
  setOperation(paths, "promoteAutoSelectionCandidate", operation("promoteAutoSelectionCandidate", {
    "201": { description: "Candidate promoted to product selection and queued for collection." },
  }, {
    parameters: [parameter("candidateId", "path", { type: "string" }, true)],
  }));
  setOperation(paths, "rejectAutoSelectionCandidate", operation("rejectAutoSelectionCandidate", {
    "200": { description: "Candidate rejected and placed in 30-day cooldown." },
  }, {
    parameters: [parameter("candidateId", "path", { type: "string" }, true)],
  }));
}

function forwarderSchema(requireAll: boolean) {
  const properties = {
    name: { type: "string", minLength: 1 },
    internationalFreightCnyPerKg: { type: "number", exclusiveMinimum: 0 },
    packingFeeCny: { type: "number", minimum: 0 },
    operationFeeCny: { type: "number", minimum: 0 },
    lastMileFeeCny: { type: "number", minimum: 0 },
    enabled: { type: "boolean" },
  };
  return requireAll
    ? {
      type: "object",
      required: ["name", "internationalFreightCnyPerKg", "packingFeeCny", "operationFeeCny", "lastMileFeeCny"],
      properties,
    }
    : { type: "object", properties };
}

function productSelectionInputSchema() {
  return {
    type: "object",
    required: ["category", "supplierProductUrl", "supplierPriceCny", "weightKg", "competitorPriceUsd"],
    properties: {
      category: { enum: ["women_apparel", "women_shoes"] },
      productCode: { type: "string" }, supplierProductUrl: { type: "string", format: "uri" },
      supplierPriceCny: { type: "number", exclusiveMinimum: 0 }, shippingCostCny: { type: "number", minimum: 0 },
      weightKg: { type: "number", exclusiveMinimum: 0 },
      competitorProductUrl: { type: "string", format: "uri" }, competitorPriceUsd: { type: "number", exclusiveMinimum: 0 },
      forwarderId: { type: ["string", "null"], description: "Optional freight forwarder; defaults to the primary forwarder." },
    },
  };
}
