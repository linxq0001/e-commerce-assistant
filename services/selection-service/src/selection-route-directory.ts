export const selectionRoutes = [
  ["previewProductSelection", "POST", "/v1/product-selection-previews"],
  ["createProductSelection", "POST", "/v1/product-selections"],
  ["bulkDeleteProductSelections", "POST", "/v1/product-selections/bulk-delete"],
  ["deleteProductSelection", "DELETE", "/v1/product-selections/{selectionId}"],
  ["getProductSelection", "GET", "/v1/product-selections/{selectionId}"],
  ["updateProductSelection", "PATCH", "/v1/product-selections/{selectionId}"],
  ["listProductSelectionPricingPlans", "GET", "/v1/product-selections/{selectionId}/pricing-plans/{forwarderId}"],
  ["changeProductSelectionPricingPlans", "POST", "/v1/product-selections/{selectionId}/pricing-plans/{forwarderId}"],
  ["updateProductSelectionBackupLinks", "PUT", "/v1/product-selections/{selectionId}/backup-links"],
  ["listProductSelections", "GET", "/v1/product-selections"],
  ["listSelectedSupplierProductIds", "GET", "/v1/selected-supplier-product-ids"],
  ["publishProductSelection", "POST", "/v1/product-selections/{selectionId}/publish"],
  ["collectProductSelection", "POST", "/v1/product-selections/{selectionId}/collection"],
  ["listForwarders", "GET", "/v1/forwarders"],
  ["createForwarder", "POST", "/v1/forwarders"],
  ["updateForwarder", "PATCH", "/v1/forwarders/{forwarderId}"],
  ["setPrimaryForwarder", "PUT", "/v1/primary-forwarder"],
  ["getAutoSelectionKeywords", "GET", "/v1/auto-selection/keywords"],
  ["refreshAutoSelectionKeywords", "POST", "/v1/auto-selection/keywords/refresh"],
  ["createAutoSelectionRun", "POST", "/v1/auto-selection/runs"],
  ["createTrendingProductsRun", "POST", "/v1/auto-selection/runs/trending-products"],
  ["importCompetitorsRun", "POST", "/v1/auto-selection/runs/import-competitors"],
  ["listAutoSelectionRuns", "GET", "/v1/auto-selection/runs"],
  ["getAutoSelectionRun", "GET", "/v1/auto-selection/runs/{runId}"],
  ["resumeAutoSelectionRun", "POST", "/v1/auto-selection/runs/{runId}/resume"],
  ["cancelAutoSelectionRun", "POST", "/v1/auto-selection/runs/{runId}/cancel"],
  ["retryAutoSelectionSource", "POST", "/v1/auto-selection/runs/{runId}/sources/retry"],
  ["listAutoSelectionCandidates", "GET", "/v1/auto-selection/candidates"],
  ["updateAutoSelectionCandidate", "PATCH", "/v1/auto-selection/candidates/{candidateId}"],
  ["reSourceAutoSelectionCandidate", "POST", "/v1/auto-selection/candidates/{candidateId}/re-source"],
  ["refreshAutoSelectionCandidatePrice", "POST", "/v1/auto-selection/candidates/{candidateId}/refresh-price"],
  ["promoteAutoSelectionCandidate", "POST", "/v1/auto-selection/candidates/{candidateId}/promote"],
  ["rejectAutoSelectionCandidate", "POST", "/v1/auto-selection/candidates/{candidateId}/reject"],
] as const;

export type SelectionRouteId = (typeof selectionRoutes)[number][0];

export function getSelectionRoute(id: SelectionRouteId) {
  const route = selectionRoutes.find(([routeId]) => routeId === id);
  if (!route) throw new Error(`Unknown selection route: ${id}`);
  return { id: route[0], method: route[1], path: route[2] };
}

export function matchSelectionRoute(method: string | undefined, pathname: string) {
  if (!method) return undefined;
  for (const route of selectionRoutes) {
    if (route[1] !== method) continue;
    const parameters = matchPath(route[2], pathname);
    if (parameters) return { id: route[0], parameters };
  }
  return undefined;
}

function matchPath(template: string, pathname: string): Record<string, string> | undefined {
  const templateSegments = template.slice(1).split("/");
  const pathSegments = pathname.slice(1).split("/");
  if (templateSegments.length !== pathSegments.length) return undefined;
  const parameters: Record<string, string> = {};
  for (let index = 0; index < templateSegments.length; index += 1) {
    const parameter = /^\{(.+)\}$/.exec(templateSegments[index]!)?.[1];
    const pathSegment = pathSegments[index]!;
    if (parameter) {
      if (!pathSegment) return undefined;
      parameters[parameter] = pathSegment;
    } else if (templateSegments[index] !== pathSegment) return undefined;
  }
  return parameters;
}
