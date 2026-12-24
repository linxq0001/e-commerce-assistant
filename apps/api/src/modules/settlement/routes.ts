import { Hono } from "hono";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { SettlementRequestError } from "./errors.js";
import { parseForwarderLedgerRows, requireForwarderLedger } from "./forwarder-ledger.js";
import { parseOfficialOrderRows } from "./official-orders.js";
import { buildOrderProfitReport } from "./order-profit.js";
import { createOrderSyncController } from "./order-sync.js";
import type {
  SelectionPricing,
  SettlementSelectionPricingPort,
  SettlementStoreCommercePort,
} from "./ports.js";
import {
  contentDigest,
  importForwarderReceipts,
  importOfficialOrderLines,
  listForwarderReceipts,
  listOfficialOrderLines,
  listOrderSyncRuns,
  listOrderSyncStatuses,
  listReturnCases,
  listSettlementImports,
} from "./store.js";
import { readFirstWorksheetRows } from "./xlsx.js";

const MAXIMUM_UPLOAD_BYTES = 20 * 1024 * 1024;

export interface SettlementRoutesOptions {
  database: SchemaDatabase;
  selectionPricingPort: SettlementSelectionPricingPort;
  storeCommercePort?: SettlementStoreCommercePort;
  now?: () => Date;
}

export function createSettlementModule(options: SettlementRoutesOptions) {
  const { database, selectionPricingPort, storeCommercePort } = options;
  const now = options.now ?? (() => new Date());
  const orderSync = storeCommercePort
    ? createOrderSyncController(database, storeCommercePort, now)
    : undefined;

  const router = new Hono()
    .get("/imports", async (c) => {
      const items = await listSettlementImports(database, 100);
      return c.json({ items }, 200);
    })
    .get("/order-sync-statuses", async (c) => {
      const items = await listOrderSyncStatuses(database);
      return c.json({ items }, 200);
    })
    .get("/order-sync-runs", async (c) => {
      const items = await listOrderSyncRuns(database);
      return c.json({ items }, 200);
    })
    .post("/order-sync-runs", async (c) => {
      if (!orderSync) {
        throw new SettlementRequestError("sync_unavailable", "店铺订单同步未配置。", 409);
      }
      let body: Record<string, unknown>;
      try {
        const parsed: unknown = await c.req.json();
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new SettlementRequestError("invalid_request", "Provide a JSON object.", 400);
        }
        body = parsed as Record<string, unknown>;
      } catch (error) {
        if (error instanceof SettlementRequestError) throw error;
        throw new SettlementRequestError("invalid_request", "Provide valid JSON.", 400);
      }

      if (typeof body.storeId !== "string" || !body.storeId.trim()) {
        throw new SettlementRequestError("invalid_request", "请选择要同步的店铺。", 400);
      }
      try {
        const created = await orderSync.trigger(body.storeId.trim());
        return c.json(created, created.reused ? 200 : 202);
      } catch (error) {
        if (error instanceof SettlementRequestError) throw error;
        throw new SettlementRequestError(
          "sync_unavailable",
          error instanceof Error ? error.message : "无法创建同步任务。",
          409,
        );
      }
    })
    .get("/returns", async (c) => {
      const storeId = c.req.query("storeId")?.trim() || undefined;
      const items = await listReturnCases(database, storeId);
      return c.json({ items }, 200);
    })
    .post("/imports/official-orders", async (c) => {
      const bytes = await readUploadBytes(c.req.raw);
      const fileName = readEncodedHeader(c.req.header("x-file-name"), "x-file-name") || "official-orders.xlsx";
      const storeId = readEncodedHeader(c.req.header("x-store-id"), "x-store-id");
      const storeName = readEncodedHeader(c.req.header("x-store-name"), "x-store-name");
      if (!storeId || !storeName) {
        throw new SettlementRequestError(
          "invalid_request",
          "Select the target store before importing official orders.",
          400,
        );
      }
      const lines = parseOfficialOrderRows(readFirstWorksheetRows(bytes));
      if (lines.length === 0) {
        throw new SettlementRequestError(
          "unsupported_file",
          "The order export does not contain any order lines.",
          400,
        );
      }
      const result = await importOfficialOrderLines(
        database,
        { storeId, storeName },
        lines,
        fileName,
        contentDigest(bytes),
        now(),
      );
      return c.json(result, result.idempotent ? 200 : 201);
    })
    .post("/imports/forwarder-ledger", async (c) => {
      const bytes = await readUploadBytes(c.req.raw);
      const fileName = readEncodedHeader(c.req.header("x-file-name"), "x-file-name") || "forwarder-ledger.xlsx";
      const current = now();
      const parsed = requireForwarderLedger(
        parseForwarderLedgerRows(readFirstWorksheetRows(bytes), fileName, current.getFullYear()),
      );
      if (parsed.receipts.length === 0) {
        throw new SettlementRequestError(
          "unsupported_file",
          "The ledger does not contain any received rows.",
          400,
        );
      }
      const result = await importForwarderReceipts(
        database,
        parsed.receipts,
        fileName,
        parsed.receivedLabel,
        contentDigest(bytes, `${parsed.forwarderCode}:${parsed.receivedLabel}`),
        current,
      );
      return c.json(result, result.idempotent ? 200 : 201);
    })
    .get("/order-profits", async (c) => {
      let pricingUnavailable = false;
      const allowMissingPricing = c.req.query("allowMissingPricing") === "true";
      const summaryOnly = c.req.query("view") === "summary";
      const [selections, officialLines, receipts, imports] = await Promise.all([
        selectionPricingPort.listSelectionPricing().catch(() => {
          if (!allowMissingPricing) {
            throw new SettlementRequestError(
              "selection_service_unavailable",
              "选品服务暂时不可用，无法计算采购成本和收益。",
              502,
            );
          }
          pricingUnavailable = true;
          return [] as SelectionPricing[];
        }),
        listOfficialOrderLines(database),
        listForwarderReceipts(database),
        summaryOnly ? Promise.resolve([]) : listSettlementImports(database, 100),
      ]);
      const report = buildOrderProfitReport({
        officialLines,
        receipts,
        selections,
        imports,
      });
      if (summaryOnly) {
        return c.json(
          {
            summary: report.summary,
            parameters: report.parameters,
            ...(pricingUnavailable ? { pricingUnavailable } : {}),
          },
          200,
        );
      }
      return c.json(pricingUnavailable ? { ...report, pricingUnavailable } : report, 200);
    });

  return {
    router,
    tickOrderSync: () => orderSync?.tick() ?? Promise.resolve(false),
  };
}

async function readUploadBytes(request: Request): Promise<Uint8Array> {
  const buf = new Uint8Array(await request.arrayBuffer());
  if (buf.byteLength > MAXIMUM_UPLOAD_BYTES) {
    throw new SettlementRequestError(
      "invalid_request",
      "The uploaded file is larger than 20 MB.",
      400,
    );
  }
  if (buf.byteLength === 0) {
    throw new SettlementRequestError(
      "invalid_request",
      "Provide the exported file as the request body.",
      400,
    );
  }
  return buf;
}

function readEncodedHeader(raw: string | undefined, name: string): string {
  if (!raw) return "";
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    throw new SettlementRequestError("invalid_request", `The ${name} header is not valid.`, 400);
  }
}
