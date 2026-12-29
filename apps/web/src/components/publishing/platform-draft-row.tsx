"use client";

import Link from "next/link";
import { useState } from "react";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { checkboxControlClass } from "@/components/ui/form-field";
import { countDraftSkcs } from "@/components/store-publish-quotas";
import { StoreProgressSummary } from "@/components/store-progress-summary";
import type { usePublicationProgress } from "@/components/publication-progress";
import {
  assetUrl,
  claimTime,
  displayMoney,
  draftInventory,
  draftMissingLabels,
  draftPrice,
  isDraftPublished,
  type PlatformProduct,
  type PoolStore,
} from "./platform-product-pool-types";
import { ImagePlaceholder, ProductImage } from "./platform-product-claim";
import { PlatformProductPublishDialog } from "./platform-product-publish-dialog";

const rowCellClass = "px-3.5 py-2.5 text-xs";
const rowSourceLinkClass = "font-medium text-[var(--accent-brand)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]";

export function PlatformDraftRow({
  tasks,
  product,
  stores,
  selected,
  onSelect,
  deleting,
  onDeleteDraft,
}: {
  tasks: ReturnType<typeof usePublicationProgress>;
  product: PlatformProduct;
  stores: PoolStore[];
  selected: boolean;
  onSelect: () => void;
  deleting: boolean;
  onDeleteDraft: (title: string) => void;
}) {
  const [showPublish, setShowPublish] = useState(false);
  const media = product.content.media?.[0]?.sourceAssetRef;
  const title = product.content.title?.value || product.content.sourceTitle || product.sourceProductId;
  const source = product.sourceSummary ?? product.sourceProduct;
  const sourceCode = source?.source.productId ?? "—";
  const sourceCategory = source?.source.sourceCategory;
  const category = product.content.categoryId;
  const sourcePrice = source?.purchasePrice?.money;
  const sourceUrl = source?.source.canonicalUrl;
  const missing = draftMissingLabels(product);
  const published = isDraftPublished(product, tasks);
  const copyStatus = (product.copyGeneration ?? product.content.copyGeneration)?.status;
  const editHref = `/publishing/drafts/${encodeURIComponent(product.platformProductId)}`;

  return (
    <tr className={`align-top transition-colors ${selected ? "bg-[var(--accent-brand-soft)]/55" : ""}`}>
      <td className="px-4 py-2.5">
        <input
          type="checkbox"
          aria-label={`选择 ${title}`}
          checked={selected}
          onChange={onSelect}
          className={checkboxControlClass}
        />
      </td>
      <td className="px-3.5 py-2.5">
        <div className="flex items-start gap-3">
          <Link href={editHref} aria-label={`完善草稿 ${title}`} className="shrink-0">
            {media ? <ProductImage src={assetUrl(product.sourceProductId, media)} alt="" /> : <ImagePlaceholder />}
          </Link>
          <div className="@container min-w-0 flex-1">
            <h3 className="text-sm font-semibold leading-5 text-[var(--text-primary)]">
              <Link
                href={editHref}
                className="line-clamp-2 transition-colors hover:text-[var(--accent-brand)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
              >
                {title}
              </Link>
            </h3>
            <p className="mt-1 flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs text-[var(--text-muted)]">
              <span className="whitespace-nowrap">
                {sourceUrl ? (
                  <a href={sourceUrl} target="_blank" rel="noreferrer" className={rowSourceLinkClass}>
                    {source?.source.platform ?? "查看来源"} ↗
                  </a>
                ) : (
                  <Link href={`/collection/products/${encodeURIComponent(product.sourceProductId)}`} className={rowSourceLinkClass}>
                    {source?.source.platform ?? "查看来源"}
                  </Link>
                )}
              </span>
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <span aria-hidden="true" className="text-[var(--border-strong)]">·</span>
                <span className="sr-only @[300px]:not-sr-only">来源货号</span>
                <span title={`来源货号 ${sourceCode}`} className="font-mono font-medium tabular-nums text-[var(--text-secondary)]">{sourceCode}</span>
              </span>
              {sourcePrice ? (
                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                  <span aria-hidden="true" className="text-[var(--border-strong)]">·</span>
                  <span>货源价</span>
                  <span className="tabular-nums text-[var(--text-secondary)]">
                    {displayMoney(sourcePrice.amount, sourcePrice.currency)}
                  </span>
                </span>
              ) : null}
              {product.createdAt ? (
                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                  <span aria-hidden="true" className="text-[var(--border-strong)]">·</span>
                  <span className="tabular-nums">{claimTime(product.createdAt)}</span>
                </span>
              ) : null}
            </p>
          </div>
        </div>
      </td>
      <td className={rowCellClass}>
        <div className="flex flex-wrap items-center gap-1">
          <StatusBadge tone={missing.length ? "warning" : published ? "info" : "success"} className="px-1.5 text-xs">
            {missing.length ? "待完善" : published ? "已发布" : "待发布"}
          </StatusBadge>
          {copyStatus === "queued" || copyStatus === "running" ? (
            <StatusBadge tone="info" className="px-1.5 text-xs">文案生成中</StatusBadge>
          ) : null}
          {copyStatus === "auto_confirmed" || copyStatus === "manual_confirmed" || copyStatus === "confirmed" ? (
            <StatusBadge tone="success" className="px-1.5 text-xs">
              {copyStatus === "auto_confirmed" ? "系统已自动确认" : "人工已确认"}
            </StatusBadge>
          ) : null}
          {missing.length ? (
            <ul className="flex flex-wrap gap-1">
              {missing.slice(0, 3).map((label) => (
                <li
                  key={label}
                  className="rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)]"
                >
                  {label}
                </li>
              ))}
              {missing.length > 3 ? (
                <li className="rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-xs text-[var(--text-muted)]">
                  +{missing.length - 3} 项
                </li>
              ) : null}
            </ul>
          ) : null}
        </div>
        <StoreProgressSummary tasks={tasks} title={title} />
      </td>
      <td className={rowCellClass}>
        <p className={`text-sm ${category ? "font-medium text-[var(--text-primary)]" : "text-[var(--text-muted)]"}`}>
          {category || "待选择"}
        </p>
        {sourceCategory ? (
          <p className="mt-1 line-clamp-1 text-xs text-[var(--text-muted)]">
            来源：{sourceCategory.path.length ? sourceCategory.path.join(" > ") : sourceCategory.name}
          </p>
        ) : null}
      </td>
      <td className={`${rowCellClass} tabular-nums`}>
        <p className="whitespace-nowrap text-sm font-semibold text-[var(--text-primary)]">{draftPrice(product.content)}</p>
        <p className="mt-1 text-xs text-[var(--text-muted)]">{draftInventory(product.content)} 件</p>
      </td>
      <td className={rowCellClass}>
        <div className="flex items-center gap-1 whitespace-nowrap">
          <Link href={editHref} prefetch={false} className={buttonVariants({ variant: "outline", size: "sm", className: "h-8 min-h-8 px-2 text-xs" })}>
            完善草稿
          </Link>
          <Button
            variant="primary"
            size="sm"
            type="button"
            disabled={deleting}
            onClick={() => setShowPublish(true)}
            aria-haspopup="dialog"
            aria-expanded={showPublish}
            className="h-8 min-h-8 px-2 text-xs"
          >
            发布
          </Button>
          <button
            type="button"
            disabled={deleting}
            aria-label={`删除发布草稿 ${title}`}
            onClick={() => onDeleteDraft(title)}
            className={buttonVariants({
              variant: "ghost",
              size: "sm",
              className: "h-8 min-h-8 px-2 text-xs text-[var(--text-muted)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger-text)] disabled:cursor-wait",
            })}
          >
            删除
          </button>
        </div>
        {showPublish ? (
          <PlatformProductPublishDialog
            platformDraftId={product.platformProductId}
            revisionId={product.revisionId ?? ""}
            title={title}
            requiredSkcCount={product.skcCount ?? countDraftSkcs(product.content, product.sourceProduct?.variants.axes)}
            stores={stores}
            onClose={() => setShowPublish(false)}
          />
        ) : null}
      </td>
    </tr>
  );
}
