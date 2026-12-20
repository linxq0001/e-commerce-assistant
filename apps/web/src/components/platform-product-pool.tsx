"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import {
  checkboxControlClass,
  compactInputControlClass,
  compactSelectControlClass,
} from "@/components/ui/form-field";
import { segmentedGroupClass, segmentedOptionClass } from "@/components/ui/segmented-control";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { draftIssueLabel, publicationFailureDetail } from "@/components/publishing-ui-labels";
import { usePublicationBlocks } from "./publication-blocks";
import { countDraftSkcs, isStoreQuotaInsufficient, useStorePublishQuotas } from "./store-publish-quotas";
import { StorePublishQuotaBar } from "./store-publish-quota-bar";
import { StoreProgressSummary } from "./store-progress-summary";
import { PublicationProgress, usePublicationProgress } from "./publication-progress";
import { PlatformDraftBatchDialog } from "./platform-draft-batch-dialog";

type PlatformProduct = {
  platformProductId: string;
  revisionId?: string;
  sourceProductId: string;
  platform: string;
  version: number;
  createdAt?: string;
  revisionCreatedAt?: string;
  status?: "ready" | "needs_input";
  validationIssues?: string[];
  copyGeneration?: {
    status: "queued" | "running" | "pending_confirmation" | "confirmed" | "auto_confirmed" | "manual_confirmed" | "failed" | "stale";
    provider?: string;
    model?: string;
    reason?: string;
  };
  sourceSummary?: {
    source: { platform: string; productId: string; canonicalUrl?: string; sourceCategory?: { name: string; path: string[] } };
    purchasePrice?: { money: { amount: string; currency: string } } | null;
  };
  placements?: Array<{
    storeId: string;
    categoryId: string | null;
    draft?: {
      draftId: string;
      status?: string;
      validationIssues?: string[];
      content: {
        defaults?: Record<string, unknown>;
        skus?: Array<{ enabled?: boolean; inventory?: number; price?: { amount?: string; confirmed?: boolean } | null }>;
      };
    };
  }>;
  content: {
    sourceTitle?: string;
    productCode?: { value?: string };
    title?: { value?: string; source?: string };
    description?: { value?: string; source?: string };
    copyGeneration?: {
      status: "queued" | "running" | "pending_confirmation" | "confirmed" | "auto_confirmed" | "manual_confirmed" | "failed" | "stale";
      provider?: string;
      model?: string;
      reason?: string;
    };
    categoryId?: string;
    dynamicFields?: Record<string, { value?: unknown; source?: string }>;
    defaults?: {
      shipFrom?: string;
      warehouse?: string;
      currency?: string;
      logisticsTemplate?: string;
      serviceTemplate?: string;
    };
    skus?: Array<{
      sourceSkuId: string;
      name?: string;
      enabled?: boolean;
      inventory?: number;
      price?: { amount?: string; confirmed?: boolean } | null;
      selections?: Array<{ axisCode?: string; valueId?: string }>;
    }>;
    variantAxes?: Array<{
      axisCode?: string;
      sourceName?: string;
      platformAttributeId?: string;
      platformAttributeLabel?: string;
    }>;
    mediaClassification?: { colorAxisCode?: string };
    media?: Array<{ sourceAssetRef?: string }>;
  };
  sourceProduct?: {
    title: { text: string };
    source: {
      platform: string;
      productId: string;
      canonicalUrl?: string;
      sourceCategory?: { name: string; path: string[] };
    };
    purchasePrice: { money: { amount: string; currency: string } } | null;
    resources: Array<{
      kind: "image" | "video";
      resourceRef: string;
      role: "main" | "gallery" | "sku" | "detail" | null;
    }>;
    variants: {
      axes: Array<{
        code: string;
        name?: string;
        values: Array<{ valueId: string; label: string }>;
      }>;
      skus: Array<{
        sourceSkuId: string;
        selections: Array<{ axisCode: string; valueId: string }>;
      }>;
    };
  };
};

export type ClaimProduct = {
  sourceProductId: string;
  sourcePlatform: string;
  sourceProductCode: string;
  title: string;
  imageResourceRef?: string;
};

type Store = { storeId: string; name: string; platform: string; connectionStatus?: string };

type DraftFilter = "all" | "ready" | "needs_input";

const draftColumns = [
  ["商品", "w-full min-w-[375px]"],
  ["草稿状态", "min-w-[200px]"],
  ["平台类目", "min-w-[140px]"],
  ["售价 / 库存", "min-w-[110px]"],
  ["操作", "min-w-[200px]"],
] as const;

// 发布服务给出的草稿缺失项代码，用来把“待完善”展开成可读清单。
const draftIssueLabels: Record<string, string> = {
  "product-code:required": "货号",
  "title:required": "标题",
  "title:too-long": "标题超长",
  "description:required": "描述",
  "category:required": "类目",
  "skus:incomplete": "售价/库存",
  "media:required": "图片",
  "media:maximum-count": "图片超限",
  "media:classification-pending": "图片分类",
  "copy:ai-pending": "AI 文案待确认",
};

function draftMissingLabels(product: PlatformProduct): string[] {
  return (product.validationIssues ?? []).map((issue) => draftIssueLabels[issue] ?? draftIssueLabel(issue));
}

function isDraftReady(product: PlatformProduct): boolean {
  return draftMissingLabels(product).length === 0;
}

export function PlatformProductClaimForm({
  products,
  selectedPlatform,
  inDrawer = false,
}: {
  products: ClaimProduct[];
  selectedPlatform: string;
  inDrawer?: boolean;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const selectedIds = useMemo(() => new Set(selected), [selected]);

  const formContent = (
    <form
      action="/api/publishing/platform-products/claims"
      method="post"
      className={inDrawer ? "space-y-4" : "p-5"}
    >
      <input type="hidden" name="platform" value={selectedPlatform} />
      <input type="hidden" name="returnPlatform" value={selectedPlatform} />
      {!inDrawer ? (
        <div className="mb-4 flex items-baseline justify-between gap-3 border-b border-[var(--border-cell)] pb-3">
          <div>
            <h3 className="text-base font-semibold text-[var(--text-primary)]">领取新商品</h3>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              {products.length
                ? `${products.length} 件采集商品可生成 ${platformLabel(selectedPlatform)} 发布草稿`
                : "当前平台没有待领取的采集商品"}
            </p>
          </div>
        </div>
      ) : null}

      {products.length ? (
        <fieldset>
          <legend className="text-xs font-medium text-[var(--text-muted)]">
            选择要生成 {platformLabel(selectedPlatform)} 发布草稿的采集商品
          </legend>
          <div className={inDrawer ? "mt-2.5 grid gap-2" : "mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3"}>
            {products.map((product) => {
              const imageUrl = product.imageResourceRef
                ? assetUrl(product.sourceProductId, product.imageResourceRef)
                : null;
              const picked = selectedIds.has(product.sourceProductId);
              return (
                <label
                  key={product.sourceProductId}
                  className={`flex cursor-pointer items-center gap-3 rounded-lg border p-2.5 transition-colors ${
                    picked
                      ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)]/70"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)]/50"
                  }`}
                >
                  <input
                    type="checkbox"
                    name="sourceProductId"
                    value={product.sourceProductId}
                    checked={picked}
                    onChange={() => setSelected((current) => current.includes(product.sourceProductId)
                      ? current.filter((id) => id !== product.sourceProductId)
                      : [...current, product.sourceProductId])}
                    className={checkboxControlClass}
                  />
                  {imageUrl ? <ProductImage src={imageUrl} alt="" compact /> : <ImagePlaceholder compact />}
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-1 block text-sm font-medium text-[var(--text-primary)]">{product.title}</span>
                    <span className="mt-0.5 block truncate font-mono text-xs text-[var(--text-muted)]">
                      {product.sourcePlatform} · {product.sourceProductCode}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : (
        <p className="rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-6 text-center text-xs text-[var(--text-muted)]">
          当前平台没有新的可领取采集商品。可先前往采集工作台补充商品。
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-default)] pt-4">
        <p className="text-xs text-[var(--text-muted)]">
          已选择 <span className="font-semibold tabular-nums text-[var(--text-primary)]">{selected.length}</span> 件
        </p>
        <div className="flex items-center gap-2">
          {products.length > 0 ? (
            <button
              type="button"
              onClick={() => setSelected(selected.length === products.length ? [] : products.map((item) => item.sourceProductId))}
              className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
            >
              {selected.length === products.length ? "取消全选" : "全选"}
            </button>
          ) : null}
          <Button type="submit" variant="primary" size="sm" disabled={!selected.length}>
            确认领取
          </Button>
        </div>
      </div>
    </form>
  );

  if (inDrawer) return formContent;
  return <Card className="overflow-hidden">{formContent}</Card>;
}

export function PlatformProductClaimDrawer({
  open,
  onClose,
  products,
  selectedPlatform,
}: {
  open: boolean;
  onClose: () => void;
  products: ClaimProduct[];
  selectedPlatform: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    dialog.addEventListener("cancel", handleCancel);
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
    return () => dialog.removeEventListener("cancel", handleCancel);
  }, [open, onClose]);

  return (
    <SlideOverDrawer
      dialogRef={dialogRef}
      ariaLabel="领取新商品"
      title="领取新商品"
      subtitle={products.length ? `共 ${products.length} 件待领取采集商品` : "暂无待领取商品"}
      onClose={onClose}
    >
      <PlatformProductClaimForm products={products} selectedPlatform={selectedPlatform} inDrawer />
    </SlideOverDrawer>
  );
}

export function PlatformProductClaimTrigger({
  products,
  selectedPlatform,
}: {
  products: ClaimProduct[];
  selectedPlatform: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        type="button"
        variant={products.length ? "primary" : "outline"}
        size="sm"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <span>领取新商品</span>
        <span
          className={`rounded-full px-1.5 py-0.5 font-mono text-xs tabular-nums ${
            products.length
              ? "bg-white/20 text-white"
              : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
          }`}
        >
          {products.length}
        </span>
      </Button>
      {open ? (
        <PlatformProductClaimDrawer
          open={open}
          onClose={() => setOpen(false)}
          products={products}
          selectedPlatform={selectedPlatform}
        />
      ) : null}
    </>
  );
}

export function PlatformProductPool({
  products,
  stores,
  selectedPlatform,
  claimableProducts = [],
}: {
  products: PlatformProduct[];
  stores: Store[];
  selectedPlatform: string;
  claimableProducts?: ClaimProduct[];
}) {
  const router = useRouter();
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const currentProducts = products.filter((product) => !deletedIds.includes(product.platformProductId));
  const [query, setQuery] = useState("");
  const progress = usePublicationProgress();
  const [draftFilter, setDraftFilter] = useState<DraftFilter>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  // 选择跟着目标平台走：切换平台后旧平台的勾选自动失效，不需要在 effect 里清空。
  const [selection, setSelection] = useState<{ platform: string; ids: string[] }>(
    { platform: selectedPlatform, ids: [] },
  );
  const selectedIds = selection.platform === selectedPlatform ? selection.ids : [];
  const setSelectedIds = (update: string[] | ((current: string[]) => string[])) => {
    setSelection((current) => {
      const ids = current.platform === selectedPlatform ? current.ids : [];
      return { platform: selectedPlatform, ids: typeof update === "function" ? update(ids) : update };
    });
  };
  const [showBatch, setShowBatch] = useState(false);
  const [showClaimDrawer, setShowClaimDrawer] = useState(false);
  const [batchActionPending, setBatchActionPending] = useState<"confirm-copy" | "ai-images" | "delete" | null>(null);
  const [batchActionNotice, setBatchActionNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  async function deleteDrafts(ids: string[], label: string) {
    if (!ids.length || batchActionPending) return;
    if (!window.confirm(`确定删除${label}？将同时清理未发布的店铺草稿，已有发布任务仍会继续，平台商品不受影响。`)) return;
    setBatchActionPending("delete");
    setBatchActionNotice(null);
    const deleted: string[] = [];
    let reason = "";
    for (const id of ids) {
      try {
        await deleteFromPool(`/api/publishing/platform-products/${encodeURIComponent(id)}/delete`, { platform: selectedPlatform });
        deleted.push(id);
      } catch (error) {
        reason ||= error instanceof Error ? error.message : "删除失败，请重试。";
      }
    }
    setDeletedIds(current => [...current, ...deleted]);
    setSelectedIds(current => current.filter(id => !deleted.includes(id)));
    const failed = ids.length - deleted.length;
    setBatchActionNotice({
      tone: failed ? "error" : "ok",
      text: `已删除 ${deleted.length} 件发布草稿。` + (failed ? `${failed} 件删除失败，${reason}` : ""),
    });
    setBatchActionPending(null);
    router.refresh();
  }

  async function runBatchConfirmCopy() {
    if (!selectedDrafts.length || batchActionPending) return;
    setBatchActionPending("confirm-copy");
    setBatchActionNotice(null);
    try {
      const response = await fetch("/api/publishing/platform-drafts/batch-confirm-copy", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draftIds: selectedDrafts.map((draft) => draft.draftId), includeAttributes: true }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = await response.json().catch(() => null) as {
        detail?: string;
        summary?: { confirmed: number; skipped: number; total: number };
        items?: Array<{ ok: boolean; detail?: string }>;
      } | null;
      if (!response.ok || !body?.summary) {
        setBatchActionNotice({ tone: "error", text: body?.detail ?? "批量采纳 AI 文案与属性失败。" });
        return;
      }
      setBatchActionNotice({
        tone: body.summary.skipped ? "error" : "ok",
        text: `已采纳 ${body.summary.confirmed} 个草稿的 AI 建议${body.summary.skipped ? `，跳过 ${body.summary.skipped} 个` : ""}。`
          + (body.items?.find((item) => !item.ok)?.detail ?? ""),
      });
      router.refresh();
    } catch {
      setBatchActionNotice({ tone: "error", text: "批量采纳 AI 文案与属性超时或网络异常。" });
    } finally {
      setBatchActionPending(null);
    }
  }

  async function runBatchAiImages() {
    if (!selectedDrafts.length || batchActionPending) return;
    setBatchActionPending("ai-images");
    setBatchActionNotice(null);
    try {
      const response = await fetch("/api/publishing/platform-drafts/batch-ai-images", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          draftIds: selectedDrafts.map((draft) => draft.draftId),
          template: "studio_cleanup",
          targetSlot: "square",
        }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = await response.json().catch(() => null) as {
        detail?: string;
        items?: Array<{ ok: boolean }>;
      } | null;
      if (!response.ok || !Array.isArray(body?.items)) {
        setBatchActionNotice({ tone: "error", text: body?.detail ?? "批量排队 AI 棚拍图失败。" });
        return;
      }
      const queued = body.items.filter((item) => item.ok).length;
      setBatchActionNotice({
        tone: "ok",
        text: `已为 ${queued} 个草稿排队 AI 棚拍精修图，请在草稿页审核并应用。`,
      });
      router.refresh();
    } catch {
      setBatchActionNotice({ tone: "error", text: "批量排队 AI 生图超时或网络异常。" });
    } finally {
      setBatchActionPending(null);
    }
  }

  const generatingIdsKey = currentProducts
    .filter((product) => {
      const status = (product.copyGeneration ?? product.content.copyGeneration)?.status;
      return status === "queued" || status === "running";
    })
    .map((product) => product.platformProductId)
    .join(",");

  useEffect(() => {
    if (!generatingIdsKey) return;
    const ids = generatingIdsKey.split(",").filter(Boolean);
    let cancelled = false;
    let ticks = 0;
    const interval = setInterval(async () => {
      if (cancelled || ticks >= 25) return;
      ticks += 1;
      for (const id of ids) {
        try {
          const response = await fetch(`/api/publishing/platform-drafts/${encodeURIComponent(id)}`, {
            signal: AbortSignal.timeout(8_000),
          });
          if (!response.ok || cancelled) continue;
          const body = await response.json() as {
            copyGeneration?: { status?: string };
            content?: { copyGeneration?: { status?: string } };
          };
          const status = body.copyGeneration?.status ?? body.content?.copyGeneration?.status;
          if (status && status !== "queued" && status !== "running") {
            router.refresh();
            return;
          }
        } catch {
          // 忽略单次轮询失败，下个周期继续查。
        }
      }
    }, 3_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [generatingIdsKey, router]);

  const needsInputCount = currentProducts.filter((product) => !isDraftReady(product)).length;
  const draftFilters: Array<{ value: DraftFilter; label: string; count: number }> = [
    { value: "all", label: "全部草稿", count: currentProducts.length },
    { value: "ready", label: "待发布", count: currentProducts.length - needsInputCount },
    { value: "needs_input", label: "仅看需人工处理", count: needsInputCount },
  ];
  const visibleProducts = currentProducts.filter((product) => {
    if (draftFilter === "ready" && !isDraftReady(product)) return false;
    if (draftFilter === "needs_input" && isDraftReady(product)) return false;
    const haystack = [
      product.content.title?.value,
      product.content.productCode?.value,
      product.content.sourceTitle,
      product.sourceProductId,
      product.sourceSummary?.source.productId,
    ].join(" ").toLocaleLowerCase();
    return haystack.includes(query.trim().toLocaleLowerCase());
  });
  const pageCount = Math.max(1, Math.ceil(visibleProducts.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageProducts = visibleProducts.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const selectedOnPage = pageProducts.filter((product) => selectedIds.includes(product.platformProductId)).length;
  const selectedDrafts = currentProducts
    .filter((product) => selectedIds.includes(product.platformProductId))
    .map((product) => ({
      draftId: product.platformProductId,
      revisionId: product.revisionId ?? "",
      productCode: product.content.productCode?.value ?? "",
      title: product.content.title?.value || product.content.sourceTitle || product.sourceProductId,
      skcCount: countDraftSkcs(product.content, product.sourceProduct?.variants.axes),
      status: isDraftReady(product) ? "ready" as const : "needs_input" as const,
      validationIssues: product.validationIssues ?? [],
    }));

  if (!currentProducts.length) {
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
          {draftFilters.map((filter) => {
            const active = draftFilter === filter.value;
            return (
              <button
                key={filter.value}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setDraftFilter(filter.value);
                  setPage(1);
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
          {selectedDrafts.length ? (
            <div className="flex items-center gap-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs">
              <span className="font-medium tabular-nums text-[var(--text-primary)]">已选 {selectedDrafts.length} 件</span>
              <button
                type="button"
                onClick={() => setSelectedIds([])}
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
            disabled={!selectedDrafts.length || Boolean(batchActionPending)}
            onClick={() => void runBatchConfirmCopy()}
            className="h-9 min-h-9 px-3 text-xs"
          >
            {batchActionPending === "confirm-copy" ? "确认中…" : "批量采纳 AI 文案与属性"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={!selectedDrafts.length || Boolean(batchActionPending)}
            onClick={() => void runBatchAiImages()}
            className="h-9 min-h-9 px-3 text-xs"
          >
            {batchActionPending === "ai-images" ? "排队中…" : "批量 AI 棚拍图"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={!selectedDrafts.length || Boolean(batchActionPending)}
            onClick={() => void deleteDrafts(selectedDrafts.map(draft => draft.draftId), `选中的 ${selectedDrafts.length} 件发布草稿（含其他页和筛选外的勾选项）`)}
            className="h-9 min-h-9 px-3 text-xs text-[var(--status-danger-text)]"
          >
            {batchActionPending === "delete" ? "删除中…" : "批量删除"}
          </Button>
          <Button
            variant="primary"
            size="sm"
            type="button"
            disabled={!selectedDrafts.length || Boolean(batchActionPending)}
            onClick={() => setShowBatch(true)}
            aria-haspopup="dialog"
            aria-expanded={showBatch}
            className="h-9 min-h-9 px-3.5 text-xs"
          >
            批量发布{selectedDrafts.length ? `（${selectedDrafts.length} 件）` : ""}
          </Button>
          <label className="w-full sm:w-64">
            <span className="sr-only">搜索发布草稿</span>
            <input
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.currentTarget.value);
                setPage(1);
              }}
              placeholder="搜索标题、货号或来源 ID"
              className={compactInputControlClass}
            />
          </label>
        </div>
      </div>

      {batchActionNotice ? (
        <p
          role="status"
          className={`border-b border-[var(--border-default)] px-4 py-2 text-xs sm:px-5 ${
            batchActionNotice.tone === "error"
              ? "bg-[var(--status-danger-bg)] text-[var(--status-danger-text)]"
              : "bg-[var(--status-success-bg)] text-[var(--status-success-text)]"
          }`}
        >
          {batchActionNotice.text}
        </p>
      ) : null}

      {visibleProducts.length ? (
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
                      checked={pageProducts.length > 0 && selectedOnPage === pageProducts.length}
                      onChange={(event) => {
                        const ids = pageProducts.map((product) => product.platformProductId);
                        setSelectedIds((current) => event.target.checked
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
                {pageProducts.map((product) => (
                  <PlatformDraftRow
                    key={product.platformProductId}
                    product={product}
                    tasks={progress.filter((task) => task.draftId === product.platformProductId)}
                    stores={stores.filter((store) => store.platform === selectedPlatform)}
                    selected={selectedIds.includes(product.platformProductId)}
                    onSelect={() => setSelectedIds((current) => current.includes(product.platformProductId)
                      ? current.filter((id) => id !== product.platformProductId)
                      : [...current, product.platformProductId])}
                    deleting={Boolean(batchActionPending)}
                    onDeleteDraft={(title) => void deleteDrafts([product.platformProductId], `发布草稿“${title}”`)}
                  />
                ))}
              </tbody>
            </table>
          </div>

          <footer className="flex flex-col gap-3 border-t border-[var(--border-default)] px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <span className="tabular-nums text-[var(--text-muted)]">
              {selectedIds.length ? `已选 ${selectedIds.length} 件 · ` : ""}第 {currentPage} / {pageCount} 页，共 {visibleProducts.length} 件
            </span>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-[var(--text-secondary)]">
                <span className="shrink-0">每页显示</span>
                <select
                  value={pageSize}
                  onChange={(event) => {
                    setPageSize(Number(event.currentTarget.value));
                    setPage(1);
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
                  disabled={currentPage <= 1}
                  onClick={() => setPage((value) => Math.max(1, value - 1))}
                  className="h-8 min-h-8 px-3 text-xs"
                >
                  上一页
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={currentPage >= pageCount}
                  onClick={() => setPage((value) => Math.min(pageCount, value + 1))}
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
          drafts={selectedDrafts}
          stores={stores.filter((store) => store.platform === selectedPlatform)}
          onClose={() => setShowBatch(false)}
        />
      ) : null}
    </Card>
  );
}

function PlatformDraftRow({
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
  stores: Store[];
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
          <StatusBadge tone={missing.length ? "warning" : "success"} className="px-1.5 text-xs">
            {missing.length ? "待完善" : "待发布"}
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
          <Link href={editHref} className={buttonVariants({ variant: "outline", size: "sm", className: "h-8 min-h-8 px-2 text-xs" })}>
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
            requiredSkcCount={countDraftSkcs(product.content, product.sourceProduct?.variants.axes)}
            stores={stores}
            onClose={() => setShowPublish(false)}
          />
        ) : null}
      </td>
    </tr>
  );
}

type StorePublicationResult = {
  storeId: string;
  ok: boolean;
  code?: string;
  detail?: string;
  issues?: string[];
  fieldLabels?: Record<string, string>;
  attemptId?: string;
};

export function PublicationResultBanner({
  succeeded,
  attemptId,
  allSubmitted = false,
}: {
  succeeded: number;
  attemptId?: string | undefined;
  allSubmitted?: boolean;
}) {
  if (!succeeded) {
    return (
      <p role="alert" className="mt-4 rounded-lg border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] p-3 text-sm text-[var(--status-warning-text)]">
        未创建发布任务，请根据所选店铺的提示处理后重新发布。
      </p>
    );
  }
  return (
    <p role="status" className="mt-4 rounded-lg border border-[var(--status-success-border)] bg-[var(--status-success-bg)] p-3 text-sm text-[var(--status-success-text)]">
      {allSubmitted
        ? "已全部提交至 SHEIN 平台，正在后台自动跟进核价与上架，可立即关闭弹窗处理下一款。"
        : `已启动 ${succeeded} 个发布任务，可立即关闭弹窗，后台会继续自动提交与核价。`}
      <Link href={attemptId ? `/publishing?attemptId=${encodeURIComponent(attemptId)}` : "/publishing"} className="ml-1 font-medium underline">查看进度</Link>
    </p>
  );
}

export function PlatformProductPublishDialog({
  platformDraftId,
  revisionId,
  title,
  requiredSkcCount = 1,
  stores,
  onClose,
}: {
  platformDraftId: string;
  revisionId: string;
  title: string;
  requiredSkcCount?: number;
  stores: Store[];
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const idempotencyKey = useRef<string | null>(null);
  const [checkedStoreIds, setSelectedStoreIds] = useState<string[]>([]);
  const [stage, setStage] = useState<"select" | "done">("select");
  const [results, setResults] = useState<StorePublicationResult[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState("");
  const progress = usePublicationProgress(stage === "done");
  const blocks = usePublicationBlocks([platformDraftId]);
  const connectedStoreIds = useMemo(
    () => stores
      .filter((store) => !store.connectionStatus || store.connectionStatus === "connected")
      .map((store) => store.storeId),
    [stores],
  );
  const quotas = useStorePublishQuotas(stage === "select" ? connectedStoreIds : []);
  const neededSkcs = Math.max(1, requiredSkcCount);
  const succeeded = results.filter((item) => item.ok).length;
  const startedAttemptIds = results.filter((item) => item.ok && item.attemptId).map((item) => item.attemptId!);
  const allSubmitted = startedAttemptIds.length > 0 && startedAttemptIds.every((attemptId) => {
    const task = progress.find((entry) => entry.attemptId === attemptId);
    return task && (task.status === "platform_processing" || task.status === "published" || Boolean(task.listingStage));
  });
  const selectableStoreIds = stores
    .filter((store) => {
      const storeDisconnected = Boolean(store.connectionStatus) && store.connectionStatus !== "connected";
      const reason = blocks.reason(platformDraftId, store.storeId);
      const quotaItem = !storeDisconnected ? quotas.get(store.storeId) : undefined;
      const quotaBlocked = !storeDisconnected && (quotas.loading || isStoreQuotaInsufficient(quotaItem, neededSkcs));
      return !reason && blocks.ready && !storeDisconnected && !quotaBlocked;
    })
    .map((store) => store.storeId);
  const selectedStoreIds = checkedStoreIds.filter((id) => selectableStoreIds.includes(id));
  const allSelected = selectableStoreIds.length > 0
    && selectableStoreIds.every((id) => selectedStoreIds.includes(id));
  const storeSelectionReady = blocks.ready && !quotas.loading;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!storeSelectionReady || publishing || !selectedStoreIds.length || stage === "done") return;
    setPublishing(true);
    setError("");
    try {
      if (!idempotencyKey.current) idempotencyKey.current = crypto.randomUUID();
      const response = await fetch(`/api/publishing/platform-drafts/${encodeURIComponent(platformDraftId)}/publish`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          storeIds: selectedStoreIds,
          confirmed: true,
          revisionId,
          idempotencyKey: idempotencyKey.current,
        }),
        signal: AbortSignal.timeout(180_000),
      });
      const body = await response.json().catch(() => null) as {
        detail?: string;
        revisionId?: string;
        items?: StorePublicationResult[];
      } | null;
      if (!response.ok || !body?.items) {
        setError(body?.detail || "发布任务创建失败，请重试。");
        return;
      }
      let finalItems = body.items;
      const needCheckIds = finalItems
        .filter((item) => !item.ok && item.code === "preflight_required")
        .map((item) => item.storeId);
      if (needCheckIds.length) {
        const checkedResponse = await fetch(`/api/publishing/platform-drafts/${encodeURIComponent(platformDraftId)}/preflight`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ storeIds: needCheckIds }),
          signal: AbortSignal.timeout(180_000),
        });
        const checkedBody = await checkedResponse.json().catch(() => null) as {
          items?: StorePublicationResult[];
        } | null;
        if (checkedResponse.ok && checkedBody?.items) {
          const checkedByStore = new Map(checkedBody.items.map((item) => [item.storeId, item]));
          const readyIds = checkedBody.items.filter((item) => item.ok).map((item) => item.storeId);
          const retriedByStore = new Map<string, StorePublicationResult>();
          if (readyIds.length) {
            const retriedResponse = await fetch(`/api/publishing/platform-drafts/${encodeURIComponent(platformDraftId)}/publish`, {
              method: "POST",
              headers: { "content-type": "application/json", accept: "application/json" },
              body: JSON.stringify({
                storeIds: readyIds,
                confirmed: true,
                revisionId,
                idempotencyKey: crypto.randomUUID(),
              }),
              signal: AbortSignal.timeout(180_000),
            });
            const retriedBody = await retriedResponse.json().catch(() => null) as {
              items?: StorePublicationResult[];
            } | null;
            if (!retriedResponse.ok || !retriedBody?.items) {
              throw new Error("Publication retry failed");
            }
            for (const item of retriedBody.items) retriedByStore.set(item.storeId, item);
            if (readyIds.some((id) => !retriedByStore.has(id))) throw new Error("Incomplete publication result");
          }
          finalItems = finalItems.map((item) =>
            retriedByStore.get(item.storeId) ?? checkedByStore.get(item.storeId) ?? item);
        }
      }
      setResults(finalItems);
      setStage("done");
    } catch {
      setError("请求中断，无法确认发布任务是否创建。请到发布管理查看后再重试。");
    } finally {
      setPublishing(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="garden-store-dialog"
      onClose={onClose}
      onCancel={(event) => { if (publishing) event.preventDefault(); }}
    >
      <header className="flex items-start justify-between gap-4 border-b border-[var(--border-default)] px-6 py-4">
        <div className="min-w-0">
          <h2 id={titleId} className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">
            {stage === "select" ? "选择发布店铺" : "发布进度"}
          </h2>
          <p className="mt-1 line-clamp-2 text-xs text-[var(--text-muted)]">{title}</p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          aria-label="关闭确认发布"
          disabled={publishing}
          onClick={() => dialogRef.current?.close()}
          className="h-8 min-h-8 shrink-0 px-2.5"
        >
          ×
        </Button>
      </header>
      <form onSubmit={submit} aria-busy={publishing} className="flex min-h-0 flex-col">
        <div className="min-h-0 overflow-y-auto px-6 py-5">
          {stage === "select" ? <p className="mb-3 text-xs text-[var(--text-secondary)]">SHEIN API 店铺确认后会自动上传并提交审核，无需再次确认。</p> : null}
          {stage === "select" ? (
            <StorePublishQuotaBar
              visible={connectedStoreIds.length > 0}
              lastUpdatedAt={quotas.lastUpdatedAt}
              refreshing={quotas.refreshing}
              loading={quotas.loading}
              disabled={publishing}
              onRefresh={quotas.refresh}
            />
          ) : null}
          {blocks.failed ? <button type="button" onClick={blocks.retry} className="mb-2 text-sm text-red-700 underline">店铺状态读取失败，点击重试</button> : null}
          <fieldset disabled={publishing} className="overflow-hidden rounded-xl border border-[var(--border-default)]">
            <legend className="sr-only">选择要发布的店铺</legend>
            {stage === "select" && stores.length > 0 ? (
              <label className={`flex items-center gap-3 bg-[var(--bg-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] ${selectableStoreIds.length ? "cursor-pointer" : "cursor-not-allowed text-[var(--text-muted)]"}`}>
                <input
                  type="checkbox"
                  aria-label="全选可选店铺"
                  disabled={!selectableStoreIds.length}
                  checked={allSelected}
                  onChange={() => setSelectedStoreIds(allSelected ? [] : selectableStoreIds)}
                  className={checkboxControlClass}
                />
                <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                  <span>{allSelected ? "取消全选" : "全选"}</span>
                  <span className="text-[var(--text-muted)]">
                    {storeSelectionReady ? `可选 ${selectableStoreIds.length} / ${stores.length} 家` : "正在查询…"}
                  </span>
                </span>
              </label>
            ) : null}
            {stores.map((store) => {
              const storeDisconnected = Boolean(store.connectionStatus) && store.connectionStatus !== "connected";
              const reason = blocks.reason(platformDraftId, store.storeId);
              const quotaItem = stage === "select" && !storeDisconnected ? quotas.get(store.storeId) : undefined;
              const quotaInsufficient = !storeDisconnected && isStoreQuotaInsufficient(quotaItem, neededSkcs);
              const quotaBlocked = !storeDisconnected && (quotas.loading || quotaInsufficient);
              const disabled = !!reason || !blocks.ready || storeDisconnected || quotaBlocked;
              const result = results.find((item) => item.storeId === store.storeId);
              if (stage === "done" && !result) return null;
              const task = result?.attemptId ? progress.find((entry) => entry.attemptId === result.attemptId) : undefined;
              const quota = stage === "select" && !storeDisconnected ? quotas.label(store.storeId, neededSkcs) : null;
              const Row = stage === "done" ? "div" : "label";
              return (
                <Row
                  key={store.storeId}
                  className={`flex items-center gap-3 border-t border-[var(--border-cell)] px-4 py-2.5 ${stage === "done" ? "first:border-t-0" : disabled ? "cursor-not-allowed bg-[var(--bg-subtle)] text-[var(--text-muted)]" : "cursor-pointer hover:bg-[var(--bg-subtle)]"}`}
                >
                  {stage === "select" ? <input
                    type="checkbox"
                    name="storeId"
                    disabled={disabled}
                    value={store.storeId}
                    checked={selectedStoreIds.includes(store.storeId)}
                    onChange={(event) => setSelectedStoreIds((ids) => event.target.checked
                      ? [...ids, store.storeId]
                      : ids.filter((id) => id !== store.storeId))}
                    className={`${checkboxControlClass} mt-0.5`}
                  /> : null}
                  <span className={stage === "select" ? "flex min-w-0 flex-1 items-center justify-between gap-2" : "min-w-0 flex-1"}>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">{store.name}</span>
                      {quota ? (
                        <span className={`mt-0.5 block text-xs tabular-nums ${
                          quota.tone === "danger"
                            ? "font-medium text-[var(--status-danger-text)]"
                            : quota.tone === "normal"
                              ? "text-[var(--text-secondary)]"
                              : "text-[var(--text-muted)]"
                        }`}>
                          {quota.text}
                        </span>
                      ) : null}
                    </span>
                    {task ? (
                      <Link href={`/publishing?attemptId=${encodeURIComponent(task.attemptId)}`} className="block">
                        <PublicationProgress task={task} detail />
                        <span className="text-xs underline">查看步骤与处理任务 →</span>
                      </Link>
                    ) : result ? (
                      <span className="mt-0.5 block text-xs text-[var(--text-muted)]">
                        {result.ok ? "已加入发布队列，请在发布任务中查看进度" : publicationFailureDetail(result)}
                      </span>
                    ) : reason ? <span className="text-xs">{reason} · 不可重复发布</span> : storeDisconnected ? (
                      <span className="mt-0.5 block text-xs text-[var(--status-warning-text)]">
                        店铺未连接，请先完成 API 授权或登录。<Link href="/stores" className="font-medium underline underline-offset-2 hover:text-[var(--accent-brand)]">前往店铺管理</Link>
                      </span>
                    ) : quotaInsufficient ? (
                      <span className="mt-0.5 block text-xs font-medium text-[var(--status-danger-text)]">
                        额度不满足发布 SKC 额度（需 {neededSkcs}），不可发布
                      </span>
                    ) : (
                      <span className="mt-0.5 block text-xs text-[var(--text-muted)]">{storeSelectionReady ? "可选择" : blocks.failed ? "状态未知" : "正在查询…"}</span>
                    )}
                  </span>
                  {result ? (
                    <StatusBadge tone={result.ok && task?.group !== "failed" ? "success" : "warning"} className="shrink-0 text-xs">
                      {!result.ok ? "未启动" : task?.group === "failed" ? "失败" : task?.group === "completed" ? "已完成" : "已启动"}
                    </StatusBadge>
                  ) : null}
                </Row>
              );
            })}
            {!stores.length ? (
              <p className="px-4 py-8 text-center text-sm text-[var(--text-muted)]">
                当前平台还没有店铺，请先前往店铺管理添加。
              </p>
            ) : null}
          </fieldset>
          {results.some((item) => !item.ok && item.code === "draft_not_ready") ? (
            <Link
              href={`/publishing/drafts/${encodeURIComponent(platformDraftId)}`}
              className="mt-3 inline-block text-xs font-medium text-[var(--accent-brand)] hover:underline"
            >
              打开草稿，处理待确认项 →
            </Link>
          ) : null}
          {stage === "done" && !results.some((result) => progress.some((task) => task.attemptId === result.attemptId && task.group === "failed"))
            ? <PublicationResultBanner succeeded={succeeded} attemptId={results.find((item) => item.ok)?.attemptId} allSubmitted={allSubmitted} /> : null}
          {error ? (
            <p role="alert" className="mt-4 rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-3 text-sm text-[var(--status-danger-text)]">
              {error}
            </p>
          ) : null}
        </div>
        <footer className="flex items-center justify-between gap-3 border-t border-[var(--border-default)] px-6 py-3.5">
          <p role="status" className="text-xs text-[var(--text-muted)]">
            {stage === "done"
              ? `已启动 ${succeeded} 家，未启动 ${results.length - succeeded} 家`
              : `已选择 ${selectedStoreIds.length} 家店铺`}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" type="button" disabled={publishing} onClick={() => dialogRef.current?.close()}>
              {stage === "done" ? "完成" : "取消"}
            </Button>
            {stage !== "done" ? (
              <Button variant="primary" size="sm" type="submit" disabled={publishing || !selectedStoreIds.length || !revisionId}>
                {publishing ? "正在创建…" : "确认创建发布任务"}
              </Button>
            ) : null}
          </div>
        </footer>
      </form>
    </dialog>
  );
}

async function deleteFromPool(url: string, values: Record<string, string>): Promise<void> {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  const response = await fetch(url, { method: "POST", body: form, headers: { Accept: "application/json" } });
  if (response.ok) return;
  const body = await response.json().catch(() => null) as { detail?: unknown } | null;
  throw new Error(typeof body?.detail === "string" ? body.detail : "删除失败，请重试。");
}

function draftPrice(content: PlatformProduct["content"]): string {
  const skus = content.skus?.filter((sku) => sku.enabled) ?? [];
  if (!skus.length || skus.some((sku) =>
    !sku.price?.confirmed || !sku.price.amount?.trim() || !Number.isFinite(Number(sku.price.amount)))) return "待设置";
  const currency = typeof content.defaults?.currency === "string" ? content.defaults.currency.trim() : "";
  const prices = skus.map((sku) => Number(sku.price!.amount));
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  return `${currency ? `${currency} ` : ""}${min.toFixed(2)}${max !== min ? `–${max.toFixed(2)}` : ""}`;
}

function draftInventory(content: PlatformProduct["content"]): string {
  const skus = content.skus?.filter((sku) => sku.enabled) ?? [];
  if (!skus.length || skus.some((sku) => !Number.isInteger(sku.inventory) || Number(sku.inventory) < 0)) return "待设置";
  return String(skus.reduce((sum, sku) => sum + sku.inventory!, 0));
}

function displayMoney(amount: string, currency: string): string {
  return amount.trim() && Number.isFinite(Number(amount)) ? `${currency} ${Number(amount).toFixed(2)}` : "—";
}

function claimTime(value?: string): string {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai", hourCycle: "h23",
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date(value));
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

const rowCellClass = "px-3.5 py-2.5 text-xs";
const rowSourceLinkClass = "font-medium text-[var(--accent-brand)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]";

function ImagePlaceholder({ compact = false, large = false }: { compact?: boolean; large?: boolean }) {
  const size = compact ? "size-11" : large ? "size-20" : "size-14";
  return (
    <span
      aria-label="暂无商品图"
      className={`grid ${size} shrink-0 place-items-center rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-subtle)]`}
    >
      暂无图
    </span>
  );
}

function ProductImage({ src, alt, compact = false, large = false }: { src: string; alt: string; compact?: boolean; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <ImagePlaceholder compact={compact} large={large} />;
  const size = compact ? "size-11" : large ? "size-20" : "size-14";
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      onError={() => setFailed(true)}
      className={`${size} shrink-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] object-cover`}
    />
  );
}

function assetUrl(sourceProductId: string, resourceRef: string) {
  return `/api/collection/shared-products/${encodeURIComponent(sourceProductId)}/assets?ref=${encodeURIComponent(resourceRef)}`;
}

function platformLabel(platform: string) {
  return platform === "shein-us-marketplace" ? "SHEIN US Marketplace" : platform;
}
