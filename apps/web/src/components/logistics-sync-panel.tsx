"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AlertBanner } from "@/components/ui/alert-banner";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { ManualInboundExportForm } from "@/components/manual-inbound-export-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type {
  LogisticsConnection,
  LogisticsInboundExport,
  LogisticsInboundExportStatus,
  LogisticsNodeKey,
  LogisticsNodeStatus,
  LogisticsRefreshRun,
  LogisticsSyncNode,
  LogisticsSyncRun,
  LogisticsSystem,
  ShopmellBindItemStatus,
  ShopmellBindRun,
  ShopmellWaybillSyncStatus,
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
  const router = useRouter();
  const [busy, setBusy] = useState<string>();
  const [headlessDraft, setHeadlessDraft] = useState<{ base: boolean; value: boolean }>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const headlessEnabled = headlessDraft && headlessDraft.base === shopmellHeadless
    ? headlessDraft.value
    : shopmellHeadless;
  const [trackedRunId, setTrackedRunId] = useState<string>();
  const [trackedRefreshId, setTrackedRefreshId] = useState<string>();
  const [trackedBindId, setTrackedBindId] = useState<string>();
  const [trackedImportExportId, setTrackedImportExportId] = useState<string>();
  const [manualMode, setManualMode] = useState<"create" | "update">();
  const [deletedExportIds, setDeletedExportIds] = useState<string[]>([]);
  const [deleteFeedback, setDeleteFeedback] = useState<{ tone: "success" | "danger"; text: string }>();
  const mergedExports = mergeInboundExports(inboundExports, runs).filter(({ exportId }) => !deletedExportIds.includes(exportId));
  const visibleExports = inboundQuery
    ? inboundSearchResults.filter(({ exportId }) => !deletedExportIds.includes(exportId))
    : mergedExports;
  const hasPendingInboundExports = mergedExports.some((item) => item.importStatus !== "imported");
  const activeRun = runs.find((run) => run.status === "queued" || run.status === "running");
  const activeRefreshRun = refreshRuns.find((run) => run.status === "queued" || run.status === "running");
  const activeBindRun = bindRuns.find((run) => run.status === "queued" || run.status === "running");
  const latestRefreshRun = refreshRuns[0];
  const latestBindRun = bindRuns[0];
  const hasActiveRun = activeRun !== undefined;
  const hasActiveRefresh = activeRefreshRun !== undefined;
  const hasActiveBind = activeBindRun !== undefined;
  const hasActiveImport = mergedExports.some((item) => item.importStatus === "importing");
  const needsLoginSystems = connections.filter((item) =>
    item.status === "needs_login" && !(item.system === "miaoshou" && miaoshouSourceMode === "openapi"),
  );
  const runningNode = activeRun?.nodes?.find((node) => node.status === "running")
    ?? activeRun?.nodes?.find((node) => node.nodeKey === "collect_miaoshou");
  const activeProgressSummary = runningNode?.summary;
  const trackedRun = trackedRunId ? runs.find((run) => run.runId === trackedRunId) : undefined;
  const trackedFinished = trackedRun !== undefined && trackedRun.status !== "queued" && trackedRun.status !== "running";
  const trackedFailed = trackedFinished && (
    trackedRun.status === "failed"
    || trackedRun.status === "needs_login"
    || Boolean(trackedRun.errorDetail)
  );
  const trackedImportNode = trackedRun?.nodes?.find((node) => node.nodeKey === "import_shopmell_inbound");
  const trackedCollectNode = trackedRun?.nodes?.find((node) => node.nodeKey === "collect_miaoshou");
  const trackedSummary = trackedFinished
    ? (trackedImportNode?.status === "completed"
        ? (trackedRun.nodes?.some(isUnverifiedFulfillment)
            ? "已建立入库单，线上履行结果待核验。"
            : `全流程完成：${trackedImportNode.summary ?? "已在 ShopMell 完成建立入库单。"}`)
        : trackedRun.inboundExport
          ? `同步完成：已生成入库单任务记录 ${trackedRun.inboundExport.fileName}（共 ${trackedRun.inboundExport.rowCount} 单）。`
          : (trackedCollectNode?.summary ?? "同步完成：暂无新增待建入库单的订单。"))
    : undefined;
  const unfinishedFailedRun = runs.find((run) =>
    run.inboundExport
    && run.inboundExport.importStatus !== "imported"
    && (run.nodes?.some((node) => node.status === "failed") ?? false),
  );
  const latestRunWithNodes = runs.find((run) => (run.nodes?.length ?? 0) > 0);
  const displaySyncRun = activeRun
    ?? trackedRun
    ?? (latestRunWithNodes?.inboundExport === null && !latestRunWithNodes.nodes?.some((node) => node.status === "failed")
      ? (unfinishedFailedRun ?? latestRunWithNodes)
      : latestRunWithNodes);
  const trackedRefresh = trackedRefreshId ? refreshRuns.find((run) => run.refreshId === trackedRefreshId) : undefined;
  const trackedRefreshFinished = trackedRefresh !== undefined && trackedRefresh.status !== "queued" && trackedRefresh.status !== "running";
  const trackedRefreshFailed = trackedRefreshFinished && (trackedRefresh.status === "failed" || trackedRefresh.status === "needs_login");
  const trackedRefreshSummary = trackedRefreshFinished
    ? `物流刷新完成：检查 ${trackedRefresh.checkedOrderCount} 单，更新 ${trackedRefresh.updatedOrderCount} 单，回写 ShopMell ${trackedRefresh.shopmellUpdatedCount} 单${trackedRefresh.errorCount > 0 ? `（异常 ${trackedRefresh.errorCount} 单）` : ""}。`
    : undefined;
  const trackedBind = trackedBindId ? bindRuns.find((run) => run.bindId === trackedBindId) : undefined;
  const trackedBindFinished = trackedBind !== undefined && trackedBind.status !== "queued" && trackedBind.status !== "running";
  const trackedBindFailed = trackedBindFinished && (
    trackedBind.status === "failed"
    || trackedBind.status === "needs_login"
    || Boolean(trackedBind.errorDetail)
  );
  const trackedBindSummary = trackedBindFinished
    ? `ShopMell 商品绑定完成：新绑 ${trackedBind.boundCount} 项，已绑定 ${trackedBind.alreadyBoundCount} 项${trackedBind.failedCount + trackedBind.skippedCount > 0 ? `，未完成 ${trackedBind.failedCount + trackedBind.skippedCount} 项` : ""}${trackedBind.fulfillSummary ? `；${trackedBind.fulfillSummary}` : ""}。`
    : undefined;
  const trackedImportExport = trackedImportExportId
    ? mergedExports.find((item) => item.exportId === trackedImportExportId)
    : undefined;
  const trackedImportFinished = trackedImportExport !== undefined
    && trackedImportExport.importStatus !== "importing"
    && trackedImportExport.importStatus !== "generated";
  const trackedImportFailed = trackedImportFinished && trackedImportExport.importStatus === "import_failed";
  const trackedImportSummary = trackedImportFinished && trackedImportExport.importStatus === "imported"
    ? `已直接导入 ShopMell 建立入库单（${trackedImportExport.fileName}）：${trackedImportExport.importDetail ?? "导入完成。"}`
    : undefined;
  const effectiveError = error
    || (trackedFailed ? (trackedRun.errorDetail ?? "读取物流清单失败。") : "")
    || (trackedRefreshFailed ? (trackedRefresh.errorDetail ?? "刷新入库单物流失败。") : "")
    || (trackedBindFailed ? (trackedBind.errorDetail ?? "ShopMell 商品自动绑定失败。") : "")
    || (trackedImportFailed ? (trackedImportExport.importDetail ?? "ShopMell 导入建立入库单失败。") : "");
  const effectiveMessage = effectiveError
    ? ""
    : (!hasActiveRun && !hasActiveRefresh && !hasActiveBind && !hasActiveImport
        ? (trackedImportSummary ?? trackedSummary ?? trackedRefreshSummary ?? trackedBindSummary ?? message)
        : message);

  useEffect(() => {
    if (!hasActiveRun && !hasActiveImport && !hasActiveRefresh && !hasActiveBind) return;
    const timer = window.setInterval(() => router.refresh(), 2_000);
    return () => window.clearInterval(timer);
  }, [hasActiveRun, hasActiveImport, hasActiveRefresh, hasActiveBind, router]);

  async function toggleHeadlessMode() {
    const nextValue = !headlessEnabled;
    setBusy("settings");
    setError("");
    setMessage("");
    setHeadlessDraft({ base: shopmellHeadless, value: nextValue });
    try {
      const response = await fetch("/api/logistics/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ shopmellHeadless: nextValue }),
      });
      const body = await response.json().catch(() => ({})) as { shopmellHeadless?: boolean; detail?: string };
      if (response.ok && typeof body.shopmellHeadless === "boolean") {
        setHeadlessDraft({ base: shopmellHeadless, value: body.shopmellHeadless });
        setMessage(
          body.shopmellHeadless
            ? "已开启无头模式：ShopMell 自动操作将在后台静默运行。"
            : "已关闭无头模式：ShopMell 自动操作将显示浏览器窗口。",
        );
      } else {
        setHeadlessDraft(undefined);
        setError(body.detail ?? "保存无头模式设置失败。");
      }
      router.refresh();
    } catch {
      setHeadlessDraft(undefined);
      setError("无法连接采购物流服务，请检查服务是否已启动后重试。");
    } finally {
      setBusy(undefined);
    }
  }

  async function connect(system: LogisticsSystem) {
    setBusy(system);
    setTrackedRunId(undefined);
    setMessage(`正在校验 ${label(system)} 连接；如需登录将自动弹出浏览器窗口，请在窗口中完成登录…`);
    setError("");
    try {
      const response = await fetch(`/api/logistics/connections/${system}`, { method: "POST" });
      const body = await response.json().catch(() => ({})) as { detail?: string };
      if (response.ok) {
        setMessage(`${label(system)}已连接。`);
      } else {
        setMessage("");
        setError(body.detail ?? `${label(system)}连接失败。`);
      }
      router.refresh();
    } catch {
      setMessage("");
      setError("无法连接采购物流服务，请检查服务是否已启动后重试。");
    } finally {
      setBusy(undefined);
    }
  }

  async function synchronize() {
    setBusy("sync");
    setTrackedRunId(undefined);
    setTrackedRefreshId(undefined);
    setMessage("");
    setError("");
    try {
      const response = await fetch("/api/logistics/sync-runs", { method: "POST" });
      const body = await response.json().catch(() => ({})) as { runId?: string; detail?: string };
      if (response.ok) {
        if (body.runId) setTrackedRunId(body.runId);
        setMessage("已开始执行「采集妙手 → 同步店铺订单 → 绑定商品 → 线上履行 → 导入建入库单」，请稍候…");
      } else {
        setError(body.detail ?? "无法提交同步任务。");
      }
      router.refresh();
    } catch {
      setError("无法提交同步任务，请检查采购物流服务是否已启动。");
    } finally {
      setBusy(undefined);
    }
  }

  async function retrySyncNode(runId: string, nodeKey: LogisticsNodeKey) {
    setBusy(`retry:${nodeKey}`);
    setTrackedRunId(runId);
    setTrackedRefreshId(undefined);
    setTrackedBindId(undefined);
    setMessage("");
    setError("");
    try {
      const response = await fetch(`/api/logistics/sync-runs/${encodeURIComponent(runId)}/retry`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeKey }),
      });
      const body = await response.json().catch(() => ({})) as { detail?: string };
      if (response.ok) {
        setMessage("已开始重试失败节点，成功后将继续执行剩余节点，请稍候…");
      } else {
        setError(body.detail ?? "无法重试该失败节点。");
      }
      router.refresh();
    } catch {
      setError("无法重试失败节点，请检查采购物流服务是否已启动。");
    } finally {
      setBusy(undefined);
    }
  }

  async function refreshInboundLogistics() {
    setBusy("refresh");
    setTrackedRunId(undefined);
    setTrackedRefreshId(undefined);
    setMessage("");
    setError("");
    try {
      const response = await fetch("/api/logistics/refresh-runs", { method: "POST" });
      const body = await response.json().catch(() => ({})) as { refreshId?: string; detail?: string };
      if (response.ok) {
        if (body.refreshId) setTrackedRefreshId(body.refreshId);
        setMessage("已开始刷新全部入库单任务记录的采购物流…");
      } else {
        setError(body.detail ?? "无法提交物流刷新任务。");
      }
      router.refresh();
    } catch {
      setError("无法提交物流刷新任务，请检查采购物流服务是否已启动。");
    } finally {
      setBusy(undefined);
    }
  }

  async function bindShopmellProducts() {
    setBusy("bind");
    setTrackedRunId(undefined);
    setTrackedRefreshId(undefined);
    setTrackedBindId(undefined);
    setMessage("正在打开 ShopMell 按待导入入库单中的订单逐个自动绑定商品，请稍候…");
    setError("");
    try {
      const response = await fetch("/api/logistics/bind-runs", { method: "POST" });
      const body = await response.json().catch(() => ({})) as { bindId?: string; detail?: string };
      if (response.ok) {
        if (body.bindId) setTrackedBindId(body.bindId);
      } else {
        setMessage("");
        setError(body.detail ?? "无法启动 ShopMell 商品自动绑定任务。");
      }
      router.refresh();
    } catch {
      setMessage("");
      setError("无法启动 ShopMell 商品自动绑定任务，请检查采购物流服务是否已启动。");
    } finally {
      setBusy(undefined);
    }
  }

  async function bindExportProducts(exportId: string) {
    setBusy(`bind:${exportId}`);
    setTrackedRunId(undefined);
    setTrackedRefreshId(undefined);
    setTrackedBindId(undefined);
    setMessage("正在打开 ShopMell 按当前入库单订单逐个自动绑定商品，请稍候…");
    setError("");
    try {
      const response = await fetch(`/api/logistics/inbound-exports/${encodeURIComponent(exportId)}/bind`, {
        method: "POST",
      });
      const body = await response.json().catch(() => ({})) as { bindId?: string; detail?: string };
      if (response.ok) {
        if (body.bindId) setTrackedBindId(body.bindId);
      } else {
        setMessage("");
        setError(body.detail ?? "无法启动该入库单的 ShopMell 商品绑定任务。");
      }
      router.refresh();
    } catch {
      setMessage("");
      setError("无法触发 ShopMell 商品绑定，请检查采购物流服务是否已启动。");
    } finally {
      setBusy(undefined);
    }
  }

  async function deleteInbound(record: LogisticsInboundExport) {
    const orderEffect = record.importStatus === "generated"
      ? "其中的订单可在下次同步时重新建单。"
      : "这些订单仍会去重，ShopMell 已建的入库单也会保留。";
    if (!window.confirm(`确定删除「${record.fileName}」的本地入库单记录吗？删除后将停止自动刷新该记录的采购物流。${orderEffect}`)) return;
    setBusy(`delete:${record.exportId}`);
    setDeleteFeedback(undefined);
    try {
      const response = await fetch(`/api/logistics/inbound-exports/${encodeURIComponent(record.exportId)}`, { method: "DELETE" });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { detail?: string };
        setDeleteFeedback({ tone: "danger", text: body.detail ?? "删除入库单失败。" });
        return;
      }
      setDeletedExportIds((ids) => [...ids, record.exportId]);
      setDeleteFeedback({ tone: "success", text: "已删除本地入库单记录。" });
      router.refresh();
    } catch {
      setDeleteFeedback({ tone: "danger", text: "无法删除入库单，请检查采购物流服务是否已启动。" });
    } finally {
      setBusy(undefined);
    }
  }

  async function importInbound(exportId: string) {
    setBusy(`import:${exportId}`);
    setTrackedRunId(undefined);
    setMessage("正在打开 ShopMell「快捷入库 → 通过Excel导入」提交建单，请稍候…");
    setError("");
    try {
      const response = await fetch(`/api/logistics/inbound-exports/${encodeURIComponent(exportId)}/import`, {
        method: "POST",
      });
      const body = await response.json().catch(() => ({})) as { detail?: string };
      if (response.ok) {
        setMessage(body.detail ?? "已提交到 ShopMell 建立入库单。");
      } else {
        setMessage("");
        setError(body.detail ?? "ShopMell 导入建单失败。");
      }
      router.refresh();
    } catch {
      setMessage("");
      setError("无法触发 ShopMell 建单导入，请检查采购物流服务是否已启动。");
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div>
            <CardTitle>平台连接</CardTitle>
            <CardDescription>登录态分别保存在本机 Profile，不共享 Cookie；点击“立即同步”将自动串联执行：采集妙手物流 → 同步 ShopMell 店铺订单 → 绑定商品 → 线上履行 → 导入建立入库单（已创建过的订单不会重复生成）。</CardDescription>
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
                aria-checked={headlessEnabled}
                aria-label="无头模式"
                disabled={busy === "settings"}
                onClick={() => void toggleHeadlessMode()}
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 ${
                  headlessEnabled
                    ? "border-[var(--accent-primary)] bg-[var(--accent-primary)]"
                    : "border-[var(--border-strong)] bg-[var(--bg-surface)]"
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                    headlessEnabled
                      ? "translate-x-4 bg-white"
                      : "translate-x-0.5 bg-[var(--text-muted)]"
                  }`}
                />
              </button>
              <span className="text-[11px] text-[var(--text-muted)]">
                {headlessEnabled ? "后台静默" : "显示窗口"}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => void bindShopmellProducts()}
              disabled={busy !== undefined || hasActiveBind || !hasPendingInboundExports}
            >
              {hasActiveBind ? "绑定商品中…" : "自动绑定 ShopMell 商品"}
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => void synchronize()}
              disabled={busy !== undefined || hasActiveRun}
            >
              {hasActiveRun ? "同步中" : "立即同步"}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {needsLoginSystems.length > 0 ? (
            <AlertBanner tone="warning">
              {needsLoginSystems.map((item) => label(item.system)).join("、")} 登录已失效，请点击下方“连接”在弹出的浏览器窗口中完成登录。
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
                    <p className="font-medium text-[var(--text-primary)]">{label(system)}</p>
                    <StatusBadge tone={badgeTone}>
                      {isMiaoshouOpenApi ? "已启用 OpenAPI（免登录）" : statusLabel(status)}
                    </StatusBadge>
                  </div>
                  {isMiaoshouOpenApi ? (
                    <span className="text-xs text-[var(--text-muted)]">API 直连</span>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void connect(system)}
                      disabled={busy !== undefined}
                    >
                      {busy === system ? "等待登录" : status === "connected" ? "重新连接" : "连接"}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
          {hasActiveRun ? (
            <AlertBanner tone="info">
              {activeProgressSummary || "正在执行「采集妙手 → 同步店铺订单 → 绑定商品 → 线上履行 → 导入建入库单」流程…"}
            </AlertBanner>
          ) : null}
          {displaySyncRun?.nodes && displaySyncRun.nodes.length > 0 ? (
            <SyncNodesTimeline
              nodes={displaySyncRun.nodes}
              canRetry={busy === undefined && !hasActiveRun}
              retryingNodeKey={busy?.startsWith("retry:") ? busy.slice("retry:".length) : undefined}
              onRetryNode={(nodeKey) => void retrySyncNode(displaySyncRun.runId, nodeKey)}
            />
          ) : null}
          {hasActiveBind ? (
            <AlertBanner tone="info">
              正在按入库单任务记录中的订单逐个自动绑定 ShopMell 商品…
            </AlertBanner>
          ) : null}
          {effectiveError ? <AlertBanner tone="danger">{effectiveError}</AlertBanner> : null}
          {effectiveMessage && !hasActiveRun && !hasActiveBind ? <AlertBanner tone="success">{effectiveMessage}</AlertBanner> : null}
          {latestBindRun && latestBindRun.status !== "queued" && latestBindRun.status !== "running" && !latestBindRun.exportId ? (
            <BindRunDetails run={latestBindRun} />
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>ShopMell 建入库单任务记录</CardTitle>
            <CardDescription>
              每 1 小时自动刷新全部任务记录中的采购物流并同步更新 Excel；已导入 ShopMell 的订单在物流更新后会自动回写对应入库单。
              {latestRefreshRun?.completedAt ? ` 上次刷新：${formatTime(latestRefreshRun.completedAt)}` : ""}
              {nextRefreshAt ? ` · 下次自动刷新：${formatTime(nextRefreshAt)}` : ""}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setManualMode((prev) => prev === "create" ? undefined : "create");
                setError("");
              }}
              disabled={busy !== undefined}
            >
              {manualMode === "create" ? "收起手工建单" : "手工添加入库单"}
            </Button>
            <Button type="button" variant="outline" disabled={busy !== undefined} onClick={() => {
              setManualMode((prev) => prev === "update" ? undefined : "update");
              setError("");
            }}>
              {manualMode === "update" ? "收起物流更新" : "更新已有订单物流"}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void refreshInboundLogistics()}
              disabled={busy !== undefined || hasActiveRefresh || mergedExports.length === 0}
            >
              {hasActiveRefresh ? "刷新物流中…" : "立即刷新物流"}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {manualMode ? (
            <ManualInboundExportForm
              mode={manualMode}
              onCancel={() => setManualMode(undefined)}
              onCreated={(result) => {
                setManualMode(undefined);
                setTrackedRunId(undefined);
                setTrackedRefreshId(undefined);
                setTrackedBindId(undefined);
                setError("");
                const updatedCount = result.updatedOrderNos?.length ?? 0;
                const unchangedCount = result.unchangedOrderNos?.length ?? 0;
                const updatedExports = result.updatedExports ?? [];
                const updatedFileNames = updatedExports.map((item) => item.fileName).join("、");
                const hasPendingShopmellSync = updatedExports.some(
                  (item) =>
                    item.importStatus === "imported"
                    && item.rows.some((row) => row.shopmellSyncStatus === "pending"),
                );
                const updatePrefix = updatedCount > 0
                  ? `已修改 ${updatedCount} 条已有订单（更新了 ${updatedFileNames} 及其 Excel）`
                      : "";
                const unchangedSuffix = unchangedCount > 0
                  ? `（已跳过 ${unchangedCount} 条物流信息完全一致的重复订单）`
                  : "";
                if (result.export) {
                  if (result.autoExecuted) {
                    setTrackedImportExportId(result.export.exportId);
                    setMessage(
                      `${updatePrefix ? `${updatePrefix}；并` : "已"}生成入库单 Excel ${result.export.fileName}（共 ${result.export.rowCount} 单）${unchangedSuffix}，正在直接导入 ShopMell 建立入库单，请稍候…`,
                    );
                  } else if (result.autoExecuteDetail) {
                    setTrackedImportExportId(undefined);
                    setMessage(
                      `${updatePrefix ? `${updatePrefix}；并` : "已"}生成入库单 Excel ${result.export.fileName}（共 ${result.export.rowCount} 单）${unchangedSuffix}。${result.autoExecuteDetail}`,
                    );
                  } else {
                    setTrackedImportExportId(undefined);
                    setMessage(
                      `${updatePrefix ? `${updatePrefix}；并` : "已"}生成入库单 Excel ${result.export.fileName}（共 ${result.export.rowCount} 单）${unchangedSuffix}。`,
                    );
                  }
                } else {
                  setTrackedImportExportId(undefined);
                  setMessage(
                    updatePrefix
                      ? `${updatePrefix}${unchangedSuffix}${hasPendingShopmellSync ? "；其中已导入 ShopMell 的订单已标记待回写，可点击「立即刷新物流」同步回写。" : "。"}`
                      : `${unchangedCount} 条订单的物流信息一致，无需更新。`,
                  );
                }
                router.refresh();
              }}
            />
          ) : null}
          {hasActiveRefresh ? (
            <AlertBanner tone="info">正在通过妙手接口核查全部入库单任务记录的采购物流并同步 ShopMell…</AlertBanner>
          ) : null}
          {latestRefreshRun && latestRefreshRun.status !== "running" && latestRefreshRun.status !== "queued" ? (
            <p className="text-xs text-[var(--text-secondary)]">
              最近一次刷新（{latestRefreshRun.trigger === "scheduled" ? "定时" : "手动"}）：
              检查 {latestRefreshRun.checkedOrderCount} 单，更新物流 {latestRefreshRun.updatedOrderCount} 单，
              回写 ShopMell {latestRefreshRun.shopmellUpdatedCount} 单
              {latestRefreshRun.errorCount > 0 ? `，异常 ${latestRefreshRun.errorCount} 单` : ""}
              {latestRefreshRun.errorDetail ? `（${latestRefreshRun.errorDetail}）` : ""}
            </p>
          ) : null}
          {deleteFeedback ? <AlertBanner tone={deleteFeedback.tone}>{deleteFeedback.text}</AlertBanner> : null}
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
          ) : visibleExports.length === 0 && inboundQuery ? (
            <p role="status" className="text-sm text-[var(--text-muted)]">未找到匹配的订单号、采购单号或运单号。</p>
          ) : visibleExports.length === 0 ? (
            <p className="text-sm text-[var(--text-muted)]">暂无待建入库单任务记录；点击右上角「立即同步」读取妙手物流清单后会自动生成。</p>
          ) : (
            visibleExports.map((record) => {
              const latestExportBindRun = bindRuns.find((run) => run.exportId === record.exportId);
              const originSyncRun = runs.find((run) => run.runId === record.runId);
              const originFailedNode = record.importStatus !== "imported"
                ? originSyncRun?.nodes?.find((node) => node.status === "failed")
                : undefined;
              return (
                <InboundExportRecordCard
                  key={record.exportId}
                  record={record}
                  searchQuery={inboundQuery}
                  busy={busy}
                  hasActiveRun={hasActiveRun}
                  hasActiveBind={hasActiveBind}
                  activeBindExportId={activeBindRun?.exportId ?? undefined}
                  latestBindRun={latestExportBindRun}
                  originFailedNode={originFailedNode}
                  onRetryOriginNode={
                    originSyncRun && originFailedNode
                      ? () => void retrySyncNode(originSyncRun.runId, originFailedNode.nodeKey)
                      : undefined
                  }
                  onBind={(exportId) => void bindExportProducts(exportId)}
                  onImport={(exportId) => void importInbound(exportId)}
                  onDelete={() => void deleteInbound(record)}
                  deleteDisabled={hasActiveRefresh || originSyncRun?.status === "running" || originSyncRun?.status === "queued"
                    || (hasActiveBind && (!activeBindRun?.exportId || activeBindRun.exportId === record.exportId))}
                />
              );
            })
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function label(system: LogisticsSystem): string {
  return system === "miaoshou" ? "妙手 ERP" : "ShopMell";
}

function statusLabel(status?: LogisticsConnection["status"]): string {
  if (status === "connected") return "已连接";
  if (status === "needs_login") return "登录已失效";
  return "未连接";
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Shanghai" }).format(new Date(value));
}

function BindRunDetails({ run }: { run: ShopmellBindRun }) {
  return (
    <details className="mt-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs">
      <summary className="cursor-pointer font-medium text-[var(--text-secondary)]">
        {run.trigger === "export" ? "本入库单商品绑定" : "最近一次 ShopMell 商品绑定（待导入入库单）"} · {formatTime(run.createdAt)}：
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

function InboundExportRecordCard({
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
            生成时间：{formatTime(record.createdAt)}
            {record.importedAt ? ` · 导入时间：${formatTime(record.importedAt)}` : ""}
            {record.logisticsRefreshedAt ? ` · 物流刷新：${formatTime(record.logisticsRefreshedAt)}` : ""}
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

function mergeInboundExports(
  inboundExports: LogisticsInboundExport[] | undefined,
  runs: LogisticsSyncRun[],
): LogisticsInboundExport[] {
  const byId = new Map<string, LogisticsInboundExport>();
  for (const item of inboundExports ?? []) {
    byId.set(item.exportId, item);
  }
  for (const run of runs) {
    if (run.inboundExport && !byId.has(run.inboundExport.exportId)) {
      byId.set(run.inboundExport.exportId, run.inboundExport);
    }
  }
  return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function inboundExportStatusTone(status: LogisticsInboundExportStatus): "neutral" | "info" | "success" | "danger" {
  if (status === "imported") return "success";
  if (status === "importing") return "info";
  if (status === "import_failed") return "danger";
  return "neutral";
}

function inboundExportStatusLabel(status: LogisticsInboundExportStatus): string {
  return ({
    generated: "待导入",
    importing: "导入中",
    imported: "已导入",
    import_failed: "导入失败",
  } as Record<LogisticsInboundExportStatus, string>)[status];
}

function hasOfficialWaybill(row: { carrier: string; tracking: string }): boolean {
  const carrier = row.carrier.trim();
  const tracking = row.tracking.trim();
  return Boolean(carrier && tracking && carrier.toLowerCase() !== "xxx");
}

function isRowWaybillCompletedInShopmell(row: {
  carrier: string;
  tracking: string;
  shopmellSyncStatus?: ShopmellWaybillSyncStatus | null;
}): boolean {
  if (row.shopmellSyncStatus === "synced") return true;
  if (!row.shopmellSyncStatus || row.shopmellSyncStatus === "not_needed") {
    return hasOfficialWaybill(row);
  }
  return false;
}

function summarizeShopmellWaybillCompletion(
  record: LogisticsInboundExport,
): { tone: "success" | "warning" | "danger"; label: string } | undefined {
  if (record.importStatus !== "imported" || record.rows.length === 0) return undefined;
  const totalCount = record.rows.length;
  let completedCount = 0;
  let hasIssue = false;
  for (const row of record.rows) {
    if (isRowWaybillCompletedInShopmell(row)) {
      completedCount += 1;
    } else if (
      row.shopmellSyncStatus === "failed"
      || row.shopmellSyncStatus === "needs_login"
      || row.shopmellSyncStatus === "ambiguous"
      || row.shopmellSyncStatus === "not_editable"
    ) {
      hasIssue = true;
    }
  }
  if (completedCount === totalCount) {
    return { tone: "success", label: "已全部回填 ShopMell" };
  }
  return {
    tone: hasIssue ? "danger" : "warning",
    label: `待回填 ShopMell（${completedCount}/${totalCount}）`,
  };
}

function shopmellSyncTone(status: ShopmellWaybillSyncStatus): "neutral" | "info" | "success" | "warning" | "danger" {
  if (status === "synced") return "success";
  if (status === "pending") return "info";
  if (status === "needs_login" || status === "ambiguous" || status === "not_editable") return "warning";
  if (status === "failed") return "danger";
  return "neutral";
}

function shopmellSyncLabel(status: ShopmellWaybillSyncStatus, planNo?: string | null): string {
  if (status === "synced") return planNo ? `已回写 ${planNo}` : "已回写";
  return ({
    pending: "待回写",
    not_needed: "无需回写",
    synced: "已回写",
    not_editable: "待重试",
    ambiguous: "候选歧义",
    needs_login: "需登录",
    failed: "回写失败",
  } as Record<ShopmellWaybillSyncStatus, string>)[status];
}

function bindItemTone(status: ShopmellBindItemStatus): "success" | "neutral" | "warning" | "danger" {
  if (status === "bound") return "success";
  if (status === "already_bound") return "neutral";
  if (status === "skipped") return "warning";
  return "danger";
}

function bindItemLabel(status: ShopmellBindItemStatus): string {
  return ({
    bound: "新绑定",
    already_bound: "已绑定",
    skipped: "歧义跳过",
    failed: "绑定失败",
  } as Record<ShopmellBindItemStatus, string>)[status];
}

function SyncNodesTimeline({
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

function isUnverifiedFulfillment(node: LogisticsSyncNode): boolean {
  return node.nodeKey === "online_fulfill_shopmell"
    && node.status === "completed" && node.data?.verifiedByShopmell !== true;
}

function syncNodeTone(status: LogisticsNodeStatus): "neutral" | "info" | "success" | "danger" {
  if (status === "completed") return "success";
  if (status === "running") return "info";
  if (status === "failed") return "danger";
  return "neutral";
}

function syncNodeLabel(status: LogisticsNodeStatus): string {
  return ({
    pending: "待执行",
    running: "进行中",
    completed: "已完成",
    failed: "失败",
    skipped: "已跳过",
  } as Record<LogisticsNodeStatus, string>)[status];
}
