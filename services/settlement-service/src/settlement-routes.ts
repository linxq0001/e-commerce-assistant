import { sendJson, type LocalServiceExtension } from "@commerce/service-runtime";
import { parseForwarderLedgerRows, requireForwarderLedger } from "./forwarder-ledger.js";
import { parseOfficialOrderRows } from "./official-orders.js";
import { buildOrderProfitReport } from "./order-profit.js";
import { SettlementRequestError } from "./settlement-errors.js";
import { readRequestBytes, readUploadedFileName, sendSettlementError } from "./settlement-http.js";
import { extendSettlementOpenApi } from "./settlement-openapi.js";
import { matchSettlementRoute } from "./settlement-route-directory.js";
import type { SelectionPricingSource } from "./selection-pricing.js";
import {
  contentDigest,
  importForwarderReceipts,
  importOfficialOrderLines,
  listForwarderReceipts,
  listOfficialOrderLines,
  listSettlementImports,
  migrateSettlement,
} from "./settlement-store.js";
import { readFirstWorksheetRows } from "./xlsx.js";

export interface SettlementServiceExtensionDependencies {
  selectionPricing: SelectionPricingSource;
  now: () => Date;
}

export function createSettlementServiceExtension(
  dependencies: SettlementServiceExtensionDependencies,
): LocalServiceExtension {
  return {
    migrateDatabase: migrateSettlement,
    extendOpenApi: extendSettlementOpenApi,
    handleRequest: async (request, response, database) => {
      const url = new URL(request.url ?? "/", "http://settlement-service.local");
      const route = matchSettlementRoute(request.method, url.pathname);
      if (!route) return false;

      if (route.id === "listSettlementImports") {
        try {
          sendJson(response, 200, { items: listSettlementImports(database, 100) });
        } catch (error) {
          sendSettlementError(response, error);
        }
        return true;
      }

      if (route.id === "importOfficialOrders") {
        try {
          const bytes = await readRequestBytes(request);
          const fileName = readUploadedFileName(request, "official-orders.xlsx");
          const lines = parseOfficialOrderRows(readFirstWorksheetRows(bytes));
          if (lines.length === 0) {
            throw new SettlementRequestError("unsupported_file", "The order export does not contain any order lines.", 400);
          }
          const result = importOfficialOrderLines(database, lines, fileName, contentDigest(bytes), dependencies.now());
          sendJson(response, result.idempotent ? 200 : 201, result);
        } catch (error) {
          sendSettlementError(response, error);
        }
        return true;
      }

      if (route.id === "importForwarderLedger") {
        try {
          const bytes = await readRequestBytes(request);
          const fileName = readUploadedFileName(request, "forwarder-ledger.xlsx");
          const parsed = requireForwarderLedger(
            parseForwarderLedgerRows(readFirstWorksheetRows(bytes), fileName),
          );
          if (parsed.receipts.length === 0) {
            throw new SettlementRequestError("unsupported_file", "The ledger does not contain any received rows.", 400);
          }
          const result = importForwarderReceipts(
            database,
            parsed.receipts,
            fileName,
            parsed.receivedLabel,
            contentDigest(bytes),
            dependencies.now(),
          );
          sendJson(response, result.idempotent ? 200 : 201, result);
        } catch (error) {
          sendSettlementError(response, error);
        }
        return true;
      }

      if (route.id === "getOrderProfitReport") {
        try {
          let selections;
          try {
            selections = await dependencies.selectionPricing.listSelectionPricing();
          } catch {
            throw new SettlementRequestError(
              "selection_service_unavailable",
              "The selection service is unavailable, so supplier prices cannot be resolved.",
              502,
            );
          }
          sendJson(response, 200, buildOrderProfitReport({
            officialLines: listOfficialOrderLines(database),
            receipts: listForwarderReceipts(database),
            selections,
            imports: listSettlementImports(database, 100),
          }));
        } catch (error) {
          sendSettlementError(response, error);
        }
        return true;
      }

      return false;
    },
  };
}
