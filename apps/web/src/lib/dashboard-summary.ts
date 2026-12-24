import "server-only";
import { loadCollectionWorkspace } from "@/lib/collection-service-client";
import { buildDashboardSummary, type DashboardSummary } from "@/lib/dashboard-summary-model";
import { loadLogisticsOverview } from "@/lib/logistics-service-client";
import { loadProductSelections } from "@/lib/product-selection-service-client";
import { loadPublishingDraftSummary } from "@/lib/publishing-service-client";
import { loadOrderProfitSummary, loadOrderSyncData } from "@/lib/settlement-service-client";
import { loadManagedStores } from "@/lib/store-service-client";

export type { DashboardKpi, DashboardRecentTask, DashboardSummary, DashboardTodoItem } from "@/lib/dashboard-summary-model";

export async function loadDashboardSummary(): Promise<DashboardSummary> {
  const [selection, publishing, stores, orders, orderSync, collection, logistics] = await Promise.all([
    loadProductSelections(1, 1).then(
      (res) => ({ available: res.available, total: res.page.total }),
      () => ({ available: false, total: 0 }),
    ),
    loadPublishingDraftSummary("shein-us-marketplace").catch(() => ({
      available: false,
      platformProducts: [],
      stores: [],
    })),
    loadManagedStores().catch(() => ({ available: false, stores: [] })),
    loadOrderProfitSummary().catch(() => ({ error: "结算服务不可用" })),
    loadOrderSyncData().then(
      (res) => ({ available: res.available, runs: res.runs }),
      () => ({ available: false, runs: [] }),
    ),
    loadCollectionWorkspace().then(
      (res) => ({ available: res.available, connections: res.connections, batches: res.batches }),
      () => ({ available: false, connections: [], batches: [] }),
    ),
    loadLogisticsOverview().catch(() => ({ available: false, connections: [], runs: [] })),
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
