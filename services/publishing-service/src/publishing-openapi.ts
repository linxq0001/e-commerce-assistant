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
    route("GET", "/v1/stores/{storeId}/first-listing", "getFirstListingSettings"),
    route("PUT", "/v1/stores/{storeId}/first-listing", "setFirstListingSettings"),
    route("POST", "/v1/stores/{storeId}/first-listing/scan", "scanFirstListings"),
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
    route("POST", "/v1/platform-drafts/{draftId}/media", "uploadPlatformDraftMedia"),
    route("GET", "/v1/platform-drafts/{draftId}/media/{resourceId}", "getPlatformDraftMedia"),
    route("GET", "/v1/platform-drafts/{draftId}/generated-media", "getPlatformDraftGeneratedMedia"),
    route("POST", "/v1/platform-drafts/{draftId}/media-classification", "reclassifyDraftMedia"),
    route("GET", "/v1/platform-drafts/{draftId}/media-classification", "getDraftMediaClassificationJob"),
    route("POST", "/v1/platform-drafts/{draftId}/field-schema", "preparePlatformDraftFieldSchema"),
    route("POST", "/v1/platform-drafts/{draftId}/category-resolution", "resolvePlatformDraftCategory"),
    route("GET", "/v1/category-catalogs/{platform}", "getLocalCategoryCatalog"),
    route("POST", "/v1/category-catalogs/{platform}/sync", "syncCategoryCatalog"),
    route("POST", "/v1/category-collections", "queueCategoryFieldCollection"),
    route("POST", "/v1/category-collections/cancel", "cancelCategoryFieldCollection"),
    route("POST", "/v1/platform-drafts/{draftId}/preflight", "preflightPlatformDraft"),
    route("POST", "/v1/platform-drafts/{draftId}/publish", "publishPlatformDraft"),
    route("POST", "/v1/platform-drafts/batch-preflight", "preflightPlatformDraftBatch"),
    route("POST", "/v1/platform-drafts/batch-publish", "publishPlatformDraftBatch"),
    route("POST", "/v1/platform-drafts/{draftId}/copy/confirm", "confirmPlatformDraftCopy"),
    route("POST", "/v1/platform-drafts/{draftId}/copy/regenerate", "regeneratePlatformDraftCopy"),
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
    route("POST", "/v1/publication-attempts/{attemptId}/first-listing/list", "listFirstListingProduct"),
    route("POST", "/v1/publication-attempts/{attemptId}/browser-authorization", "confirmBrowserAuthorization"),
    route("GET", "/v1/publication-attempts/{attemptId}/browser-authorization-screenshot", "getBrowserAuthorizationScreenshot"),
    route("GET", "/v1/operations", "listPublishingOperations"),
    route("GET", "/v1/publication-tasks", "listPublicationTasks"),
    route("GET", "/v1/publication-tasks/{attemptId}", "getPublicationTask"),
    route("POST", "/v1/publication-tasks/{attemptId}/pause", "pausePublicationTask"),
    route("POST", "/v1/publication-tasks/{attemptId}/resume", "resumePublicationTask"),
    route("POST", "/v1/publication-tasks/{attemptId}/cancel", "cancelPublicationTask"),
    route("GET", "/v1/publication-history", "listPublicationHistory"),
    route("GET", "/v1/publication-history/blocks", "listPublicationBlocks"),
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
      properties: {
        storeIds, revisionId: { type: "string", minLength: 1 }, confirmed: { const: true },
        preflightIfNeeded: { type: "boolean", description: "Run preflight for stores missing usable category rules." },
      },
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
    parameters: [
      queryParameter("limit", { type: "integer", minimum: 1, maximum: 500 }),
      queryParameter("view", { type: "string", enum: ["products", "records"] }),
      queryParameter("range", { type: "string", enum: ["daily", "day", "all", "archived"] }),
      queryParameter("tab", { type: "string", enum: ["all", "attention", "active", "done", "ended"] }),
      queryParameter("page", { type: "integer", minimum: 1 }),
      ...["platform", "storeId", "productCode", "result", "stage", "attemptId"].map(name => queryParameter(name, { type: "string" })),
    ],
    responses: {
      "200": jsonResponse("Publication tasks or paged management results, counted by product or attempt.", {
        type: "object",
        required: ["items"],
        properties: {
          items: { type: "array", items: taskSchema() }, selected: taskSchema(),
          counts: { type: "object", additionalProperties: { type: "integer" } },
          page: { type: "integer" }, pageSize: { type: "integer" }, total: { type: "integer" },
          hasMore: { type: "boolean" }, timeline: { type: "array", items: { type: "object" } },
        },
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
    parameters: [pathParameter("historyId"), {
      in: "query", name: "scope", schema: { type: "string", enum: ["record", "store", "product"], default: "record" },
    }],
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
      "400": { description: "Invalid deletion scope." },
    },
  };
  // 批量发布与自动文案的契约：限制、修订绑定、幂等头和逐组合结果都要写清楚。
  const batchDrafts = {
    type: "array",
    minItems: 1,
    maxItems: 100,
    items: {
      type: "object",
      required: ["draftId", "revisionId"],
      properties: {
        draftId: { type: "string", minLength: 1 },
        revisionId: { type: "string", minLength: 1 },
      },
    },
  };
  const batchBody = {
    type: "object",
    required: ["platform", "drafts", "storeIds"],
    properties: {
      platform: { type: "string", minLength: 1 },
      drafts: batchDrafts,
      storeIds,
    },
  };
  const batchCombination = {
    type: "object",
    required: ["draftId", "revisionId", "storeId", "ok", "issues"],
    properties: {
      draftId: { type: "string" },
      revisionId: { type: "string" },
      storeId: { type: "string" },
      ok: { type: "boolean" },
      code: { type: "string" },
      detail: { type: "string" },
      issues: { type: "array", items: { type: "string" } },
      fieldLabels: { type: "object", additionalProperties: { type: "string" } },
      attemptId: { type: "string" },
    },
  };
  const batchLimits = {
    maxDrafts: 100,
    maxStores: 20,
    maxCombinations: 1_000,
  };
  const batchPreflightPath = paths["/v1/platform-drafts/batch-preflight"] as { post: Record<string, unknown> };
  batchPreflightPath.post = {
    ...batchPreflightPath.post,
    requestBody: jsonRequest(batchBody),
    responses: {
      "200": jsonResponse("One preflight result per draft and store combination.", {
        type: "object",
        required: ["platform", "combinationCount", "items"],
        properties: {
          platform: { type: "string" },
          combinationCount: { type: "integer" },
          items: { type: "array", items: batchCombination },
        },
      }),
      "400": {
        description:
          "Invalid batch. Stable codes: invalid_request, batch_limit_exceeded, " +
          "duplicate_selection, draft_platform_mismatch, store_platform_mismatch.",
      },
      "404": { description: "A publishing draft or target store does not exist." },
    },
  };
  const batchPublishPath = paths["/v1/platform-drafts/batch-publish"] as { post: Record<string, unknown> };
  batchPublishPath.post = {
    ...batchPublishPath.post,
    parameters: [{
      name: "Idempotency-Key", in: "header", required: true,
      schema: { type: "string", minLength: 1 },
    }],
    requestBody: jsonRequest({
      ...batchBody,
      required: [...batchBody.required, "confirmed"],
      properties: { ...batchBody.properties, confirmed: { const: true } },
    }),
    responses: {
      "202": jsonResponse("Per-combination results; blocked combinations do not stop the rest.", {
        type: "object",
        required: ["batchId", "platform", "summary", "items"],
        properties: {
          batchId: { type: "string" },
          platform: { type: "string" },
          idempotent: { type: "boolean" },
          summary: {
            type: "object",
            required: ["started", "blocked", "total"],
            properties: {
              started: { type: "integer" },
              blocked: { type: "integer" },
              total: { type: "integer" },
            },
          },
          items: { type: "array", items: batchCombination },
        },
      }),
      "200": jsonResponse("The same request replayed with its stored results.", {
        type: "object",
        required: ["batchId", "items"],
        properties: {
          batchId: { type: "string" },
          idempotent: { const: true },
          items: { type: "array", items: batchCombination },
        },
      }),
      "409": {
        description: "The idempotency key was reused with different content. Code: idempotency_key_reused.",
      },
    },
  };
  for (const [path, description] of [
    ["/v1/platform-drafts/{draftId}/copy/confirm", "Confirm the generated copy and freeze it into a new revision."],
    ["/v1/platform-drafts/{draftId}/copy/regenerate", "Queue a new copy generation against the current revision."],
  ] as const) {
    const pathItem = paths[path] as { post: Record<string, unknown> };
    pathItem.post = {
      ...pathItem.post,
      parameters: [pathParameter("draftId")],
      responses: {
        "200": jsonResponse(description, platformDraftCopySchema()),
        "202": jsonResponse(description, platformDraftCopySchema()),
        "409": {
          description: "Nothing is pending confirmation. Stable code: draft_copy_not_pending.",
        },
      },
    };
  }
  // 批量上限与文案模型都要在文档里可见，调用方不必读实现才知道边界。
  const batchMarker = paths["/v1/platform-drafts/batch-publish"] as Record<string, unknown>;
  batchMarker["x-batch-limits"] = batchLimits;
}

function platformDraftCopySchema() {
  return {
    type: "object",
    properties: {
      draftId: { type: "string" },
      platform: { type: "string" },
      validationIssues: { type: "array", items: { type: "string" } },
      fieldLabels: { type: "object", additionalProperties: { type: "string" } },
      copyGeneration: {
        type: "object",
        required: ["status"],
        properties: {
          status: {
            type: "string",
            enum: ["queued", "running", "pending_confirmation", "confirmed", "auto_confirmed", "manual_confirmed", "failed", "stale"],
          },
          provider: { type: "string" },
          model: { type: "string" },
          promptVersion: { type: "string" },
          generatedAt: { type: "string", format: "date-time" },
          baseRevisionId: { type: "string" },
          reason: { type: "string" },
        },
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
      group: { type: "string", enum: ["running", "queued", "paused", "completed", "failed"] },
      bucket: { type: "string", enum: ["attention", "active", "done", "ended"] },
      archived: { type: "boolean" }, attention: { type: "boolean" }, history: historyRecordSchema(),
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
      "historyId", "sourceProductId", "imageResourceRef", "productCode", "title", "platform",
      "storeId", "storeName", "result", "failureReason", "platformProductId", "startedAt",
      "finishedAt", "submittedAt", "lastSyncedAt", "createdAt", "deletable",
    ],
    properties: {
      historyId: { type: "string" },
      sourceProductId: { type: "string" },
      imageResourceRef: { type: ["string", "null"] },
      productCode: { type: "string" },
      title: { type: ["string", "null"] },
      platform: { type: "string" },
      storeId: { type: "string" },
      storeName: { type: "string" },
      result: { type: "string" },
      failureReason: { type: ["string", "null"] },
      platformProductId: { type: ["string", "null"] },
      startedAt: { type: "string", format: "date-time" },
      finishedAt: { type: ["string", "null"], format: "date-time" },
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
