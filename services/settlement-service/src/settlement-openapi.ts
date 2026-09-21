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
    description: "The body is the xlsx file itself. Send the original file name in the x-file-name header.",
    security: [{ bearerAuth: [] }],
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
    responses: {
      "200": { description: "Received orders with cost and profit, pending orders, and invalid orders." },
      "502": { description: "The selection service could not be reached." },
    },
  },
};

const paths: Record<SettlementRouteId, { path: string; method: string }> = {
  listSettlementImports: { path: "/v1/imports", method: "get" },
  importOfficialOrders: { path: "/v1/imports/official-orders", method: "post" },
  importForwarderLedger: { path: "/v1/imports/forwarder-ledger", method: "post" },
  getOrderProfitReport: { path: "/v1/order-profits", method: "get" },
};

export function extendSettlementOpenApi(document: Record<string, unknown>): void {
  const documentPaths = (document.paths ?? {}) as Record<string, Record<string, unknown>>;
  for (const id of Object.keys(paths) as SettlementRouteId[]) {
    const route = paths[id];
    documentPaths[route.path] = { ...(documentPaths[route.path] ?? {}), [route.method]: operations[id] };
  }
  document.paths = documentPaths;
}
