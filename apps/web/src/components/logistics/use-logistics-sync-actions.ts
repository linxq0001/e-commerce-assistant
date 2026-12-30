"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  isUnverifiedFulfillment,
  mergeInboundExports,
  systemLabel,
} from "@/components/logistics/logistics-sync-helpers";
import type {
  LogisticsConnection,
  LogisticsInboundExport,
  LogisticsNodeKey,
  LogisticsRefreshRun,
  LogisticsSyncRun,
  LogisticsSystem,
  ShopmellBindRun,
} from "@/lib/logistics-service-client";

export interface ManualInboundCreatedPayload {
  export?: LogisticsInboundExport | null | undefined;
  autoExecuted?: boolean | undefined;
  autoExecuteDetail?: string | undefined;
  updatedOrderNos?: string[] | undefined;
  unchangedOrderNos?: string[] | undefined;
  updatedExports?: LogisticsInboundExport[] | undefined;
}

export function useLogisticsSyncState({
  connections,
  runs,
  inboundExports,
  inboundQuery = "",
  inboundSearchResults = [],
  refreshRuns = [],
  bindRuns = [],
  miaoshouSourceMode,
  shopmellHeadless = true,
}: {
  connections: LogisticsConnection[];
  runs: LogisticsSyncRun[];
  inboundExports?: LogisticsInboundExport[] | undefined;
  inboundQuery?: string;
  inboundSearchResults?: LogisticsInboundExport[] | undefined;
  refreshRuns?: LogisticsRefreshRun[] | undefined;
  bindRuns?: ShopmellBindRun[] | undefined;
  miaoshouSourceMode?: "openapi" | "browser" | undefined;
  shopmellHeadless?: boolean | undefined;
}) {
  const router = useRouter();
  const confirm = useConfirm();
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
  const [pendingConnectSystem, setPendingConnectSystem] = useState<LogisticsSystem>();
  const [awaitingServerStart, setAwaitingServerStart] = useState(false);
  const [manualMode, setManualMode] = useState<"create" | "update">();
  const [deletedExportIds, setDeletedExportIds] = useState<string[]>([]);
  const [deleteFeedback, setDeleteFeedback] = useState<{ tone: "success" | "danger"; text: string }>();

  const mergedExports = mergeInboundExports(inboundExports, runs).filter(
    ({ exportId }) => !deletedExportIds.includes(exportId),
  );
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
  const pendingConnectResolved = Boolean(
    pendingConnectSystem
    && connections.find((item) => item.system === pendingConnectSystem)?.status === "connected",
  );
  const activePendingConnectSystem = pendingConnectResolved ? undefined : pendingConnectSystem;
  const pendingConnectMessage = pendingConnectResolved && pendingConnectSystem
    ? `${systemLabel(pendingConnectSystem)}已连接。`
    : undefined;
  const effectiveMessage = effectiveError
    ? ""
    : (!hasActiveRun && !hasActiveRefresh && !hasActiveBind && !hasActiveImport
        ? (pendingConnectMessage ?? trackedImportSummary ?? trackedSummary ?? trackedRefreshSummary ?? trackedBindSummary ?? message)
        : (pendingConnectMessage ?? message));

  const hasActiveActivity = hasActiveRun
    || hasActiveImport
    || hasActiveRefresh
    || hasActiveBind
    || Boolean(activePendingConnectSystem);
  const effectiveAwaitingServerStart = awaitingServerStart && !hasActiveActivity;
  const shouldPoll = hasActiveActivity || effectiveAwaitingServerStart;

  useEffect(() => {
    if (!effectiveAwaitingServerStart) return;
    const timeout = window.setTimeout(() => setAwaitingServerStart(false), 15_000);
    return () => window.clearTimeout(timeout);
  }, [effectiveAwaitingServerStart]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        router.refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [router]);

  useEffect(() => {
    if (!shouldPoll) return;
    let cancelled = false;
    let timer: number | undefined;
    const isRunActive = (status?: string) =>
      status === "queued" || status === "running" || status === "stop_requested";
    const poll = async () => {
      if (cancelled) return;
      if (document.visibilityState !== "visible") {
        timer = window.setTimeout(poll, 3_000);
        return;
      }
      try {
        const [syncRes, refreshRes, bindRes] = await Promise.all([
          fetch("/api/logistics/sync-runs", { cache: "no-store" }),
          fetch("/api/logistics/refresh-runs", { cache: "no-store" }),
          fetch("/api/logistics/bind-runs", { cache: "no-store" }),
        ]);
        if (cancelled) return;
        const [syncJson, refreshJson, bindJson] = await Promise.all([
          syncRes.ok ? (syncRes.json() as Promise<{ items?: Array<{ status?: string }> }>) : Promise.resolve({ items: [] }),
          refreshRes.ok ? (refreshRes.json() as Promise<{ items?: Array<{ status?: string }> }>) : Promise.resolve({ items: [] }),
          bindRes.ok ? (bindRes.json() as Promise<{ items?: Array<{ status?: string }> }>) : Promise.resolve({ items: [] }),
        ]);
        const stillActive =
          (syncJson.items ?? []).some((r) => isRunActive(r.status))
          || (refreshJson.items ?? []).some((r) => isRunActive(r.status))
          || (bindJson.items ?? []).some((r) => isRunActive(r.status));
        if (!stillActive) {
          router.refresh();
          return;
        }
      } catch {
        // Keep last state on transient failure.
      }
      if (!cancelled) {
        timer = window.setTimeout(poll, 3_000);
      }
    };
    timer = window.setTimeout(poll, 3_000);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [shouldPoll, router]);

  useEffect(() => {
    if (!activePendingConnectSystem) return;
    const timeout = window.setTimeout(() => {
      setPendingConnectSystem(undefined);
    }, 150_000);
    return () => window.clearTimeout(timeout);
  }, [activePendingConnectSystem]);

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
    setPendingConnectSystem(undefined);
    setMessage(`正在校验 ${systemLabel(system)} 连接；如需登录将自动弹出浏览器窗口，请在窗口中完成登录…`);
    setError("");
    try {
      const response = await fetch(`/api/logistics/connections/${system}`, { method: "POST" });
      const body = await response.json().catch(() => ({})) as { detail?: string; queued?: boolean; status?: string };
      if (response.ok) {
        if (response.status === 202 || body.queued || body.status === "queued") {
          setPendingConnectSystem(system);
          setMessage(`已派发 ${systemLabel(system)} 连接任务，正在本地打开浏览器窗口，请在窗口中完成登录…`);
        } else {
          setMessage(`${systemLabel(system)}已连接。`);
        }
      } else {
        setMessage("");
        setError(body.detail ?? `${systemLabel(system)}连接失败。`);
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
    setPendingConnectSystem(undefined);
    setMessage("");
    setError("");
    try {
      const response = await fetch("/api/logistics/sync-runs", { method: "POST" });
      const body = await response.json().catch(() => ({})) as { runId?: string; detail?: string };
      if (response.ok) {
        if (body.runId) setTrackedRunId(body.runId);
        setAwaitingServerStart(true);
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
        setAwaitingServerStart(true);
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
        setAwaitingServerStart(true);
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
        setAwaitingServerStart(true);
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
        setAwaitingServerStart(true);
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
    const ok = await confirm({
      title: `确定删除「${record.fileName}」的本地入库单记录吗？`,
      description: `删除后将停止自动刷新该记录的采购物流。${orderEffect}`,
      confirmLabel: "确认删除",
      variant: "destructive",
    });
    if (!ok) return;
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
        setAwaitingServerStart(true);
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

  function handleManualCreated(result: ManualInboundCreatedPayload) {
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
      (item) => item.importStatus === "imported" && item.rows.some((row) => row.shopmellSyncStatus === "pending"),
    );
    const updatePrefix = updatedCount > 0 ? `已修改 ${updatedCount} 条已有订单（更新了 ${updatedFileNames} 及其 Excel）` : "";
    const unchangedSuffix = unchangedCount > 0 ? `（已跳过 ${unchangedCount} 条物流信息完全一致的重复订单）` : "";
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
  }

  return {
    busy,
    headlessEnabled,
    manualMode,
    setManualMode,
    setError,
    deleteFeedback,
    mergedExports,
    visibleExports,
    hasPendingInboundExports,
    activeBindRun,
    latestRefreshRun,
    latestBindRun,
    hasActiveRun,
    hasActiveRefresh,
    hasActiveBind,
    needsLoginSystems,
    activeProgressSummary,
    displaySyncRun,
    effectiveError,
    effectiveMessage,
    toggleHeadlessMode,
    connect,
    synchronize,
    retrySyncNode,
    refreshInboundLogistics,
    bindShopmellProducts,
    bindExportProducts,
    deleteInbound,
    importInbound,
    handleManualCreated,
  };
}
