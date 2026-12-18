export const settlementRoutes = [
  ["listSettlementImports", "GET", "/v1/imports"],
  ["importOfficialOrders", "POST", "/v1/imports/official-orders"],
  ["importForwarderLedger", "POST", "/v1/imports/forwarder-ledger"],
  ["getOrderProfitReport", "GET", "/v1/order-profits"],
  ["listOrderSyncStatuses", "GET", "/v1/order-sync-statuses"],
  ["listOrderSyncRuns", "GET", "/v1/order-sync-runs"],
  ["createOrderSyncRun", "POST", "/v1/order-sync-runs"],
  ["listReturns", "GET", "/v1/returns"],
] as const;

export type SettlementRouteId = (typeof settlementRoutes)[number][0];

export function matchSettlementRoute(method: string | undefined, pathname: string) {
  if (!method) return undefined;
  for (const [id, routeMethod, path] of settlementRoutes) {
    if (routeMethod === method && path === pathname) return { id: id as SettlementRouteId };
  }
  return undefined;
}
