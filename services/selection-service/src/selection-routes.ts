import { enqueuePersistedJob, sendJson, sendProblem, type AsyncLocalServiceExtension } from "@commerce/service-runtime";
import { CLOUD_SELECTION_RADAR_JOB_KIND } from "./cloud-job-consumer.js";
import type { CollectionServiceClient, PublishingServiceClient } from "./collection-service-client.js";
import type { StoreServiceClient } from "./store-service-client.js";
import {
  refreshAutoSelectionCandidatePrice,
  reSourceAutoSelectionCandidate,
} from "./auto-selection-runner.js";
import {
  cancelAutoSelectionRun,
  createAutoSelectionRun,
  createSeededAutoSelectionRun,
  createTrendingProductsAutoSelectionRun,
  getAutoSelectionRun,
  getKeywordsOverview,
  listAutoSelectionCandidates,
  listAutoSelectionRuns,
  parseCompetitorImportCsv,
  promoteAutoSelectionCandidate,
  refreshMarketKeywordsFromStore,
  rejectAutoSelectionCandidate,
  resumeAutoSelectionRun,
  retryAutoSelectionRunSources,
  updateAutoSelectionCandidate,
} from "./auto-selection-store.js";
import { CollectionDiscoveryAuthError } from "./collection-service-client.js";
import { extendSelectionOpenApi } from "./selection-openapi.js";
import { matchSelectionRoute } from "./selection-route-directory.js";
import { createForwarder, readForwarderDirectory } from "./forwarders.js";
import { setPrimaryForwarderAndSelections, updateForwarderAndSelections } from "./forwarder-changes.js";
import { changeProductSelectionPricingPlans, listProductSelectionPricingPlans, deleteProductSelections, evaluateWithForwarder, getProductSelection, listProductSelections, listSelectedSupplierProductIds, migrateProductSelections, requestForwarder, saveSelectedProduct, startProductSelectionCollection, startProductSelectionPublishing, updateProductSelectionBackupLinks, updateSelectedProduct, withForwarderComparison } from "./product-selection.js";
import { parseBoundedInteger, readRequestJson, sendSelectionError } from "./selection-http.js";
import { SelectionRequestError } from "./selection-errors.js";
import type { SettlementFeedbackClient } from "./radar/feedback/settlement-feedback-client.js";
import { handleRadarRequest } from "./radar/radar-routes.js";

export interface SelectionServiceExtensionDependencies {
  dataDir: string;
  now: () => Date;
  collectionService: CollectionServiceClient;
  publishingService?: PublishingServiceClient;
  storeService?: StoreServiceClient;
  settlementService?: SettlementFeedbackClient;
}

export function createSelectionServiceExtension(dependencies: SelectionServiceExtensionDependencies): AsyncLocalServiceExtension {
  return {
    migrateDatabase: (database) => migrateProductSelections(database, dependencies.now()),
    extendOpenApi: extendSelectionOpenApi,
    handleRequest: async (request, response, database) => {
      const url = new URL(request.url ?? "/", "http://selection-service.local");
      if (url.pathname.startsWith("/v2/radar/")) {
        const cloudCap = isCloudSelectionMode()
          ? classifyAsyncRadarCommand(request.method ?? "GET", url.pathname)
          : undefined;
        if (cloudCap) {
          const body = await readRequestJson(request);
          const job = await enqueuePersistedJob(database, {
            kind: CLOUD_SELECTION_RADAR_JOB_KIND,
            payload: {
              method: "POST",
              path: `${url.pathname}${url.search}`,
              body,
            },
            requiredCapabilities: cloudCap,
            now: dependencies.now(),
          });
          sendJson(response, 202, {
            queued: true,
            jobId: job.jobId,
            status: job.status,
            requiredCapabilities: job.requiredCapabilities,
          });
          return true;
        }
        return await handleRadarRequest(request, response, database, url, {
          now: dependencies.now,
          collectionService: dependencies.collectionService,
          ...(dependencies.storeService ? { storeService: dependencies.storeService } : {}),
          ...(dependencies.settlementService ? { settlementService: dependencies.settlementService } : {}),
        });
      }
      const route = matchSelectionRoute(request.method, url.pathname);
      if (!route) return false;
      if (route.id === "previewProductSelection") {
        try {
          const body = await readRequestJson(request);
          const evaluation = evaluateWithForwarder(body, await requestForwarder(database, body));
          sendJson(response, 200, await withForwarderComparison(database, evaluation));
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "listForwarders") {
        try { sendJson(response, 200, await readForwarderDirectory(database)); }
        catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "createForwarder") {
        try { sendJson(response, 201, await createForwarder(database, await readRequestJson(request), dependencies.now())); }
        catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "updateForwarder") {
        try {
          const updated = await updateForwarderAndSelections(
            database,
            decodeURIComponent(route.parameters.forwarderId!),
            await readRequestJson(request),
            dependencies.now(),
          );
          sendJson(response, 200, updated);
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "setPrimaryForwarder") {
        try {
          const body = await readRequestJson(request);
          const forwarderId = body && typeof body === "object" && !Array.isArray(body)
            ? String((body as { forwarderId?: unknown }).forwarderId ?? "").trim()
            : "";
          if (!forwarderId) throw new SelectionRequestError("invalid_request", "Choose a forwarder to make primary.", 400);
          const result = await setPrimaryForwarderAndSelections(database, forwarderId, dependencies.now());
          sendJson(response, 200, result);
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "createProductSelection") {
        const idempotencyKey = request.headers["idempotency-key"];
        if (typeof idempotencyKey !== "string" || !idempotencyKey.trim()) {
          sendProblem(response, { type: "urn:commerce-assistant:problem:idempotency-key-required", title: "Idempotency key required", status: 400, code: "idempotency_key_required", detail: "Provide Idempotency-Key when saving a product selection.", retryable: false });
          return true;
        }
        try {
          const saved = await saveSelectedProduct(database, await readRequestJson(request), idempotencyKey, dependencies.now());
          const item = await startProductSelectionCollection(
            database,
            saved.item.selectionId,
            dependencies.now(),
            dependencies.collectionService,
          );
          const result = { ...saved, item };
          sendJson(response, result.idempotent ? 200 : 201, result);
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "bulkDeleteProductSelections") {
        try {
          const body = await readRequestJson(request);
          const ids = body && typeof body === "object" && !Array.isArray(body)
            ? (body as { selectionIds?: unknown }).selectionIds
            : undefined;
          if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
            throw new SelectionRequestError("invalid_request", "Provide selection IDs to delete.", 400);
          }
          sendJson(response, 200, await deleteProductSelections(database, ids));
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "deleteProductSelection") {
        try {
          const result = await deleteProductSelections(database, [decodeURIComponent(route.parameters.selectionId!)]);
          if (result.deleted === 0) throw new SelectionRequestError("not_found", "The product selection does not exist.", 404);
          sendJson(response, 200, result);
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "listProductSelections") {
        try {
          const filters: Parameters<typeof listProductSelections>[1] = {
            limit: parseBoundedInteger(url.searchParams.get("limit"), 20, 200),
            offset: parseBoundedInteger(url.searchParams.get("offset"), 0, 1_000_000),
            productCode: url.searchParams.get("productCode") ?? "",
            exactProductCode: url.searchParams.get("exactProductCode") ?? "",
            decision: url.searchParams.get("decision") ?? "",
            publishingDraftId: url.searchParams.get("publishingDraftId") ?? "",
          };
          const category = url.searchParams.get("category")?.trim();
          if (category) filters.category = category;
          const recommended = url.searchParams.get("recommended");
          if (recommended === "true" || recommended === "false") filters.recommended = recommended === "true";
          const createdDate = url.searchParams.get("createdDate");
          if (createdDate && /^\d{4}-\d{2}-\d{2}$/.test(createdDate)) filters.createdDate = createdDate;
          sendJson(response, 200, await listProductSelections(database, filters, dependencies.collectionService));
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "listSelectedSupplierProductIds") {
        try { sendJson(response, 200, { productIds: await listSelectedSupplierProductIds(database) }); }
        catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "getProductSelection") {
        try {
          const result = await getProductSelection(database, decodeURIComponent(route.parameters.selectionId!), dependencies.collectionService);
          if (!result) throw new SelectionRequestError("not_found", "The product selection does not exist.", 404);
          sendJson(response, 200, result);
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "updateProductSelection") {
        try {
          const result = await updateSelectedProduct(
            database,
            decodeURIComponent(route.parameters.selectionId!),
            await readRequestJson(request),
            dependencies.now(),
          );
          sendJson(response, 200, result);
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "listProductSelectionPricingPlans" || route.id === "changeProductSelectionPricingPlans") {
        try {
          const selectionId = decodeURIComponent(route.parameters.selectionId!);
          const forwarderId = decodeURIComponent(route.parameters.forwarderId!);
          const result = route.id === "listProductSelectionPricingPlans"
            ? await listProductSelectionPricingPlans(database, selectionId, forwarderId)
            : await changeProductSelectionPricingPlans(database, selectionId, forwarderId, await readRequestJson(request), dependencies.now());
          sendJson(response, 200, result);
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "updateProductSelectionBackupLinks") {
        try {
          const result = await updateProductSelectionBackupLinks(
            database,
            decodeURIComponent(route.parameters.selectionId!),
            await readRequestJson(request),
            dependencies.now(),
          );
          sendJson(response, 200, result);
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "collectProductSelection") {
        try {
          const body = await readRequestJson(request).catch(() => ({})) as { force?: unknown };
          const result = await startProductSelectionCollection(
            database,
            decodeURIComponent(route.parameters.selectionId!),
            dependencies.now(),
            dependencies.collectionService,
            { force: body?.force === true },
          );
          sendJson(response, 202, result);
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "publishProductSelection") {
        if (!dependencies.publishingService) {
          sendSelectionError(response, new SelectionRequestError(
            "publishing_service_unavailable",
            "The publishing service connection is not configured.",
            409,
          ));
          return true;
        }
        try {
          const body = await readRequestJson(request) as { platform?: unknown };
          const platform = typeof body?.platform === "string" ? body.platform : undefined;
          const result = await startProductSelectionPublishing(
            database,
            decodeURIComponent(route.parameters.selectionId!),
            platform,
            dependencies.now(),
            dependencies.collectionService,
          );
          sendJson(response, 202, result);
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "getAutoSelectionKeywords") {
        try {
          const cat = url.searchParams.get("category")?.trim() || "women_shoes";
          sendJson(response, 200, await getKeywordsOverview(database, cat));
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "refreshAutoSelectionKeywords") {
        if (!dependencies.storeService) {
          sendSelectionError(response, new SelectionRequestError(
            "store_service_unavailable",
            "The store service connection is not configured.",
            409,
          ));
          return true;
        }
        try {
          const snapshot = await refreshMarketKeywordsFromStore(
            database,
            dependencies.storeService,
            await readRequestJson(request),
            dependencies.now(),
          );
          sendJson(response, 200, snapshot);
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "createAutoSelectionRun") {
        try {
          const run = await createAutoSelectionRun(
            database,
            await readRequestJson(request),
            dependencies.now(),
            dependencies.storeService,
          );
          sendJson(response, 201, { item: run });
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "createTrendingProductsRun") {
        if (!dependencies.storeService) {
          sendSelectionError(response, new SelectionRequestError(
            "store_service_unavailable",
            "The store service connection is not configured.",
            409,
          ));
          return true;
        }
        try {
          const run = await createTrendingProductsAutoSelectionRun(
            database,
            dependencies.storeService,
            await readRequestJson(request),
            dependencies.now(),
          );
          sendJson(response, 201, { item: run });
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "importCompetitorsRun") {
        try {
          const body = await readRequestJson(request) as {
            csvText?: unknown;
            competitors?: unknown;
          };
          const seeds = typeof body?.csvText === "string"
            ? parseCompetitorImportCsv(body.csvText)
            : Array.isArray(body?.competitors)
              ? body.competitors.filter((c): c is Parameters<typeof createSeededAutoSelectionRun>[1]["seeds"][number] =>
                  Boolean(c && typeof c === "object" && typeof (c as { canonicalUrl?: unknown }).canonicalUrl === "string"),
                )
              : [];
          const run = await createSeededAutoSelectionRun(
            database,
            {
              sourceKeywordDefault: "csv-import",
              rankingTypeDefault: "manual",
              seeds,
              configBody: body,
            },
            dependencies.now(),
          );
          sendJson(response, 201, { item: run });
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "listAutoSelectionRuns") {
        try {
          const limit = parseBoundedInteger(url.searchParams.get("limit"), 20, 100);
          sendJson(response, 200, await listAutoSelectionRuns(database, limit));
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "getAutoSelectionRun") {
        try {
          const run = await getAutoSelectionRun(database, decodeURIComponent(route.parameters.runId!));
          if (!run) throw new SelectionRequestError("not_found", "The auto selection run does not exist.", 404);
          sendJson(response, 200, { item: run });
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "resumeAutoSelectionRun") {
        try {
          const run = await resumeAutoSelectionRun(
            database,
            decodeURIComponent(route.parameters.runId!),
            dependencies.now(),
          );
          sendJson(response, 200, { item: run });
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "cancelAutoSelectionRun") {
        try {
          const run = await cancelAutoSelectionRun(
            database,
            decodeURIComponent(route.parameters.runId!),
            dependencies.now(),
          );
          sendJson(response, 200, { item: run });
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "retryAutoSelectionSource") {
        try {
          const body = await readRequestJson(request).catch(() => ({}));
          const run = await retryAutoSelectionRunSources(
            database,
            decodeURIComponent(route.parameters.runId!),
            body,
            dependencies.now(),
            dependencies.storeService,
          );
          sendJson(response, 200, { item: run });
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "listAutoSelectionCandidates") {
        try {
          const recommendedParam = url.searchParams.get("recommended");
          const weightEstimatedParam = url.searchParams.get("weightEstimated");
          const reviewStatusParam = url.searchParams.get("reviewStatus");
          const filterStatusParam = url.searchParams.get("filterStatus");
          const runIdParam = url.searchParams.get("runId");
          const result = await listAutoSelectionCandidates(database, {
            ...(runIdParam ? { runId: runIdParam } : {}),
            ...(recommendedParam === "true" || recommendedParam === "false"
              ? { recommended: recommendedParam === "true" }
              : {}),
            ...(weightEstimatedParam === "true" || weightEstimatedParam === "false"
              ? { weightEstimated: weightEstimatedParam === "true" }
              : {}),
            ...(reviewStatusParam === "pending" || reviewStatusParam === "promoted" || reviewStatusParam === "rejected"
              ? { reviewStatus: reviewStatusParam }
              : {}),
            ...(filterStatusParam === "passed" || filterStatusParam === "filtered_out"
              ? { filterStatus: filterStatusParam }
              : {}),
            limit: parseBoundedInteger(url.searchParams.get("limit"), 50, 200),
            offset: parseBoundedInteger(url.searchParams.get("offset"), 0, 1_000_000),
          });
          sendJson(response, 200, result);
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "updateAutoSelectionCandidate") {
        try {
          const item = await updateAutoSelectionCandidate(
            database,
            decodeURIComponent(route.parameters.candidateId!),
            await readRequestJson(request),
            dependencies.now(),
          );
          sendJson(response, 200, { item });
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "reSourceAutoSelectionCandidate") {
        try {
          const item = await reSourceAutoSelectionCandidate(
            database,
            decodeURIComponent(route.parameters.candidateId!),
            dependencies.now(),
            dependencies.collectionService,
          );
          sendJson(response, 200, { item });
        } catch (error) {
          if (error instanceof CollectionDiscoveryAuthError) {
            sendJson(response, 409, {
              code: "source_auth_required",
              platform: error.platform,
              recoveryUrl: error.recoveryUrl,
              detail: error.message,
            });
            return true;
          }
          sendSelectionError(response, error);
        }
        return true;
      }
      if (route.id === "refreshAutoSelectionCandidatePrice") {
        try {
          const item = await refreshAutoSelectionCandidatePrice(
            database,
            decodeURIComponent(route.parameters.candidateId!),
            dependencies.now(),
            dependencies.collectionService,
          );
          sendJson(response, 200, { item });
        } catch (error) {
          if (error instanceof CollectionDiscoveryAuthError) {
            sendJson(response, 409, {
              code: "source_auth_required",
              platform: error.platform,
              recoveryUrl: error.recoveryUrl,
              detail: error.message,
            });
            return true;
          }
          sendSelectionError(response, error);
        }
        return true;
      }
      if (route.id === "promoteAutoSelectionCandidate") {
        try {
          const body = await readRequestJson(request).catch(() => ({}));
          const result = await promoteAutoSelectionCandidate(
            database,
            decodeURIComponent(route.parameters.candidateId!),
            body,
            dependencies.now(),
            dependencies.collectionService,
          );
          sendJson(response, 201, result);
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "rejectAutoSelectionCandidate") {
        try {
          const rawBody = await readRequestJson(request).catch(() => ({})) as {
            reason?: unknown;
            cooldownDays?: unknown;
          };
          const reason =
            rawBody?.reason === "infringement" ||
            rawBody?.reason === "craft_unsupported" ||
            rawBody?.reason === "wrong_category" ||
            rawBody?.reason === "temporary"
              ? rawBody.reason
              : undefined;
          const cooldownDays =
            typeof rawBody?.cooldownDays === "number" && Number.isInteger(rawBody.cooldownDays) && rawBody.cooldownDays >= 1
              ? Math.min(3650, rawBody.cooldownDays)
              : undefined;
          const item = await rejectAutoSelectionCandidate(
            database,
            decodeURIComponent(route.parameters.candidateId!),
            dependencies.now(),
            {
              ...(reason ? { reason } : {}),
              ...(cooldownDays !== undefined ? { cooldownDays } : {}),
            },
          );
          sendJson(response, 200, { item });
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      return false;
    },
  };
}

function isCloudSelectionMode(): boolean {
  const mode = (process.env.SELECTION_SERVICE_MODE ?? process.env.DEPLOYMENT_MODE ?? "").trim().toLowerCase();
  return mode === "cloud";
}

function classifyAsyncRadarCommand(method: string, pathname: string): string[] | undefined {
  if (method.toUpperCase() !== "POST") return undefined;
  const subPath = pathname.replace(/^\/v2\/radar\/+/, "").replace(/\/+$/, "").toLowerCase();
  if (subPath === "signals/refresh" || subPath === "watchlist/inspect") {
    return ["ziniao"];
  }
  if (subPath === "niches/dispatch" || subPath === "runs/pull") {
    return ["1688", "shein"];
  }
  if (subPath === "runs/push") {
    return ["shein"];
  }
  return undefined;
}
