import "server-only";
import { loadDashboardSummary as loadLegacyDashboardSummary } from "./dashboard-summary-legacy";
import type { DashboardKpi, DashboardRecentTask, DashboardSummary, DashboardTodoItem } from "@/lib/dashboard-summary-model";
import { serviceFetch } from "@/lib/service-client";

export type { DashboardKpi, DashboardRecentTask, DashboardSummary, DashboardTodoItem };

interface ControlPlaneDashboardPayload {
  selection: { available: boolean; total: number };
  publishing: { available: boolean; total: number; pending: number };
  stores: {
    available: boolean;
    stores: Array<{ storeId: string; name: string; connectionStatus: string }>;
  };
  orders: {
    available: boolean;
    officialOrderCount: number;
    officialLineCount: number;
  };
  orderSync: {
    available: boolean;
    runs: Array<{
      runId: string;
      storeId: string;
      storeName: string;
      status: string;
      orderCount: number;
      returnCount: number;
      createdAt: string;
      completedAt: string | null;
    }>;
  };
  collection: {
    available: boolean;
    connections: Array<{ platform: string; status: string }>;
    latestBatch: {
      batchId: string;
      status: string;
      discoveredCount: number;
    } | null;
  };
  logistics: {
    available: boolean;
    connections: Array<{ system: string; status: string }>;
    latestRun: {
      runId: string;
      status: string;
      sourceCount: number;
      createdAt: string;
      updatedAt: string;
      completedAt: string | null;
    } | null;
  };
}

const platformLabels: Record<string, string> = {
  "1688": "1688",
  shein: "SHEIN",
  aliexpress: "速卖通",
  miaoshou: "妙手",
  shopmell: "Shopmell",
};

function statusTone(status: string): "success" | "warning" | "danger" | "info" {
  if (status === "completed" || status === "succeeded") return "success";
  if (status === "failed" || status === "error") return "danger";
  if (status === "running" || status === "queued" || status === "pending" || status === "stop_requested") {
    return "info";
  }
  return "warning";
}

function formatRunStatus(status: string): string {
  switch (status) {
    case "completed":
    case "succeeded":
      return "已完成";
    case "failed":
      return "失败";
    case "running":
      return "运行中";
    case "queued":
      return "排队中";
    case "stopped":
      return "已停止";
    case "stop_requested":
      return "停止中";
    default:
      return status;
  }
}

export async function loadDashboardSummary(): Promise<DashboardSummary> {
  try {
    const response = await serviceFetch(
      { apiPrefix: "/api/control-plane", defaultReadTimeoutMs: 10_000 },
      "/dashboard",
    );
    if (!response.ok) {
      return await loadLegacyDashboardSummary();
    }
    const data = (await response.json()) as ControlPlaneDashboardPayload;
    return mapAggregateToDashboardSummary(data);
  } catch {
    return await loadLegacyDashboardSummary();
  }
}

function mapAggregateToDashboardSummary(data: ControlPlaneDashboardPayload): DashboardSummary {
  const todos: DashboardTodoItem[] = [];
  const needsLoginStores = data.stores.stores.filter((s) => s.connectionStatus === "needs_login");
  for (const store of needsLoginStores) {
    todos.push({
      id: `store-login-${store.storeId}`,
      severity: "danger",
      badge: "店铺授权",
      title: `店铺「${store.name}」登录状态已失效`,
      detail: "需要重新连接验证后才能继续执行商品发布或订单同步。",
      actionLabel: "前往店铺管理",
      href: "/stores",
    });
  }

  for (const conn of data.logistics.connections) {
    if (conn.status === "needs_login") {
      const label = platformLabels[conn.system] ?? conn.system;
      todos.push({
        id: `logistics-login-${conn.system}`,
        severity: "danger",
        badge: "采购物流",
        title: `${label} 登录状态失效`,
        detail: "采购物流连接已失效，请重新建立登录连接。",
        actionLabel: "前往采购物流",
        href: "/logistics",
      });
    }
  }

  for (const conn of data.collection.connections) {
    if (conn.status === "needs_login") {
      const label = platformLabels[conn.platform] ?? conn.platform;
      todos.push({
        id: `collection-login-${conn.platform}`,
        severity: "warning",
        badge: "采集连接",
        title: `${label} 采集通道需要重新登录`,
        detail: "重新验证浏览器登录态后可恢复商品采集任务。",
        actionLabel: "前往货源采集",
        href: "/collection",
      });
    }
  }

  if (data.publishing.pending > 0) {
    todos.push({
      id: "publishing-drafts-pending",
      severity: "warning",
      badge: "平台资料",
      title: `${data.publishing.pending} 条平台商品资料待补全`,
      detail: "确认 AI 文案与类目必填参数后即可加入发布队列。",
      actionLabel: "前往资料工作台",
      href: "/publishing/drafts",
    });
  }

  const connectedStores = data.stores.stores.filter((s) => s.connectionStatus === "connected").length;
  const totalStores = data.stores.stores.length;
  const recentTasks: DashboardRecentTask[] = [];

  if (data.collection.latestBatch) {
    const b = data.collection.latestBatch;
    recentTasks.push({
      id: `collection-${b.batchId}`,
      source: "商品采集",
      title: `采集批次 (${b.discoveredCount} 件)`,
      statusLabel: formatRunStatus(b.status),
      tone: statusTone(b.status),
      timestamp: null,
      href: "/collection",
    });
  }

  const latestOrderRun = data.orderSync.runs[0];
  if (latestOrderRun) {
    recentTasks.push({
      id: `order-sync-${latestOrderRun.runId}`,
      source: "官方订单同步",
      title: `${latestOrderRun.storeName || latestOrderRun.storeId} · 订单 ${latestOrderRun.orderCount} 行 / 退货 ${latestOrderRun.returnCount} 单`,
      statusLabel: formatRunStatus(latestOrderRun.status),
      tone: statusTone(latestOrderRun.status),
      timestamp: latestOrderRun.completedAt ?? latestOrderRun.createdAt,
      href: "/orders/official-orders",
    });
  }

  if (data.logistics.latestRun) {
    const r = data.logistics.latestRun;
    recentTasks.push({
      id: `logistics-${r.runId}`,
      source: "采购物流同步",
      title: `读取妙手 ${r.sourceCount} 单`,
      statusLabel: formatRunStatus(r.status),
      tone: statusTone(r.status),
      timestamp: r.completedAt ?? r.updatedAt ?? r.createdAt,
      href: "/logistics",
    });
  }

  recentTasks.sort((a, b) => {
    const ta = a.timestamp ? Date.parse(a.timestamp) : 0;
    const tb = b.timestamp ? Date.parse(b.timestamp) : 0;
    return tb - ta;
  });

  const kpis: DashboardKpi[] = [
    {
      id: "selected-products",
      label: "已入选商品",
      value: data.selection.available ? `${data.selection.total}` : "不可用",
      hint: data.selection.available ? "已进入选品清单，可继续发布或调整报价" : "选品服务离线",
      href: "/selections",
      tone: data.selection.available ? "default" : "danger",
    },
    {
      id: "platform-drafts",
      label: "平台商品资料",
      value: data.publishing.available ? `${data.publishing.total}` : "不可用",
      hint: data.publishing.available
        ? data.publishing.pending > 0
          ? `${data.publishing.pending} 条待补全`
          : "当前无阻塞待补全项"
        : "发布服务离线",
      href: "/publishing/drafts",
      tone: !data.publishing.available ? "danger" : data.publishing.pending > 0 ? "warning" : "success",
    },
    {
      id: "official-orders",
      label: "SHEIN 官方订单",
      value: data.orders.available ? `${data.orders.officialOrderCount}` : "暂不可用",
      hint: data.orders.available
        ? `共 ${data.orders.officialLineCount} 条订单明细`
        : "等待结算服务或首次同步",
      href: "/orders",
      tone: !data.orders.available ? "default" : "success",
    },
    {
      id: "store-connections",
      label: "在线店铺连接",
      value: data.stores.available ? `${connectedStores} / ${totalStores}` : "不可用",
      hint: !data.stores.available
        ? "店铺服务离线"
        : needsLoginStores.length > 0
          ? `${needsLoginStores.length} 家店铺需重新登录`
          : totalStores > 0
            ? "全部店铺登录态有效"
            : "尚未接入发布店铺",
      href: "/stores",
      tone: !data.stores.available ? "danger" : needsLoginStores.length > 0 ? "warning" : "success",
    },
  ];

  return {
    kpis,
    todos: todos.slice(0, 6),
    recentTasks: recentTasks.slice(0, 5),
  };
}
