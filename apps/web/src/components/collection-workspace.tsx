import Link from "next/link";
import { CollectionProgress } from "@/components/collection-progress";
import { AlertBanner } from "@/components/ui/alert-banner";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { inputControlClass, textareaControlClass } from "@/components/ui/form-field";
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

const platformLabels = {
  "1688": "1688",
  shein: "SHEIN",
  aliexpress: "AliExpress",
} as const;

const statusLabels: Record<string, string> = {
  connected: "已连接",
  needs_login: "需要登录",
  not_connected: "未连接",
  queued: "排队中",
  collecting: "采集中",
  succeeded: "成功",
  duplicate: "已采集",
  failed: "失败",
  interrupted: "已中断",
  cancelled: "已取消",
  completed_with_errors: "部分完成",
};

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
      actions={
        <>
          <a href="/api/collection/backups" className={buttonVariants({ variant: "outline" })}>
            导出采集备份
          </a>
          <details className="relative">
            <summary className={`${buttonVariants({ variant: "outline" })} cursor-pointer list-none`}>
              恢复备份
            </summary>
            <form
              action="/api/collection/restores"
              method="post"
              encType="multipart/form-data"
              className="fixed left-4 right-4 top-28 z-20 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-panel)] sm:absolute sm:left-auto sm:right-0 sm:top-auto sm:mt-2 sm:w-72"
            >
              <label htmlFor="collection-backup" className="block text-sm font-medium text-[var(--text-primary)]">
                采集备份 ZIP
              </label>
              <input id="collection-backup" name="backup" type="file" accept="application/zip,.zip" required className="mt-2 block w-full text-xs text-[var(--text-secondary)]" />
              <p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">
                只能恢复到空采集数据集；完成后三个来源都需要重新登录。
              </p>
              <Button variant="primary" size="sm" type="submit" className="mt-3 w-full">
                验证并恢复
              </Button>
            </form>
          </details>
        </>
      }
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
              {connections.map((connection) => {
                const badgeTone =
                  connection.status === "connected"
                    ? "success"
                    : connection.status === "needs_login"
                      ? "warning"
                      : "neutral";
                return (
                  <form
                    key={connection.platform}
                    action={`/api/collection/connections/${connection.platform}`}
                    method="post"
                    className="flex items-center gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-2.5"
                  >
                    <span className="grid size-8 shrink-0 place-items-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] font-mono text-xs font-semibold text-[var(--text-primary)]">
                      {connection.platform === "aliexpress" ? "AE" : connection.platform.slice(0, 2).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="block text-[13px] font-semibold text-[var(--text-primary)]">
                        {platformLabels[connection.platform]}
                      </span>
                      <StatusBadge tone={badgeTone}>
                        {statusLabels[connection.status] ?? connection.status}
                      </StatusBadge>
                    </span>
                    <Button type="submit" variant="outline" size="sm">
                      {connection.status === "connected" ? "验证" : "连接"}
                    </Button>
                  </form>
                );
              })}
              <p className="border-t border-[var(--border-default)] pt-3 text-xs leading-5 text-[var(--text-muted)]">
                采集默认在后台运行；仅检测到登录或验证码时才打开浏览器供你处理。Profile、Cookie 和凭据不会写入数据库或备份。
              </p>
            </CardContent>
          </Card>

          <div className="min-w-0 space-y-4">
            <Card id="collection-tasks" className="scroll-mt-16 overflow-hidden">
              <div className="grid lg:grid-cols-[1.25fr_0.75fr]">
                <form action="/api/collection/batches" method="post" className="p-5">
                  <p className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">详情 URL</p>
                  <h2 className="mt-1 text-lg font-semibold text-[var(--text-primary)]">创建采集批次</h2>
                  <label htmlFor="collection-urls" className="mt-3 block text-[13px] font-medium text-[var(--text-secondary)]">
                    每行一个商品详情 URL
                  </label>
                  <textarea
                    id="collection-urls"
                    name="urls"
                    required
                    rows={4}
                    placeholder={"https://detail.1688.com/offer/…\nhttps://us.shein.com/…-p-….html"}
                    className={`${textareaControlClass} mt-1.5 resize-y font-mono text-[13px] leading-6`}
                  />
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs text-[var(--text-muted)]">最多 100 件；重复、无效与失败项目分别显示。</p>
                    <Button type="submit" variant="primary">开始采集</Button>
                  </div>
                </form>

                <form
                  action="/api/collection/batches"
                  method="post"
                  className="border-t border-[var(--border-default)] bg-[var(--bg-subtle)] p-5 lg:border-l lg:border-t-0"
                >
                  <p className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">店铺 / 分类列表</p>
                  <h3 className="mt-1 text-base font-semibold text-[var(--text-primary)]">按明确分页发现</h3>
                  <p className="mt-1.5 text-xs leading-5 text-[var(--text-secondary)]">
                    只收集当前列表直接指向的商品，不进入搜索结果、推荐内容或其他列表。
                  </p>
                  <label htmlFor="collection-list-url" className="mt-4 block text-[13px] font-medium text-[var(--text-secondary)]">
                    列表 URL
                  </label>
                  <input
                    id="collection-list-url"
                    name="listUrl"
                    type="url"
                    required
                    placeholder="https://…/category/…"
                    className={`${inputControlClass} mt-1.5 font-mono text-[13px]`}
                  />
                  <Button type="submit" variant="outline" className="mt-3 w-full">
                    发现列表商品
                  </Button>
                </form>
              </div>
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
