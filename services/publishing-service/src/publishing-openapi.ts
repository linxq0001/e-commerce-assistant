export function extendPublishingOpenApi(document: Record<string, unknown>): void {
  const paths = document.paths as Record<string, unknown>;
  paths["/v1/imports/snapshot-packages"] = {
    post: {
      ...secure("importSnapshotPackage"),
      parameters: [{
        name: "Idempotency-Key",
        in: "header",
        required: true,
        schema: { type: "string" },
      }],
      requestBody: {
        required: true,
        content: { "application/zip": { schema: { type: "string", format: "binary" } } },
      },
      responses: {
        "201": { description: "Snapshot package imported." },
        "200": { description: "Existing import returned idempotently." },
        "409": { description: "Idempotency or package conflict." },
        "422": { description: "Snapshot package validation failed." },
      },
    },
  };
  const routes: RouteDescriptor[] = [
    route("GET", "/v1/imported-products", "listImportedProducts"),
    route("GET", "/v1/imported-products/{importedProductId}", "getImportedProduct"),
    route("GET", "/v1/imported-products/{importedProductId}/assets", "getImportedProductAsset"),
    route("POST", "/v1/imports/collection-snapshot", "importCollectionSnapshot"),
    route("GET", "/v1/target-stores", "listTargetStores"),
    route("POST", "/v1/target-stores", "createTargetStore"),
    route("DELETE", "/v1/target-stores/{storeId}", "deleteTargetStore"),
    route("POST", "/v1/target-stores/{storeId}/connect", "connectTargetStore"),
    route("POST", "/v1/target-stores/{storeId}/rules", "readTargetStoreRules"),
    route("POST", "/v1/target-stores/{storeId}/submission-mode", "setSubmissionMode"),
    route("PUT", "/v1/target-stores/{storeId}/defaults", "setTargetStoreDefaults"),
    route("POST", "/v1/claims", "claimImportedProducts"),
    route("GET", "/v1/placement-tasks", "listPlacementTasks"),
    route("POST", "/v1/placement-tasks/{taskId}/category", "confirmPlacementTaskCategory"),
    route("GET", "/v1/drafts", "listPublishingDrafts"),
    route("GET", "/v1/drafts/{draftId}", "getPublishingDraft"),
    route("GET", "/v1/drafts/{draftId}/revisions", "listDraftRevisions"),
    route("POST", "/v1/drafts/{draftId}/revisions", "saveDraftRevision"),
    route("POST", "/v1/drafts/{draftId}/media", "uploadDraftMedia"),
    route("POST", "/v1/drafts/{draftId}/confirm", "confirmPublication"),
    route("POST", "/v1/drafts/{draftId}/ai-suggestions", "createAiSuggestion"),
    route("GET", "/v1/drafts/{draftId}/ai-suggestions", "listAiSuggestions"),
    route("POST", "/v1/drafts/{draftId}/ai-suggestions/{suggestionId}/accept", "acceptAiSuggestion"),
    route("POST", "/v1/drafts/{draftId}/ai-suggestions/{suggestionId}/reject", "rejectAiSuggestion"),
    route("POST", "/v1/drafts/{draftId}/continue-old-snapshot", "continueOldSnapshot"),
    route("GET", "/v1/publication-attempts", "listPublicationAttempts"),
    route("POST", "/v1/publication-attempts/bulk", "bulkConfirmPublications"),
    route("GET", "/v1/publication-attempts/{attemptId}", "getPublicationAttempt"),
    route("POST", "/v1/publication-attempts/{attemptId}/manual-result", "recordManualPublicationResult"),
    route("POST", "/v1/publication-attempts/{attemptId}/sync", "syncPublicationAttempt"),
    route("GET", "/v1/operations", "listPublishingOperations"),
    route("POST", "/v1/backups", "createPublishingBackup"),
    route("POST", "/v1/restores", "restorePublishingBackup"),
  ];
  for (const { method, path, operationId } of routes) {
    const pathItem = (paths[path] ?? {}) as Record<string, unknown>;
    pathItem[method.toLowerCase()] = secure(operationId);
    paths[path] = pathItem;
  }
}

interface RouteDescriptor {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  operationId: string;
}

function route(
  method: RouteDescriptor["method"],
  path: string,
  operationId: string,
): RouteDescriptor {
  return { method, path, operationId };
}

function secure(operationId: string) {
  return { operationId, security: [{ bearerAuth: [] }] };
}
