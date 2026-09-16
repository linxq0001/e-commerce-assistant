export function extendPublishingOpenApi(document: Record<string, unknown>): void {
  const paths = document.paths as Record<string, unknown>;
  const routes: RouteDescriptor[] = [
    route("GET", "/v1/target-stores", "listTargetStores"),
    route("POST", "/v1/target-stores", "createTargetStore"),
    route("DELETE", "/v1/target-stores/{storeId}", "deleteTargetStore"),
    route("POST", "/v1/target-stores/{storeId}/connect", "connectTargetStore"),
    route("POST", "/v1/target-stores/{storeId}/rules", "readTargetStoreRules"),
    route("POST", "/v1/target-stores/{storeId}/submission-mode", "setSubmissionMode"),
    route("PUT", "/v1/target-stores/{storeId}/defaults", "setTargetStoreDefaults"),
    route("POST", "/v1/claims", "claimCollectedProducts"),
    route("GET", "/v1/platform-products", "listPlatformProducts"),
    route("POST", "/v1/platform-products/claims", "claimPlatformProducts"),
    route("GET", "/v1/platform-products/{platformProductId}", "getPlatformProduct"),
    route("DELETE", "/v1/platform-products/{platformProductId}", "deletePlatformProduct"),
    route("POST", "/v1/platform-products/{platformProductId}/revisions", "savePlatformProductRevision"),
    route("POST", "/v1/platform-products/{platformProductId}/placements", "dispatchPlatformProduct"),
    route("DELETE", "/v1/platform-products/{platformProductId}/placements/{storeId}", "deletePlatformProductPlacement"),
    route("GET", "/v1/platform-drafts", "listPlatformDrafts"),
    route("POST", "/v1/platform-drafts/claims", "claimPlatformDrafts"),
    route("GET", "/v1/platform-drafts/{draftId}", "getPlatformDraft"),
    route("POST", "/v1/platform-drafts/{draftId}/revisions", "savePlatformDraftRevision"),
    route("POST", "/v1/platform-drafts/{draftId}/field-schema", "preparePlatformDraftFieldSchema"),
    route("POST", "/v1/platform-drafts/{draftId}/category-resolution", "resolvePlatformDraftCategory"),
    route("GET", "/v1/category-catalogs/{platform}", "getLocalCategoryCatalog"),
    route("POST", "/v1/category-catalogs/{platform}/sync", "syncCategoryCatalog"),
    route("POST", "/v1/category-collections", "queueCategoryFieldCollection"),
    route("POST", "/v1/category-collections/cancel", "cancelCategoryFieldCollection"),
    route("POST", "/v1/platform-drafts/{draftId}/preflight", "preflightPlatformDraft"),
    route("POST", "/v1/platform-drafts/{draftId}/publish", "publishPlatformDraft"),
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
    route("GET", "/v1/publication-attempts", "listPublicationAttempts"),
    route("POST", "/v1/publication-attempts/bulk", "bulkConfirmPublications"),
    route("GET", "/v1/publication-attempts/{attemptId}", "getPublicationAttempt"),
    route("POST", "/v1/publication-attempts/{attemptId}/manual-result", "recordManualPublicationResult"),
    route("POST", "/v1/publication-attempts/{attemptId}/sync", "syncPublicationAttempt"),
    route("POST", "/v1/publication-attempts/{attemptId}/browser-authorization", "confirmBrowserAuthorization"),
    route("GET", "/v1/operations", "listPublishingOperations"),
    route("GET", "/v1/publication-tasks", "listPublicationTasks"),
    route("GET", "/v1/publication-tasks/{attemptId}", "getPublicationTask"),
    route("POST", "/v1/publication-tasks/{attemptId}/pause", "pausePublicationTask"),
    route("POST", "/v1/publication-tasks/{attemptId}/resume", "resumePublicationTask"),
    route("POST", "/v1/publication-tasks/{attemptId}/cancel", "cancelPublicationTask"),
    route("GET", "/v1/publication-history", "listPublicationHistory"),
    route("GET", "/v1/publication-history/eligibility", "getStorePublicationEligibility"),
    route("DELETE", "/v1/publication-history/{historyId}", "removePublicationHistory"),
    route("POST", "/v1/backups", "createPublishingBackup"),
    route("POST", "/v1/restores", "restorePublishingBackup"),
  ];
  for (const { method, path, operationId } of routes) {
    const pathItem = (paths[path] ?? {}) as Record<string, unknown>;
    pathItem[method.toLowerCase()] = secure(operationId);
    paths[path] = pathItem;
  }
  const storeIds = {
    type: "array", minItems: 1, maxItems: 100, uniqueItems: true,
    items: { type: "string", minLength: 1 },
  };
  const resultItem = {
    type: "object",
    required: ["storeId", "ok", "issues"],
    properties: {
      storeId: { type: "string" }, ok: { type: "boolean" }, attemptId: { type: "string" },
      code: { type: "string" }, detail: { type: "string" },
      issues: { type: "array", items: { type: "string" } },
      fieldLabels: { type: "object", additionalProperties: { type: "string" } },
    },
  };
  const responseSchema = {
    type: "object", required: ["draftId", "revisionId", "items"],
    properties: {
      draftId: { type: "string" }, revisionId: { type: "string" },
      items: { type: "array", items: resultItem },
    },
  };
  const preflightPath = paths["/v1/platform-drafts/{draftId}/preflight"] as { post: Record<string, unknown> };
  preflightPath.post = {
    ...preflightPath.post,
    parameters: [pathParameter("draftId")],
    requestBody: jsonRequest({ type: "object", required: ["storeIds"], properties: { storeIds } }),
    responses: { "200": jsonResponse("Per-store preflight results.", responseSchema) },
  };
  const publishPath = paths["/v1/platform-drafts/{draftId}/publish"] as { post: Record<string, unknown> };
  publishPath.post = {
    ...publishPath.post,
    parameters: [pathParameter("draftId"), {
      name: "Idempotency-Key", in: "header", required: true,
      schema: { type: "string", minLength: 1 },
    }],
    requestBody: jsonRequest({
      type: "object", required: ["storeIds", "revisionId", "confirmed"],
      properties: { storeIds, revisionId: { type: "string", minLength: 1 }, confirmed: { const: true } },
    }),
    responses: {
      "200": jsonResponse("Idempotent multi-store publication result.", responseSchema),
      "202": jsonResponse("Multi-store publication accepted with per-store results.", responseSchema),
      "409": { description: "The draft revision changed or the idempotency key conflicts." },
    },
  };
  // 调度台与发布历史的契约：客户端要能据此处理筛选、分页和稳定冲突码。
  const taskListPath = paths["/v1/publication-tasks"] as { get: Record<string, unknown> };
  taskListPath.get = {
    ...taskListPath.get,
    parameters: [queryParameter("limit", { type: "integer", minimum: 1, maximum: 500 })],
    responses: {
      "200": jsonResponse("Non-terminal publication tasks grouped for operators.", {
        type: "object",
        required: ["items"],
        properties: { items: { type: "array", items: taskSchema() } },
      }),
    },
  };
  for (const [path, operationId] of [
    ["/v1/publication-tasks/{attemptId}", "getPublicationTask"],
    ["/v1/publication-tasks/{attemptId}/pause", "pausePublicationTask"],
    ["/v1/publication-tasks/{attemptId}/resume", "resumePublicationTask"],
    ["/v1/publication-tasks/{attemptId}/cancel", "cancelPublicationTask"],
  ] as const) {
    const pathItem = paths[path] as Record<string, Record<string, unknown>>;
    const method = path.endsWith("}") ? "get" : "post";
    pathItem[method] = {
      ...pathItem[method],
      operationId,
      parameters: [pathParameter("attemptId")],
      responses: {
        "200": jsonResponse("The updated publication task projection.", taskSchema()),
        "404": { description: "The publication task does not exist." },
        ...(method === "post" ? {
          "409": {
            description:
              "The command is not allowed in the current state. Stable codes: " +
              "publication_result_already_recorded, publication_already_cancelled, " +
              "publication_cancel_in_progress, publication_not_paused.",
          },
        } : {}),
      },
    };
  }
  const historyPath = paths["/v1/publication-history"] as { get: Record<string, unknown> };
  historyPath.get = {
    ...historyPath.get,
    parameters: [
      queryParameter("platform", { type: "string" }),
      queryParameter("storeId", { type: "string" }),
      queryParameter("productCode", { type: "string" }),
      queryParameter("result", { type: "string" }),
      queryParameter("page", { type: "integer", minimum: 1 }),
      queryParameter("pageSize", { type: "integer", minimum: 1, maximum: 100 }),
    ],
    responses: {
      "200": jsonResponse("One page of store publication results.", {
        type: "object",
        required: ["items", "page", "pageSize", "total", "hasMore"],
        properties: {
          items: { type: "array", items: historyRecordSchema() },
          page: { type: "integer" },
          pageSize: { type: "integer" },
          total: { type: "integer" },
          hasMore: { type: "boolean" },
        },
      }),
    },
  };
  const eligibilityPath = paths["/v1/publication-history/eligibility"] as { get: Record<string, unknown> };
  eligibilityPath.get = {
    ...eligibilityPath.get,
    parameters: [
      { ...queryParameter("platform", { type: "string" }), required: true },
      { ...queryParameter("productCode", { type: "string" }), required: true },
      {
        name: "storeId",
        in: "query",
        required: true,
        description: "Repeat for each target store on the selected platform.",
        schema: storeIds,
      },
    ],
    responses: {
      "200": jsonResponse("Per-store publication eligibility for one product code.", {
        type: "object",
        required: ["productCode", "items"],
        properties: {
          productCode: { type: "string" },
          items: {
            type: "array",
            items: {
              type: "object",
              required: ["storeId", "storeName", "state", "code", "reason"],
              properties: {
                storeId: { type: "string" },
                storeName: { type: "string" },
                state: {
                  type: "string",
                  enum: ["available", "publishing", "already_published", "sync_required"],
                },
                code: { type: "string" },
                reason: { type: "string" },
                historyId: { type: ["string", "null"] },
              },
            },
          },
        },
      }),
      "400": { description: "A store does not belong to the selected platform." },
      "404": { description: "A target store does not exist." },
    },
  };
  const removeHistoryPath = paths["/v1/publication-history/{historyId}"] as { delete: Record<string, unknown> };
  removeHistoryPath.delete = {
    ...removeHistoryPath.delete,
    operationId: "removePublicationHistory",
    parameters: [pathParameter("historyId")],
    responses: {
      "200": jsonResponse("The record is removed from the default history view.", {
        type: "object",
        required: ["historyId", "removedAt", "alreadyRemoved"],
        properties: {
          historyId: { type: "string" },
          removedAt: { type: "string", format: "date-time" },
          alreadyRemoved: { type: "boolean" },
        },
      }),
      "404": { description: "The publication history record does not exist." },
      "409": {
        description:
          "The record still has no final result. Stable code: publication_history_not_deletable.",
      },
    },
  };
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

function pathParameter(name: string) {
  return { name, in: "path", required: true, schema: { type: "string", minLength: 1 } };
}

function queryParameter(name: string, schema: object) {
  return { name, in: "query", required: false, schema };
}

function taskSchema() {
  return {
    type: "object",
    required: [
      "attemptId", "draftId", "storeId", "productCode", "title", "platform", "storeName",
      "status", "controlState", "group", "currentStep", "nextStep", "createdAt", "updatedAt",
      "actions", "steps", "events",
    ],
    properties: {
      attemptId: { type: "string" },
      draftId: { type: "string" },
      revisionId: { type: "string" },
      storeId: { type: "string" },
      productCode: { type: ["string", "null"] },
      title: { type: ["string", "null"] },
      platform: { type: "string" },
      storeName: { type: "string" },
      status: { type: "string" },
      controlState: {
        type: "string",
        enum: ["active", "pause_requested", "paused", "cancel_requested", "cancelled"],
      },
      executionState: { type: ["string", "null"] },
      group: { type: "string", enum: ["running", "queued", "paused"] },
      currentStep: { type: ["string", "null"] },
      nextStep: { type: ["string", "null"] },
      platformReason: { type: ["string", "null"] },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
      actions: {
        type: "array",
        description: "Control commands the server currently accepts for this task.",
        items: { type: "string", enum: ["pause", "resume", "cancel"] },
      },
      authorizationChallenge: {
        type: ["object", "null"],
        properties: {
          challengeId: { type: "string" },
          message: { type: ["string", "null"] },
          expiresAt: { type: ["string", "null"] },
          hasScreenshot: { type: "boolean" },
        },
      },
      steps: {
        type: "array",
        items: {
          type: "object",
          required: ["step", "status"],
          properties: {
            step: { type: "string" },
            status: { type: "string", enum: ["completed", "current", "upcoming"] },
            completedAt: { type: ["string", "null"] },
          },
        },
      },
      events: {
        type: "array",
        items: {
          type: "object",
          required: ["action", "result", "occurredAt"],
          properties: {
            action: { type: "string" },
            result: { type: "string" },
            occurredAt: { type: "string", format: "date-time" },
            step: { type: ["string", "null"] },
            reason: { type: ["string", "null"] },
          },
        },
      },
    },
  };
}

function historyRecordSchema() {
  return {
    type: "object",
    required: [
      "historyId", "productCode", "title", "platform", "storeId", "storeName",
      "result", "platformProductId", "submittedAt", "lastSyncedAt", "createdAt", "deletable",
    ],
    properties: {
      historyId: { type: "string" },
      productCode: { type: "string" },
      title: { type: ["string", "null"] },
      platform: { type: "string" },
      storeId: { type: "string" },
      storeName: { type: "string" },
      result: { type: "string" },
      platformProductId: { type: ["string", "null"] },
      submittedAt: { type: ["string", "null"] },
      lastSyncedAt: { type: ["string", "null"] },
      createdAt: { type: "string", format: "date-time" },
      deletable: {
        type: "boolean",
        description: "Whether the server accepts removing this record from the default history view.",
      },
    },
  };
}

function jsonRequest(schema: object) {
  return { required: true, content: { "application/json": { schema } } };
}

function jsonResponse(description: string, schema: object) {
  return { description, content: { "application/json": { schema } } };
}
