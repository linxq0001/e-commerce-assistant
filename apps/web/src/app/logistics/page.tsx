import { LogisticsSyncPanel } from "@/components/logistics-sync-panel";
import { AlertBanner } from "@/components/ui/alert-banner";
import { PageShell } from "@/components/ui/page-shell";
import { loadLogisticsDashboard } from "@/lib/logistics-service-client";

export const dynamic = "force-dynamic";

export default async function LogisticsPage({ searchParams }: {
  searchParams?: Promise<{ q?: string | string[] }>;
}) {
  const { q } = await searchParams ?? {};
  const inboundQuery = typeof q === "string" ? q.trim() : "";
  const dashboard = await loadLogisticsDashboard(inboundQuery);
  return (
    <PageShell
      eyebrow="售后与履约"
      title="采购物流入库"
      description="读取妙手物流清单，为新增订单生成入库单任务记录，支持下载 Excel 或一键导入 ShopMell 建立入库单。"
      banner={!dashboard.available ? <AlertBanner tone="danger">{dashboard.error}</AlertBanner> : undefined}
    >
      {dashboard.available ? (
        <LogisticsSyncPanel
          connections={dashboard.connections}
          runs={dashboard.runs}
          inboundExports={dashboard.inboundExports}
          inboundQuery={inboundQuery}
          inboundSearchResults={dashboard.inboundSearchResults}
          inboundSearchError={dashboard.inboundSearchError}
          refreshRuns={dashboard.refreshRuns}
          bindRuns={dashboard.bindRuns}
          nextRefreshAt={dashboard.nextRefreshAt}
          miaoshouSourceMode={dashboard.miaoshouSourceMode}
          shopmellHeadless={dashboard.shopmellHeadless}
        />
      ) : null}
    </PageShell>
  );
}
