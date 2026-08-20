export const collectionRoutes = [
  ["listCollectionConnections", "GET", "/v1/collection-connections"],
  ["connectCollectionSource", "POST", "/v1/collection-connections/{platform}"],
  ["createCollectionBatch", "POST", "/v1/collection-batches"],
  ["listCollectionBatches", "GET", "/v1/collection-batches"],
  ["getCollectionBatch", "GET", "/v1/collection-batches/{batchId}"],
  ["retryCollectionItem", "POST", "/v1/collection-items/{itemId}/retry"],
  ["cancelCollectionItem", "POST", "/v1/collection-items/{itemId}/cancel"],
  [
    "confirmCollectionItemCategory",
    "POST",
    "/v1/collection-items/{itemId}/standard-category",
  ],
  ["listSharedProducts", "GET", "/v1/shared-products"],
  ["getSharedProduct", "GET", "/v1/shared-products/{sourceProductId}"],
  [
    "exportSnapshotPackage",
    "GET",
    "/v1/shared-products/{sourceProductId}/snapshot-package",
  ],
  [
    "exportHistoricalSnapshotPackage",
    "GET",
    "/v1/product-snapshots/{snapshotId}/snapshot-package",
  ],
  [
    "createCorrectiveCollection",
    "POST",
    "/v1/shared-products/{sourceProductId}/corrections",
  ],
  [
    "listSnapshotHistory",
    "GET",
    "/v1/shared-products/{sourceProductId}/snapshots",
  ],
  [
    "compareSnapshots",
    "GET",
    "/v1/shared-products/{sourceProductId}/snapshot-comparison",
  ],
  [
    "archiveSharedProduct",
    "POST",
    "/v1/shared-products/{sourceProductId}/archive",
  ],
  [
    "getSharedProductAsset",
    "GET",
    "/v1/shared-products/{sourceProductId}/assets",
  ],
  ["listDuplicateHints", "GET", "/v1/duplicate-hints"],
  ["decideDuplicateHint", "POST", "/v1/duplicate-hints/{hintId}"],
  ["createCollectionBackup", "GET", "/v1/backups"],
  ["restoreCollectionBackup", "POST", "/v1/restores"],
  ["listCollectionOperations", "GET", "/v1/operations"],
] as const;

export type CollectionRouteId = (typeof collectionRoutes)[number][0];

export function getCollectionRoute(id: CollectionRouteId) {
  const route = collectionRoutes.find(([routeId]) => routeId === id);
  if (!route) throw new Error(`Unknown collection route: ${id}`);
  return { id: route[0], method: route[1], path: route[2] };
}

export function matchCollectionRoute(
  method: string | undefined,
  pathname: string,
) {
  if (!method) return undefined;
  for (const route of collectionRoutes) {
    if (route[1] !== method) continue;
    const parameters = matchPath(route[2], pathname);
    if (parameters) return { id: route[0], parameters };
  }
  return undefined;
}

function matchPath(
  template: string,
  pathname: string,
): Record<string, string> | undefined {
  const templateSegments = template.slice(1).split("/");
  const pathSegments = pathname.slice(1).split("/");
  if (templateSegments.length !== pathSegments.length) return undefined;
  const parameters: Record<string, string> = {};
  for (let index = 0; index < templateSegments.length; index += 1) {
    const templateSegment = templateSegments[index]!;
    const pathSegment = pathSegments[index]!;
    const parameter = /^\{(.+)\}$/.exec(templateSegment)?.[1];
    if (parameter) {
      if (!pathSegment) return undefined;
      parameters[parameter] = pathSegment;
    } else if (templateSegment !== pathSegment) return undefined;
  }
  return parameters;
}
