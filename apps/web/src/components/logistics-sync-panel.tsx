"use client";

import Link from "next/link";
import { useState } from "react";
import { AlertBanner } from "@/components/ui/alert-banner";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { ManualInboundExportForm } from "@/components/manual-inbound-export-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PaginationNav } from "@/components/ui/pagination-nav";
import {
  connectionStatusLabel,
  formatLogisticsTime,
  systemLabel,
} from "@/components/logistics/logistics-sync-helpers";
import {
  BindRunDetails,
  InboundExportRecordCard,
  SyncNodesTimeline,
} from "@/components/logistics/logistics-subcomponents";
import { useLogisticsSyncState } from "@/components/logistics/use-logistics-sync-actions";
import type {
  LogisticsConnection,
  LogisticsInboundExport,
  LogisticsRefreshRun,
  LogisticsSyncRun,
  ShopmellBindRun,
} from "@/lib/logistics-service-client";

export function LogisticsSyncPanel({
  connections,
  runs,
  inboundExports,
  inboundQuery = "",
  inboundSearchResults = [],
  inboundSearchError = false,
  refreshRuns = [],
  bindRuns = [],
  nextRefreshAt,
  miaoshouSourceMode,
  shopmellHeadless = true,
}: {
  connections: LogisticsConnection[];
  runs: LogisticsSyncRun[];
  inboundExports?: LogisticsInboundExport[] | undefined;
  inboundQuery?: string;
  inboundSearchResults?: LogisticsInboundExport[] | undefined;
  inboundSearchError?: boolean | undefined;
  refreshRuns?: LogisticsRefreshRun[] | undefined;
  bindRuns?: ShopmellBindRun[] | undefined;
  nextRefreshAt?: string | null | undefined;
  miaoshouSourceMode?: "openapi" | "browser" | undefined;
  shopmellHeadless?: boolean | undefined;
}) {
  const state = useLogisticsSyncState({
    connections,
    runs,
    inboundExports,
    inboundQuery,
    inboundSearchResults,
    refreshRuns,
    bindRuns,
    miaoshouSourceMode,
    shopmellHeadless,
  });

  const [pageState, setPageState] = useState<{ query: string; page: number }>({
    query: inboundQuery,
    page: 1,
  });
  const [pageSize, setPageSize] = useState(10);
  const totalExports = state.visibleExports.length;
  const pageCount = Math.max(1, Math.ceil(totalExports / pageSize));
  const rawPage = pageState.query === inboundQuery ? pageState.page : 1;
  const currentPage = Math.min(Math.max(1, rawPage), pageCount);
  const pagedExports = state.visibleExports.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div>
            <CardTitle>平台连接</CardTitle>
            <CardDescription>
              登录态分别保存在本机 Profile，不共享 Cookie；点击“立即同步”将自动串联执行：采集妙手物流 → 同步 ShopMell 店铺订单 → 绑定商品 → 线上履行 → 导入建立入库单（已创建过的订单不会重复生成）。
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs">
              <label htmlFor="shopmell-headless-switch" className="cursor-pointer font-medium text-[var(--text-secondary)]">
                无头模式
              </label>
              <button
                id="shopmell-headless-switch"
                type="button"
                role="switch"
                aria-checked={state.headlessEnabled}
                aria-label="无头模式"
                disabled={state.busy === "settings"}
                onClick={() => void state.toggleHeadlessMode()}
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 ${
                  state.headlessEnabled
                    ? "border-[var(--accent-primary)] bg-[var(--accent-primary)]"
                    : "border-[var(--border-strong)] bg-[var(--bg-surface)]"
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                    state.headlessEnabled
                      ? "translate-x-4 bg-white"
                      : "translate-x-0.5 bg-[var(--text-muted)]"
                  }`}
                />
              </button>
              <span className="text-[11px] text-[var(--text-muted)]">
                {state.headlessEnabled ? "后台静默" : "显示窗口"}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => void state.bindShopmellProducts()}
              disabled={state.actionsBlocked || !state.hasPendingInboundExports}
            >
              {state.hasActiveBind ? "绑定商品中…" : "自动绑定 ShopMell 商品"}
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => void state.synchronize()}
              disabled={state.syncPause?.resumeJobId ? state.offline || Boolean(state.busy) : state.actionsBlocked}
            >
              {state.syncPause ? (state.syncPause.resumeJobId ? "继续同步" : "等待验证") : state.syncQueued ? "同步排队中" : state.hasActiveRun ? "同步中" : "立即同步"}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {state.needsLoginSystems.length > 0 ? (
            <AlertBanner tone="warning">
              {state.needsLoginSystems.map((item) => systemLabel(item.system)).join("、")} 登录已失效，请点击下方“连接”在弹出的浏览器窗口中完成登录。
            </AlertBanner>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            {(["miaoshou", "shopmell"] as const).map((system) => {
              const connection = connections.find((item) => item.system === system);
              const status = connection?.status;
              const isMiaoshouOpenApi = system === "miaoshou" && miaoshouSourceMode === "openapi";
              const badgeTone = isMiaoshouOpenApi || status === "connected"
                ? "success"
                : status === "needs_login"
                  ? "warning"
                  : "neutral";
              return (
                <div key={system} className="flex items-center justify-between rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-3">
                  <div className="space-y-1">
                    <p className="font-medium text-[var(--text-primary)]">{systemLabel(system)}</p>
                    <StatusBadge tone={badgeTone}>
                      {isMiaoshouOpenApi ? "已启用 OpenAPI（免登录）" : connectionStatusLabel(status)}
                    </StatusBadge>
                  </div>
                  {isMiaoshouOpenApi ? (
                    <span className="text-xs text-[var(--text-muted)]">API 直连</span>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void state.connect(system)}
                      disabled={state.busy !== undefined || state.offline}
                    >
                      {state.busy === system ? "等待登录" : status === "connected" ? "重新连接" : "连接"}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
          {state.offline ? <AlertBanner tone="warning">无法确认本地物流 Agent 在线。恢复连接后可继续操作。</AlertBanner> : null}
          {state.otherPause ? <AlertBanner tone="warning">{state.otherPause.reason} 请从顶部「待人工验证」恢复原任务。</AlertBanner> : null}
          {state.syncPause ? (
            <AlertBanner tone="warning">{state.syncPause.resumeJobId ? "已重新连接，请点击「继续同步」恢复原任务。" : state.syncPause.reason}</AlertBanner>
          ) : state.hasActiveRun ? (
            <AlertBanner tone="info">
              {state.activeProgressSummary || "正在执行「采集妙手 → 同步店铺订单 → 绑定商品 → 线上履行 → 导入建入库单」流程…"}
            </AlertBanner>
          ) : null}
          {state.displaySyncRun?.nodes && state.displaySyncRun.nodes.length > 0 ? (
            <SyncNodesTimeline
              nodes={state.displaySyncRun.nodes}
              canRetry={!state.actionsBlocked && state.displaySyncRun.inboundExport?.importStatus !== "imported"}
              retryingNodeKey={state.busy?.startsWith("retry:") ? state.busy.slice("retry:".length) : undefined}
              onRetryNode={(nodeKey) => void state.retrySyncNode(state.displaySyncRun!.runId, nodeKey)}
            />
          ) : null}
          {state.hasActiveBind && !state.otherPause ? (
            <AlertBanner tone="info">
              正在按入库单任务记录中的订单逐个自动绑定 ShopMell 商品…
            </AlertBanner>
          ) : null}
          {state.effectiveError ? <AlertBanner tone="danger">{state.effectiveError}</AlertBanner> : null}
          {state.effectiveMessage && !state.hasActiveRun && !state.hasActiveBind ? (
            <AlertBanner tone="success">{state.effectiveMessage}</AlertBanner>
          ) : null}
          {state.latestBindRun && state.latestBindRun.status !== "queued" && state.latestBindRun.status !== "running" && !state.latestBindRun.exportId ? (
            <BindRunDetails run={state.latestBindRun} />
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>ShopMell 建入库单任务记录</CardTitle>
            <CardDescription>
              每 1 小时自动刷新全部任务记录中的采购物流并同步更新 Excel；已导入 ShopMell 的订单在物流更新后会自动回写对应入库单。
              {state.latestRefreshRun?.completedAt ? ` 上次刷新：${formatLogisticsTime(state.latestRefreshRun.completedAt)}` : ""}
              {nextRefreshAt && !state.refreshPause ? ` · 下次自动刷新：${formatLogisticsTime(nextRefreshAt)}` : ""}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                state.setManualMode((prev) => prev === "create" ? undefined : "create");
                state.setError("");
              }}
              disabled={state.busy !== undefined}
            >
              {state.manualMode === "create" ? "收起手工建单" : "手工添加入库单"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={state.busy !== undefined}
              onClick={() => {
                state.setManualMode((prev) => prev === "update" ? undefined : "update");
                state.setError("");
              }}
            >
              {state.manualMode === "update" ? "收起物流更新" : "更新已有订单物流"}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void state.refreshInboundLogistics()}
              disabled={state.refreshPause?.resumeJobId ? state.offline || Boolean(state.busy) : state.actionsBlocked || state.mergedExports.length === 0}
            >
              {state.refreshPause ? (state.refreshPause.resumeJobId ? "继续刷新物流" : "等待验证") : state.refreshQueued ? "刷新排队中" : state.hasActiveRefresh ? "刷新物流中…" : "立即刷新物流"}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {state.manualMode ? (
            <ManualInboundExportForm
              mode={state.manualMode}
              onCancel={() => state.setManualMode(undefined)}
              onCreated={state.handleManualCreated}
            />
          ) : null}
          {state.refreshPause ? (
            <AlertBanner tone="warning">{state.refreshPause.resumeJobId ? "已重新连接，请点击「继续刷新物流」恢复原任务。" : `物流刷新已暂停。${state.refreshPause.reason} 请先重新连接。`}</AlertBanner>
          ) : null}
          {state.hasActiveRefresh ? (
            <AlertBanner tone="info">
              {state.refreshQueued ? "任务已排队，等待本地 Agent 领取。" : state.refreshProgress?.phase === "updating_waybills"
                ? `已检查 ${state.refreshProgress.checked} 单，ShopMell 运单回写进度 ${state.refreshProgress.processed}/${state.refreshProgress.total}。`
                : "正在通过妙手接口核查全部入库单任务记录的采购物流并同步 ShopMell…"}
            </AlertBanner>
          ) : null}
          {state.latestRefreshRun && state.latestRefreshRun.status !== "running" && state.latestRefreshRun.status !== "queued" ? (
            <p className="text-xs text-[var(--text-secondary)]">
              最近一次刷新（{state.latestRefreshRun.trigger === "scheduled" ? "定时" : "手动"}）：
              检查 {state.latestRefreshRun.checkedOrderCount} 单，更新物流 {state.latestRefreshRun.updatedOrderCount} 单，
              回写 ShopMell {state.latestRefreshRun.shopmellUpdatedCount} 单
              {state.latestRefreshRun.errorCount > 0 ? `，异常 ${state.latestRefreshRun.errorCount} 单` : ""}
              {state.latestRefreshRun.errorDetail ? `（${state.latestRefreshRun.errorDetail}）` : ""}
            </p>
          ) : null}
          {state.deleteFeedback ? <AlertBanner tone={state.deleteFeedback.tone}>{state.deleteFeedback.text}</AlertBanner> : null}
          <form action="/logistics" role="search" className="flex flex-wrap items-end gap-2">
            <label className="grid min-w-0 flex-1 gap-1.5 text-sm font-medium sm:max-w-sm">
              搜索入库单
              <input
                key={inboundQuery}
                type="search"
                name="q"
                defaultValue={inboundQuery}
                placeholder="输入订单号、采购单号或运单号"
                className="h-9 min-w-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 font-normal text-[var(--text-primary)]"
              />
            </label>
            <Button type="submit" size="sm">搜索</Button>
            {inboundQuery ? <Link href="/logistics" className={buttonVariants({ variant: "outline", size: "sm" })}>清除搜索</Link> : null}
          </form>
          {inboundSearchError ? (
            <AlertBanner tone="danger">暂时无法搜索入库单，请重试。</AlertBanner>
          ) : state.visibleExports.length === 0 && inboundQuery ? (
            <p role="status" className="text-sm text-[var(--text-muted)]">未找到匹配的订单号、采购单号或运单号。</p>
          ) : state.visibleExports.length === 0 ? (
            <p className="text-sm text-[var(--text-muted)]">暂无待建入库单任务记录；点击右上角「立即同步」读取妙手物流清单后会自动生成。</p>
          ) : (
            pagedExports.map((record) => {
              const latestExportBindRun = state.liveBindRuns.find((run) => run.exportId === record.exportId);
              const originSyncRun = state.liveRuns.find((run) => run.runId === record.runId);
              const originFailedNode = record.importStatus !== "imported"
                ? originSyncRun?.nodes?.find((node) => node.status === "failed")
                : undefined;
              return (
                <InboundExportRecordCard
                  key={record.exportId}
                  record={record}
                  searchQuery={inboundQuery}
                  busy={state.busy}
                  hasActiveRun={state.actionsBlocked}
                  hasActiveBind={state.hasActiveBind}
                  activeBindExportId={state.activeBindRun?.exportId ?? undefined}
                  latestBindRun={latestExportBindRun}
                  originFailedNode={originFailedNode}
                  onRetryOriginNode={
                    originSyncRun && originFailedNode
                      ? () => void state.retrySyncNode(originSyncRun.runId, originFailedNode.nodeKey)
                      : undefined
                  }
                  onBind={(exportId) => void state.bindExportProducts(exportId)}
                  onImport={(exportId) => void state.importInbound(exportId)}
                  onDelete={() => void state.deleteInbound(record)}
                  deleteDisabled={state.hasActiveRefresh || originSyncRun?.status === "running" || originSyncRun?.status === "queued"
                    || (state.hasActiveBind && (!state.activeBindRun?.exportId || state.activeBindRun.exportId === record.exportId))}
                />
              );
            })
          )}
        </CardContent>
        {!inboundSearchError && totalExports > 0 ? (
          <PaginationNav
            ariaLabel="入库单任务记录分页"
            page={currentPage}
            pageCount={pageCount}
            pageSize={pageSize}
            pageSizes={[10, 20, 50, 100]}
            totalCount={totalExports}
            itemUnit="条"
            sizeSelectId="inbound-exports-page-size"
            onPageChange={(nextPage) => setPageState({ query: inboundQuery, page: nextPage })}
            onPageSizeChange={(nextSize) => {
              setPageSize(nextSize);
              setPageState({ query: inboundQuery, page: 1 });
            }}
          />
        ) : null}
      </Card>
    </div>
  );
}
