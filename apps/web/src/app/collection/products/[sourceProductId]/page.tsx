import Link from "next/link";
import { loadCollectionProduct } from "@/lib/collection-service-client";

export const dynamic = "force-dynamic";

export default async function CollectionProductPage({
  params,
}: {
  params: Promise<{ sourceProductId: string }>;
}) {
  const { sourceProductId } = await params;
  const loaded = await loadCollectionProduct(sourceProductId);
  if (!loaded) {
    return (
      <main className="min-h-[100dvh] bg-[#eaf2f0] px-5 py-12 text-[#16252b]">
        <div className="mx-auto max-w-3xl rounded-[1.8rem] border border-[#b8cfca] bg-white p-8">
          <h1 className="text-2xl font-semibold">无法读取共享商品</h1>
          <p className="mt-3 text-sm text-[#607a7b]">商品不存在，或采集服务当前不可用。</p>
          <Link href="/collection" className="mt-6 inline-block rounded-full bg-[#0c7c78] px-4 py-2 text-sm text-white">返回采集工作台</Link>
        </div>
      </main>
    );
  }

  const { product, history, comparison } = loaded;
  const snapshot = product.snapshot;
  const mediaUrl = `/api/collection/shared-products/${encodeURIComponent(product.sourceProductId)}/assets?ref=${encodeURIComponent(product.media.assetRef)}`;
  return (
    <main className="min-h-[100dvh] bg-[#eaf2f0] px-4 py-5 text-[#16252b] sm:px-7 lg:px-10">
      <div className="mx-auto max-w-[1280px]">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[#b8cfca] pb-5">
          <div>
            <Link href="/collection" className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#0c7c78]">← 采集工作台</Link>
            <h1 className="mt-3 max-w-4xl font-[Iowan_Old_Style,Songti_SC,serif] text-3xl tracking-[-0.04em] sm:text-5xl">{product.title.text}</h1>
            <p className="mt-3 font-mono text-[10px] text-[#607a7b]">{product.source.platform} / {product.source.productId} / {product.activeSnapshotId}</p>
          </div>
          <a href={`/api/collection/shared-products/${product.sourceProductId}/snapshot-package`} className="rounded-full bg-[#16252b] px-4 py-2 text-sm font-semibold text-white">导出当前快照包</a>
        </header>

        <section className="mt-6 grid gap-5 lg:grid-cols-[360px_minmax(0,1fr)]">
          <div className="overflow-hidden rounded-[1.8rem] bg-[#dceae6]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={mediaUrl} alt={`原图：${product.title.text}`} className="aspect-square size-full object-cover" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <SnapshotSection title="来源与标准类目" value={{ source: snapshot.source, standardCategoryId: snapshot.standardCategoryId, capturedAt: snapshot.capturedAt }} />
            <SnapshotSection title="采购价格" value={snapshot.purchasePrice ?? "没有可靠价格观察值"} />
            <SnapshotSection title="统一首饰属性" value={snapshot.jewelry ?? {}} />
            <SnapshotSection title="来源属性" value={snapshot.sourceAttributes ?? []} />
            <SnapshotSection title={`规格与 SKU（${product.skuCount}）`} value={snapshot.variants ?? {}} />
            <SnapshotSection title="媒体与原始证据" value={{ media: snapshot.media ?? [], evidence: snapshot.evidence ?? {} }} />
            <SnapshotSection title="数据质量问题" value={snapshot.qualityIssues ?? []} />
          </div>
        </section>

        <section className="mt-5 rounded-[1.8rem] bg-[#16252b] p-5 text-white sm:p-7">
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#77d1c9]">不可变审计链</p>
          <h2 className="mt-2 text-2xl font-semibold">历史快照与替代关系</h2>
          <div className="mt-5 space-y-2">
            {history.map((entry, index) => (
              <article key={entry.snapshotId} className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3 text-xs">
                <span className="rounded-full bg-[#0c7c78] px-2 py-1 font-mono text-[9px]">{index === 0 ? "当前" : `历史 ${index}`}</span>
                <span className="min-w-0 flex-1"><span className="block font-mono text-[10px] text-[#b9ceca]">{entry.snapshotId}</span><span className="mt-1 block">{entry.correctionReason ?? "首次采集"}</span></span>
                <span className="text-[#b9ceca]">{new Date(entry.capturedAt).toLocaleString("zh-CN")}</span>
                <a href={`/api/collection/product-snapshots/${encodeURIComponent(entry.snapshotId)}/snapshot-package`} className="rounded-full border border-white/20 px-3 py-1.5">导出</a>
              </article>
            ))}
          </div>
          {comparison ? (
            <details className="mt-5 rounded-2xl border border-[#d7a33d]/30 bg-[#d7a33d]/10 p-4">
              <summary className="cursor-pointer text-sm font-semibold text-[#f2c96f]">比较最近两版：{comparison.changedSections.length ? comparison.changedSections.join(" · ") : "没有字段变化"}</summary>
              <div className="mt-4 grid gap-3 lg:grid-cols-2">
                <SnapshotSection title={`旧版 ${comparison.fromSnapshotId}`} value={comparison.from} dark />
                <SnapshotSection title={`新版 ${comparison.toSnapshotId}`} value={comparison.to} dark />
              </div>
            </details>
          ) : null}
        </section>
      </div>
    </main>
  );
}

function SnapshotSection({
  title,
  value,
  dark = false,
}: {
  title: string;
  value: unknown;
  dark?: boolean;
}) {
  return (
    <section className={`min-w-0 rounded-2xl border p-4 ${dark ? "border-white/10 bg-black/10" : "border-[#c8d9d5] bg-[#f7fbfa]"}`}>
      <h2 className={`text-sm font-semibold ${dark ? "text-[#77d1c9]" : "text-[#075c59]"}`}>{title}</h2>
      <pre className={`mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-5 ${dark ? "text-[#dceae6]" : "text-[#4c6668]"}`}>{JSON.stringify(value, null, 2)}</pre>
    </section>
  );
}
