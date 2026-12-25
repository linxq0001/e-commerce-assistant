import Link from "next/link";
import { CollectionBatchForms } from "@/components/collection-batch-forms";
import { CollectionConnectionRail } from "@/components/collection-connection-rail";
import { CollectionProgress } from "@/components/collection-progress";
import { AlertBanner } from "@/components/ui/alert-banner";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageShell } from "@/components/ui/page-shell";
import type {
  CollectionBatch,
  CollectionConnection,
} from "@/lib/collection-service-client";

interface CollectionWorkspaceProps {
  connections: CollectionConnection[];
  batches: CollectionBatch[];
  error?: string;
  notice?: string;
}

export function CollectionWorkspace({
  connections,
  batches,
  error,
  notice,
}: CollectionWorkspaceProps) {
  const banners = (
    <>
      {error ? <AlertBanner tone="danger">{error}</AlertBanner> : null}
      {notice ? <AlertBanner tone="success">{notice}</AlertBanner> : null}
    </>
  );

  return (
    <PageShell
      eyebrow="采集与商品池"
      title="商品采集工作台"
      description="从授权页面采集商品信息，下载本地图片与视频，并按 SKC 分类保存后进入共有商品池。"
      banner={error || notice ? banners : undefined}
    >
      <div className="space-y-4">
        <section className="grid gap-4 xl:grid-cols-[300px_minmax(0,1fr)]">
          <Card className="xl:sticky xl:top-16 xl:self-start">
            <CardHeader>
              <div>
                <CardTitle>授权来源轨道</CardTitle>
                <CardDescription>三个 Profile 独立隔离，不共享 Cookie。</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="space-y-2.5">
              <CollectionConnectionRail initialConnections={connections} />
              <p className="border-t border-[var(--border-default)] pt-3 text-xs leading-5 text-[var(--text-muted)]">
                采集默认在后台运行；仅检测到登录或验证码时才打开浏览器供你处理。Profile、Cookie 和凭据不会写入数据库或备份。
              </p>
            </CardContent>
          </Card>

          <div className="min-w-0 space-y-4">
            <Card id="collection-tasks" className="scroll-mt-16 overflow-hidden">
              <CollectionBatchForms />
            </Card>

            <CollectionProgress initialBatches={batches} maxItems={1} />
          </div>
        </section>

        <Card>
          <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-[var(--text-primary)]">已校验采集商品库 · 共有商品池</h2>
              <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
                在独立页面按行浏览、筛选并批量认领采集商品，领取后立即生成目标平台商品资料。
              </p>
            </div>
            <Link href="/shared-products" prefetch={false} className={`${buttonVariants({ variant: "primary" })} shrink-0`}>
              打开独立共享商品池
            </Link>
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}
