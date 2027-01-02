import { PublishingCenterSubnav } from "@/components/navigation/domain-subnav";
import { AlertBanner } from "@/components/ui/alert-banner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { compactSelectControlClass } from "@/components/ui/form-field";
import { PageShell } from "@/components/ui/page-shell";
import {
  PlatformProductClaimTrigger,
  PlatformProductPool,
} from "@/components/platform-product-pool";
import type { DraftFilter } from "@/components/publishing/platform-product-pool-types";
import { loadPublishingDraftList } from "@/lib/publishing-service-client";

export const dynamic = "force-dynamic";

type DraftSearchParams = { success?: string; error?: string; platform?: string; filter?: string };

const validDraftFilters = new Set<DraftFilter>(["all", "ready", "published", "needs_input"]);

export default async function PublishingDraftsPage({
  searchParams,
}: {
  searchParams?: Promise<DraftSearchParams>;
}) {
  const params = await (searchParams ?? Promise.resolve<DraftSearchParams>({}));
  const initialFilter = params.filter && validDraftFilters.has(params.filter as DraftFilter)
    ? (params.filter as DraftFilter)
    : undefined;
  const data = await loadPublishingDraftList(params.platform);
  const { platforms, selectedPlatform, stores, platformProducts, claimableProducts } = data;

  const banners = (
    <>
      {params.success ? <AlertBanner tone="success">{params.success}</AlertBanner> : null}
      {params.error ? <AlertBanner tone="danger">{params.error}</AlertBanner> : null}
    </>
  );

  return (
    <PageShell
      eyebrow="发布与履约"
      title="发布草稿"
      description="统一准备目标平台商品资料，完善后按需选择店铺发起发布。"
      subnav={<PublishingCenterSubnav />}
      actions={
        data.available ? (
          <>
            <form method="get" className="flex items-center gap-1.5">
              <select
                name="platform"
                aria-label="当前平台"
                defaultValue={selectedPlatform}
                className={`${compactSelectControlClass} min-w-48`}
              >
                {platforms.map((platform) => (
                  <option key={platform} value={platform}>{platformLabel(platform)}</option>
                ))}
              </select>
              <Button variant="outline" size="sm" type="submit" className="shrink-0">
                切换
              </Button>
            </form>
            <PlatformProductClaimTrigger
              products={claimableProducts}
              selectedPlatform={selectedPlatform}
            />
          </>
        ) : undefined
      }
      banner={params.success || params.error ? banners : undefined}
    >
      {!data.available ? (
        <Card className="p-6">
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">发布草稿暂不可用</h2>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">启动 publishing-service 后刷新本页。</p>
        </Card>
      ) : (
        <PlatformProductPool
          products={platformProducts}
          stores={stores}
          selectedPlatform={selectedPlatform}
          claimableProducts={claimableProducts}
          {...(initialFilter ? { initialFilter } : {})}
        />
      )}
    </PageShell>
  );
}

function platformLabel(platform: string) {
  return platform === "shein-us-marketplace" ? "SHEIN US Marketplace" : platform;
}
