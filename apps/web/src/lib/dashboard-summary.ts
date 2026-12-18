import "server-only";
import { loadCollectionWorkspace } from "@/lib/collection-service-client";
import { buildDashboardSummary, type DashboardSummary } from "@/lib/dashboard-summary-model";
import { loadLogisticsDashboard } from "@/lib/logistics-service-client";
import { loadProductSelections } from "@/lib/product-selection-service-client";
import { loadPublishingDraftList } from "@/lib/publishing-service-client";
import { loadOrderProfitReport, loadOrderSyncData } from "@/lib/settlement-service-client";
import { loadManagedStores } from "@/lib/store-service-client";

export type { DashboardKpi, DashboardRecentTask, DashboardSummary, DashboardTodoItem } from "@/lib/dashboard-summary-model";

export async function loadDashboardSummary(): Promise<DashboardSummary> {
  const [selection, publishing, stores, orders, orderSync, collection, logistics] = await Promise.all([
    loadProductSelections(1, 1).then(
      (res) => ({ available: res.available, total: res.page.total }),
      () => ({ available: false, total: 0 }),
    ),
    loadPublishingDraftList("shein-us-marketplace").then(
      (res) => ({ available: res.available, platformProducts: res.platformProducts, stores: res.stores }),
      () => ({ available: false, platformProducts: [], stores: [] }),
    ),
    loadManagedStores().catch(() => ({ available: false, stores: [] })),
    loadOrderProfitReport({ allowMissingPricing: true }).catch(() => ({ error: "结算服务不可用" })),
    loadOrderSyncData().then(
      (res) => ({ available: res.available, runs: res.runs }),
      () => ({ available: false, runs: [] }),
    ),
    loadCollectionWorkspace().then(
      (res) => ({ available: res.available, connections: res.connections, batches: res.batches }),
      () => ({ available: false, connections: [], batches: [] }),
    ),
    loadLogisticsDashboard().then(
      (res) => ({
        available: res.available,
        connections: res.connections,
        runs: res.runs,
        ...(res.miaoshouSourceMode ? { miaoshouSourceMode: res.miaoshouSourceMode } : {}),
      }),
      () => ({ available: false, connections: [], runs: [] }),
    ),
  ]);

  return buildDashboardSummary({
    selection,
    publishing,
    stores,
    orders,
    orderSync,
    collection,
    logistics,
  });
}
