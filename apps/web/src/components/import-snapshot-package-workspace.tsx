import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
    <main className="min-h-[100dvh] bg-stone-100 px-4 py-5 text-stone-950 sm:px-7 sm:py-7 lg:px-10">
      <div className="mx-auto grid max-w-7xl gap-6 lg:grid-cols-[minmax(0,0.72fr)_minmax(0,1.28fr)]">
        <section>
          <Link
            href="/"
            className="text-sm font-medium text-amber-800 hover:text-amber-950"
          >
            ← 返回工作台
          </Link>
          <p className="mt-8 font-mono text-xs font-medium uppercase tracking-[0.18em] text-amber-700">
            Publishing service
          </p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">
            离线商品导入
          </h1>
          <p className="mt-3 max-w-lg text-sm leading-6 text-stone-600">
            导入由采集服务生成的商品快照包。文件与原图会复制到发布服务自己的存储中，之后可独立浏览和认领。
          </p>

          <Card className="mt-6 p-5">
            <form
              action="/api/imports/snapshot-packages"
              method="post"
              encType="multipart/form-data"
              className="space-y-4"
            >
              <label className="block text-sm font-medium text-stone-900" htmlFor="snapshot-package">
                商品快照包（.zip）
              </label>
              <input
                id="snapshot-package"
                name="snapshotPackage"
                type="file"
                accept="application/zip,.zip"
                required
                className="block w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm file:mr-4 file:rounded file:border-0 file:bg-amber-100 file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-amber-950 hover:file:bg-amber-200"
              />
              <p className="text-xs leading-5 text-stone-500">
                系统会校验包结构、素材引用、文件大小、SHA-256 和媒体类型；失败时不会保留部分导入。
              </p>
              <Button type="submit" className="w-full sm:w-auto">
                导入快照包
              </Button>
            </form>
            {success ? (
              <p role="status" className="mt-4 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
                快照包已导入，可在右侧查看。
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="mt-4 rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-900">
                {error}
              </p>
            ) : null}
          </Card>

          <h2 className="mt-8 text-sm font-semibold text-stone-900">已导入快照</h2>
          <nav aria-label="已导入快照" className="mt-3 space-y-2">
            {importedProducts.length === 0 ? (
              <p className="text-sm text-stone-500">尚未导入快照包。</p>
            ) : (
              importedProducts.map((product) => (
                <Link
                  key={product.importedProductId}
                  href={`/imports?importedProductId=${encodeURIComponent(product.importedProductId)}`}
                  className="block rounded-md border border-stone-200 bg-white px-3 py-3 text-sm hover:border-amber-400 hover:bg-amber-50"
                >
                  <span className="font-medium text-stone-900">
                    {product.source.platform} · {product.source.productId}
                  </span>
                  <span className="mt-1 block text-xs text-stone-500">
                    {product.mediaCount} 张原图 · schema version {product.schemaVersion}
                  </span>
                </Link>
              ))
            )}
          </nav>
        </section>

        <section aria-label="导入商品详情" className="lg:pt-14">
          {selectedProduct ? (
            <Card className="overflow-hidden p-6" data-imported-product={selectedProduct.importedProductId}>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-stone-200 pb-5">
                <div>
                  <p className="font-mono text-xs uppercase tracking-[0.16em] text-stone-500">
                    已验证商品快照
                  </p>
                  <h2 className="mt-1 text-xl font-semibold">
                    {selectedProduct.source.platform} · {selectedProduct.source.productId}
                  </h2>
                </div>
                <span className="rounded-md bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800">
                  验证通过
                </span>
              </div>
              <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-stone-500">Schema</dt>
                  <dd className="mt-1 font-medium">schema version {selectedProduct.schemaVersion}</dd>
                </div>
                <div>
                  <dt className="text-stone-500">原图</dt>
                  <dd className="mt-1 font-medium">{selectedProduct.mediaCount} 张</dd>
                </div>
                <div>
                  <dt className="text-stone-500">快照 ID</dt>
                  <dd className="mt-1 break-all font-mono text-xs">{selectedProduct.importedProductId}</dd>
                </div>
              </dl>
              <div className="mt-7 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {originalMedia.map((asset) => (
                  <a
                    key={asset.assetRef}
                    href={`/api/imported-products/${encodeURIComponent(selectedProduct.importedProductId)}/assets?ref=${encodeURIComponent(asset.assetRef)}`}
                    className="group overflow-hidden rounded-md border border-stone-200 bg-stone-50"
                  >
                    {/* Original media remains unoptimized so the browser reads the publishing service copy. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/imported-products/${encodeURIComponent(selectedProduct.importedProductId)}/assets?ref=${encodeURIComponent(asset.assetRef)}`}
                      alt={`原图：${asset.assetRef}`}
                      className="aspect-square w-full object-cover"
                    />
                    <span className="block truncate px-2 py-1.5 text-xs text-stone-600 group-hover:text-amber-900">
                      {asset.assetRef}
                    </span>
                  </a>
                ))}
              </div>
            </Card>
          ) : (
            <Card className="p-6 text-sm leading-6 text-stone-600">
              从左侧列表选择一个已导入的商品快照，查看已验证的来源、结构版本和原图。
            </Card>
          )}
        </section>
      </div>
    </main>
  );
}
