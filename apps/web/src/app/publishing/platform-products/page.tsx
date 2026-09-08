import { PlatformProductClaimForm, PlatformProductPool } from "@/components/platform-product-pool";
import { loadPublishingWorkspace } from "@/lib/publishing-service-client";

export const dynamic = "force-dynamic";

export default async function PlatformProductsPage({
  searchParams,
}: {
  searchParams?: Promise<{ success?: string; error?: string; platform?: string }>;
} = {}) {
  const params = await (searchParams ?? Promise.resolve<{ success?: string; error?: string; platform?: string }>({}));
  const data = await loadPublishingWorkspace();
  const platforms = [...new Set([
    ...data.stores.map((store) => store.platform),
    ...data.platformProducts.map((product) => product.platform),
    "shein-us-marketplace",
  ])];
  const selectedPlatform = platforms.includes(params.platform ?? "")
    ? params.platform!
    : platforms[0] ?? "shein-us-marketplace";
  const platformProducts = data.platformProducts.filter((product) => product.platform === selectedPlatform);
  const platformStores = data.stores.filter((store) => store.platform === selectedPlatform);
  const claimedSourceIds = new Set(platformProducts.map((product) => product.sourceProductId));
  const claimableProducts = data.products.filter((product) => !claimedSourceIds.has(product.sourceProductId));

  return <main className="garden-page min-h-[100dvh] bg-[#f9f0ed] text-[#351b35]">
    <div className="mx-auto max-w-[1480px] px-4 py-5 sm:px-7 lg:px-10">
      <header className="flex flex-col gap-5 border-b border-[#e2cfd0] pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-xs font-medium text-[#c24b61]">发布商品</p>
          <h1 className="mt-3 !font-sans text-4xl font-semibold leading-none tracking-[-0.045em] sm:text-5xl">平台商品池</h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-[#835c71]">管理已领取商品的通用内容，再派发到同平台店铺生成独立草稿。</p>
        </div>
        {data.available ? <form method="get" className="flex w-full items-end gap-2 lg:w-auto">
          <label className="min-w-0 flex-1 text-xs font-medium lg:w-72">当前平台
            <select name="platform" defaultValue={selectedPlatform} className="mt-2 block min-h-10 w-full rounded-xl border border-[#cbaeb5] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#c24b61] focus:ring-2 focus:ring-[#c24b61]/20">
              {platforms.map((platform) => <option key={platform} value={platform}>{platformLabel(platform)}</option>)}
            </select>
          </label>
          <button className="min-h-10 whitespace-nowrap rounded-full border border-[#cbaeb5] bg-white px-4 py-2.5 text-xs font-semibold transition-colors hover:bg-[#fff0e7] active:translate-y-px">切换</button>
        </form> : null}
      </header>

      {params.success ? <p role="status" className="mt-5 rounded-xl border border-[#c24b61]/30 bg-white px-4 py-3 text-sm text-[#7b283a]">{params.success}</p> : null}
      {params.error ? <p role="alert" className="mt-5 rounded-xl border border-[#e47a55]/40 bg-white px-4 py-3 text-sm text-[#7b283a]">{params.error}</p> : null}

      {!data.available ? (
        <section className="mt-6 rounded-2xl border border-[#e47a55]/40 bg-white p-6">
          <h2 className="text-xl font-semibold">平台商品池暂不可用</h2>
          <p className="mt-2 text-sm text-[#835c71]">启动 publishing-service 后刷新本页。</p>
        </section>
      ) : <>
        <PlatformProductPool products={platformProducts} stores={platformStores} selectedPlatform={selectedPlatform} />
        <PlatformProductClaimForm
          products={claimableProducts.map((product) => {
            const imageResourceRef = product.resources.find((resource) => resource.kind === "image")?.resourceRef;
            return {
              sourceProductId: product.sourceProductId,
              sourcePlatform: product.source.platform,
              sourceProductCode: product.source.productId,
              title: product.title.text,
              ...(imageResourceRef ? { imageResourceRef } : {}),
            };
          })}
          selectedPlatform={selectedPlatform}
        />
      </>}
    </div>
  </main>;
}

function platformLabel(platform: string) {
  return platform === "shein-us-marketplace" ? "SHEIN US Marketplace" : platform;
}
