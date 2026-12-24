import type { CollectionBatch, CollectionConnection } from "@/lib/collection-service-client";
import type { LogisticsConnection, LogisticsSyncRun } from "@/lib/logistics-service-client";
import type { OrderProfitReport } from "@/lib/order-profit-types";
import type { PlatformProduct, PublishingStore } from "@/lib/publishing-service-client";
import type { OrderSyncRun } from "@/lib/settlement-service-client";
import type { ManagedStore } from "@/lib/store-service-client";

export type DashboardPlatformProduct = PlatformProduct & {
  content: PlatformProduct["content"] & {
    copyGeneration?: { status?: string };
  };
};

export interface DashboardSummaryInput {
  selection: { available: boolean; total: number };
  publishing: { available: boolean; platformProducts: DashboardPlatformProduct[]; stores: PublishingStore[] };
  stores: { available: boolean; stores: ManagedStore[] };
  orders: { report?: Pick<OrderProfitReport, "summary">; error?: string };
  orderSync: { available: boolean; runs: OrderSyncRun[] };
  collection: { available: boolean; connections: CollectionConnection[]; batches: CollectionBatch[] };
  logistics: {
    available: boolean;
    connections: LogisticsConnection[];
    runs: LogisticsSyncRun[];
    miaoshouSourceMode?: "openapi" | "browser";
  };
}

export interface DashboardKpi {
  id: string;
  label: string;
  value: string;
  hint: string;
  href: string;
  tone: "default" | "success" | "warning" | "danger";
}

export interface DashboardTodoItem {
  id: string;
  severity: "danger" | "warning" | "info";
  badge: string;
  title: string;
  detail: string;
  actionLabel: string;
  href: string;
}

export interface DashboardRecentTask {
  id: string;
  source: string;
  title: string;
  statusLabel: string;
  tone: "success" | "warning" | "danger" | "info";
  timestamp: string | null;
  href: string;
}

export interface DashboardSummary {
  kpis: DashboardKpi[];
  todos: DashboardTodoItem[];
  recentTasks: DashboardRecentTask[];
}

const platformLabels: Record<string, string> = {
  "1688": "1688",
  shein: "SHEIN",
  aliexpress: "速卖通",
  miaoshou: "妙手",
  shopmell: "Shopmell",
};

function statusToneFromString(status: string): "success" | "warning" | "danger" | "info" {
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

export function buildDashboardSummary(input: DashboardSummaryInput): DashboardSummary {
  const todos: DashboardTodoItem[] = [];

  const needsLoginStores = input.stores.stores.filter((store) => store.connectionStatus === "needs_login");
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

  for (const conn of input.logistics.connections) {
    if (conn.system === "miaoshou" && input.logistics.miaoshouSourceMode === "openapi") {
      continue;
    }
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

  for (const conn of input.collection.connections) {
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

  const draftProducts = input.publishing.platformProducts;
  const needsInputDrafts = draftProducts.filter(
    (item) => item.status === "needs_input" || item.content?.copyGeneration?.status === "pending_confirmation",
  );
  if (needsInputDrafts.length > 0) {
    todos.push({
      id: "publishing-drafts-pending",
      severity: "warning",
      badge: "平台资料",
      title: `${needsInputDrafts.length} 条平台商品资料待补全或待确认文案`,
      detail: "确认 AI 文案与类目必填参数后即可加入发布队列。",
      actionLabel: "前往资料工作台",
      href: "/publishing/drafts",
    });
  }

  const report = input.orders.report;
  if (report && report.summary.missingPriceLineCount > 0) {
    todos.push({
      id: "orders-missing-price",
      severity: "warning",
      badge: "订单收益",
      title: `${report.summary.missingPriceLineCount} 条订单明细缺少采购参考价`,
      detail: "补充选品采购价与国内运费后可完整核算预期订单收益。",
      actionLabel: "核对官方订单",
      href: "/orders/official-orders",
    });
  }

  const connectedStores = input.stores.stores.filter((store) => store.connectionStatus === "connected").length;
  const totalStores = input.stores.stores.length;
  const recentTasks: DashboardRecentTask[] = [];

  const latestBatch = input.collection.batches[0];
  if (latestBatch) {
    const batchPlatform = latestBatch.items[0]?.platform;
    const platformName = batchPlatform ? (platformLabels[batchPlatform] ?? batchPlatform) : "多平台";
    const totalCount = latestBatch.counts.total ?? latestBatch.discoveredCount ?? latestBatch.items.length;
    const completedCount = latestBatch.counts.completed ?? latestBatch.counts.succeeded ?? 0;
    recentTasks.push({
      id: `collection-${latestBatch.batchId}`,
      source: "商品采集",
      title: `${platformName} 采集批次 (${completedCount}/${totalCount})`,
      statusLabel: formatRunStatus(latestBatch.status),
      tone: statusToneFromString(latestBatch.status),
      timestamp: null,
      href: "/collection",
    });
  }

  const latestOrderRun = input.orderSync.runs[0];
  if (latestOrderRun) {
    recentTasks.push({
      id: `order-sync-${latestOrderRun.runId}`,
      source: "官方订单同步",
      title: `${latestOrderRun.storeName || latestOrderRun.storeId} · 订单 ${latestOrderRun.orderCount} 行 / 退货 ${latestOrderRun.returnCount} 单`,
      statusLabel: formatRunStatus(latestOrderRun.status),
      tone: statusToneFromString(latestOrderRun.status),
      timestamp: latestOrderRun.completedAt ?? latestOrderRun.createdAt,
      href: "/orders/official-orders",
    });
  }

  const latestLogisticsRun = input.logistics.runs[0];
  if (latestLogisticsRun) {
    recentTasks.push({
      id: `logistics-${latestLogisticsRun.runId}`,
      source: "采购物流同步",
      title: `读取妙手 ${latestLogisticsRun.sourceCount} 单${
        latestLogisticsRun.inboundExport
          ? ` · 生成入库单 ${latestLogisticsRun.inboundExport.rowCount} 单`
          : ""
      }`,
      statusLabel: formatRunStatus(latestLogisticsRun.status),
      tone: statusToneFromString(latestLogisticsRun.status),
      timestamp: latestLogisticsRun.completedAt ?? latestLogisticsRun.updatedAt ?? latestLogisticsRun.createdAt,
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
      value: input.selection.available ? `${input.selection.total}` : "不可用",
      hint: input.selection.available ? "已进入选品清单，可继续发布或调整报价" : "选品服务离线",
      href: "/selections",
      tone: input.selection.available ? "default" : "danger",
    },
    {
      id: "platform-drafts",
      label: "平台商品资料",
      value: input.publishing.available ? `${draftProducts.length}` : "不可用",
      hint: input.publishing.available
        ? needsInputDrafts.length > 0
          ? `${needsInputDrafts.length} 条待补全或待确认`
          : "当前无阻塞待补全项"
        : "发布服务离线",
      href: "/publishing/drafts",
      tone: !input.publishing.available ? "danger" : needsInputDrafts.length > 0 ? "warning" : "success",
    },
    {
      id: "official-orders",
      label: "SHEIN 官方订单",
      value: report ? `${report.summary.officialOrderCount}` : "暂不可用",
      hint: report
        ? `已收货 ${report.summary.receivedOrderCount} 单 · 缺价 ${report.summary.missingPriceLineCount} 行`
        : "等待结算服务或首次同步",
      href: "/orders",
      tone: !report ? "default" : report.summary.missingPriceLineCount > 0 ? "warning" : "success",
    },
    {
      id: "store-connections",
      label: "在线店铺连接",
      value: input.stores.available ? `${connectedStores} / ${totalStores}` : "不可用",
      hint: !input.stores.available
        ? "店铺服务离线"
        : needsLoginStores.length > 0
          ? `${needsLoginStores.length} 家店铺需重新登录`
          : totalStores > 0
            ? "全部店铺登录态有效"
            : "尚未接入发布店铺",
      href: "/stores",
      tone: !input.stores.available ? "danger" : needsLoginStores.length > 0 ? "warning" : "success",
    },
  ];

  return {
    kpis,
    todos: todos.slice(0, 6),
    recentTasks: recentTasks.slice(0, 5),
  };
}
