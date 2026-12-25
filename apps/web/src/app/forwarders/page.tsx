import {
  CreateForwarderForm,
  EditForwarderForm,
  SetPrimaryForwarderButton,
} from "@/components/forwarder-forms";
import { AlertBanner } from "@/components/ui/alert-banner";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageShell } from "@/components/ui/page-shell";
import { loadForwarderDirectory } from "@/lib/product-selection-service-client";

export const dynamic = "force-dynamic";

export default async function ForwardersPage({
  searchParams,
}: {
  searchParams?: Promise<{ notice?: string; error?: string }>;
}) {
  const params = await (searchParams ?? Promise.resolve<{ notice?: string; error?: string }>({}));
  const directory = await loadForwarderDirectory();

  const banners = (
    <>
      {params.notice ? <AlertBanner tone="success">{params.notice}</AlertBanner> : null}
      {params.error ? <AlertBanner tone="danger">{params.error}</AlertBanner> : null}
      {!directory ? (
        <AlertBanner tone="danger">暂时读不到货代目录，确认选品服务已启动后再打开本页。</AlertBanner>
      ) : null}
    </>
  );

  return (
    <PageShell
      width="narrow"
      eyebrow="选品与供货"
      title="货代报价"
      description="维护每家货代的四项报价。改价后，使用该货代的已入选商品会自动重算成本与建议价。"
      banner={params.notice || params.error || !directory ? banners : undefined}
    >
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>新建货代</CardTitle>
          </CardHeader>
          <CardContent>
            <CreateForwarderForm />
          </CardContent>
        </Card>

        {directory ? directory.items.map((item) => (
          <Card key={item.forwarderId}>
            <CardHeader>
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>{item.name}</CardTitle>
                {item.isPrimary ? <StatusBadge tone="warning">主货代</StatusBadge> : null}
                {!item.enabled ? <StatusBadge tone="neutral">已停用</StatusBadge> : null}
              </div>
              {!item.isPrimary && item.enabled ? (
                <SetPrimaryForwarderButton forwarderId={item.forwarderId} />
              ) : null}
            </CardHeader>
            <CardContent>
              <EditForwarderForm item={item} />
            </CardContent>
          </Card>
        )) : null}
      </div>
    </PageShell>
  );
}
