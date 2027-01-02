"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiJsonFetch } from "@/lib/api-client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  isUnverifiedFulfillment,
  mergeInboundExports,
  logisticsPause,
  type PausedLogisticsJob,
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
  const [runsOverride, setRunsOverride] = useState<{ base: LogisticsSyncRun[]; items: LogisticsSyncRun[] }>();
  const [refreshRunsOverride, setRefreshRunsOverride] = useState<{ base: LogisticsRefreshRun[]; items: LogisticsRefreshRun[] }>();
  const [bindRunsOverride, setBindRunsOverride] = useState<{ base: ShopmellBindRun[]; items: ShopmellBindRun[] }>();

  const liveRuns = runsOverride && runsOverride.base === runs ? runsOverride.items : runs;
  const liveRefreshRuns = refreshRunsOverride && refreshRunsOverride.base === refreshRuns ? refreshRunsOverride.items : refreshRuns;
  const liveBindRuns = bindRunsOverride && bindRunsOverride.base === bindRuns ? bindRunsOverride.items : bindRuns;

  const mergedExports = mergeInboundExports(inboundExports, liveRuns).filter(
    ({ exportId }) => !deletedExportIds.includes(exportId),
  );
  const visibleExports = inboundQuery
    ? inboundSearchResults.filter(({ exportId }) => !deletedExportIds.includes(exportId))
    : mergedExports;
  const hasPendingInboundExports = mergedExports.some((item) => item.importStatus !== "imported");
  const activeRun = liveRuns.find((run) => run.status === "queued" || run.status === "running");
  const activeRefreshRun = liveRefreshRuns.find((run) => run.status === "queued" || run.status === "running");
  const activeBindRun = liveBindRuns.find((run) => run.status === "queued" || run.status === "running");
  const latestRefreshRun = liveRefreshRuns[0];
  const latestBindRun = liveBindRuns[0];
  const hasActiveRun = activeRun !== undefined;
  const queryClient = useQueryClient();
  const health = useQuery({
    queryKey: ["control-plane", "health"],
    queryFn: () => apiJsonFetch<{ workers: { capabilities: string[]; status: string; lastHeartbeatAt: string }[] }>("/api/control-plane/health"),
    select: ({ workers }) => workers.some((w) => w.capabilities.includes("shopmell") && w.status !== "draining"
      && Date.now() - Date.parse(w.lastHeartbeatAt) < 60_000),
    refetchInterval: 10_000,
  });
  const offline = health.data === false || health.isError;
  const hasActiveBind = activeBindRun !== undefined;
  const activeImport = mergedExports.find((item) => item.importStatus === "importing");
  const hasActiveImport = Boolean(activeImport);
  const taskActive = hasActiveRun || hasActiveBind || hasActiveImport || Boolean(activeRefreshRun);
  const paused = useQuery({
    queryKey: ["control-plane", "jobs", "paused_auth", "logistics"],
    enabled: taskActive,
    queryFn: () => apiJsonFetch<{ jobs: PausedLogisticsJob[] }>("/api/control-plane/jobs?status=paused_auth&limit=200"),
    refetchInterval: 5_000,
  });
  const running = useQuery({
    queryKey: ["control-plane", "jobs", "running", "logistics", activeRefreshRun?.refreshId],
    enabled: Boolean(activeRefreshRun),
    queryFn: () => apiJsonFetch<{ jobs: Array<{ type: string; payload: { refreshId?: string };
      result?: { progress?: { phase: string; processed: number; total: number; checked: number } } }> }>("/api/control-plane/jobs?status=running&limit=20"),
    refetchInterval: 3_000,
  });
  const refreshProgress = running.data?.jobs.find((job) =>
    job.type === "logistics.refresh_run" && job.payload.refreshId === activeRefreshRun?.refreshId)?.result?.progress;
  const jobs = paused.data?.jobs ?? [];
  const refreshPause = logisticsPause(jobs, "refresh_run", activeRefreshRun?.refreshId, connections);
  const syncPause = logisticsPause(jobs, "sync_run", activeRun?.runId, connections);
  const otherPause = logisticsPause(jobs, "bind_run", activeBindRun?.bindId, connections)
    ?? logisticsPause(jobs, "import_inbound", activeImport?.exportId, connections);
  const hasActiveRefresh = activeRefreshRun !== undefined && !refreshPause;
  const actionsBlocked = offline || taskActive || busy !== undefined;
  const needsLoginSystems = connections.filter((item) =>
    item.status === "needs_login" && !(item.system === "miaoshou" && miaoshouSourceMode === "openapi"),
  );
  const runningNode = activeRun?.nodes?.find((node) => node.status === "running");
  const pendingNode = activeRun?.nodes?.find((node) => node.status === "pending");
  const activeProgressSummary = runningNode?.summary ?? (pendingNode ? `等待执行「${pendingNode.title}」…` : undefined);
  const trackedRun = trackedRunId ? liveRuns.find((run) => run.runId === trackedRunId) : undefined;
  const trackedFinished = trackedRun !== undefined && trackedRun.status !== "queued" && trackedRun.status !== "running";
  const trackedFailed = trackedFinished && (
    trackedRun.status === "failed"
    || trackedRun.status === "completed_with_errors"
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
  const unfinishedFailedRun = liveRuns.find((run) =>
    run.inboundExport
    && run.inboundExport.importStatus !== "imported"
    && (run.nodes?.some((node) => node.status === "failed") ?? false),
  );
  const latestRunWithNodes = liveRuns.find((run) => (run.nodes?.length ?? 0) > 0);
  const displaySyncRun = activeRun
    ?? trackedRun
    ?? (latestRunWithNodes?.inboundExport === null && !latestRunWithNodes.nodes?.some((node) => node.status === "failed")
      ? (unfinishedFailedRun ?? latestRunWithNodes)
      : latestRunWithNodes);
  const trackedRefresh = trackedRefreshId ? liveRefreshRuns.find((run) => run.refreshId === trackedRefreshId) : undefined;
  const trackedRefreshFinished = trackedRefresh !== undefined && trackedRefresh.status !== "queued" && trackedRefresh.status !== "running";
  const trackedRefreshFailed = trackedRefreshFinished && (trackedRefresh.status === "completed_with_errors" || trackedRefresh.status === "failed" || trackedRefresh.status === "needs_login");
  const trackedRefreshSummary = trackedRefreshFinished
    ? `物流刷新完成：检查 ${trackedRefresh.checkedOrderCount} 单，更新 ${trackedRefresh.updatedOrderCount} 单，回写 ShopMell ${trackedRefresh.shopmellUpdatedCount} 单${trackedRefresh.errorCount > 0 ? `（异常 ${trackedRefresh.errorCount} 单）` : ""}。`
    : undefined;
  const trackedBind = trackedBindId ? liveBindRuns.find((run) => run.bindId === trackedBindId) : undefined;
  const trackedBindFinished = trackedBind !== undefined && trackedBind.status !== "queued" && trackedBind.status !== "running";
  const trackedBindFailed = trackedBindFinished && (
    trackedBind.status === "failed"
    || trackedBind.status === "completed_with_errors"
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
    || (trackedFailed ? (trackedRun.errorDetail ?? trackedRun.nodes?.find((node) => node.status === "failed")?.summary ?? "同步未全部完成，请检查流程节点。") : "")
    || (trackedRefreshFailed ? (trackedRefresh.errorDetail ?? trackedRefreshSummary ?? "刷新入库单物流失败。") : "")
    || (trackedBindFailed ? (trackedBind.errorDetail ?? trackedBindSummary ?? "ShopMell 商品自动绑定失败。") : "")
    || (trackedImportFailed ? (trackedImportExport.importDetail ?? "ShopMell 导入建立入库单失败。") : "");
  const pendingConnectResolved = Boolean(
    pendingConnectSystem
    && ![syncPause, refreshPause, otherPause].some((pause) => pause?.system === pendingConnectSystem && !pause?.resumeJobId)
    && connections.find((item) => item.system === pendingConnectSystem)?.status === "connected",
  );
  const activePendingConnectSystem = pendingConnectResolved ? undefined : pendingConnectSystem;
  const pendingConnectMessage = pendingConnectResolved && pendingConnectSystem
    ? `${systemLabel(pendingConnectSystem)}已连接。`
    : undefined;
  const effectiveMessage = effectiveError
    ? ""
    : (!hasActiveRun && !hasActiveBind && !hasActiveImport
        ? (pendingConnectMessage ?? trackedImportSummary ?? trackedSummary ?? trackedRefreshSummary ?? trackedBindSummary ?? message)
        : (pendingConnectMessage ?? message));

  const hasActiveActivity = hasActiveRun
    || hasActiveImport
    || hasActiveRefresh
    || hasActiveBind
    || Boolean(activePendingConnectSystem);
  const effectiveAwaitingServerStart = awaitingServerStart && !hasActiveActivity;
  const shouldPoll = taskActive || hasActiveActivity || effectiveAwaitingServerStart;

  const wasActive = useRef(hasActiveActivity);
  useEffect(() => {
    if (wasActive.current && !hasActiveActivity) router.refresh();
    wasActive.current = hasActiveActivity;
  }, [hasActiveActivity, router]);

  useEffect(() => {
    if (!awaitingServerStart) return;
    const timeout = window.setTimeout(() => setAwaitingServerStart(false), 15_000);
    return () => window.clearTimeout(timeout);
  }, [awaitingServerStart]);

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
    const readRuns = async <T>(path: string) => {
      const data = await apiJsonFetch<{ items: T[] }>(path, { signal: AbortSignal.timeout(10_000) });
      return Array.isArray(data.items) ? data.items : undefined;
    };
    const poll = async () => {
      if (cancelled) return;
      if (document.visibilityState !== "visible") {
        timer = window.setTimeout(poll, 3_000);
        return;
      }
      await Promise.allSettled([
        readRuns<LogisticsSyncRun>("/api/logistics/sync-runs").then((items) => {
          if (!cancelled && items) setRunsOverride({ base: runs, items });
        }),
        readRuns<LogisticsRefreshRun>("/api/logistics/refresh-runs").then((items) => {
          if (!cancelled && items) setRefreshRunsOverride({ base: refreshRuns, items });
        }),
        readRuns<ShopmellBindRun>("/api/logistics/bind-runs").then((items) => {
          if (!cancelled && items) setBindRunsOverride({ base: bindRuns, items });
        }),
      ]);
      if (!cancelled && (hasActiveImport || activePendingConnectSystem)) router.refresh();
      if (!cancelled) {
        timer = window.setTimeout(poll, 3_000);
      }
    };
    timer = window.setTimeout(poll, 3_000);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [shouldPoll, hasActiveImport, activePendingConnectSystem, runs, refreshRuns, bindRuns, router]);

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

  async function resumeJob(id: string) {
    try {
      await apiJsonFetch(`/api/control-plane/jobs/${encodeURIComponent(id)}/resume`, {
        method: "POST", body: JSON.stringify({ note: "重新连接后从采购物流页面恢复" }),
      });
      await queryClient.invalidateQueries({ queryKey: ["control-plane"] });
      router.refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : "恢复任务失败。");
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
      if (syncPause?.resumeJobId && activeRun) {
        setTrackedRunId(activeRun.runId);
        return await resumeJob(syncPause.resumeJobId);
      }
      const response = await fetch("/api/logistics/sync-runs", { method: "POST" });
      const body = await response.json().catch(() => ({})) as { runId?: string; run?: LogisticsSyncRun | null; detail?: string };
      if (response.ok) {
        if (body.runId) setTrackedRunId(body.runId);
        if (body.run) {
          setRunsOverride((prev) => {
            const current = prev && prev.base === runs ? prev.items : runs;
            return { base: runs, items: [body.run!, ...current.filter((r) => r.runId !== body.run!.runId)] };
          });
        }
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
      const body = await response.json().catch(() => ({})) as { run?: LogisticsSyncRun | null; detail?: string };
      if (response.ok) {
        if (body.run) {
          setRunsOverride((prev) => {
            const current = prev && prev.base === runs ? prev.items : runs;
            return { base: runs, items: [body.run!, ...current.filter((r) => r.runId !== body.run!.runId)] };
          });
        }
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
      if (refreshPause?.resumeJobId && activeRefreshRun) {
        setTrackedRefreshId(activeRefreshRun.refreshId);
        return await resumeJob(refreshPause.resumeJobId);
      }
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
    liveRuns,
    liveBindRuns,
    refreshPause,
    syncPause,
    otherPause,
    actionsBlocked,
    offline,
    syncQueued: activeRun?.status === "queued",
    refreshQueued: activeRefreshRun?.status === "queued",
    refreshProgress,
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
