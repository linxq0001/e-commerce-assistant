import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { SchemaQueryable } from "../../db/schema-db.js";
import { writeInboundWorkbookFile } from "./inbound-excel.js";
import {
  createInboundExport,
  getInboundExport,
  listExportOrderLinks,
  updateInboundExportContent,
} from "./store.js";
import type { LogisticsInboundExport, LogisticsInboundExportRow } from "./types.js";

const MAX_MANUAL_INBOUND_ROWS = 200;

export interface ManualInboundRowInput {
  orderNo?: unknown;
  purchaseOrderNo?: unknown;
  carrier?: unknown;
  tracking?: unknown;
  quantity?: unknown;
}

export type NormalizeManualInboundResult =
  | { ok: true; rows: LogisticsInboundExportRow[] }
  | { ok: false; code: string; detail: string };

export function normalizeManualInboundRows(rawRows: unknown): NormalizeManualInboundResult {
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    return { ok: false, code: "empty_rows", detail: "请至少填写 1 条入库单明细。" };
  }
  if (rawRows.length > MAX_MANUAL_INBOUND_ROWS) {
    return {
      ok: false,
      code: "too_many_rows",
      detail: `单次手工建单最多支持 ${MAX_MANUAL_INBOUND_ROWS} 条订单。`,
    };
  }

  const seen = new Set<string>();
  const rows: LogisticsInboundExportRow[] = [];

  for (let index = 0; index < rawRows.length; index += 1) {
    const raw = rawRows[index];
    const rowLabel = `第 ${index + 1} 行`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, code: "invalid_row", detail: `${rowLabel}格式无效。` };
    }
    const item = raw as ManualInboundRowInput;
    const orderNo = typeof item.orderNo === "string" ? item.orderNo.trim() : "";
    if (!orderNo) {
      return { ok: false, code: "missing_order_no", detail: `${rowLabel}缺少订单号。` };
    }
    if (seen.has(orderNo)) {
      return {
        ok: false,
        code: "duplicate_order_in_batch",
        detail: `${rowLabel}订单号 ${orderNo} 与前面行重复。`,
      };
    }
    seen.add(orderNo);

    const purchaseOrderNo = typeof item.purchaseOrderNo === "string" ? item.purchaseOrderNo.trim() : "";
    const rawCarrier = typeof item.carrier === "string" ? item.carrier.trim() : "";
    const rawTracking = typeof item.tracking === "string" ? item.tracking.trim() : "";

    let carrier: string;
    let tracking: string;
    if (rawCarrier && rawTracking) {
      carrier = rawCarrier;
      tracking = rawTracking;
    } else if (!rawCarrier && !rawTracking && purchaseOrderNo) {
      carrier = "xxx";
      tracking = purchaseOrderNo;
    } else if (rawCarrier && !rawTracking) {
      return {
        ok: false,
        code: "missing_tracking",
        detail: `${rowLabel}（${orderNo}）已填写承运商，请同时填写运单号。`,
      };
    } else if (!rawCarrier && rawTracking) {
      return {
        ok: false,
        code: "missing_carrier",
        detail: `${rowLabel}（${orderNo}）已填写运单号，请同时填写承运商。`,
      };
    } else {
      return {
        ok: false,
        code: "missing_logistics_info",
        detail: `${rowLabel}（${orderNo}）请填写“承运商 + 运单号”，或填写采购单号以自动占位。`,
      };
    }

    const quantity = parseQuantity(item.quantity);
    if (quantity === undefined) {
      return {
        ok: false,
        code: "invalid_quantity",
        detail: `${rowLabel}（${orderNo}）数量/备注必须是大于 0 的整数。`,
      };
    }

    rows.push({
      orderNo,
      carrier,
      tracking,
      quantity,
      ...(purchaseOrderNo ? { purchaseOrderNo } : {}),
    });
  }

  return { ok: true, rows };
}

export type CreateManualInboundExportResult =
  | {
    ok: true;
    export?: LogisticsInboundExport;
    updatedExports: LogisticsInboundExport[];
    createdOrderNos: string[];
    updatedOrderNos: string[];
    unchangedOrderNos: string[];
  }
  | {
    ok: false;
    status: 400 | 409 | 500;
    code: string;
    detail: string;
    duplicateOrderNos?: string[];
  };

export async function createManualInboundExport(
  database: SchemaQueryable,
  input: {
    exportDir: string | undefined;
    rows: unknown;
    now: Date;
    updateOnly?: boolean;
  },
): Promise<CreateManualInboundExportResult> {
  if (!input.exportDir) {
    return {
      ok: false,
      status: 500,
      code: "export_dir_unavailable",
      detail: "当前环境未配置入库单导出目录，无法生成建单 Excel。",
    };
  }
  const normalized = normalizeManualInboundRows(input.rows);
  if (!normalized.ok) {
    return {
      ok: false,
      status: 400,
      code: normalized.code,
      detail: normalized.detail,
    };
  }

  const existingLinks = await listExportOrderLinks(
    database,
    normalized.rows.map((row) => row.orderNo),
  );

  const updatesByExportId = new Map<string, Map<string, LogisticsInboundExportRow>>();
  const newRows: LogisticsInboundExportRow[] = [];

  for (const row of normalized.rows) {
    const existingExportId = existingLinks.get(row.orderNo);
    if (existingExportId) {
      const exportUpdates =
        updatesByExportId.get(existingExportId) ?? new Map<string, LogisticsInboundExportRow>();
      exportUpdates.set(row.orderNo, row);
      updatesByExportId.set(existingExportId, exportUpdates);
    } else {
      newRows.push(row);
    }
  }

  const existingExports = await Promise.all(
    [...updatesByExportId].map(async ([exportId, orders]) => ({
      exportId,
      existing: await getInboundExport(database, exportId),
      incomingByOrder: orders,
    })),
  );
  if (input.updateOnly) {
    const missingOrderNos = newRows.map(({ orderNo }) => orderNo);
    for (const { existing, incomingByOrder } of existingExports) {
      for (const orderNo of incomingByOrder.keys()) {
        if (!existing?.rows.some((row) => row.orderNo === orderNo)) missingOrderNos.push(orderNo);
      }
    }
    if (missingOrderNos.length > 0) {
      return {
        ok: false,
        status: 409,
        code: "inbound_orders_not_found",
        detail: `以下订单没有可更新的入库单任务记录：${missingOrderNos.join("、")}。本次没有修改记录。`,
      };
    }
  }

  for (const { exportId, existing, incomingByOrder } of existingExports) {
    if (
      !existing
      && (await database.queryOne(
        `SELECT 1 FROM logistics_inbound_exports WHERE export_id = $1 AND deleted_at IS NOT NULL`,
        [exportId],
      ))
    ) {
      return {
        ok: false,
        status: 409,
        code: "inbound_export_deleted",
        detail: `以下订单的入库单任务记录已删除：${[...incomingByOrder.keys()].join("、")}。`,
      };
    }
  }

  if (!input.updateOnly) {
    const duplicateOrderNos: string[] = [];
    for (const { existing, incomingByOrder } of existingExports) {
      if (!existing) continue;
      for (const orderNo of incomingByOrder.keys()) {
        if (existing.rows.some((row) => row.orderNo === orderNo)) {
          duplicateOrderNos.push(orderNo);
        }
      }
    }
    if (duplicateOrderNos.length > 0) {
      return {
        ok: false,
        status: 409,
        code: "duplicate_order_logistics",
        detail: `以下订单号已存在入库单记录，新增模式不可更新已有订单：${duplicateOrderNos.join("、")}。如需修改物流，请使用「更新已有订单物流」。`,
        duplicateOrderNos,
      };
    }
  }

  const updatedExports: LogisticsInboundExport[] = [];
  const updatedOrderNos: string[] = [];
  const unchangedOrderNos: string[] = [];
  const nowIso = input.now.toISOString();

  for (const { existing, incomingByOrder } of existingExports) {
    if (!existing) {
      newRows.push(...incomingByOrder.values());
      continue;
    }

    const matchedInExport = new Set<string>();
    const changedInExport = new Set<string>();
    const nextRows = existing.rows.map((current) => {
      const incoming = incomingByOrder.get(current.orderNo);
      if (!incoming) return current;
      matchedInExport.add(current.orderNo);
      const nextPurchaseOrderNo = incoming.purchaseOrderNo || current.purchaseOrderNo || undefined;
      const isIdentical =
        incoming.carrier === current.carrier
        && incoming.tracking === current.tracking
        && incoming.quantity === current.quantity
        && (nextPurchaseOrderNo ?? "") === (current.purchaseOrderNo ?? "");
      if (isIdentical) {
        unchangedOrderNos.push(current.orderNo);
        return current;
      }

      changedInExport.add(current.orderNo);
      const logisticsChanged =
        incoming.carrier !== current.carrier || incoming.tracking !== current.tracking;
      const merged: LogisticsInboundExportRow = {
        ...current,
        carrier: incoming.carrier,
        tracking: incoming.tracking,
        quantity: incoming.quantity,
        ...(nextPurchaseOrderNo ? { purchaseOrderNo: nextPurchaseOrderNo } : {}),
      };
      if (logisticsChanged) {
        merged.previousTracking = current.previousTracking || current.tracking;
        merged.logisticsUpdatedAt = nowIso;
        if (existing.importStatus === "imported") {
          merged.shopmellSyncStatus = "pending";
          merged.shopmellSyncDetail = "手工修改了物流信息，待回写 ShopMell。";
        }
      }
      return merged;
    });

    for (const [orderNo, incoming] of incomingByOrder.entries()) {
      if (!matchedInExport.has(orderNo)) {
        newRows.push(incoming);
      }
    }

    if (changedInExport.size > 0) {
      await writeInboundWorkbookFile(existing.filePath, nextRows);
      await updateInboundExportContent(database, existing.exportId, nextRows, input.now);
      const refreshed = await getInboundExport(database, existing.exportId);
      if (refreshed) {
        const { filePath: _filePath, ...publicExport } = refreshed;
        void _filePath;
        updatedExports.push(publicExport);
      }
      updatedOrderNos.push(...changedInExport);
    }
  }

  if (
    !input.updateOnly
    && newRows.length === 0
    && updatedOrderNos.length === 0
    && unchangedOrderNos.length > 0
  ) {
    return {
      ok: false,
      status: 409,
      code: "duplicate_order_logistics",
      detail: `以下订单号的物流信息已存在且完全一致，不可重复新增：${unchangedOrderNos.join("、")}。如需修改，请变更承运商、运单号、数量或采购单号后提交。`,
      duplicateOrderNos: unchangedOrderNos,
    };
  }

  let created: LogisticsInboundExport | undefined;
  const createdOrderNos: string[] = [];
  if (newRows.length > 0) {
    const runId = `manual-${randomUUID()}`;
    const fileName = `shopmell-inbound-manual-${runId.slice(7, 15)}.xlsx`;
    const filePath = join(input.exportDir, fileName);
    await writeInboundWorkbookFile(filePath, newRows);
    created = await createInboundExport(
      database,
      {
        runId,
        fileName,
        filePath,
        rows: newRows,
      },
      input.now,
    );
    createdOrderNos.push(...newRows.map((row) => row.orderNo));
  }

  return {
    ok: true,
    ...(created ? { export: created } : {}),
    updatedExports,
    createdOrderNos,
    updatedOrderNos,
    unchangedOrderNos,
  };
}

function parseQuantity(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return 1;
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isInteger(parsed) || parsed <= 0) return undefined;
  return parsed;
}
