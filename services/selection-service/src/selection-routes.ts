import { sendJson, sendProblem, type LocalServiceExtension } from "@commerce/service-runtime";
import type { CollectionServiceClient, PublishingServiceClient } from "./collection-service-client.js";
import { extendSelectionOpenApi } from "./selection-openapi.js";
import { matchSelectionRoute } from "./selection-route-directory.js";
import { createForwarder, readForwarderDirectory, setPrimaryForwarder, updateForwarder } from "./forwarders.js";
import { deleteProductSelections, evaluateWithForwarder, getProductSelection, listProductSelections, listSelectedSupplierProductIds, migrateProductSelections, recalculateStoredSelections, requestForwarder, saveSelectedProduct, startProductSelectionCollection, startProductSelectionPublishing, updateProductSelectionBackupLinks, updateSelectedProduct, withForwarderComparison } from "./product-selection.js";
import { parseBoundedInteger, readRequestJson, sendSelectionError } from "./selection-http.js";
import { SelectionRequestError } from "./selection-errors.js";

export interface SelectionServiceExtensionDependencies {
  dataDir: string;
  now: () => Date;
  collectionService: CollectionServiceClient;
  publishingService?: PublishingServiceClient;
}

export function createSelectionServiceExtension(dependencies: SelectionServiceExtensionDependencies): LocalServiceExtension {
  return {
    migrateDatabase: migrateProductSelections,
    extendOpenApi: extendSelectionOpenApi,
    handleRequest: async (request, response, database) => {
      const url = new URL(request.url ?? "/", "http://selection-service.local");
      const route = matchSelectionRoute(request.method, url.pathname);
      if (!route) return false;
      if (route.id === "previewProductSelection") {
        try {
          const body = await readRequestJson(request);
          const evaluation = evaluateWithForwarder(body, requestForwarder(database, body));
          sendJson(response, 200, withForwarderComparison(database, evaluation));
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "listForwarders") {
        try { sendJson(response, 200, readForwarderDirectory(database)); }
        catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "createForwarder") {
        try { sendJson(response, 201, createForwarder(database, await readRequestJson(request), dependencies.now())); }
        catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "updateForwarder") {
        try {
          const updated = updateForwarder(
            database,
            decodeURIComponent(route.parameters.forwarderId!),
            await readRequestJson(request),
            dependencies.now(),
          );
          recalculateStoredSelections(database);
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
          const result = setPrimaryForwarder(database, forwarderId, dependencies.now());
          recalculateStoredSelections(database);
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
          };
          const category = url.searchParams.get("category");
          if (category === "women_apparel" || category === "women_shoes") filters.category = category;
          const recommended = url.searchParams.get("recommended");
          if (recommended === "true" || recommended === "false") filters.recommended = recommended === "true";
          const createdDate = url.searchParams.get("createdDate");
          if (createdDate && /^\d{4}-\d{2}-\d{2}$/.test(createdDate)) filters.createdDate = createdDate;
          sendJson(response, 200, await listProductSelections(database, filters, dependencies.collectionService));
        } catch (error) { sendSelectionError(response, error); }
        return true;
      }
      if (route.id === "listSelectedSupplierProductIds") {
        try { sendJson(response, 200, { productIds: listSelectedSupplierProductIds(database) }); }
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
          const result = await startProductSelectionCollection(
            database,
            decodeURIComponent(route.parameters.selectionId!),
            dependencies.now(),
            dependencies.collectionService,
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
      return false;
    },
  };
}
