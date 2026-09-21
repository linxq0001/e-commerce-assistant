import Link from "next/link";
import {
  PlatformProductSpecSelector,
  type SkcImageGroup,
  type SourcePackageInfo,
} from "@/components/platform-product-spec-selector";
import { formatDate, platformLabel } from "@/components/publishing-ui-labels";
import { loadCollectionProduct, type SharedProductDetails } from "@/lib/collection-service-client";
import { draftSections } from "@/lib/draft-sections";
import { loadPlatformProduct, type PlatformProduct } from "@/lib/publishing-service-client";

export const dynamic = "force-dynamic";

export default async function PlatformDraftEditPage({
  params,
}: {
  params: Promise<{ draftId: string }>;
}) {
  const { draftId } = await params;
  const platformProduct = await loadPlatformProduct(draftId);
  if (!platformProduct) return <UnavailableDraft />;

  const loaded = await loadCollectionProduct(platformProduct.sourceProductId);
  if (!loaded) return <UnavailableDraft message="草稿存在，但暂时无法读取对应的 1688 来源商品。" />;

  const title = platformProduct.content.title?.value
    || platformProduct.content.sourceTitle
    || loaded.product.title.text;
  const sourceCategoryLabel = loaded.product.source.sourceCategory?.path?.join(" > ")
    || loaded.product.source.sourceCategory?.name;

  return <main className="garden-page min-h-[100dvh] bg-[var(--background)] px-4 py-7 text-[var(--garden-plum)] sm:px-7 sm:py-10 lg:px-10">
    <div className="mx-auto max-w-[1180px]">
      <header className="border-b border-[var(--garden-border)] pb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link href="/publishing/drafts" className="garden-caption font-medium text-[var(--garden-rose)]">← 返回发布草稿</Link>
          <Link
            href={`/collection/products/${encodeURIComponent(platformProduct.sourceProductId)}`}
            className="garden-caption text-[var(--garden-muted)] underline underline-offset-4 hover:text-[var(--garden-plum)]"
          >查看采集商品 ↗</Link>
        </div>

        <div className="mt-6 flex flex-wrap items-end justify-between gap-x-10 gap-y-6">
          <div className="min-w-0 max-w-3xl">
            <p className="garden-caption font-medium text-[var(--garden-rose)]">发布商品</p>
            <h1 className="mt-3 text-4xl font-semibold leading-none tracking-[-0.045em] sm:text-5xl">完善发布草稿</h1>
            <p className="mt-4 text-sm leading-6 text-[var(--garden-muted)]">{title}</p>
          </div>
          <dl className="flex flex-wrap gap-x-8 gap-y-3">
            <Meta label="来源商品" value={collectedProductCode(loaded.product)} />
            <Meta label="目标平台" value={platformLabel(platformProduct.platform)} />
            <Meta label="草稿版本" value={`v${platformProduct.version ?? 1}`} />
            {platformProduct.revisionCreatedAt
              ? <Meta label="最近修订" value={formatDate(platformProduct.revisionCreatedAt)} />
              : null}
          </dl>
        </div>
      </header>

      <div className="mt-8 grid gap-8 lg:grid-cols-[12.5rem_minmax(0,1fr)]">
        <nav aria-label="草稿章节" className="hidden lg:block">
          <ol className="sticky top-8 space-y-px border-l border-[var(--garden-border)]">
            {draftSections.map((section, index) => <li key={section.id}>
              <a
                href={`#${section.id}`}
                className="-ml-px flex items-baseline gap-2 border-l-2 border-transparent py-2 pl-4 text-sm text-[var(--garden-muted)] transition-colors hover:border-[var(--garden-rose)] hover:text-[var(--garden-plum)]"
              >
                <span className="garden-caption text-[var(--garden-border-strong)]">{String(index + 1).padStart(2, "0")}</span>
                {section.label}
              </a>
            </li>)}
          </ol>
        </nav>

        <PlatformProductSpecSelector
          platformProduct={platformProduct}
          variants={loaded.product.variants}
          imageGroups={buildSkcImageGroups(loaded.product, platformProduct)}
          sourceEvidence={{
            productCode: collectedProductCode(loaded.product),
            ...(sourceCategoryLabel ? { categoryLabel: sourceCategoryLabel } : {}),
            attributes: loaded.product.attributes,
          }}
          sourcePackage={sourcePackageInfo(platformProduct, loaded.product)}
          returnPath={`/publishing/drafts/${encodeURIComponent(draftId)}`}
        />
      </div>
    </div>
  </main>;
}

function Meta({ label, value }: { label: string; value: string }) {
  return <div>
    <dt className="garden-caption text-[var(--garden-muted)]">{label}</dt>
    <dd className="mt-1 text-sm font-medium">{value}</dd>
  </div>;
}

function collectedProductCode(product: SharedProductDetails): string {
  return product.source.productId;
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
  const sides = draft?.dimensionsCm ?? collected?.dimensionsCm;
  const dimensionsCm = sides
    && [sides.length, sides.width, sides.height].every((side) => typeof side === "number")
    ? { length: sides.length!, width: sides.width!, height: sides.height! }
    : undefined;
  const weightGrams = draft?.weightGrams ?? collected?.weightGrams;
  const volumeCubicCm = draft?.volumeCubicCm ?? collected?.volumeCubicCm;
  return {
    ...(weightGrams === undefined ? {} : { weightGrams }),
    ...(dimensionsCm ? { dimensionsCm } : {}),
    ...(volumeCubicCm === undefined ? {} : { volumeCubicCm }),
    ...(draft?.weightSource ? { weightSource: draft.weightSource } : {}),
    ...(draft?.dimensionsSource ? { dimensionsSource: draft.dimensionsSource } : {}),
  };
}

function buildSkcImageGroups(product: SharedProductDetails, platformProduct: PlatformProduct): SkcImageGroup[] {
  const labels = new Map(product.variants.axes.flatMap((axis) =>
    axis.values.map((value) => [value.valueId, value.label] as const),
  ));
  const resources = new Map(product.resources.map((resource) => [resource.resourceId, resource]));
  const groups = new Map<string, SkcImageGroup>();
  for (const media of platformProduct.content.media ?? []) {
    if (!media.sourceResourceId) continue;
    const resource = resources.get(media.sourceResourceId);
    if (!resource || resource.kind !== "image") continue;
    const skcId = media.colorValueId ?? resource.skcId;
    if (!skcId) continue;
    const group = groups.get(skcId) ?? { skcId, label: labels.get(skcId) ?? skcId, images: [] };
    if (!group.images.some((image) => image.sourceResourceId === media.sourceResourceId)) {
      group.images.push({
        sourceResourceId: media.sourceResourceId,
        src: `/api/collection/shared-products/${encodeURIComponent(product.sourceProductId)}/assets?ref=${encodeURIComponent(resource.resourceRef)}`,
      });
    }
    groups.set(skcId, group);
  }
  return [...groups.values()];
}

function UnavailableDraft({ message = "草稿不存在，或发布服务当前不可用。" }: { message?: string }) {
  return <main className="garden-page min-h-[100dvh] bg-[var(--background)] px-5 py-12 text-[var(--garden-plum)]">
    <div className="mx-auto max-w-3xl rounded-[1.8rem] border border-[var(--garden-border)] bg-[var(--garden-surface)] p-8">
      <h1 className="text-2xl font-semibold">无法读取发布草稿</h1>
      <p className="mt-3 text-sm text-[var(--garden-muted)]">{message}</p>
      <Link href="/publishing/drafts" className="mt-6 inline-block rounded-full bg-[var(--garden-rose)] px-4 py-2 text-sm text-white">返回发布草稿</Link>
    </div>
  </main>;
}
