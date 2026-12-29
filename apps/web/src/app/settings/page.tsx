import { Suspense } from "react";
import { PadLibrary } from "@/components/pad-library";
import { BrowserProviderForm, SheinCategoryCollectorForm } from "@/components/settings-forms";
import { AlertBanner } from "@/components/ui/alert-banner";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageShell } from "@/components/ui/page-shell";
import { SettingsCardSkeleton } from "@/components/ui/skeleton";
import {
  loadCategoryCollectionSummary,
  loadPublishingStoreOptions,
} from "@/lib/publishing-service-client";
import {
  loadBrowserSettings,
  loadZiniaoStores,
} from "@/lib/store-service-client";

export const dynamic = "force-dynamic";

const sheinPlatform = "shein-us-marketplace";

const beijingTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  dateStyle: "short",
  timeStyle: "medium",
});

function formatSyncTime(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? beijingTime.format(new Date(parsed)) : value;
}

async function BrowserProviderSection() {
  const [settings, ziniao] = await Promise.all([
    loadBrowserSettings(),
    loadZiniaoStores(),
  ]);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>店铺浏览器提供方</CardTitle>
          <CardDescription>全局切换会等待当前浏览器动作结束。已有 CloakBrowser Profile 与紫鸟绑定都会保留。</CardDescription>
        </div>
        <StatusBadge tone={ziniao.available ? "success" : "warning"}>
          紫鸟：{ziniao.available ? "可用" : "不可用"}
        </StatusBadge>
      </CardHeader>
      <CardContent className="space-y-4">
        <BrowserProviderForm
          initialProvider={settings?.activeProvider ?? "cloak"}
          initialHeadless={settings?.headless ?? true}
          ziniaoAvailable={ziniao.available}
        />

        <AlertBanner
          tone={ziniao.available ? "success" : "warning"}
          title={`紫鸟诊断：${ziniao.available ? "CLI 与 Bridge 可用" : "不可用"}`}
        >
          {ziniao.available ? `发现 ${ziniao.stores.length} 家可绑定店铺。` : ziniao.diagnostic}
        </AlertBanner>
      </CardContent>
    </Card>
  );
}

export default async function SettingsPage({ searchParams }: {
  searchParams?: Promise<{ success?: string; error?: string }>;
}) {
  const params = await (searchParams ?? Promise.resolve<{ success?: string; error?: string }>({}));
  const [publishingStores, collection] = await Promise.all([
    loadPublishingStoreOptions(),
    loadCategoryCollectionSummary(sheinPlatform),
  ]);
  const sheinStores = publishingStores.filter((store) => store.platform === sheinPlatform);
  const collected = collection?.collection;

  const banners = (
    <>
      {params.success ? <AlertBanner tone="success">{params.success}</AlertBanner> : null}
      {params.error ? <AlertBanner tone="danger">{params.error}</AlertBanner> : null}
    </>
  );

  return (
    <PageShell
      width="narrow"
      eyebrow="基础与系统"
      title="应用设置"
      description="配置店铺浏览器提供方与 SHEIN 类目及属性字段本地采集。"
      banner={params.success || params.error ? banners : undefined}
    >
      <div className="space-y-4">
        <Suspense fallback={<SettingsCardSkeleton />}>
          <BrowserProviderSection />
        </Suspense>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>SHEIN 类目与字段本地采集</CardTitle>
              <CardDescription>
                先同步整个平台类目树，再对末级类目逐个读取属性字段方案，每读完一个立即写入本地库；已存在的方案会跳过。留空类目即采集全部末级类目，中断后重新提交会接着没读完的继续。
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {collection && collected ? (
              <div className="grid gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3.5 text-sm sm:grid-cols-4">
                <div>
                  <span className="block text-xs font-medium text-[var(--text-muted)]">末级类目</span>
                  <span className="mt-0.5 block font-mono text-base font-semibold tabular-nums">{collected.leafCount}</span>
                </div>
                <div>
                  <span className="block text-xs font-medium text-[var(--text-muted)]">已存字段方案</span>
                  <span className="mt-0.5 block font-mono text-base font-semibold tabular-nums">{collected.collectedCount}</span>
                </div>
                <div>
                  <span className="block text-xs font-medium text-[var(--text-muted)]">排队中</span>
                  <span className="mt-0.5 block font-mono text-base font-semibold tabular-nums">{collected.pendingCount}</span>
                </div>
                <div>
                  <span className="block text-xs font-medium text-[var(--text-muted)]">读取失败</span>
                  <span className="mt-0.5 block font-mono text-base font-semibold tabular-nums">{collected.failedCount}</span>
                </div>
                <p className="text-xs leading-5 text-[var(--text-secondary)] sm:col-span-4">
                  本地类目树共 {collection.categoryCount} 个节点
                  {collection.syncedAt ? `，最近同步于 ${formatSyncTime(collection.syncedAt)}` : "，尚未同步"}
                  {collection.truncated ? "（上次读取不完整，可再同步一次）" : ""}。
                </p>
              </div>
            ) : (
              <AlertBanner tone="warning">
                暂时读不到本地类目库，确认发布服务已启动后再打开本页。
              </AlertBanner>
            )}

            <SheinCategoryCollectorForm
              stores={sheinStores}
              pendingCount={collected?.pendingCount ?? 0}
            />
          </CardContent>
        </Card>
        <PadLibrary />
      </div>
    </PageShell>
  );
}
