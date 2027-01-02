import type {
  LogisticsConnection,
  LogisticsInboundExport,
  LogisticsInboundExportStatus,
  LogisticsNodeStatus,
  LogisticsSyncNode,
  LogisticsSyncRun,
  LogisticsSystem,
  ShopmellBindItemStatus,
  ShopmellWaybillSyncStatus,
} from "@/lib/logistics-service-client";

export function systemLabel(system: LogisticsSystem): string {
  return system === "miaoshou" ? "妙手 ERP" : "ShopMell";
}

export function connectionStatusLabel(status?: LogisticsConnection["status"]): string {
  if (status === "connected") return "已连接";
  if (status === "needs_login") return "登录已失效";
  return "未连接";
}

export function formatLogisticsTime(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "short",
    timeStyle: "medium",
    timeZone: "Asia/Shanghai",
  }).format(new Date(value));
}

export interface PausedLogisticsJob {
  id: string;
  updatedAt: string;
  type: string;
  payload: { refreshId?: string; runId?: string; bindId?: string; exportId?: string };
  checkpoint: { reason: string; code?: string } | null;
}

export function logisticsPause(
  jobs: PausedLogisticsJob[],
  type: "sync_run" | "refresh_run" | "bind_run" | "import_inbound",
  id: string | undefined,
  connections: LogisticsConnection[],
) {
  if (!id) return;
  const key = ({ sync_run: "runId", refresh_run: "refreshId", bind_run: "bindId", import_inbound: "exportId" } as const)[type];
  const job = jobs.find((item) => item.type === `logistics.${type}` && item.payload[key] === id);
  if (!job?.checkpoint) return;
  const connection = connections.find((item) => job.checkpoint?.code === `${item.system}_login_required`);
  const verified = connection?.status === "connected" && connection.lastVerifiedAt
    && Date.parse(connection.lastVerifiedAt) > Date.parse(job.updatedAt);
  return { reason: job.checkpoint.reason, system: connection?.system, resumeJobId: verified ? job.id : undefined };
}

export function mergeInboundExports(
  inboundExports: LogisticsInboundExport[] | undefined,
  runs: LogisticsSyncRun[],
): LogisticsInboundExport[] {
  const byId = new Map<string, LogisticsInboundExport>();
  for (const item of inboundExports ?? []) {
    byId.set(item.exportId, item);
  }
  for (const run of runs) {
    const next = run.inboundExport;
    if (!next) continue;
    const current = byId.get(next.exportId);
    if (!current || (current.importStatus !== "imported" && next.importStatus !== "generated")) {
      byId.set(next.exportId, next);
    }
  }
  return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function inboundExportStatusTone(
  status: LogisticsInboundExportStatus,
): "neutral" | "info" | "success" | "danger" {
  if (status === "imported") return "success";
  if (status === "importing") return "info";
  if (status === "import_failed") return "danger";
  return "neutral";
}

export function inboundExportStatusLabel(status: LogisticsInboundExportStatus): string {
  return ({
    generated: "待导入",
    importing: "导入中",
    imported: "已导入",
    import_failed: "导入失败",
  } as Record<LogisticsInboundExportStatus, string>)[status];
}

export function hasOfficialWaybill(row: { carrier: string; tracking: string }): boolean {
  const carrier = row.carrier.trim();
  const tracking = row.tracking.trim();
  return Boolean(carrier && tracking && carrier.toLowerCase() !== "xxx");
}

export function isRowWaybillCompletedInShopmell(row: {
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

export function summarizeShopmellWaybillCompletion(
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

export function shopmellSyncTone(
  status: ShopmellWaybillSyncStatus,
): "neutral" | "info" | "success" | "warning" | "danger" {
  if (status === "synced") return "success";
  if (status === "pending") return "info";
  if (status === "needs_login" || status === "ambiguous" || status === "not_editable") return "warning";
  if (status === "failed") return "danger";
  return "neutral";
}

export function shopmellSyncLabel(status: ShopmellWaybillSyncStatus, planNo?: string | null): string {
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

export function bindItemTone(status: ShopmellBindItemStatus): "success" | "neutral" | "warning" | "danger" {
  if (status === "bound") return "success";
  if (status === "already_bound") return "neutral";
  if (status === "skipped") return "warning";
  return "danger";
}

export function bindItemLabel(status: ShopmellBindItemStatus): string {
  return ({
    bound: "新绑定",
    already_bound: "已绑定",
    skipped: "歧义跳过",
    failed: "绑定失败",
  } as Record<ShopmellBindItemStatus, string>)[status];
}

export function isUnverifiedFulfillment(node: LogisticsSyncNode): boolean {
  return node.nodeKey === "online_fulfill_shopmell"
    && node.status === "completed" && node.data?.verifiedByShopmell !== true;
}

export function syncNodeTone(status: LogisticsNodeStatus): "neutral" | "info" | "success" | "danger" {
  if (status === "completed") return "success";
  if (status === "running") return "info";
  if (status === "failed") return "danger";
  return "neutral";
}

export function syncNodeLabel(status: LogisticsNodeStatus): string {
  return ({
    pending: "待执行",
    running: "进行中",
    completed: "已完成",
    failed: "失败",
    skipped: "已跳过",
  } as Record<LogisticsNodeStatus, string>)[status];
}
