import Link from "next/link";
import { CollectionProgress } from "@/components/collection-progress";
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
  return (
    <main className="garden-page min-h-[100dvh] bg-[#f9f0ed] text-[#351b35]">
      <div className="mx-auto max-w-[1480px] px-4 py-5 sm:px-7 lg:px-10">
        <header className="flex flex-wrap items-end justify-between gap-5 border-b border-[#e2cfd0] pb-5">
          <div>
            <Link href="/" className="font-mono text-[10px] uppercase tracking-[0.24em] text-[#c24b61] focus-visible:outline-2 focus-visible:outline-offset-4">
              Commerce assistant / Collection
            </Link>
            <h1 className="mt-3 font-[Iowan_Old_Style,Songti_SC,serif] text-4xl leading-none tracking-[-0.045em] sm:text-5xl">
              商品采集工作台
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-[#835c71]">
              从授权页面采集商品信息，下载本地图片与视频，并按 SKC 分类保存后进入共享商品池。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <a href="/api/collection/backups" className="rounded-full border border-[#cbaeb5] px-4 py-2 text-sm font-medium hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2">
              导出采集备份
            </a>
            <details className="relative">
              <summary className="cursor-pointer list-none rounded-full border border-[#cbaeb5] px-4 py-2 text-sm font-medium hover:bg-white">恢复备份</summary>
              <form action="/api/collection/restores" method="post" encType="multipart/form-data" className="fixed left-4 right-4 top-28 z-20 rounded-2xl border border-[#e2cfd0] bg-white p-4 shadow-xl sm:absolute sm:left-auto sm:right-0 sm:top-auto sm:mt-2 sm:w-72">
                <label htmlFor="collection-backup" className="block text-sm font-medium">采集备份 ZIP</label>
                <input id="collection-backup" name="backup" type="file" accept="application/zip,.zip" required className="mt-2 block w-full text-xs" />
                <p className="mt-2 text-xs leading-5 text-[#835c71]">只能恢复到空采集数据集；完成后三个来源都需要重新登录。</p>
                <button className="mt-3 w-full rounded-full bg-[#c24b61] px-3 py-2 text-sm font-semibold text-white">验证并恢复</button>
              </form>
            </details>
          </div>
        </header>

        {error ? (
          <p role="alert" className="mt-5 rounded-2xl border border-[#e47a55]/40 bg-[#fff0e7] px-4 py-3 text-sm text-[#7b283a]">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="mt-5 rounded-2xl border border-[#c24b61]/30 bg-[#fff0e7] px-4 py-3 text-sm text-[#7b283a]">{notice}</p>
        ) : null}

        <section className="mt-6 grid gap-5 xl:grid-cols-[300px_minmax(0,1fr)]">
          <aside className="rounded-[1.8rem] bg-[#351b35] p-5 text-[#fff0e7] xl:sticky xl:top-5 xl:self-start">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-[#ffc8b4]">
              授权来源轨道
            </p>
            <h2 className="mt-3 text-xl font-semibold">三个 Profile，互不共享</h2>
            <div className="relative mt-6 space-y-3 before:absolute before:bottom-5 before:left-[17px] before:top-5 before:w-px before:bg-white/15">
              {connections.map((connection) => (
                <form
                  key={connection.platform}
                  action={`/api/collection/connections/${connection.platform}`}
                  method="post"
                  className="relative flex items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3"
                >
                  <span className={`relative z-10 grid size-9 place-items-center rounded-xl border font-mono text-[10px] ${connection.status === "connected" ? "border-[#ffc8b4] bg-[#c24b61]" : connection.status === "needs_login" ? "border-[#ffc8b4] bg-[#9a3d58]" : "border-white/25 bg-[#4b2c4b]"}`}>
                    {connection.platform === "aliexpress" ? "AE" : connection.platform.slice(0, 2).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">{platformLabels[connection.platform]}</span>
                    <span className="mt-0.5 block font-mono text-[10px] text-[#efd6d5]">
                      {statusLabels[connection.status] ?? connection.status}
                    </span>
                  </span>
                  <button type="submit" className="rounded-full border border-white/20 px-2.5 py-1.5 text-xs hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2">
                    {connection.status === "connected" ? "验证" : "连接"}
                  </button>
                </form>
              ))}
            </div>
            <p className="mt-5 border-t border-white/10 pt-4 text-xs leading-5 text-[#efd6d5]">
              采集默认在后台运行；仅检测到登录或验证码时才打开浏览器供你处理。Profile、Cookie 和凭据不会写入数据库或备份。
            </p>
          </aside>

          <div className="min-w-0 space-y-5">
            <section id="collection-tasks" className="scroll-mt-5 grid overflow-hidden rounded-[1.8rem] border border-[#e2cfd0] bg-[#fffaf7] lg:grid-cols-[1.25fr_0.75fr]">
              <form action="/api/collection/batches" method="post" className="p-5 sm:p-7">
                <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c24b61]">详情 URL</p>
                <h2 className="mt-2 text-2xl font-semibold tracking-[-0.035em]">创建采集批次</h2>
                <label htmlFor="collection-urls" className="mt-5 block text-sm font-medium">每行一个商品详情 URL</label>
                <textarea id="collection-urls" name="urls" required rows={5} placeholder={"https://detail.1688.com/offer/…\nhttps://us.shein.com/…-p-….html"} className="mt-2 w-full resize-y rounded-2xl border border-[#e2cfd0] bg-white px-4 py-3 font-mono text-xs leading-6 outline-none placeholder:text-[#b894a4] focus:border-[#c24b61] focus:ring-2 focus:ring-[#c24b61]/15" />
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-[#835c71]">最多 100 件；重复、无效与失败项目分别显示。</p>
                  <button type="submit" className="rounded-full bg-[#c24b61] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#a93750] focus-visible:outline-2 focus-visible:outline-offset-2">
                    开始采集
                  </button>
                </div>
              </form>
              <form action="/api/collection/batches" method="post" className="border-t border-[#e2cfd0] bg-[#fff0e7] p-5 sm:p-7 lg:border-l lg:border-t-0">
                <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c24b61]">店铺 / 分类列表</p>
                <h3 className="mt-2 text-lg font-semibold">按明确分页发现</h3>
                <p className="mt-2 text-xs leading-5 text-[#835c71]">只收集当前列表直接指向的商品，不进入搜索结果、推荐内容或其他列表。</p>
                <label htmlFor="collection-list-url" className="mt-5 block text-sm font-medium">列表 URL</label>
                <input id="collection-list-url" name="listUrl" type="url" required placeholder="https://…/category/…" className="mt-2 w-full rounded-xl border border-[#cbaeb5] bg-white px-3 py-2.5 font-mono text-xs outline-none focus:border-[#c24b61] focus:ring-2 focus:ring-[#c24b61]/15" />
                <button type="submit" className="mt-4 w-full rounded-full border border-[#c24b61] px-4 py-2.5 text-sm font-semibold text-[#7b283a] hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2">
                  发现列表商品
                </button>
              </form>
            </section>

            <CollectionProgress initialBatches={batches} maxItems={1} />
          </div>
        </section>

        <section className="mt-5 rounded-[1.8rem] bg-[#351b35] p-5 text-white sm:p-7">
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#ffc8b4]">已校验采集商品</p>
          <h2 className="mt-2 font-[Iowan_Old_Style,Songti_SC,serif] text-3xl tracking-[-0.04em]">共享商品池已独立</h2>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-[#efd6d5]">在独立页面按行浏览、筛选和批量认领采集商品到目标平台的平台商品池。</p>
          <Link href="/shared-products" className="mt-5 inline-flex rounded-full bg-[#c24b61] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#a93750]">打开独立共享商品池</Link>
        </section>
      </div>
    </main>
  );
}
