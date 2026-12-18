import type { SettlementRouteId } from "./settlement-route-directory.js";

const operations: Record<SettlementRouteId, Record<string, unknown>> = {
  listSettlementImports: {
    operationId: "listSettlementImports",
    summary: "List recorded settlement imports",
    security: [{ bearerAuth: [] }],
    responses: { "200": { description: "Import history, newest first." } },
  },
  importOfficialOrders: {
    operationId: "importOfficialOrders",
    summary: "Import a SHEIN official order export",
    description: "The body is the xlsx file itself. The selected store receives its own latest snapshot.",
    security: [{ bearerAuth: [] }],
    parameters: [
      { name: "x-file-name", in: "header", required: true, schema: { type: "string" } },
      { name: "x-store-id", in: "header", required: true, schema: { type: "string" } },
      { name: "x-store-name", in: "header", required: true, schema: { type: "string" } },
    ],
    requestBody: {
      required: true,
      content: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {} },
    },
    responses: {
      "201": { description: "The export was recorded." },
      "200": { description: "The same export was already recorded." },
      "400": { description: "The upload is not a readable order export." },
    },
  },
  importForwarderLedger: {
    operationId: "importForwarderLedger",
    summary: "Import a forwarder daily ledger",
    description: "The body is the xlsx file itself. Send the original file name in the x-file-name header.",
    security: [{ bearerAuth: [] }],
    parameters: [{ name: "x-file-name", in: "header", required: true, schema: { type: "string" } }],
    requestBody: {
      required: true,
      content: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {} },
    },
    responses: {
      "201": { description: "The ledger was recorded." },
      "200": { description: "The same ledger was already recorded." },
      "400": { description: "The upload is not a readable ledger." },
    },
  },
  getOrderProfitReport: {
    operationId: "getOrderProfitReport",
    summary: "Read the order profit report",
    description: "Joins official order lines, forwarder receipts and selection pricing.",
    security: [{ bearerAuth: [] }],
    parameters: [{
      name: "allowMissingPricing",
      in: "query",
      schema: { type: "boolean" },
      description: "When pricing is unavailable, return orders with null line costs and profits and pricingUnavailable=true.",
    }],
    responses: {
      "200": { description: "Received orders with cost and profit, pending orders, and invalid orders." },
      "502": { description: "The selection service could not be reached." },
    },
  },
  listOrderSyncStatuses: {
    operationId: "listOrderSyncStatuses", summary: "List per-store order synchronization status",
    security: [{ bearerAuth: [] }], responses: { "200": { description: "Synchronization status" } },
  },
  listOrderSyncRuns: {
    operationId: "listOrderSyncRuns", summary: "List order synchronization runs",
    security: [{ bearerAuth: [] }], responses: { "200": { description: "Synchronization runs" } },
  },
  createOrderSyncRun: {
    operationId: "createOrderSyncRun", summary: "Queue an immediate store synchronization",
    security: [{ bearerAuth: [] }], responses: { "202": { description: "Synchronization queued" } },
  },
  listReturns: {
    operationId: "listReturns", summary: "List synchronized return cases",
    security: [{ bearerAuth: [] }], responses: { "200": { description: "Return cases" } },
  },
};

const paths: Record<SettlementRouteId, { path: string; method: string }> = {
  listSettlementImports: { path: "/v1/imports", method: "get" },
  importOfficialOrders: { path: "/v1/imports/official-orders", method: "post" },
  importForwarderLedger: { path: "/v1/imports/forwarder-ledger", method: "post" },
  getOrderProfitReport: { path: "/v1/order-profits", method: "get" },
  listOrderSyncStatuses: { path: "/v1/order-sync-statuses", method: "get" },
  listOrderSyncRuns: { path: "/v1/order-sync-runs", method: "get" },
  createOrderSyncRun: { path: "/v1/order-sync-runs", method: "post" },
  listReturns: { path: "/v1/returns", method: "get" },
};

export function extendSettlementOpenApi(document: Record<string, unknown>): void {
  const documentPaths = (document.paths ?? {}) as Record<string, Record<string, unknown>>;
  for (const id of Object.keys(paths) as SettlementRouteId[]) {
    const route = paths[id];
    documentPaths[route.path] = { ...(documentPaths[route.path] ?? {}), [route.method]: operations[id] };
  }
  document.paths = documentPaths;
}
