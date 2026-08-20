import Link from "next/link";
import type {
  CollectionBatch,
  CollectionConnection,
  CollectionWorkspaceFilters,
  DuplicateHint,
  SharedProduct,
} from "@/lib/collection-service-client";

interface CollectionWorkspaceProps {
  connections: CollectionConnection[];
  batches: CollectionBatch[];
  products: SharedProduct[];
  duplicateHintCount: number;
  duplicateHints?: DuplicateHint[];
  error?: string;
  notice?: string;
  filters?: CollectionWorkspaceFilters;
  hasNextPage?: boolean;
  hasNextHintPage?: boolean;
}

const platformLabels = {
  "1688": "1688",
  shein: "SHEIN",
  aliexpress: "AliExpress",
} as const;

const statusLabels: Record<string, string> = {
  connected: "已连接",
  needs_login: "需要登录",
  needs_category: "等待类目确认",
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
  products,
  duplicateHintCount,
  duplicateHints = [],
  error,
  notice,
  filters = {},
  hasNextPage = false,
  hasNextHintPage = false,
}: CollectionWorkspaceProps) {
  return (
    <main className="min-h-[100dvh] bg-[#eaf2f0] text-[#16252b]">
      <div className="mx-auto max-w-[1480px] px-4 py-5 sm:px-7 lg:px-10">
        <header className="flex flex-wrap items-end justify-between gap-5 border-b border-[#b8cfca] pb-5">
          <div>
            <Link href="/" className="font-mono text-[10px] uppercase tracking-[0.24em] text-[#0c7c78] focus-visible:outline-2 focus-visible:outline-offset-4">
              Commerce assistant / Collection
            </Link>
            <h1 className="mt-3 font-[Iowan_Old_Style,Songti_SC,serif] text-4xl leading-none tracking-[-0.045em] sm:text-5xl">
              首饰采集工作台
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-[#4c6668]">
              从授权页面保存一次不可变商品快照。来源事实、原图和证据先校验，再进入共享商品池。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <a href="/api/collection/backups" className="rounded-full border border-[#789b96] px-4 py-2 text-sm font-medium hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2">
              导出采集备份
            </a>
            <details className="relative">
              <summary className="cursor-pointer list-none rounded-full border border-[#789b96] px-4 py-2 text-sm font-medium hover:bg-white">恢复备份</summary>
              <form action="/api/collection/restores" method="post" encType="multipart/form-data" className="fixed left-4 right-4 top-28 z-20 rounded-2xl border border-[#b8cfca] bg-white p-4 shadow-xl sm:absolute sm:left-auto sm:right-0 sm:top-auto sm:mt-2 sm:w-72">
                <label htmlFor="collection-backup" className="block text-sm font-medium">采集备份 ZIP</label>
                <input id="collection-backup" name="backup" type="file" accept="application/zip,.zip" required className="mt-2 block w-full text-xs" />
                <p className="mt-2 text-xs leading-5 text-[#607a7b]">只能恢复到空采集数据集；完成后三个来源都需要重新登录。</p>
                <button className="mt-3 w-full rounded-full bg-[#0c7c78] px-3 py-2 text-sm font-semibold text-white">验证并恢复</button>
              </form>
            </details>
            <Link href="/imports" className="rounded-full bg-[#16252b] px-4 py-2 text-sm font-medium text-white hover:bg-[#263c42] focus-visible:outline-2 focus-visible:outline-offset-2">
              去发布侧导入
            </Link>
          </div>
        </header>

        {error ? (
          <p role="alert" className="mt-5 rounded-2xl border border-[#e2695b]/40 bg-[#fff0ed] px-4 py-3 text-sm text-[#883d34]">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="mt-5 rounded-2xl border border-[#0c7c78]/30 bg-[#dceae6] px-4 py-3 text-sm text-[#075c59]">{notice}</p>
        ) : null}

        <section className="mt-6 grid gap-5 xl:grid-cols-[300px_minmax(0,1fr)]">
          <aside className="rounded-[1.8rem] bg-[#16252b] p-5 text-[#f2f7f5] xl:sticky xl:top-5 xl:self-start">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-[#77d1c9]">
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
                  <span className={`relative z-10 grid size-9 place-items-center rounded-xl border font-mono text-[10px] ${connection.status === "connected" ? "border-[#77d1c9] bg-[#0c7c78]" : connection.status === "needs_login" ? "border-[#f7ba71] bg-[#8a5c24]" : "border-white/25 bg-[#263c42]"}`}>
                    {connection.platform === "aliexpress" ? "AE" : connection.platform.slice(0, 2).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">{platformLabels[connection.platform]}</span>
                    <span className="mt-0.5 block font-mono text-[10px] text-[#b9ceca]">
                      {statusLabels[connection.status] ?? connection.status}
                    </span>
                  </span>
                  <button type="submit" className="rounded-full border border-white/20 px-2.5 py-1.5 text-xs hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2">
                    {connection.status === "connected" ? "验证" : "连接"}
                  </button>
                </form>
              ))}
            </div>
            <p className="mt-5 border-t border-white/10 pt-4 text-xs leading-5 text-[#b9ceca]">
              登录与验证码只在可见浏览器中处理。Profile、Cookie 和凭据不会写入数据库或备份。
            </p>
          </aside>

          <div className="min-w-0 space-y-5">
            <section className="grid overflow-hidden rounded-[1.8rem] border border-[#b8cfca] bg-[#f7fbfa] lg:grid-cols-[1.25fr_0.75fr]">
              <form action="/api/collection/batches" method="post" className="p-5 sm:p-7">
                <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#0c7c78]">详情 URL</p>
                <h2 className="mt-2 text-2xl font-semibold tracking-[-0.035em]">创建采集批次</h2>
                <label htmlFor="collection-urls" className="mt-5 block text-sm font-medium">每行一个商品详情 URL</label>
                <textarea id="collection-urls" name="urls" required rows={5} placeholder={"https://detail.1688.com/offer/…\nhttps://us.shein.com/…-p-….html"} className="mt-2 w-full resize-y rounded-2xl border border-[#b8cfca] bg-white px-4 py-3 font-mono text-xs leading-6 outline-none placeholder:text-[#91a7a4] focus:border-[#0c7c78] focus:ring-2 focus:ring-[#0c7c78]/15" />
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-[#607a7b]">最多 100 件；重复、无效与失败项目分别显示。</p>
                  <button type="submit" className="rounded-full bg-[#0c7c78] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#096865] focus-visible:outline-2 focus-visible:outline-offset-2">
                    开始采集
                  </button>
                </div>
              </form>
              <form action="/api/collection/batches" method="post" className="border-t border-[#b8cfca] bg-[#dceae6] p-5 sm:p-7 lg:border-l lg:border-t-0">
                <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#0c7c78]">店铺 / 分类列表</p>
                <h3 className="mt-2 text-lg font-semibold">按明确分页发现</h3>
                <p className="mt-2 text-xs leading-5 text-[#607a7b]">只收集当前列表直接指向的商品，不进入搜索结果、推荐内容或其他列表。</p>
                <label htmlFor="collection-list-url" className="mt-5 block text-sm font-medium">列表 URL</label>
                <input id="collection-list-url" name="listUrl" type="url" required placeholder="https://…/category/…" className="mt-2 w-full rounded-xl border border-[#9db8b3] bg-white px-3 py-2.5 font-mono text-xs outline-none focus:border-[#0c7c78] focus:ring-2 focus:ring-[#0c7c78]/15" />
                <button type="submit" className="mt-4 w-full rounded-full border border-[#0c7c78] px-4 py-2.5 text-sm font-semibold text-[#075c59] hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2">
                  发现列表商品
                </button>
              </form>
            </section>

            <section className="rounded-[1.8rem] border border-[#b8cfca] bg-[#f7fbfa] p-5 sm:p-7">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div><p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#0c7c78]">持久任务队列</p><h2 className="mt-2 text-2xl font-semibold tracking-[-0.035em]">最近采集批次</h2></div>
                <span className="rounded-full bg-[#dceae6] px-3 py-1.5 font-mono text-[10px]">{batches.length} 个批次</span>
              </div>
              {batches.length ? (
                <div className="mt-5 space-y-3">
                  {batches.map((batch) => <BatchRow key={batch.batchId} batch={batch} />)}
                </div>
              ) : (
                <p className="mt-5 rounded-2xl border border-dashed border-[#9db8b3] px-4 py-8 text-center text-sm text-[#607a7b]">还没有采集任务。先提交一个授权商品详情 URL。</p>
              )}
            </section>
          </div>
        </section>

        <section className="mt-5 rounded-[1.8rem] bg-[#16252b] p-5 text-white sm:p-7">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div><p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#77d1c9]">已校验快照</p><h2 className="mt-2 font-[Iowan_Old_Style,Songti_SC,serif] text-3xl tracking-[-0.04em]">共享商品池</h2></div>
            <p className="rounded-full border border-[#d7a33d]/45 bg-[#d7a33d]/10 px-3 py-1.5 text-xs text-[#f2c96f]">{duplicateHintCount} 组疑似重复</p>
          </div>
          <form method="get" className="mt-5 grid gap-2 rounded-2xl border border-white/10 bg-white/[0.04] p-3 sm:grid-cols-2 xl:grid-cols-5">
            <select name="platform" defaultValue={filters.platform ?? ""} aria-label="来源平台筛选" className="rounded-full border border-white/15 bg-[#263c42] px-3 py-2 text-xs">
              <option value="">全部来源</option><option value="1688">1688</option><option value="shein">SHEIN</option><option value="aliexpress">AliExpress</option>
            </select>
            <select name="standardCategoryId" defaultValue={filters.standardCategoryId ?? ""} aria-label="标准类目筛选" className="rounded-full border border-white/15 bg-[#263c42] px-3 py-2 text-xs">
              <option value="">全部类目</option><option value="adult-fashion-jewelry.necklace">项链</option><option value="adult-fashion-jewelry.earring">耳饰</option><option value="adult-fashion-jewelry.bracelet">手链</option><option value="adult-fashion-jewelry.ring">戒指</option>
            </select>
            <input name="qualityIssue" defaultValue={filters.qualityIssue ?? ""} placeholder="质量问题代码" aria-label="质量问题筛选" className="rounded-full border border-white/15 bg-[#263c42] px-3 py-2 text-xs placeholder:text-[#91a7a4]" />
            <select name="archived" defaultValue={filters.archived ?? ""} aria-label="归档状态筛选" className="rounded-full border border-white/15 bg-[#263c42] px-3 py-2 text-xs">
              <option value="">全部归档状态</option><option value="false">未归档</option><option value="true">已归档</option>
            </select>
            <button className="rounded-full border border-[#77d1c9] px-3 py-2 text-xs font-semibold text-[#77d1c9] hover:bg-white/10">筛选商品池</button>
          </form>
          {duplicateHints.length ? (
            <div className="mt-5 grid gap-2 sm:grid-cols-2">
              {duplicateHints.map((hint) => (
                <div key={hint.hintId} className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#d7a33d]/30 bg-white/[0.04] px-4 py-3 text-xs">
                  <div className="min-w-0 flex-1 text-[#dceae6]">
                    <div className="mb-2 flex flex-wrap gap-2">
                      {(hint.products ?? hint.sourceProductIds.map((sourceProductId) => ({ sourceProductId, platform: "", title: sourceProductId.slice(0, 8), mediaAssetRef: undefined }))).map((product) => (
                        <Link key={product.sourceProductId} href={`/collection/products/${encodeURIComponent(product.sourceProductId)}`} className="flex min-w-0 items-center gap-2 rounded-xl bg-black/15 pr-2 hover:bg-black/25">
                          {product.mediaAssetRef ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={`/api/collection/shared-products/${encodeURIComponent(product.sourceProductId)}/assets?ref=${encodeURIComponent(product.mediaAssetRef)}`} alt="" className="size-9 rounded-xl object-cover" />
                          ) : null}
                          <span className="max-w-36 truncate"><span className="block font-mono text-[8px] text-[#f2c96f]">{product.platform}</span>{product.title}</span>
                        </Link>
                      ))}
                    </div>
                    {hint.evidence.map((evidence) => evidence.signal === "identical_original_media" ? "原图内容一致" : `标题相似 ${Math.round((evidence.score ?? 0) * 100)}%`).join(" · ")}
                  </div>
                  <span className="font-mono text-[9px] text-[#f2c96f]">{hint.decision === "pending" ? "待判断" : hint.decision === "ignored" ? "已忽略" : "已查看"}</span>
                  {hint.decision === "pending" ? (
                    <div className="flex gap-1">
                      <HintDecision hintId={hint.hintId} decision="reviewed" label="确认查看" />
                      <HintDecision hintId={hint.hintId} decision="ignored" label="忽略" />
                    </div>
                  ) : null}
                </div>
              ))}
              <nav aria-label="疑似重复分页" className="flex items-center justify-center gap-2 sm:col-span-2">
                {(filters.hintOffset ?? 0) > 0 ? <Link href={hintPageHref(filters, Math.max(0, (filters.hintOffset ?? 0) - 8))} className="rounded-full border border-white/20 px-3 py-1.5">上一组</Link> : null}
                {hasNextHintPage ? <Link href={hintPageHref(filters, (filters.hintOffset ?? 0) + 8)} className="rounded-full border border-white/20 px-3 py-1.5">下一组</Link> : null}
              </nav>
            </div>
          ) : null}
          {products.length ? (
            <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {products.map((product) => <ProductCard key={product.sourceProductId} product={product} />)}
            </div>
          ) : (
            <p className="mt-6 rounded-2xl border border-dashed border-white/20 px-4 py-12 text-center text-sm text-[#b9ceca]">通过校验的商品会带着原图、来源价格和质量问题出现在这里。</p>
          )}
          {products.length ? (
            <nav aria-label="商品池分页" className="mt-6 flex items-center justify-center gap-3 text-xs">
              {(filters.offset ?? 0) > 0 ? <Link href={poolPageHref(filters, Math.max(0, (filters.offset ?? 0) - 24))} className="rounded-full border border-white/20 px-4 py-2">上一页</Link> : null}
              <span className="font-mono text-[#b9ceca]">第 {Math.floor((filters.offset ?? 0) / 24) + 1} 页</span>
              {hasNextPage ? <Link href={poolPageHref(filters, (filters.offset ?? 0) + 24)} className="rounded-full border border-white/20 px-4 py-2">下一页</Link> : null}
            </nav>
          ) : null}
        </section>
      </div>
    </main>
  );
}

function BatchRow({ batch }: { batch: CollectionBatch }) {
  return (
    <article className="rounded-2xl border border-[#c8d9d5] bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2"><span className="size-2 rounded-full bg-[#0c7c78]" /><span className="font-mono text-[10px] text-[#607a7b]">{batch.batchId.slice(0, 8)}</span><strong className="text-sm">{statusLabels[batch.status] ?? batch.status}</strong></div>
        <span className="text-xs text-[#607a7b]">成功 {batch.counts.succeeded ?? 0} · 重复 {batch.counts.duplicate ?? 0} · 失败 {batch.counts.failed ?? 0}</span>
      </div>
      <div className="mt-3 grid gap-2">
        {batch.discoveryErrorDetail ? (
          <p className="rounded-xl bg-[#fff0ed] px-3 py-2 text-xs text-[#883d34]">{batch.discoveryErrorDetail}</p>
        ) : null}
        {batch.items.map((item) => (
          <div key={item.itemId} className="flex min-w-0 items-center gap-3 rounded-xl bg-[#eef5f3] px-3 py-2 text-xs">
            <span className="shrink-0 font-mono text-[#0c7c78]">{item.platform}</span>
            <span className="min-w-0 flex-1 truncate text-[#4c6668]">{item.errorDetail ?? item.submittedUrl}</span>
            <span className="shrink-0 font-medium">{statusLabels[item.status] ?? item.status}</span>
            {item.status === "failed" || item.status === "interrupted" || item.status === "needs_login" ? (
              <form action={`/api/collection/items/${item.itemId}/retry`} method="post"><button className="rounded-full border border-[#9db8b3] px-2 py-1 hover:bg-white">重试</button></form>
            ) : null}
            {item.status === "queued" ? (
              <form action={`/api/collection/items/${item.itemId}/cancel`} method="post"><button className="rounded-full border border-[#e2695b]/50 px-2 py-1 text-[#883d34] hover:bg-white">取消</button></form>
            ) : null}
            {item.status === "needs_category" ? (
              <form action={`/api/collection/items/${item.itemId}/standard-category`} method="post" className="flex shrink-0 gap-1">
                <select name="standardCategoryId" aria-label="标准类目" className="rounded-full border border-[#9db8b3] bg-white px-2 py-1">
                  <option value="adult-fashion-jewelry.necklace">项链</option>
                  <option value="adult-fashion-jewelry.earring">耳饰</option>
                  <option value="adult-fashion-jewelry.bracelet">手链</option>
                  <option value="adult-fashion-jewelry.ring">戒指</option>
                </select>
                <button className="rounded-full bg-[#0c7c78] px-2 py-1 text-white">确认</button>
              </form>
            ) : null}
          </div>
        ))}
      </div>
    </article>
  );
}

function ProductCard({ product }: { product: SharedProduct }) {
  const mediaUrl = `/api/collection/shared-products/${encodeURIComponent(product.sourceProductId)}/assets?ref=${encodeURIComponent(product.media.assetRef)}`;
  return (
    <article className="overflow-hidden rounded-[1.4rem] bg-[#f2f7f5] text-[#16252b]">
      <div className="aspect-[4/3] bg-[#dceae6]">
        {/* Original media is served by the local collection service. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={mediaUrl} alt={`原图：${product.title.text}`} className="size-full object-cover" />
      </div>
      <div className="p-4">
        <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-[#0c7c78]">{product.source.platform} · {product.source.productId}</p>
        <h3 className="mt-2 line-clamp-2 min-h-10 text-sm font-semibold leading-5">{product.title.text}</h3>
        <div className="mt-3 flex items-center justify-between text-xs text-[#607a7b]"><span>{product.skuCount} 个 SKU</span><span>{product.purchasePrice ? `${product.purchasePrice.money.currency} ${product.purchasePrice.money.amount}` : "价格待核对"}</span></div>
        <div className="mt-4 flex gap-2">
          <Link href={`/collection/products/${encodeURIComponent(product.sourceProductId)}`} className="rounded-full border border-[#0c7c78] px-3 py-2 text-center text-xs font-semibold text-[#075c59]">查看详情</Link>
          <a href={`/api/collection/shared-products/${product.sourceProductId}/snapshot-package`} className="flex-1 rounded-full bg-[#0c7c78] px-3 py-2 text-center text-xs font-semibold text-white">导出快照包</a>
          <form action={`/api/collection/shared-products/${product.sourceProductId}/archive`} method="post"><button className="rounded-full border border-[#9db8b3] px-3 py-2 text-xs">归档</button></form>
        </div>
        <p className="mt-3 min-h-5 text-[10px] leading-4 text-[#883d34]">
          {product.qualityIssues.length ? product.qualityIssues.map((issue) => issue.code).join(" · ") : "无数据质量问题"}
        </p>
        <details className="mt-3 border-t border-[#c8d9d5] pt-3 text-xs">
          <summary className="cursor-pointer text-[#607a7b]">纠正这次采集</summary>
          <form action={`/api/collection/shared-products/${product.sourceProductId}/corrections`} method="post" className="mt-2 flex gap-2">
            <input name="reason" required placeholder="填写纠错原因" className="min-w-0 flex-1 rounded-full border border-[#9db8b3] px-3 py-2" />
            <button className="rounded-full border border-[#0c7c78] px-3 py-2 text-[#075c59]">重新采集</button>
          </form>
        </details>
      </div>
    </article>
  );
}

function poolPageHref(filters: CollectionWorkspaceFilters, offset: number): string {
  const query = new URLSearchParams();
  for (const key of ["platform", "standardCategoryId", "qualityIssue", "archived"] as const) {
    const value = filters[key];
    if (value) query.set(key, value);
  }
  if (offset) query.set("offset", String(offset));
  if (filters.hintOffset) query.set("hintOffset", String(filters.hintOffset));
  return `/collection${query.size ? `?${query}` : ""}`;
}

function hintPageHref(filters: CollectionWorkspaceFilters, hintOffset: number): string {
  const query = new URLSearchParams();
  for (const key of ["platform", "standardCategoryId", "qualityIssue", "archived"] as const) {
    const value = filters[key];
    if (value) query.set(key, value);
  }
  if (filters.offset) query.set("offset", String(filters.offset));
  if (hintOffset) query.set("hintOffset", String(hintOffset));
  return `/collection${query.size ? `?${query}` : ""}`;
}

function HintDecision({
  hintId,
  decision,
  label,
}: {
  hintId: string;
  decision: "reviewed" | "ignored";
  label: string;
}) {
  return (
    <form action={`/api/collection/duplicate-hints/${hintId}`} method="post">
      <input type="hidden" name="decision" value={decision} />
      <button className="rounded-full border border-white/20 px-2 py-1 hover:bg-white/10">{label}</button>
    </form>
  );
}
