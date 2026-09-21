import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PlatformProductClaimForm, PlatformProductPool } from "@/components/platform-product-pool";
import { loadCollectionProduct } from "@/lib/collection-service-client";
import { loadPublishingWorkspace } from "@/lib/publishing-service-client";

export const dynamic = "force-dynamic";

type DraftSearchParams = { success?: string; error?: string; platform?: string };

export default async function PublishingDraftsPage({
  searchParams,
}: {
  searchParams?: Promise<DraftSearchParams>;
} = {}) {
  const params = await (searchParams ?? Promise.resolve<DraftSearchParams>({}));
  const data = await loadPublishingWorkspace();
  const platforms = [...new Set([
    ...data.stores.map((store) => store.platform),
    ...data.platformProducts.map((product) => product.platform),
    "shein-us-marketplace",
  ])];
  const selectedPlatform = platforms.includes(params.platform ?? "")
    ? params.platform!
    : platforms[0] ?? "shein-us-marketplace";
  const platformStores = data.stores.filter((store) => store.platform === selectedPlatform);
  const sourceById = new Map(data.products.map((product) => [product.sourceProductId, product]));
  const missingSourceIds = [...new Set(data.platformProducts
    .filter((product) => product.platform === selectedPlatform && !sourceById.has(product.sourceProductId))
    .map((product) => product.sourceProductId))];
  for (let offset = 0; offset < missingSourceIds.length; offset += 4) {
    await Promise.all(missingSourceIds.slice(offset, offset + 4).map(async (sourceProductId) => {
      try {
        const loaded = await loadCollectionProduct(sourceProductId);
        if (loaded) sourceById.set(sourceProductId, loaded.product);
      } catch {
        // Keep the claimed row visible when its source service cannot provide details.
      }
    }));
  }
  const platformProducts = data.platformProducts.filter((product) => product.platform === selectedPlatform).map((product) => {
    const sourceSummary = sourceById.get(product.sourceProductId);
    return {
      ...product,
      ...(sourceSummary ? { sourceSummary: {
        source: sourceSummary.source,
        ...(sourceSummary.purchasePrice ? { purchasePrice: sourceSummary.purchasePrice } : {}),
      } } : {}),
    };
  });
  const claimedSourceIds = new Set(platformProducts.map((product) => product.sourceProductId));
  const claimableProducts = data.products.filter((product) => !claimedSourceIds.has(product.sourceProductId));

  return <main className="garden-page min-h-[100dvh] bg-[var(--background)] text-[var(--garden-plum)]">
    <div className="mx-auto max-w-[1480px] px-4 py-5 sm:px-7 lg:px-10">
      <header className="flex flex-col gap-5 border-b border-[var(--garden-border)] pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="garden-caption font-medium text-[var(--garden-rose)]">商品发布</p>
          <h1 className="mt-3 text-4xl font-semibold leading-none tracking-[-0.045em] sm:text-5xl">发布草稿</h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-[var(--garden-muted)]">管理商品草稿与店铺发布。</p>
        </div>
        {data.available ? <form method="get" className="flex w-full items-end gap-2 lg:w-auto">
          <label className="garden-caption min-w-0 flex-1 font-medium text-[var(--garden-muted)] lg:w-72">当前平台
            <select name="platform" defaultValue={selectedPlatform} className="mt-2 block min-h-10 w-full rounded-xl border border-[var(--garden-border-strong)] bg-[var(--garden-surface)] px-3 py-2.5 font-sans text-sm text-[var(--garden-plum)] outline-none focus:border-[var(--garden-rose)] focus:ring-2 focus:ring-[var(--garden-rose)]/20">
              {platforms.map((platform) => <option key={platform} value={platform}>{platformLabel(platform)}</option>)}
            </select>
          </label>
          <Button variant="outline" className="shrink-0 text-xs">切换</Button>
        </form> : null}
      </header>

      {params.success ? <p role="status" className="garden-caption mt-5 rounded-xl border border-[var(--garden-leaf)] bg-[var(--garden-leaf)]/25 px-4 py-3 text-[var(--garden-leaf-ink)]">{params.success}</p> : null}
      {params.error ? <p role="alert" className="garden-caption mt-5 rounded-xl border border-[var(--garden-peach)] bg-[var(--garden-cream)] px-4 py-3 text-[var(--garden-plum)]">{params.error}</p> : null}

      {!data.available ? (
        <Card className="mt-6 p-6">
          <h2 className="garden-heading text-2xl font-semibold">发布草稿暂不可用</h2>
          <p className="mt-2 text-sm text-[var(--garden-muted)]">启动 publishing-service 后刷新本页。</p>
        </Card>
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
