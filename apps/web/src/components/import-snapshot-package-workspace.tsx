import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { ImportedProductSummary } from "@/lib/publishing-service-client";

interface ImportSnapshotPackageWorkspaceProps {
  importedProducts: ImportedProductSummary[];
  selectedProduct: ImportedProductSummary | undefined;
  success?: boolean;
  error: string | undefined;
}

export function ImportSnapshotPackageWorkspace({
  importedProducts,
  selectedProduct,
  success = false,
  error,
}: ImportSnapshotPackageWorkspaceProps) {
  const originalMedia = selectedProduct?.assets.filter(
    (asset) => asset.kind === "original-media",
  ) ?? [];

  return (
    <main className="min-h-[100dvh] overflow-hidden bg-[#f9f0ed] px-4 py-5 text-[#351b35] sm:px-8 sm:py-8">
      <div className="mx-auto max-w-6xl">
        <header className="flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-3 rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#351b35]">
            <span className="grid size-10 place-items-center rounded-full border border-[#351b35] font-serif text-xl">✦</span>
            <span><span className="block font-serif text-xl italic">Lustre</span><span className="block font-mono text-[9px] uppercase tracking-[0.2em] text-[#835c71]">商品花园</span></span>
          </Link>
          <p className="hidden font-mono text-[10px] uppercase tracking-[0.18em] text-[#835c71] sm:block">发布服务 · 本地私有部署</p>
        </header>

        <section className="mt-8 grid gap-6 lg:grid-cols-[0.84fr_1.16fr]">
          <aside className="flex min-h-full flex-col rounded-[2.5rem] bg-[#351b35] p-6 text-[#fff0e7] sm:p-8">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-[#ffc8b4]">商品导入</p>
              <h1 className="mt-5 font-serif text-5xl leading-[0.9] sm:text-6xl">让一件商品，先有自己的位置。</h1>
              <p className="mt-5 text-sm leading-6 text-[#efd6d5]">导入后，原图和商品快照会保存在发布服务中。采集服务离线时，仍能继续查看和认领。</p>
            </div>

            <form action="/api/imports/snapshot-packages" method="post" encType="multipart/form-data" className="mt-8 rounded-[1.6rem] bg-[#fff0e7] p-5 text-[#351b35]">
              <label htmlFor="snapshot-package" className="font-mono text-[10px] uppercase tracking-[0.18em]">种下一件商品快照</label>
              <input id="snapshot-package" name="snapshotPackage" type="file" accept="application/zip,.zip" required className="mt-4 block w-full rounded-lg border border-[#351b35]/25 bg-white px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-[#ffc8b4] file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-[#351b35]" />
              <p className="mt-3 text-xs leading-5 text-[#835c71]">系统会校验结构、素材引用、大小、SHA-256 和媒体类型。验证失败不会留下半成品。</p>
              <Button type="submit" className="mt-5 w-full bg-[#c24b61] text-white hover:bg-[#a93750]">导入快照包 →</Button>
            </form>

            {success ? <p role="status" className="mt-4 rounded-xl bg-[#b9d59f] px-4 py-3 text-sm text-[#244332]">快照包已导入，可以在右侧查看。</p> : null}
            {error ? <p role="alert" className="mt-4 rounded-xl bg-[#ffc8b4] px-4 py-3 text-sm text-[#7b283a]">{error}</p> : null}

            <div className="mt-8 border-t border-white/15 pt-5">
              <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#ffc8b4]">已导入 {importedProducts.length} 件</p>
              <nav aria-label="已导入快照" className="mt-3 max-h-52 space-y-2 overflow-auto pr-1">
                {importedProducts.length === 0 ? <p className="text-sm text-[#efd6d5]">还没有商品快照，先导入第一件。</p> : importedProducts.map((product) => <Link key={product.importedProductId} href={`/imports?importedProductId=${encodeURIComponent(product.importedProductId)}`} className={`block rounded-xl border px-3 py-3 text-sm transition-colors ${product.importedProductId === selectedProduct?.importedProductId ? "border-[#ffc8b4] bg-white/15" : "border-white/10 hover:bg-white/10"}`}><span className="block font-medium">{product.source.platform} · {product.source.productId}</span><span className="mt-1 block font-mono text-[10px] text-[#efd6d5]">{product.mediaCount} 张原图 · v{product.schemaVersion}</span></Link>)}
              </nav>
            </div>
          </aside>

          {selectedProduct ? <article className="relative min-h-[600px] overflow-hidden rounded-[2.5rem] bg-[#c24b61] p-6 text-[#fff0e7] sm:p-8" data-imported-product={selectedProduct.importedProductId}>
            <span aria-hidden="true" className="import-lustre-orb absolute -right-14 -top-14 size-64 rounded-full bg-[#ffd5b7]/50" />
            <span aria-hidden="true" className="import-lustre-petal absolute bottom-28 left-[42%] size-20 rotate-45 rounded-[1.8rem] bg-[#d99582]" />
            <div className="relative flex flex-wrap items-start justify-between gap-4"><div><p className="font-mono text-[10px] uppercase tracking-[0.22em] text-[#ffd5b7]">当前商品 · 已验证快照</p><h2 className="mt-3 max-w-lg text-3xl font-semibold tracking-[-0.04em] sm:text-4xl">{selectedProduct.source.platform} · {selectedProduct.source.productId}</h2></div><span className="rounded-full bg-[#b9d59f] px-3 py-1.5 text-xs font-medium text-[#244332]">验证通过</span></div>
            <div className="relative mt-9 grid gap-3 sm:grid-cols-[1.2fr_0.8fr]">
              <div className="grid min-h-72 grid-cols-2 gap-3 rounded-[1.8rem] bg-[#fff0e7] p-4">
                {originalMedia.slice(0, 4).map((asset, index) => <a key={asset.assetRef} href={`/api/imported-products/${encodeURIComponent(selectedProduct.importedProductId)}/assets?ref=${encodeURIComponent(asset.assetRef)}`} className={`group relative overflow-hidden rounded-2xl bg-[#f4d0c4] ${index === 0 ? "row-span-2" : ""}`}>
                  {/* Original media stays unoptimized so it is read from the publishing-service copy. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/imported-products/${encodeURIComponent(selectedProduct.importedProductId)}/assets?ref=${encodeURIComponent(asset.assetRef)}`} alt={`原图：${asset.assetRef}`} className="size-full object-cover transition-transform duration-500 group-hover:scale-105" />
                  <span className="absolute bottom-2 left-2 max-w-[calc(100%-1rem)] truncate rounded-full bg-[#351b35]/85 px-2 py-1 font-mono text-[9px] text-white">原图 {index + 1}</span>
                </a>)}
                {originalMedia.length === 0 ? <div className="col-span-2 grid place-items-center rounded-2xl border border-dashed border-[#351b35]/25 p-6 text-center text-sm text-[#835c71]">这个快照没有可展示的原图。</div> : null}
              </div>
              <dl className="rounded-[1.8rem] bg-[#351b35] p-5 text-sm"><Detail label="Schema" value={`version ${selectedProduct.schemaVersion}`} /><Detail label="原图" value={`${selectedProduct.mediaCount} 张`} /><Detail label="快照 ID" value={selectedProduct.importedProductId} mono /><Detail label="下一步" value="确认分类" accent /></dl>
            </div>
            <div className="relative mt-7 rounded-2xl border border-white/25 px-5 py-4 text-sm leading-6 text-[#fff0e7]">这份商品已拥有独立的原图和结构副本。下一步确认商品分类后，才会生成各平台、各店铺独立的发布草稿。</div>
          </article> : <EmptyGarden />}
        </section>
      </div>
    </main>
  );
}

function Detail({ label, value, mono = false, accent = false }: { label: string; value: string; mono?: boolean; accent?: boolean }) {
  return <div className="border-b border-white/15 py-4 first:pt-0 last:border-b-0 last:pb-0"><dt className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#efd6d5]">{label}</dt><dd className={`mt-1 break-all ${mono ? "font-mono text-xs" : "font-medium"} ${accent ? "text-[#b9d59f]" : ""}`}>{value}</dd></div>;
}

function EmptyGarden() {
  return <section aria-label="导入商品详情" className="relative grid min-h-[600px] place-items-center overflow-hidden rounded-[2.5rem] bg-[#b9d59f] p-8 text-center"><span aria-hidden="true" className="import-lustre-orb absolute -left-14 -top-14 size-64 rounded-full bg-[#eff0a4]" /><span aria-hidden="true" className="import-lustre-petal absolute bottom-20 right-24 size-28 rotate-45 rounded-[2rem] bg-[#e47a55]" /><div className="relative max-w-md"><p className="font-mono text-[10px] uppercase tracking-[0.24em] text-[#52735a]">等待第一份档案</p><h2 className="mt-5 text-4xl font-semibold leading-tight tracking-[-0.05em]">先导入一件商品，让它在这里生根。</h2><p className="mt-5 text-sm leading-6 text-[#52735a]">导入完成后，你会在这里看到已验证的商品来源、媒体和下一步处理方向。</p></div></section>;
}
