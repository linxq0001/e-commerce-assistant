"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import {
  checkboxControlClass,
  compactInputControlClass,
  compactSelectControlClass,
} from "@/components/ui/form-field";
import { segmentedGroupClass, segmentedOptionClass } from "@/components/ui/segmented-control";
import { usePublicationProgress } from "./publication-progress";
import { PlatformDraftBatchDialog } from "./platform-draft-batch-dialog";
import {
  draftColumns,
  type ClaimProduct,
  type PlatformProduct,
  type PoolStore,
} from "./publishing/platform-product-pool-types";
import {
  PlatformProductClaimDrawer,
  PlatformProductClaimForm,
  PlatformProductClaimTrigger,
} from "./publishing/platform-product-claim";
import { PlatformDraftRow } from "./publishing/platform-draft-row";
import {
  PlatformProductPublishDialog,
  PublicationResultBanner,
} from "./publishing/platform-product-publish-dialog";
import { usePlatformProductPool } from "./publishing/use-platform-product-pool";

export type { ClaimProduct };
export {
  PlatformProductClaimForm,
  PlatformProductClaimDrawer,
  PlatformProductClaimTrigger,
  PublicationResultBanner,
  PlatformProductPublishDialog,
};

export function PlatformProductPool({
  products,
  stores,
  selectedPlatform,
  claimableProducts = [],
}: {
  products: PlatformProduct[];
  stores: PoolStore[];
  selectedPlatform: string;
  claimableProducts?: ClaimProduct[];
}) {
  const progress = usePublicationProgress();
  const [showBatch, setShowBatch] = useState(false);
  const [showClaimDrawer, setShowClaimDrawer] = useState(false);
  const pool = usePlatformProductPool(products, selectedPlatform);

  if (!pool.currentProducts.length) {
    return (
      <>
        <EmptyState
          title="还没有发布草稿"
          description="点击右上角“领取新商品”将采集商品加入当前平台草稿池；统一完善商品资料后，发布时再按需选择目标店铺。"
          action={
            claimableProducts.length ? (
              <Button variant="primary" size="sm" type="button" onClick={() => setShowClaimDrawer(true)}>
                领取采集商品（{claimableProducts.length}）
              </Button>
            ) : (
              <Link href="/shared-products" className={buttonVariants({ variant: "outline", size: "sm" })}>
                前往共享商品池
              </Link>
            )
          }
        />
        {showClaimDrawer ? (
          <PlatformProductClaimDrawer
            open={showClaimDrawer}
            onClose={() => setShowClaimDrawer(false)}
            products={claimableProducts}
            selectedPlatform={selectedPlatform}
          />
        ) : null}
      </>
    );
  }

  return (
    <Card aria-label="发布草稿" className="overflow-hidden">
      <div className="flex flex-col gap-3 border-b border-[var(--border-default)] px-4 py-3.5 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
        <div role="group" aria-label="草稿状态筛选" className={segmentedGroupClass}>
          {pool.draftFilters.map((filter) => {
            const active = pool.draftFilter === filter.value;
            return (
              <button
                key={filter.value}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  pool.setDraftFilter(filter.value);
                  pool.setPage(1);
                }}
                className={segmentedOptionClass(active, "min-h-8 gap-1.5 px-3 text-xs")}
              >
                <span>{filter.label}</span>
                <span className={`font-mono text-xs tabular-nums ${active ? "text-[var(--accent-brand)]" : "text-[var(--text-subtle)]"}`}>
                  {filter.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {pool.selectedDrafts.length ? (
            <div className="flex items-center gap-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs">
              <span className="font-medium tabular-nums text-[var(--text-primary)]">已选 {pool.selectedDrafts.length} 件</span>
              <button
                type="button"
                onClick={() => pool.setSelectedIds([])}
                className="text-[var(--text-muted)] underline underline-offset-2 hover:text-[var(--text-primary)]"
              >
                清空
              </button>
            </div>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={!pool.selectedDrafts.length || Boolean(pool.batchActionPending)}
            onClick={() => void pool.runBatchConfirmCopy()}
            className="h-9 min-h-9 px-3 text-xs"
          >
            {pool.batchActionPending === "confirm-copy" ? "确认中…" : "批量采纳 AI 文案与属性"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={!pool.selectedDrafts.length || Boolean(pool.batchActionPending)}
            onClick={() => void pool.runBatchAiImages()}
            className="h-9 min-h-9 px-3 text-xs"
          >
            {pool.batchActionPending === "ai-images" ? "排队中…" : "批量 AI 棚拍图"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={!pool.selectedDrafts.length || Boolean(pool.batchActionPending)}
            onClick={() => void pool.deleteDrafts(pool.selectedDrafts.map((draft) => draft.draftId), `选中的 ${pool.selectedDrafts.length} 件发布草稿（含其他页和筛选外的勾选项）`)}
            className="h-9 min-h-9 px-3 text-xs text-[var(--status-danger-text)]"
          >
            {pool.batchActionPending === "delete" ? "删除中…" : "批量删除"}
          </Button>
          <Button
            variant="primary"
            size="sm"
            type="button"
            disabled={!pool.selectedDrafts.length || Boolean(pool.batchActionPending)}
            onClick={() => setShowBatch(true)}
            aria-haspopup="dialog"
            aria-expanded={showBatch}
            className="h-9 min-h-9 px-3.5 text-xs"
          >
            批量发布{pool.selectedDrafts.length ? `（${pool.selectedDrafts.length} 件）` : ""}
          </Button>
          <label className="w-full sm:w-64">
            <span className="sr-only">搜索发布草稿</span>
            <input
              type="search"
              value={pool.query}
              onChange={(event) => {
                pool.setQuery(event.currentTarget.value);
                pool.setPage(1);
              }}
              placeholder="搜索标题、货号或来源 ID"
              className={compactInputControlClass}
            />
          </label>
        </div>
      </div>

      {pool.batchActionNotice ? (
        <p
          role="status"
          className={`border-b border-[var(--border-default)] px-4 py-2 text-xs sm:px-5 ${
            pool.batchActionNotice.tone === "error"
              ? "bg-[var(--status-danger-bg)] text-[var(--status-danger-text)]"
              : "bg-[var(--status-success-bg)] text-[var(--status-success-text)]"
          }`}
        >
          {pool.batchActionNotice.text}
        </p>
      ) : null}

      {pool.visibleProducts.length ? (
        <>
          <div className="selection-table-scroll overflow-x-auto">
            <table aria-label="发布草稿列表" className="w-full min-w-[1020px] border-collapse text-left text-sm text-[var(--text-primary)]">
              <thead>
                <tr>
                  <th scope="col" className="w-11 px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label="选择本页草稿"
                      className={checkboxControlClass}
                      checked={pool.pageProducts.length > 0 && pool.selectedOnPage === pool.pageProducts.length}
                      onChange={(event) => {
                        const ids = pool.pageProducts.map((product) => product.platformProductId);
                        pool.setSelectedIds((current) => event.target.checked
                          ? [...new Set([...current, ...ids])]
                          : current.filter((id) => !ids.includes(id)));
                      }}
                    />
                  </th>
                  {draftColumns.map(([label, width]) => (
                    <th key={label} scope="col" className={`${width} px-3.5 py-3 font-semibold`}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pool.pageProducts.map((product) => (
                  <PlatformDraftRow
                    key={product.platformProductId}
                    product={product}
                    tasks={progress.filter((task) => task.draftId === product.platformProductId)}
                    stores={stores.filter((store) => store.platform === selectedPlatform)}
                    selected={pool.selectedIds.includes(product.platformProductId)}
                    onSelect={() => pool.setSelectedIds((current) => current.includes(product.platformProductId)
                      ? current.filter((id) => id !== product.platformProductId)
                      : [...current, product.platformProductId])}
                    deleting={Boolean(pool.batchActionPending)}
                    onDeleteDraft={(title) => void pool.deleteDrafts([product.platformProductId], `发布草稿“${title}”`)}
                  />
                ))}
              </tbody>
            </table>
          </div>

          <footer className="flex flex-col gap-3 border-t border-[var(--border-default)] px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <span className="tabular-nums text-[var(--text-muted)]">
              {pool.selectedIds.length ? `已选 ${pool.selectedIds.length} 件 · ` : ""}第 {pool.currentPage} / {pool.pageCount} 页，共 {pool.visibleProducts.length} 件
            </span>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-[var(--text-secondary)]">
                <span className="shrink-0">每页显示</span>
                <select
                  value={pool.pageSize}
                  onChange={(event) => {
                    pool.setPageSize(Number(event.currentTarget.value));
                    pool.setPage(1);
                  }}
                  className={`${compactSelectControlClass} h-8 w-auto min-w-28 py-0 text-xs`}
                >
                  {[20, 50, 100].map((size) => <option key={size} value={size}>{size} 条 / 页</option>)}
                </select>
              </label>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={pool.currentPage <= 1}
                  onClick={() => pool.setPage((value) => Math.max(1, value - 1))}
                  className="h-8 min-h-8 px-3 text-xs"
                >
                  上一页
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={pool.currentPage >= pool.pageCount}
                  onClick={() => pool.setPage((value) => Math.min(pool.pageCount, value + 1))}
                  className="h-8 min-h-8 px-3 text-xs"
                >
                  下一页
                </Button>
              </div>
            </div>
          </footer>
        </>
      ) : (
        <div className="p-6">
          <EmptyState
            title="没有匹配的发布草稿"
            description="尝试切换上方的状态筛选，或清空搜索关键词后重试。"
          />
        </div>
      )}

      {showBatch ? (
        <PlatformDraftBatchDialog
          platform={selectedPlatform}
          drafts={pool.selectedDrafts}
          stores={stores.filter((store) => store.platform === selectedPlatform)}
          onClose={() => setShowBatch(false)}
        />
      ) : null}
    </Card>
  );
}
