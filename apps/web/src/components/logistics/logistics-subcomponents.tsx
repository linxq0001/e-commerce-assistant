"use client";

import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  bindItemLabel,
  bindItemTone,
  formatLogisticsTime,
  hasOfficialWaybill,
  inboundExportStatusLabel,
  inboundExportStatusTone,
  isUnverifiedFulfillment,
  shopmellSyncLabel,
  shopmellSyncTone,
  summarizeShopmellWaybillCompletion,
  syncNodeLabel,
  syncNodeTone,
} from "@/components/logistics/logistics-sync-helpers";
import type {
  LogisticsInboundExport,
  LogisticsNodeKey,
  LogisticsSyncNode,
  ShopmellBindRun,
} from "@/lib/logistics-service-client";

export function BindRunDetails({ run }: { run: ShopmellBindRun }) {
  return (
    <details className="mt-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs">
      <summary className="cursor-pointer font-medium text-[var(--text-secondary)]">
        {run.trigger === "export" ? "本入库单商品绑定" : "最近一次 ShopMell 商品绑定（待导入入库单）"} · {formatLogisticsTime(run.createdAt)}：
        新绑定 {run.boundCount} 项，已绑定 {run.alreadyBoundCount} 项
        {run.failedCount > 0 ? `，失败 ${run.failedCount} 项` : ""}
        {run.skippedCount > 0 ? `，歧义跳过 ${run.skippedCount} 项` : ""}
        {run.fulfillSummary ? ` · ${run.fulfillSummary}` : ""}
      </summary>
      {run.errorDetail ? (
        <p className="mt-2 text-[var(--status-danger-text)]">{run.errorDetail}</p>
      ) : null}
      {run.items && run.items.length > 0 ? (
        <div className="mt-2 max-h-56 overflow-auto rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)]">
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-3 py-1.5 font-medium">订单号</th>
                <th className="px-3 py-1.5 font-medium">订单 SKU</th>
                <th className="px-3 py-1.5 font-medium">绑定商品 SKU0</th>
                <th className="px-3 py-1.5 font-medium">状态</th>
                <th className="px-3 py-1.5 font-medium">说明</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-default)]">
              {run.items.map((item) => (
                <tr key={item.itemKey}>
                  <td className="px-3 py-1.5 font-mono text-[var(--text-primary)]">{item.orderNo || "-"}</td>
                  <td className="px-3 py-1.5 font-mono text-[var(--text-secondary)]">{item.orderSku || "-"}</td>
                  <td className="px-3 py-1.5 font-mono text-[var(--text-secondary)]">{item.matchedSku0 || "-"}</td>
                  <td className="px-3 py-1.5">
                    <StatusBadge tone={bindItemTone(item.status)}>
                      {bindItemLabel(item.status)}
                    </StatusBadge>
                  </td>
                  <td className="px-3 py-1.5 text-[var(--text-muted)]">{item.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </details>
  );
}

export function InboundExportRecordCard({
  record,
  searchQuery,
  busy,
  hasActiveRun,
  hasActiveBind,
  activeBindExportId,
  latestBindRun,
  originFailedNode,
  onRetryOriginNode,
  onBind,
  onImport,
  onDelete,
  deleteDisabled,
}: {
  record: LogisticsInboundExport;
  searchQuery: string;
  busy: string | undefined;
  hasActiveRun: boolean;
  hasActiveBind: boolean;
  activeBindExportId: string | undefined;
  latestBindRun: ShopmellBindRun | undefined;
  originFailedNode?: LogisticsSyncNode | undefined;
  onRetryOriginNode?: (() => void) | undefined;
  onBind: (exportId: string) => void;
  onImport: (exportId: string) => void;
  onDelete: () => void;
  deleteDisabled: boolean;
}) {
  const importing = busy === `import:${record.exportId}` || record.importStatus === "importing";
  const binding = busy === `bind:${record.exportId}` || activeBindExportId === record.exportId;
  const retryingOrigin = originFailedNode !== undefined && busy === `retry:${originFailedNode.nodeKey}`;
  const waybillSummary = summarizeShopmellWaybillCompletion(record);
  const term = searchQuery.toLowerCase();
  const visibleRows = term ? record.rows.filter(({ orderNo, purchaseOrderNo, tracking }) =>
    [orderNo, purchaseOrderNo, tracking].some((value) => value?.toLowerCase().includes(term))) : record.rows;
  return (
    <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold text-[var(--text-primary)]">{record.fileName}</span>
            {record.runId.startsWith("manual-") ? (
              <StatusBadge tone="info">手工创建</StatusBadge>
            ) : null}
            <StatusBadge tone={inboundExportStatusTone(record.importStatus)}>
              {inboundExportStatusLabel(record.importStatus)}
            </StatusBadge>
            {waybillSummary ? (
              <StatusBadge tone={waybillSummary.tone}>{waybillSummary.label}</StatusBadge>
            ) : null}
            <span className="text-xs text-[var(--text-secondary)]">共 {record.rowCount} 单</span>
          </div>
          <p className="text-xs text-[var(--text-muted)]">
            生成时间：{formatLogisticsTime(record.createdAt)}
            {record.importedAt ? ` · 导入时间：${formatLogisticsTime(record.importedAt)}` : ""}
            {record.logisticsRefreshedAt ? ` · 物流刷新：${formatLogisticsTime(record.logisticsRefreshedAt)}` : ""}
          </p>
          {record.importDetail ? (
            <p className={`text-xs ${record.importStatus === "import_failed" ? "text-[var(--status-danger-text)]" : "text-[var(--text-secondary)]"}`}>
              {record.importDetail.includes("Timeout") && record.importDetail.includes("导入Excel模版") && record.importDetail.includes("/GSU/")
                ? "ShopMell 未显示 Excel 订单预览，未建立入库单。请确认订单已同步到 ShopMell，再重新导入。"
                : record.importDetail}
            </p>
          ) : null}
          {originFailedNode ? (
            <p className="text-xs text-[var(--status-danger-text)]">
              同步流程在「{originFailedNode.nodeOrder}. {originFailedNode.title}」中断：
              {originFailedNode.errorDetail ?? originFailedNode.summary ?? "执行失败"}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {originFailedNode && onRetryOriginNode ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRetryOriginNode}
              disabled={busy !== undefined || hasActiveRun}
            >
              {retryingOrigin ? "继续执行中…" : "从失败节点继续完成"}
            </Button>
          ) : null}
          <a
            href={`/api/logistics/inbound-exports/${encodeURIComponent(record.exportId)}/download`}
            download={record.fileName}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            下载 Excel
          </a>
          {record.importStatus !== "imported" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onBind(record.exportId)}
              disabled={busy !== undefined || hasActiveBind}
            >
              {binding ? "绑定商品中…" : "一键绑定商品信息"}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => onImport(record.exportId)}
            disabled={busy !== undefined || record.importStatus === "importing"}
          >
            {importing
              ? "导入中…"
              : record.importStatus === "imported"
                ? "重新导入 ShopMell 建立入库单"
                : "一键导入 ShopMell 建立入库单"}
          </Button>
          <Button
            type="button"
            variant="danger"
            size="sm"
            onClick={onDelete}
            disabled={busy !== undefined || deleteDisabled || record.importStatus === "importing"}
          >
            {busy === `delete:${record.exportId}` ? "删除中…" : "删除入库单"}
          </Button>
        </div>
      </div>

      {latestBindRun && latestBindRun.status !== "queued" && latestBindRun.status !== "running" ? (
        <BindRunDetails run={latestBindRun} />
      ) : null}

      {visibleRows.length > 0 ? (
        <details className="mt-2.5" open={searchQuery ? true : undefined}>
          <summary className="cursor-pointer text-xs font-medium text-[var(--text-secondary)]">
            {searchQuery ? `匹配订单（${visibleRows.length} 行）` : `查看 Excel 明细（${record.rows.length} 行）`}
          </summary>
          <div className="mt-2 max-h-60 overflow-auto rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-3 py-1.5 font-medium">订单号</th>
                  <th className="px-3 py-1.5 font-medium">采购单号</th>
                  <th className="px-3 py-1.5 font-medium">承运商</th>
                  <th className="px-3 py-1.5 font-medium">运单号</th>
                  <th className="px-3 py-1.5 font-medium">备注</th>
                  <th className="px-3 py-1.5 font-medium">ShopMell 回写</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-default)]">
                {visibleRows.map((row) => (
                  <tr key={row.orderNo}>
                    <td className="px-3 py-1.5 font-mono text-[var(--text-primary)]">{row.orderNo}</td>
                    <td className="px-3 py-1.5 font-mono text-[var(--text-secondary)]">{row.purchaseOrderNo ?? "-"}</td>
                    <td className="px-3 py-1.5">{row.carrier}</td>
                    <td className="px-3 py-1.5 font-mono text-[var(--text-secondary)]">{row.tracking}</td>
                    <td className="px-3 py-1.5 font-mono">{row.quantity}</td>
                    <td className="px-3 py-1.5">
                      {row.shopmellSyncStatus ? (
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          <StatusBadge tone={shopmellSyncTone(row.shopmellSyncStatus)}>
                            {shopmellSyncLabel(row.shopmellSyncStatus, row.shopmellPlanNo)}
                          </StatusBadge>
                          {row.shopmellSyncDetail ? (
                            <span className="text-[11px] text-[var(--text-muted)]">{row.shopmellSyncDetail}</span>
                          ) : null}
                        </span>
                      ) : record.importStatus === "imported" ? (
                        hasOfficialWaybill(row) ? (
                          <span className="inline-flex flex-wrap items-center gap-1.5">
                            <StatusBadge tone="success">
                              {row.shopmellPlanNo ? `已有正式单号 ${row.shopmellPlanNo}` : "已有正式单号"}
                            </StatusBadge>
                            <span className="text-[11px] text-[var(--text-muted)]">导入时已是正式运单号</span>
                          </span>
                        ) : (
                          <span className="inline-flex flex-wrap items-center gap-1.5">
                            <StatusBadge tone="warning">待回写正式单号</StatusBadge>
                            <span className="text-[11px] text-[var(--text-muted)]">当前为占位单号，待采购发货后自动回写</span>
                          </span>
                        )
                      ) : (
                        <span className="text-[var(--text-muted)]">-</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </div>
  );
}

export function SyncNodesTimeline({
  nodes,
  canRetry,
  retryingNodeKey,
  onRetryNode,
}: {
  nodes: LogisticsSyncNode[];
  canRetry: boolean;
  retryingNodeKey?: string | undefined;
  onRetryNode: (nodeKey: LogisticsNodeKey) => void;
}) {
  const ordered = [...nodes].sort((a, b) => a.nodeOrder - b.nodeOrder);
  return (
    <div className="space-y-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3">
      <p className="text-xs font-medium text-[var(--text-secondary)]">同步入库流程节点</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {ordered.map((node) => {
          const unverifiedFulfillment = isUnverifiedFulfillment(node);
          return (
            <div
              key={node.nodeKey}
              className="flex flex-col justify-between gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[var(--text-primary)]">
                  {node.nodeOrder}. {node.title}
                </span>
                <div className="flex items-center gap-1.5">
                  {node.totalCount > 0 && !unverifiedFulfillment ? (
                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                      {node.processedCount}/{node.totalCount}
                    </span>
                  ) : null}
                  <StatusBadge tone={unverifiedFulfillment ? "neutral" : syncNodeTone(node.status)}>
                    {unverifiedFulfillment ? "待核验" : syncNodeLabel(node.status)}
                  </StatusBadge>
                  {node.status === "failed" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => onRetryNode(node.nodeKey)}
                      disabled={!canRetry || retryingNodeKey !== undefined}
                    >
                      {retryingNodeKey === node.nodeKey ? "重试中…" : "重试"}
                    </Button>
                  ) : null}
                </div>
              </div>
              {unverifiedFulfillment ? (
                <p className="text-[11px] text-[var(--text-secondary)]">这批订单的线上履行结果缺少 ShopMell 确认。</p>
              ) : node.errorDetail ? (
                <p className="text-[11px] text-[var(--status-danger-text)]">{node.errorDetail}</p>
              ) : node.summary ? (
                <p className="text-[11px] text-[var(--text-secondary)]">{node.summary}</p>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
