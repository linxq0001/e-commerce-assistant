import Link from "next/link";
import { AlertBanner } from "@/components/ui/alert-banner";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  PlatformProductSpecSelector,
  type SkcImageGroup,
  type SourcePackageInfo,
} from "@/components/platform-product-spec-selector";
import { formatDate, platformLabel } from "@/components/publishing-ui-labels";
import { loadCollectionProduct, type SharedProductDetails } from "@/lib/collection-service-client";
import * as publishingServiceClient from "@/lib/publishing-service-client";
import type { PlatformProduct } from "@/lib/publishing-service-client";

export const dynamic = "force-dynamic";

export default async function PlatformDraftEditPage({
  params,
  searchParams,
}: {
  params: Promise<{ draftId: string }>;
  searchParams?: Promise<{ success?: string; error?: string }>;
}) {
  const [{ draftId }, query] = await Promise.all([
    params,
    searchParams ?? Promise.resolve<{ success?: string; error?: string }>({}),
  ]);
  const platformProduct = await publishingServiceClient.loadPlatformProduct(draftId);
  if (!platformProduct) return <UnavailableDraft />;

  const loadStores = () =>
    "loadPublishingStoreOptions" in publishingServiceClient
      && typeof publishingServiceClient.loadPublishingStoreOptions === "function"
      ? publishingServiceClient.loadPublishingStoreOptions()
      : Promise.resolve([]);
  const [loaded, allStores] = await Promise.all([
    loadCollectionProduct(platformProduct.sourceProductId),
    loadStores(),
  ]);
  if (!loaded) return <UnavailableDraft message="草稿存在，但暂时无法读取对应的 1688 来源商品。" />;

  const title = platformProduct.content.title?.value
    || platformProduct.content.sourceTitle
    || loaded.product.title.text;
  const sourceCategoryLabel = loaded.product.source.sourceCategory?.path?.join(" > ")
    || loaded.product.source.sourceCategory?.name;
  const platformStores = allStores.filter((store) => store.platform === platformProduct.platform);
  const imageGroups = buildSkcImageGroups(loaded.product, platformProduct);
  const unassignedImages = buildUnassignedCollectedImages(loaded.product, platformProduct);
  const imageClassification = platformProduct.content.mediaClassification;
  const heroImageUrl = primaryProductImageUrl(loaded.product, imageGroups);

  return (
    <main className="min-h-[calc(100dvh-3rem)] bg-[var(--bg-canvas)] px-4 py-4 text-[var(--text-primary)] sm:px-6 lg:px-7">
      <div className="mx-auto max-w-[1200px]">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <Link
            href="/publishing/drafts"
            className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--accent-brand)]"
          >
            ← 返回发布草稿
          </Link>
          <Link
            href={`/collection/products/${encodeURIComponent(platformProduct.sourceProductId)}`}
            className="font-medium text-[var(--accent-brand)] hover:underline"
          >
            查看采集商品 ↗
          </Link>
        </div>

        <header className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)] sm:px-5">
          <div className="flex items-start gap-4">
            {heroImageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={heroImageUrl}
                alt=""
                className="size-16 shrink-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] object-cover"
              />
            ) : (
              <span
                aria-hidden="true"
                className="grid size-16 shrink-0 place-items-center rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] text-xs text-[var(--text-subtle)]"
              >
                暂无图
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-[var(--accent-brand)]">完善发布草稿</span>
                <span className="text-[var(--border-strong)]" aria-hidden="true">·</span>
                <span className="font-medium text-[var(--text-secondary)]">{platformLabel(platformProduct.platform)}</span>
                <span className="rounded-md border border-[var(--border-cell)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono tabular-nums text-[var(--text-secondary)]">
                  草稿版本 {`v${platformProduct.version ?? 1}`}
                </span>
              </div>
              <h1 className="mt-1 line-clamp-1 text-lg font-bold tracking-tight text-[var(--text-primary)] sm:text-xl">
                {title}
              </h1>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-muted)]">
                <span>
                  来源商品 <strong className="font-mono font-semibold tabular-nums text-[var(--text-secondary)]">{collectedProductCode(loaded.product)}</strong>
                </span>
                {sourceCategoryLabel ? (
                  <>
                    <span className="text-[var(--border-strong)]" aria-hidden="true">·</span>
                    <span>1688 类目 {sourceCategoryLabel}</span>
                  </>
                ) : null}
                {platformProduct.revisionCreatedAt ? (
                  <>
                    <span className="text-[var(--border-strong)]" aria-hidden="true">·</span>
                    <span>最近修订 {formatDate(platformProduct.revisionCreatedAt)}</span>
                  </>
                ) : null}
              </div>
            </div>
          </div>
        </header>

        {query.success || query.error ? (
          <div className="mt-3 space-y-2">
            {query.success ? <AlertBanner tone="success">{query.success}</AlertBanner> : null}
            {query.error ? <AlertBanner tone="danger">{query.error}</AlertBanner> : null}
          </div>
        ) : null}

        {imageClassification?.status === "pending" || imageClassification?.status === "failed" ? (
          <div className="mt-3">
            {imageClassification.status === "pending" ? (
              <AlertBanner tone="info">正在按颜色整理来源图片。分组完成后，刷新页面可查看结果。</AlertBanner>
            ) : (
              <AlertBanner tone="warning">来源图片自动分色失败。已归类的图片仍可查看，原图可在「查看采集商品」中核对。</AlertBanner>
            )}
          </div>
        ) : null}

        <div className="mt-5">
          <PlatformProductSpecSelector
            platformProduct={platformProduct}
            variants={loaded.product.variants}
            imageGroups={imageGroups}
            unassignedImages={unassignedImages}
            sourceEvidence={{
              productCode: collectedProductCode(loaded.product),
              sourceTitle: loaded.product.title.text,
              ...(loaded.product.source.canonicalUrl ? { canonicalUrl: loaded.product.source.canonicalUrl } : {}),
              ...(sourceCategoryLabel ? { categoryLabel: sourceCategoryLabel } : {}),
              purchasePrice: loaded.product.purchasePrice?.money ?? null,
              attributes: loaded.product.attributes,
            }}
            sourcePackage={sourcePackageInfo(platformProduct, loaded.product)}
            stores={platformStores}
            returnPath={`/publishing/drafts/${encodeURIComponent(draftId)}`}
          />
        </div>
      </div>
    </main>
  );
}

function primaryProductImageUrl(
  product: SharedProductDetails,
  imageGroups: SkcImageGroup[],
): string | undefined {
  const mainResource = product.resources.find((item) => item.kind === "image" && item.role === "main")
    ?? product.resources.find((item) => item.kind === "image");
  if (mainResource) {
    return `/api/collection/shared-products/${encodeURIComponent(product.sourceProductId)}/assets?ref=${encodeURIComponent(mainResource.resourceRef)}`;
  }
  return imageGroups[0]?.images[0]?.src;
}

function collectedProductCode(product: SharedProductDetails): string {
  return product.source.productId;
}

function isBroochSharedProduct(product: SharedProductDetails): boolean {
  if (product.standardCategoryId?.startsWith("women-accessories")) return true;
  const categoryText = [
    product.source.sourceCategory?.name ?? "",
    ...(product.source.sourceCategory?.path ?? []),
  ].join(" ");
  const keyword = /(?:女士胸针|胸针|胸花|领针|防走光胸针|防走光扣|丝巾扣|brooch(?:es)?|lapel[\s-]?pins?|enamel[\s-]?pins?|collar[\s-]?pins?|scarf[\s-]?pins?|badge[\s-]?pins?|breastpins?|corsages?)/i;
  if (keyword.test(categoryText)) return true;
  const titleWithoutGift = (product.title.text ?? "").replace(/(?:赠送|附赠|送|赠|搭配|配|含|带)(?:胸针|胸花|别针)/g, "");
  return keyword.test(titleWithoutGift);
}

/**
 * 包装信息优先用草稿里存下来的商品级数据（可能被人工改过），
 * 旧草稿没有这个字段时退回来源商品的采集值；长宽高不全就整组按系统默认显示。
 */
function sourcePackageInfo(
  platformProduct: PlatformProduct,
  product: SharedProductDetails,
): SourcePackageInfo {
  const draft = platformProduct.content.package;
  const collected = product.package;
  const isBrooch = isBroochSharedProduct(product);
  const sides = draft?.dimensionsCm ?? collected?.dimensionsCm;
  const dimensionsCm = sides
    && [sides.length, sides.width, sides.height].every((side) => typeof side === "number")
    ? { length: sides.length!, width: sides.width!, height: sides.height! }
    : isBrooch
      ? { length: 10, width: 10, height: 5 }
      : undefined;
  const weightGrams = draft?.weightGrams ?? collected?.weightGrams ?? (isBrooch ? 10 : undefined);
  const volumeCubicCm = draft?.volumeCubicCm ?? collected?.volumeCubicCm ?? (isBrooch ? 500 : undefined);
  const weightSource = draft?.weightSource ?? (draft?.weightGrams === undefined && collected?.weightGrams === undefined && isBrooch ? "generated" : undefined);
  const dimensionsSource = draft?.dimensionsSource ?? (!sides && isBrooch ? "generated" : undefined);
  return {
    ...(weightGrams === undefined ? {} : { weightGrams }),
    ...(dimensionsCm ? { dimensionsCm } : {}),
    ...(volumeCubicCm === undefined ? {} : { volumeCubicCm }),
    ...(weightSource ? { weightSource } : {}),
    ...(dimensionsSource ? { dimensionsSource } : {}),
  };
}

function buildSkcImageGroups(product: SharedProductDetails, platformProduct: PlatformProduct): SkcImageGroup[] {
  const labels = new Map(product.variants.axes.flatMap((axis) =>
    axis.values.map((value) => [value.valueId, value.label] as const),
  ));
  const resources = new Map(product.resources.map((resource) => [resource.resourceId, resource]));
  const generatedByColor = new Map((platformProduct.content.generatedSkcMedia?.colors ?? []).map((entry) => [
    entry.colorValueId,
    entry,
  ]));
  const groups = new Map<string, SkcImageGroup>();
  const ensureGroup = (skcId: string): SkcImageGroup => {
    const existing = groups.get(skcId);
    if (existing) return existing;
    const generated = generatedByColor.get(skcId);
    const created: SkcImageGroup = {
      skcId,
      label: labels.get(skcId) ?? skcId,
      images: [],
      ...(generated?.square?.assetRef ? {
        generatedSquareSrc: `/api/publishing/platform-drafts/${encodeURIComponent(platformProduct.platformProductId)}/generated-media?colorValueId=${encodeURIComponent(skcId)}&slot=square`,
      } : {}),
      ...(generated?.swatch?.assetRef ? {
        generatedSwatchSrc: `/api/publishing/platform-drafts/${encodeURIComponent(platformProduct.platformProductId)}/generated-media?colorValueId=${encodeURIComponent(skcId)}&slot=swatch&v=${encodeURIComponent(generated.swatch.color ?? generated.swatch.assetRef)}`,
      } : {}),
      ...(generated?.swatch?.color ? { generatedSwatchColor: generated.swatch.color } : {}),
    };
    groups.set(skcId, created);
    return created;
  };

  for (const media of platformProduct.content.media ?? []) {
    if (!media.sourceResourceId) continue;
    const isManual = media.sourceResourceId.startsWith("manual-detail:")
      || media.sourceAssetRef?.startsWith("platform-draft-media/") === true;
    const isAiGenerated = media.sourceResourceId.startsWith("ai-gen:");
    if (isManual || isAiGenerated) {
      const skcId = media.colorValueId;
      if (!skcId) continue;
      const group = ensureGroup(skcId);
      if (!group.images.some((image) => image.sourceResourceId === media.sourceResourceId)) {
        group.images.push({
          sourceResourceId: media.sourceResourceId,
          src: `/api/publishing/platform-drafts/${encodeURIComponent(platformProduct.platformProductId)}/media/${encodeURIComponent(media.sourceResourceId)}`,
          ...(media.sourceRole === "detail" ? { isDetail: true } : {}),
          ...(isManual ? { isManual: true } : {}),
          ...(isAiGenerated ? { isAiGenerated: true } : {}),
        });
      }
      continue;
    }
    const resource = resources.get(media.sourceResourceId);
    if (!resource || resource.kind !== "image") continue;
    const skcId = media.colorValueId ?? resource.skcId;
    if (!skcId) continue;
    const group = ensureGroup(skcId);
    if (!group.images.some((image) => image.sourceResourceId === media.sourceResourceId)) {
      group.images.push({
        sourceResourceId: media.sourceResourceId,
        src: `/api/collection/shared-products/${encodeURIComponent(product.sourceProductId)}/assets?ref=${encodeURIComponent(resource.resourceRef)}`,
        ...(media.sourceRole === "detail" ? { isDetail: true } : {}),
      });
    }
  }
  const colorAxisCode = platformProduct.content.mediaClassification?.colorAxisCode;
  const colorAxis = product.variants.axes.find((axis) =>
    (colorAxisCode && axis.code === colorAxisCode)
    || axis.code === "color"
    || /颜色|color|colour/i.test(axis.name ?? axis.code),
  );
  if (colorAxis) {
    for (const value of colorAxis.values) {
      ensureGroup(value.valueId);
    }
  }
  return [...groups.values()];
}

function buildUnassignedCollectedImages(
  product: SharedProductDetails,
  platformProduct: PlatformProduct,
): SkcImageGroup["images"] {
  const resources = new Map(product.resources.map((resource) => [resource.resourceId, resource]));
  const seen = new Set<string>();
  const items: SkcImageGroup["images"] = [];
  for (const media of platformProduct.content.media ?? []) {
    if (media.colorValueId) continue;
    const id = media.sourceResourceId;
    if (!id || id.includes(":pad-") || seen.has(id)) continue;
    const resource = resources.get(id);
    if (!resource || resource.kind !== "image") continue;
    seen.add(id);
    items.push({
      sourceResourceId: id,
      src: `/api/collection/shared-products/${encodeURIComponent(product.sourceProductId)}/assets?ref=${encodeURIComponent(resource.resourceRef)}`,
      ...(media.sourceRole === "detail" ? { isDetail: true } : {}),
    });
  }
  return items;
}

function UnavailableDraft({ message = "草稿不存在，或发布服务当前不可用。" }: { message?: string }) {
  return (
    <main className="min-h-[calc(100dvh-3rem)] bg-[var(--bg-canvas)] px-5 py-10 text-[var(--text-primary)]">
      <Card className="mx-auto max-w-3xl p-8">
        <h1 className="text-2xl font-semibold">无法读取发布草稿</h1>
        <p className="mt-3 text-sm text-[var(--text-secondary)]">{message}</p>
        <Link href="/publishing/drafts" prefetch={false} className={`${buttonVariants({ variant: "primary" })} mt-6`}>
          返回发布草稿
        </Link>
      </Card>
    </main>
  );
}
