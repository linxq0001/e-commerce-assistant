"use client";

import { useState } from "react";
import { AlertBanner } from "@/components/ui/alert-banner";
import { Button } from "@/components/ui/button";
import {
  checkboxControlClass,
  compactInputControlClass,
  textareaControlClass,
} from "@/components/ui/form-field";
import type { LogisticsInboundExport } from "@/lib/logistics-service-client";

export interface ManualInboundDraftRow {
  id: string;
  orderNo: string;
  purchaseOrderNo: string;
  carrier: string;
  tracking: string;
  quantity: string;
}

function createEmptyRow(index: number): ManualInboundDraftRow {
  return {
    id: `manual-row-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
    orderNo: "",
    purchaseOrderNo: "",
    carrier: "",
    tracking: "",
    quantity: "1",
  };
}

/**
 * 解析批量粘贴的多行文本：支持 Tab 或中英文逗号分隔。
 * - 2 列：订单号, 采购单号（承运商/运单号自动按 xxx + 采购单号占位）
 * - 3 列：订单号, 承运商, 运单号（数量默认 1）
 * - 4 列：订单号, 承运商, 运单号, 数量
 * - 5 列：订单号, 承运商, 运单号, 数量, 采购单号
 */
export function parseBatchInboundText(text: string): ManualInboundDraftRow[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const parsed: ManualInboundDraftRow[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const cells = (line.includes("\t") ? line.split("\t") : line.split(/[,，]/))
      .map((cell) => cell.trim());
    if (cells.length === 0 || !cells[0]) continue;
    // 跳过表头行
    if (index === 0 && (cells[0] === "订单号" || cells[0].toLowerCase() === "orderno")) {
      continue;
    }
    if (cells.length === 1) {
      parsed.push({
        ...createEmptyRow(index),
        orderNo: cells[0]!,
      });
    } else if (cells.length === 2) {
      parsed.push({
        ...createEmptyRow(index),
        orderNo: cells[0]!,
        purchaseOrderNo: cells[1] ?? "",
      });
    } else if (cells.length === 3) {
      parsed.push({
        ...createEmptyRow(index),
        orderNo: cells[0]!,
        carrier: cells[1] ?? "",
        tracking: cells[2] ?? "",
        quantity: "1",
      });
    } else {
      parsed.push({
        ...createEmptyRow(index),
        orderNo: cells[0]!,
        carrier: cells[1] ?? "",
        tracking: cells[2] ?? "",
        quantity: cells[3] || "1",
        purchaseOrderNo: cells[4] ?? "",
      });
    }
  }
  return parsed;
}

export interface ManualInboundCreateResult {
  export?: LogisticsInboundExport | null;
  updatedExports?: LogisticsInboundExport[];
  createdOrderNos?: string[];
  updatedOrderNos?: string[];
  unchangedOrderNos?: string[];
  runId?: string;
  autoExecuted?: boolean;
  autoExecuteDetail?: string;
}

export function ManualInboundExportForm({
  mode = "create",
  onCreated,
  onCancel,
}: {
  mode?: "create" | "update";
  onCreated: (created: ManualInboundCreateResult) => void;
  onCancel: () => void;
}) {
  const updateOnly = mode === "update";
  const [rows, setRows] = useState<ManualInboundDraftRow[]>([createEmptyRow(0)]);
  const [showBatchPaste, setShowBatchPaste] = useState(false);
  const [batchText, setBatchText] = useState("");
  const [autoExecute, setAutoExecute] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  function updateRow(id: string, field: keyof Omit<ManualInboundDraftRow, "id">, value: string) {
    setRows((current) => current.map((row) => (row.id === id ? { ...row, [field]: value } : row)));
  }

  function addRow() {
    setRows((current) => [...current, createEmptyRow(current.length)]);
  }

  function removeRow(id: string) {
    setRows((current) => (current.length <= 1 ? [createEmptyRow(0)] : current.filter((row) => row.id !== id)));
  }

  function applyBatchPaste() {
    const parsed = parseBatchInboundText(batchText);
    if (parsed.length === 0) {
      setError("未解析到有效行，请每行至少输入订单号（可用 Tab 或逗号分隔各列）。");
      return;
    }
    setError("");
    setRows((current) => {
      const nonEmpty = current.filter(
        (row) => row.orderNo.trim() || row.purchaseOrderNo.trim() || row.carrier.trim() || row.tracking.trim(),
      );
      return [...nonEmpty, ...parsed];
    });
    setBatchText("");
    setShowBatchPaste(false);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const nonEmptyRows = rows.filter(
      (row) => row.orderNo.trim() || row.purchaseOrderNo.trim() || row.carrier.trim() || row.tracking.trim(),
    );
    if (nonEmptyRows.length === 0) {
      setError("请至少填写 1 条入库单明细。");
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/logistics/inbound-exports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          rows: nonEmptyRows.map((row) => ({
            orderNo: row.orderNo.trim(),
            purchaseOrderNo: row.purchaseOrderNo.trim() || undefined,
            carrier: row.carrier.trim() || undefined,
            tracking: row.tracking.trim() || undefined,
            quantity: row.quantity.trim() ? Number(row.quantity.trim()) : 1,
          })),
          mode,
          autoExecute: !updateOnly && autoExecute,
        }),
      });
      const body = await response.json().catch(() => ({})) as {
        export?: LogisticsInboundExport | null;
        updatedExports?: LogisticsInboundExport[];
        createdOrderNos?: string[];
        updatedOrderNos?: string[];
        unchangedOrderNos?: string[];
        runId?: string;
        autoExecuted?: boolean;
        autoExecuteDetail?: string;
        detail?: string;
      };
      if (response.ok && (body.export || (body.updatedExports?.length ?? 0) > 0 ||
        (updateOnly && (body.unchangedOrderNos?.length ?? 0) > 0))) {
        onCreated({
          ...(body.export !== undefined ? { export: body.export } : {}),
          ...(Array.isArray(body.updatedExports) ? { updatedExports: body.updatedExports } : {}),
          ...(Array.isArray(body.createdOrderNos) ? { createdOrderNos: body.createdOrderNos } : {}),
          ...(Array.isArray(body.updatedOrderNos) ? { updatedOrderNos: body.updatedOrderNos } : {}),
          ...(Array.isArray(body.unchangedOrderNos) ? { unchangedOrderNos: body.unchangedOrderNos } : {}),
          ...(body.runId ? { runId: body.runId } : {}),
          ...(typeof body.autoExecuted === "boolean" ? { autoExecuted: body.autoExecuted } : {}),
          ...(body.autoExecuteDetail ? { autoExecuteDetail: body.autoExecuteDetail } : {}),
        });
        return;
      }
      setError(body.detail ?? (updateOnly ? "更新物流失败，请检查填写内容。" : "提交入库单失败，请检查填写内容。"));
    } catch {
      setError("无法连接采购物流服务，请检查服务是否已启动后重试。");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={(event) => void handleSubmit(event)}
      className="space-y-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">{updateOnly ? "更新已有订单物流" : "手工添加入库单"}</h3>
          <p className="text-xs text-[var(--text-muted)]">
            {updateOnly
              ? "按订单号更新原入库单任务及 Excel。已导入的订单在物流发生变化后标记为待回写。"
              : "仅用于新增未录入的订单并生成标准 4 列建单 Excel，已存在的订单请使用「更新已有订单物流」。"}
            承运商与运单号留空时，若填写了采购单号将自动以 <code className="font-mono">xxx</code> + 采购单号占位。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setShowBatchPaste((prev) => !prev)}
            disabled={submitting}
          >
            {showBatchPaste ? "收起批量粘贴" : "批量粘贴导入"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onCancel}
            disabled={submitting}
          >
            取消
          </Button>
        </div>
      </div>

      {showBatchPaste ? (
        <div className="space-y-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
          <p className="text-xs text-[var(--text-secondary)]">
            直接从表格或文本粘贴多行（Tab 或逗号分隔）：支持 <code className="font-mono">订单号, 采购单号</code> 或{" "}
            <code className="font-mono">订单号, 承运商, 运单号, 数量[, 采购单号]</code>
          </p>
          <textarea
            rows={4}
            value={batchText}
            onChange={(event) => setBatchText(event.target.value)}
            placeholder={"GSU1234567890\t中通快递\t788800001234\t1\t3316617194199056286\nGSU1234567891\t3316617194199056287"}
            className={`${textareaControlClass} font-mono text-xs`}
          />
          <div className="flex justify-end">
            <Button type="button" variant="outline" size="sm" onClick={applyBatchPaste}>
              解析并追加到下方明细
            </Button>
          </div>
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)]">
        <table className="w-full min-w-[680px] text-left text-xs">
          <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
            <tr>
              <th className="px-2.5 py-2 font-medium">订单号 *</th>
              <th className="px-2.5 py-2 font-medium">采购单号（可选）</th>
              <th className="px-2.5 py-2 font-medium">承运商</th>
              <th className="px-2.5 py-2 font-medium">运单号</th>
              <th className="w-24 px-2.5 py-2 font-medium">数量/备注</th>
              <th className="w-16 px-2.5 py-2 font-medium">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-default)]">
            {rows.map((row, index) => (
              <tr key={row.id}>
                <td className="p-2">
                  <input
                    type="text"
                    aria-label={`第 ${index + 1} 行订单号`}
                    value={row.orderNo}
                    onChange={(event) => updateRow(row.id, "orderNo", event.target.value)}
                    placeholder="如 GSU1AV51500M..."
                    className={`${compactInputControlClass} font-mono text-xs`}
                  />
                </td>
                <td className="p-2">
                  <input
                    type="text"
                    aria-label={`第 ${index + 1} 行采购单号`}
                    value={row.purchaseOrderNo}
                    onChange={(event) => updateRow(row.id, "purchaseOrderNo", event.target.value)}
                    placeholder="无运单时必填"
                    className={`${compactInputControlClass} font-mono text-xs`}
                  />
                </td>
                <td className="p-2">
                  <input
                    type="text"
                    aria-label={`第 ${index + 1} 行承运商`}
                    value={row.carrier}
                    onChange={(event) => updateRow(row.id, "carrier", event.target.value)}
                    placeholder="如 圆通速递（可留空）"
                    className={`${compactInputControlClass} text-xs`}
                  />
                </td>
                <td className="p-2">
                  <input
                    type="text"
                    aria-label={`第 ${index + 1} 行运单号`}
                    value={row.tracking}
                    onChange={(event) => updateRow(row.id, "tracking", event.target.value)}
                    placeholder="物流单号（可留空）"
                    className={`${compactInputControlClass} font-mono text-xs`}
                  />
                </td>
                <td className="p-2">
                  <input
                    type="number"
                    min={1}
                    step={1}
                    aria-label={`第 ${index + 1} 行数量`}
                    value={row.quantity}
                    onChange={(event) => updateRow(row.id, "quantity", event.target.value)}
                    className={`${compactInputControlClass} font-mono text-xs`}
                  />
                </td>
                <td className="p-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => removeRow(row.id)}
                    disabled={submitting}
                    className="h-8 px-2 text-xs text-[var(--text-muted)]"
                  >
                    删除
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {error ? <AlertBanner tone="danger">{error}</AlertBanner> : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4">
          <Button type="button" variant="outline" size="sm" onClick={addRow} disabled={submitting}>
            + 添加一行
          </Button>
          {!updateOnly ? <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={autoExecute}
              onChange={(event) => setAutoExecute(event.target.checked)}
              disabled={submitting}
              className={checkboxControlClass}
            />
            <span>生成 Excel 后直接导入 ShopMell 建立入库单（不走同步与商品绑定流程）</span>
          </label> : null}
        </div>
        <Button type="submit" variant="primary" size="sm" disabled={submitting}>
          {updateOnly ? (submitting ? "更新物流中…" : "更新物流") : submitting
            ? (autoExecute ? "生成并导入中…" : "提交中…")
            : (autoExecute ? "生成 Excel 并直接导入 ShopMell" : "仅生成入库单 Excel")}
        </Button>
      </div>
    </form>
  );
}
