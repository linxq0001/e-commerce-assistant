"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { publicationFailureDetail } from "@/components/publishing-ui-labels";
import { PlatformDraftBatchDialog } from "./platform-draft-batch-dialog";
import { PlatformDraftCopyActions } from "./platform-draft-copy-actions";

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
      status: "queued" | "running" | "pending_confirmation" | "confirmed" | "failed" | "stale";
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
    }>;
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

type ClaimProduct = {
  sourceProductId: string;
  sourcePlatform: string;
  sourceProductCode: string;
  title: string;
  imageResourceRef?: string;
};

type Store = { storeId: string; name: string; platform: string; connectionStatus?: string };

type DraftFilter = "all" | "ready" | "needs_input";

const draftColumns = [
  ["商品", "min-w-[320px]"],
  ["草稿状态", "min-w-[200px]"],
  ["平台类目", "min-w-[150px]"],
  ["售价 / 库存", "min-w-[130px]"],
  ["操作", "min-w-[230px]"],
] as const;

// 发布服务给出的草稿缺失项代码，用来把“待完善”展开成可读清单。
const draftIssueLabels: Record<string, string> = {
  "product-code:required": "货号",
  "title:required": "标题",
  "description:required": "描述",
  "category:required": "类目",
  "skus:incomplete": "售价/库存",
  "media:required": "图片",
  "media:classification-pending": "图片分类",
};

function draftMissingLabels(product: PlatformProduct): string[] {
  return (product.validationIssues ?? []).map((issue) => draftIssueLabels[issue] ?? issue);
}

function isDraftReady(product: PlatformProduct): boolean {
  return draftMissingLabels(product).length === 0;
}

export function PlatformProductClaimForm({
  products,
  selectedPlatform,
}: {
  products: ClaimProduct[];
  selectedPlatform: string;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const selectedIds = useMemo(() => new Set(selected), [selected]);

  return (
    <Card className="mt-6 overflow-hidden">
      <details>
        <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-5 marker:hidden sm:px-6">
          <span className="min-w-0">
            <span className="garden-caption block font-medium text-[var(--garden-rose)]">领取新商品</span>
            <span className="mt-2 block text-sm leading-6 text-[var(--garden-muted)]">
              {products.length
                ? `${products.length} 件采集商品可以生成 ${platformLabel(selectedPlatform)} 发布草稿`
                : "当前平台没有待领取的采集商品"}
            </span>
          </span>
          <span className="garden-caption shrink-0 rounded-full border border-[var(--garden-border-strong)] px-3.5 py-2 font-medium text-[var(--garden-plum)]">展开</span>
        </summary>
        <form action="/api/publishing/platform-products/claims" method="post" className="border-t border-[var(--garden-border)] px-5 py-5 sm:px-6">
          <input type="hidden" name="platform" value={selectedPlatform} />
          <input type="hidden" name="returnPlatform" value={selectedPlatform} />
          {products.length ? (
            <fieldset>
              <legend className="garden-caption text-[var(--garden-muted)]">选择要生成发布草稿的采集商品</legend>
              <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                {products.map((product) => {
                  const imageUrl = product.imageResourceRef
                    ? assetUrl(product.sourceProductId, product.imageResourceRef)
                    : null;
                  const picked = selectedIds.has(product.sourceProductId);
                  return (
                    <label key={product.sourceProductId} className={`flex cursor-pointer items-center gap-3 rounded-xl border p-3 transition-colors ${
                      picked
                        ? "border-[var(--garden-rose)] bg-[var(--garden-cream)]"
                        : "border-[var(--garden-border)] bg-[var(--garden-surface)] hover:border-[var(--garden-border-strong)]"
                    }`}>
                      <input
                        type="checkbox"
                        name="sourceProductId"
                        value={product.sourceProductId}
                        checked={picked}
                        onChange={() => setSelected((current) => current.includes(product.sourceProductId)
                          ? current.filter((id) => id !== product.sourceProductId)
                          : [...current, product.sourceProductId])}
                        className={rowCheckboxClass}
                      />
                      {imageUrl ? <ProductImage src={imageUrl} alt="" compact /> : <ImagePlaceholder compact />}
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-[var(--garden-plum)]">{product.title}</span>
                        <span className="garden-caption mt-1 block truncate text-[var(--garden-muted)]">{product.sourcePlatform} / {product.sourceProductCode}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ) : (
            <p className="garden-caption rounded-[var(--radius)] bg-[var(--garden-cream)] px-4 py-5 text-[var(--garden-muted)]">当前平台没有新的可领取商品。</p>
          )}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--garden-border)] pt-4">
            <p className="garden-caption text-[var(--garden-muted)]">已选择 <span className="tabular-nums text-[var(--garden-plum)]">{selected.length}</span> 件</p>
            <Button type="submit" variant="primary" disabled={!selected.length} className="text-xs">确认领取</Button>
          </div>
        </form>
      </details>
    </Card>
  );
}

export function PlatformProductPool({
  products,
  stores,
  selectedPlatform,
}: {
  products: PlatformProduct[];
  stores: Store[];
  selectedPlatform: string;
}) {
  const [currentProducts, setCurrentProducts] = useState(products);
  const [query, setQuery] = useState("");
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
  const needsInputCount = currentProducts.filter((product) => !isDraftReady(product)).length;
  const draftFilters: Array<{ value: DraftFilter; label: string; count: number }> = [
    { value: "all", label: "全部草稿", count: currentProducts.length },
    { value: "ready", label: "待发布", count: currentProducts.length - needsInputCount },
    { value: "needs_input", label: "待完善", count: needsInputCount },
  ];
  const visibleProducts = currentProducts.filter((product) => {
    if (draftFilter === "ready" && !isDraftReady(product)) return false;
    if (draftFilter === "needs_input" && isDraftReady(product)) return false;
    const haystack = [
      product.content.title?.value,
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
      status: isDraftReady(product) ? "ready" as const : "needs_input" as const,
      validationIssues: product.validationIssues ?? [],
    }));

  if (!currentProducts.length) {
    return (
      <section className="mt-6 rounded-[var(--radius)] bg-[var(--garden-plum)] px-6 py-14 text-center text-[var(--garden-cream)]">
        <h2 className="garden-heading text-2xl font-semibold">还没有发布草稿</h2>
        <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-[var(--garden-peach)]">在下方领取采集商品，系统会按“来源商品 × 目标平台”生成一份发布草稿；先完善统一内容，点击发布时再选择店铺。</p>
      </section>
    );
  }

  return (
    <Card aria-label="发布草稿" className="mt-6 overflow-hidden">
      <div className="flex flex-col gap-4 border-b border-[var(--garden-border)] px-5 py-5 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
        <div role="group" aria-label="草稿状态筛选" className="flex flex-wrap gap-2">
          {draftFilters.map((filter) => {
            const active = draftFilter === filter.value;
            return <button
              key={filter.value}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setDraftFilter(filter.value);
                setPage(1);
              }}
              className={`garden-caption inline-flex min-h-10 items-center gap-2 rounded-full border px-3.5 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--garden-rose)] ${
                active
                  ? "border-[var(--garden-plum)] bg-[var(--garden-plum)] text-[var(--garden-cream)]"
                  : "border-[var(--garden-border-strong)] text-[var(--garden-muted)] hover:border-[var(--garden-rose)] hover:text-[var(--garden-plum)]"
              }`}
            >
              {filter.label}
              <span className={`tabular-nums ${active ? "text-[var(--garden-peach)]" : "text-[var(--garden-border-strong)]"}`}>{filter.count}</span>
            </button>;
          })}
        </div>
        <label className="w-full lg:w-72">
          <span className="sr-only">搜索发布草稿</span>
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setPage(1);
            }}
            placeholder="搜索标题、货号或来源 ID"
            className={searchInputClass}
          />
        </label>
      </div>

      {visibleProducts.length ? <>
        <div className="selection-table-scroll overflow-x-auto">
          <table aria-label="发布草稿列表" className="w-full min-w-[1060px] border-collapse text-left text-sm text-[var(--garden-plum)]">
            <thead className="garden-caption bg-[var(--garden-cream)] text-[var(--garden-muted)]">
              <tr>
                <th scope="col" className="w-11 px-4 py-3"><input type="checkbox" aria-label="选择本页草稿" className={rowCheckboxClass} checked={pageProducts.length > 0 && selectedOnPage === pageProducts.length} onChange={(event) => {
                  const ids = pageProducts.map((product) => product.platformProductId);
                  setSelectedIds((current) => event.target.checked ? [...new Set([...current, ...ids])] : current.filter((id) => !ids.includes(id)));
                }} /></th>
                {draftColumns.map(([label, width]) => <th key={label} scope="col" className={`${width} px-3 py-3 font-medium`}>{label}</th>)}
              </tr>
            </thead>
            <tbody>
              {pageProducts.map((product) => <PlatformDraftRow
                key={product.platformProductId}
                product={product}
                stores={stores.filter((store) => store.platform === selectedPlatform)}
                selected={selectedIds.includes(product.platformProductId)}
                onSelect={() => setSelectedIds((current) => current.includes(product.platformProductId)
                  ? current.filter((id) => id !== product.platformProductId) : [...current, product.platformProductId])}
                onDeleteDraft={() => {
                  setCurrentProducts((current) => current.filter((item) => item.platformProductId !== product.platformProductId));
                  setSelectedIds((current) => current.filter((id) => id !== product.platformProductId));
                }}
              />)}
            </tbody>
          </table>
        </div>
        <footer className="flex flex-col gap-3 border-t border-[var(--garden-border)] px-5 py-4 garden-caption sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="primary"
              type="button"
              disabled={!selectedDrafts.length}
              onClick={() => setShowBatch(true)}
              aria-haspopup="dialog"
              aria-expanded={showBatch}
              className="text-xs"
            >批量发布{selectedDrafts.length ? `（${selectedDrafts.length} 件）` : ""}</Button>
            {selectedDrafts.length ? <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-[var(--garden-muted)] underline decoration-[var(--garden-border-strong)] underline-offset-2 hover:text-[var(--garden-plum)]"
            >清空选择</button> : null}
          </div>
          <label className="flex items-center gap-2 text-[var(--garden-muted)]">每页显示
            <select
              value={pageSize}
              onChange={(event) => {
                setPageSize(Number(event.currentTarget.value));
                setPage(1);
              }}
              className="min-h-10 rounded-xl border border-[var(--garden-border-strong)] bg-[var(--garden-surface)] px-3 py-2 text-[var(--garden-plum)] focus-visible:outline-2 focus-visible:outline-[var(--garden-rose)]"
            >
              {[20, 50, 100].map((size) => <option key={size} value={size}>{size} 条 / 页</option>)}
            </select>
          </label>
          <div className="flex items-center justify-between gap-3 sm:justify-end">
            <span className="text-[var(--garden-muted)]">{selectedIds.length ? `已选 ${selectedIds.length} 件 · ` : ""}第 {currentPage} / {pageCount} 页，共 {visibleProducts.length} 件</span>
            <Button variant="outline" type="button" disabled={currentPage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))} className="text-xs">上一页</Button>
            <Button variant="outline" type="button" disabled={currentPage >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))} className="text-xs">下一页</Button>
          </div>
        </footer>
      </> : <p className="px-6 py-14 text-center text-sm text-[var(--garden-muted)]">没有匹配的发布草稿。</p>}
      {showBatch ? <PlatformDraftBatchDialog
        platform={selectedPlatform}
        drafts={selectedDrafts}
        stores={stores.filter((store) => store.platform === selectedPlatform)}
        onClose={() => setShowBatch(false)}
      /> : null}
    </Card>
  );
}

function PlatformDraftRow({ product, stores, selected, onSelect, onDeleteDraft }: {
  product: PlatformProduct;
  stores: Store[];
  selected: boolean;
  onSelect: () => void;
  onDeleteDraft: () => void;
}) {
  const [showPublish, setShowPublish] = useState(false);
  const [deletingProduct, setDeletingProduct] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const media = product.content.media?.[0]?.sourceAssetRef;
  const title = product.content.title?.value || product.content.sourceTitle || product.sourceProductId;
  const source = product.sourceSummary ?? product.sourceProduct;
  const sourceCode = source?.source.productId ?? "—";
  const sourceCategory = source?.source.sourceCategory;
  const category = product.content.categoryId;
  const sourcePrice = source?.purchasePrice?.money;
  const sourceUrl = source?.source.canonicalUrl;
  const missing = draftMissingLabels(product);
  const editHref = `/publishing/drafts/${encodeURIComponent(product.platformProductId)}`;
  return (
    <>
      <tr className={`border-t border-[var(--garden-border)] align-top ${selected ? "bg-[var(--garden-cream)]" : "bg-[var(--garden-surface)] hover:bg-[var(--garden-cream)]/40"}`}>
        <td className="px-4 py-4"><input type="checkbox" aria-label={`选择 ${title}`} checked={selected} onChange={onSelect} className={rowCheckboxClass} /></td>
        <td className="px-3 py-4">
          <div className="flex items-start gap-3">
            <Link href={editHref} aria-label={`完善草稿 ${title}`} className="shrink-0">{media ? <ProductImage src={assetUrl(product.sourceProductId, media)} alt="" /> : <ImagePlaceholder />}</Link>
            <div className="min-w-0 max-w-[360px]">
              <h3 className="garden-heading text-sm font-medium leading-5"><Link href={editHref} className="line-clamp-2 hover:text-[var(--garden-rose)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--garden-rose)]">{title}</Link></h3>
              <p className="mt-2 garden-caption text-[var(--garden-muted)]">
                <span className="text-[var(--garden-border-strong)]">来源</span> {sourceUrl
                  ? <a href={sourceUrl} target="_blank" rel="noreferrer" className={rowActionClass}>{source?.source.platform ?? "查看来源"}</a>
                  : <Link href={`/collection/products/${encodeURIComponent(product.sourceProductId)}`} className={rowActionClass}>{source?.source.platform ?? "查看来源"}</Link>}
                <span className="mx-2" aria-hidden="true">·</span>
                <span className="text-[var(--garden-border-strong)]">来源货号</span> <span className="tabular-nums">{sourceCode}</span>
              </p>
              <p className="mt-1.5 garden-caption text-[var(--garden-muted)]">
                <span className="text-[var(--garden-border-strong)]">货源价</span> <span className="tabular-nums">{sourcePrice ? displayMoney(sourcePrice.amount, sourcePrice.currency) : "—"}</span>
                <span className="mx-2" aria-hidden="true">·</span>
                <span className="text-[var(--garden-border-strong)]">认领</span> <span className="tabular-nums">{claimTime(product.createdAt)}</span>
              </p>
            </div>
          </div>
        </td>
        <td className={rowCellClass}>
          <span className={`garden-caption inline-flex rounded-full border px-3 py-1 font-medium ${
            missing.length
              ? "border-[var(--garden-peach)] bg-[var(--garden-cream)] text-[var(--garden-plum)]"
              : "border-[var(--garden-leaf)] bg-[var(--garden-leaf)]/25 text-[var(--garden-leaf-ink)]"
          }`}>{missing.length ? "待完善" : "待发布"}</span>
          {missing.length
            ? <ul className="mt-2 flex flex-wrap gap-1.5">
              {missing.slice(0, 3).map((label) => <li key={label} className="garden-caption rounded-full border border-[var(--garden-border)] px-2 py-0.5 text-[var(--garden-muted)]">{label}</li>)}
              {missing.length > 3 ? <li className="garden-caption rounded-full border border-[var(--garden-border)] px-2 py-0.5 text-[var(--garden-muted)]">另 {missing.length - 3} 项</li> : null}
            </ul>
            : <p className="garden-caption mt-2 text-[var(--garden-muted)]">基础内容已填写</p>}
          <PlatformDraftCopyActions
            draftId={product.platformProductId}
            generation={product.content.copyGeneration}
            hasAiCopy={product.content.title?.source === "ai_suggestion"
              || product.content.description?.source === "ai_suggestion"}
          />
        </td>
        <td className={rowCellClass}>
          <p className="garden-caption leading-6">{category || "待选择"}</p>
          {sourceCategory ? <p className="mt-1.5 garden-caption leading-5 text-[var(--garden-muted)]">来源：{sourceCategory.path.length ? sourceCategory.path.join(" > ") : sourceCategory.name}</p> : null}
        </td>
        <td className={`${rowCellClass} garden-caption tabular-nums`}>
          <p className="whitespace-nowrap">{draftPrice(product.content)}</p>
          <p className="mt-1.5 text-[var(--garden-muted)]">{draftInventory(product.content)} 件</p>
        </td>
        <td className={rowCellClass}><div className="flex items-center gap-2 whitespace-nowrap">
          <Link href={editHref} className={buttonVariants({ variant: "outline", className: "text-xs" })}>完善草稿</Link>
          <Button variant="primary" type="button" onClick={() => setShowPublish(true)} aria-haspopup="dialog" aria-expanded={showPublish} className="text-xs">发布</Button>
          <button
            type="button"
            disabled={deletingProduct}
            aria-label={`删除发布草稿 ${title}`}
            onClick={async () => {
              if (!window.confirm(`确定删除发布草稿“${title}”吗？`)) return;
              setDeletingProduct(true);
              setDeleteError("");
              try {
                await deleteFromPool(`/api/publishing/platform-products/${encodeURIComponent(product.platformProductId)}/delete`, { platform: product.platform });
                onDeleteDraft();
              } catch (error) {
                setDeleteError(error instanceof Error ? error.message : "删除失败，请重试。");
              } finally {
                setDeletingProduct(false);
              }
            }}
            className={buttonVariants({ variant: "outline", className: "text-xs text-[var(--garden-rose)] disabled:cursor-wait disabled:opacity-50" })}
          >{deletingProduct ? "删除中" : "删除"}</button>
        </div>
          {deleteError ? <p role="alert" className="mt-2 max-w-44 whitespace-normal text-xs leading-5 text-[var(--garden-rose)]">{deleteError}</p> : null}
          {showPublish ? <PlatformProductPublishDialog platformDraftId={product.platformProductId} revisionId={product.revisionId ?? ""} title={title} stores={stores} onClose={() => setShowPublish(false)} /> : null}
        </td>
      </tr>
    </>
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

export function PlatformProductPublishDialog({ platformDraftId, revisionId, title, stores, onClose }: {
  platformDraftId: string;
  revisionId: string;
  title: string;
  stores: Store[];
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const idempotencyKey = useRef<string | null>(null);
  const [selectedStoreIds, setSelectedStoreIds] = useState<string[]>([]);
  const [stage, setStage] = useState<"select" | "done">("select");
  const [results, setResults] = useState<StorePublicationResult[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState("");
  const succeeded = results.filter((item) => item.ok).length;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (publishing || !selectedStoreIds.length || stage === "done") return;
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
        signal: AbortSignal.timeout(30_000),
      });
      const body = await response.json().catch(() => null) as {
        detail?: string;
        revisionId?: string;
        items?: StorePublicationResult[];
      } | null;
      if (!response.ok || !body?.items) {
        setError(body?.detail || "发布页面打开失败，请重试。");
        return;
      }
      setResults(body.items);
      setStage("done");
    } catch {
      setError("请求中断，无法确认发布任务是否创建。请到发布调度台查看后再重试。");
    } finally {
      setPublishing(false);
    }
  }

  return <dialog ref={dialogRef} aria-labelledby={titleId} className="garden-store-dialog" onClose={onClose} onCancel={(event) => { if (publishing) event.preventDefault(); }}>
    <header className="flex items-start justify-between gap-4 border-b border-[var(--garden-border)] px-6 py-5">
      <div className="min-w-0">
        <h2 id={titleId} className="garden-heading text-3xl font-semibold">{stage === "select" ? "选择发布店铺" : "发布进度"}</h2>
        <p className="mt-2 line-clamp-2 text-sm text-[var(--garden-muted)]">{title}</p>
      </div>
      <Button variant="outline" type="button" aria-label="关闭确认发布" disabled={publishing} onClick={() => dialogRef.current?.close()} className="shrink-0 px-3">×</Button>
    </header>
    <form onSubmit={submit} aria-busy={publishing} className="flex min-h-0 flex-col">
      <div className="min-h-0 overflow-y-auto px-6 py-5">
        <fieldset disabled={publishing || stage !== "select"} className="overflow-hidden rounded-xl border border-[var(--garden-border)]">
          <legend className="sr-only">选择要发布的店铺</legend>
          {stores.map((store) => {
            const storeDisconnected = Boolean(store.connectionStatus) && store.connectionStatus !== "connected";
            const result = results.find((item) => item.storeId === store.storeId);
            return <label key={store.storeId} className="flex min-h-14 cursor-pointer items-start gap-3 border-t border-[var(--garden-border)] px-4 py-3 first:border-t-0 hover:bg-[var(--garden-cream)]/40">
              <input
                type="checkbox"
                name="storeId"
                value={store.storeId}
                checked={selectedStoreIds.includes(store.storeId)}
                onChange={(event) => setSelectedStoreIds((ids) => event.target.checked ? [...ids, store.storeId] : ids.filter((id) => id !== store.storeId))}
                className={`${rowCheckboxClass} mt-0.5`}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{store.name}</span>
                {result
                  ? <span className="garden-caption mt-1 block text-[var(--garden-muted)]">{result.ok ? "正在打开平台页面并填表" : publicationFailureDetail(result)}</span>
                  : storeDisconnected
                  ? <span className="garden-caption mt-1 block text-[var(--garden-muted)]">店铺未连接，请先完成登录：<Link href="/stores" className="underline decoration-[var(--garden-border-strong)] underline-offset-2 hover:text-[var(--garden-rose)]">前往店铺管理</Link></span>
                  : <span className="garden-caption mt-1 block text-[var(--garden-muted)]">可选择</span>}
              </span>
              {result ? <span className={`garden-caption shrink-0 rounded-full px-2.5 py-1 ${result.ok ? "bg-[var(--garden-leaf)]/25 text-[var(--garden-leaf-ink)]" : "bg-[var(--garden-lilac)] text-[var(--garden-muted)]"}`}>{result.ok ? "已启动" : "未启动"}</span> : null}
            </label>;
          })}
          {!stores.length ? <p className="px-4 py-8 text-center text-sm text-[var(--garden-muted)]">当前平台还没有店铺，请先前往店铺管理添加。</p> : null}
        </fieldset>
        {results.some((item) => !item.ok && item.code === "draft_not_ready") ? <Link
          href={`/publishing/drafts/${encodeURIComponent(platformDraftId)}`}
          className="mt-3 inline-block text-sm underline"
        >完善草稿并确认待确认项</Link> : null}
        {stage === "done" ? <p role="status" className="mt-4 rounded-xl bg-[var(--garden-leaf)]/25 p-3 text-sm text-[var(--garden-leaf-ink)]">已启动 {succeeded} 个发布任务。<Link href="/publishing" className="underline">查看进度</Link></p> : null}
        {error ? <p role="alert" className="mt-4 rounded-xl bg-[var(--garden-cream)] p-3 text-sm text-[var(--garden-plum)]">{error}</p> : null}
      </div>
      <footer className="flex items-center justify-between gap-3 border-t border-[var(--garden-border)] px-6 py-4">
        <p role="status" className="garden-caption text-[var(--garden-muted)]">{stage === "done" ? `已启动 ${succeeded} 家，未启动 ${results.length - succeeded} 家` : `已选择 ${selectedStoreIds.length} 家店铺`}</p>
        <div className="flex gap-2">
          <Button variant="outline" type="button" disabled={publishing} onClick={() => dialogRef.current?.close()}>{stage === "done" ? "完成" : "取消"}</Button>
          {stage !== "done" ? <Button variant="primary" type="submit" disabled={publishing || !selectedStoreIds.length || !revisionId}>{publishing ? "正在打开…" : "进入发布页面"}</Button> : null}
        </div>
      </footer>
    </form>
  </dialog>;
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

const rowCellClass = "px-3 py-4 text-xs";
const rowCheckboxClass = "size-4 accent-[var(--garden-rose)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--garden-rose)]";
const rowActionClass = "garden-caption font-medium text-[var(--garden-rose)] hover:text-[var(--garden-rose-hover)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--garden-rose)]";

export function PlatformProductEditor({ product, selectedPlatform }: { product: PlatformProduct; stores: Store[]; selectedPlatform: string }) {
  const skus = product.content.skus ?? [];
  const sourceProduct = product.sourceProduct;
  const imageRef = sourceProduct?.resources.find((resource) => resource.kind === "image" && resource.role === "main")?.resourceRef
    ?? sourceProduct?.resources.find((resource) => resource.kind === "image")?.resourceRef
    ?? product.content.media?.[0]?.sourceAssetRef;
  const sourceTitle = sourceProduct?.title.text || product.content.sourceTitle || "未提供来源标题";
  const imageCount = sourceProduct?.resources.filter((resource) => resource.kind === "image").length;
  const videoCount = sourceProduct?.resources.filter((resource) => resource.kind === "video").length;

  return (
    <article className="min-w-0 p-5 sm:p-6 lg:p-8">
      <header className="flex flex-col gap-4 border-b border-[#e2cfd0] pb-5 sm:flex-row sm:items-start">
        {imageRef ? <ProductImage src={assetUrl(product.sourceProductId, imageRef)} alt={sourceTitle} large /> : <ImagePlaceholder large />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-[#b9d59f] px-2.5 py-1 text-xs font-semibold text-[#244332]">已领取</span>
            <span className="font-mono text-xs text-[#835c71]">当前修订 v{product.version}</span>
          </div>
          <h3 className="mt-3 text-lg font-semibold leading-6">{product.content.title?.value || sourceTitle}</h3>
          <p className="mt-1 line-clamp-2 text-xs leading-5 text-[#835c71]">来源标题：{sourceTitle}</p>
          <p className="mt-2 font-mono text-[11px] text-[#835c71]">{platformLabel(product.platform)} / {product.sourceProductId}</p>
        </div>
      </header>

      <form action={`/api/publishing/platform-products/${encodeURIComponent(product.platformProductId)}/revisions`} method="post" className="pt-6">
        <input type="hidden" name="returnPlatform" value={selectedPlatform} />
        {sourceProduct ? <section aria-labelledby="source-product-overview" className="border-b border-[#e2cfd0] pb-6">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-[#c24b61]">来源商品</p>
              <h4 id="source-product-overview" className="mt-1 text-base font-semibold">商品原始信息</h4>
            </div>
            <span className="text-xs text-[#835c71]">只读，不会随平台编辑而改变</span>
          </div>
          <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
            <SourceInfo label="采购参考价" value={sourceProduct.purchasePrice ? formatMoney(sourceProduct.purchasePrice.money.amount, sourceProduct.purchasePrice.money.currency) : "暂未获得可靠价格"} />
            <SourceInfo label="来源类目" value={sourceProduct.source.sourceCategory?.path.join(" / ") ?? "未识别"} />
            <SourceInfo label="可售规格" value={`${skus.length} 个组合`} />
            <SourceInfo label="本地素材" value={`${imageCount ?? 0} 张图片，${videoCount ?? 0} 个视频`} />
          </dl>
        </section> : null}

        <PurchasableSkuSelector sourceProduct={sourceProduct} skus={skus} />

        <fieldset>
          <legend className="text-base font-semibold">商品内容</legend>
          <p className="mt-1 text-xs leading-5 text-[#835c71]">这些内容可复用于当前平台的多个店铺。</p>
          <label className={labelClass}>
            英文标题
            <input name="title" defaultValue={product.content.title?.value ?? ""} required className={inputClass} />
          </label>
          <label className={labelClass}>
            英文描述
            <textarea name="description" defaultValue={product.content.description?.value ?? ""} rows={5} className={`${inputClass} resize-y leading-6`} />
          </label>
        </fieldset>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#e2cfd0] pt-5">
          <p className="text-xs text-[#835c71]">保存将创建新的不可变修订。</p>
          <button className={primaryButtonClass}>保存商品内容</button>
        </div>
      </form>

    </article>
  );
}

function PurchasableSkuSelector({
  sourceProduct,
  skus,
}: {
  sourceProduct: PlatformProduct["sourceProduct"];
  skus: NonNullable<PlatformProduct["content"]["skus"]>;
}) {
  const sourceSkuById = new Map(sourceProduct?.variants.skus.map((sku) => [sku.sourceSkuId, sku]) ?? []);
  const axisByCode = new Map(sourceProduct?.variants.axes.map((axis) => [axis.code, axis]) ?? []);
  const [enabledSkuIds, setEnabledSkuIds] = useState(() => new Set(skus.filter((sku) => sku.enabled !== false).map((sku) => sku.sourceSkuId)));

  return <fieldset className="mb-6 border-b border-[#e2cfd0] pb-6">
    <legend className="text-base font-semibold">可采购规格</legend>
    <p className="mt-1 text-xs leading-5 text-[#835c71]">选择要保留到发布草稿的实际规格组合。来源商品数据保持只读。</p>
    {skus.length ? <div className="mt-4 grid gap-2 sm:grid-cols-2">
      {skus.map((sku) => {
        const sourceSku = sourceSkuById.get(sku.sourceSkuId);
        const selectionLabel = sourceSku?.selections.map((selection) => {
          const axis = axisByCode.get(selection.axisCode);
          const value = axis?.values.find((item) => item.valueId === selection.valueId);
          return value?.label ?? selection.valueId;
        }).join(" / ") || sku.sourceSkuId;
        return <label key={sku.sourceSkuId} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
          enabledSkuIds.has(sku.sourceSkuId) ? "border-[#c24b61]/45 bg-[#fff0e7]" : "border-[#e2cfd0] bg-[#fffaf7] hover:border-[#cbaeb5]"
        }`}>
          <input type="hidden" name="skuSourceId" value={sku.sourceSkuId} />
          <input type="checkbox" name="enabledSkuId" value={sku.sourceSkuId} checked={enabledSkuIds.has(sku.sourceSkuId)} onChange={(event) => {
            const enabled = event.currentTarget.checked;
            setEnabledSkuIds((current) => {
              const next = new Set(current);
              if (enabled) next.add(sku.sourceSkuId);
              else next.delete(sku.sourceSkuId);
              return next;
            });
          }} className="mt-0.5 size-4 shrink-0 accent-[#c24b61]" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-[#351b35]">{selectionLabel}</span>
            <span className="mt-1 block font-mono text-[10px] text-[#835c71]">{sku.sourceSkuId}</span>
            <span className="sr-only">{sku.sourceSkuId} 平台规格名</span>
            <input name="skuName" defaultValue={sku.name ?? ""} placeholder="平台规格名（可选）" className={`${inputClass} mt-3`} />
          </span>
        </label>;
      })}
    </div> : <p className="mt-4 rounded-xl bg-[#fff0e7] px-4 py-3 text-sm text-[#835c71]">这个商品没有可选择的 SKU。</p>}
  </fieldset>;
}

function SourceInfo({ label, value }: { label: string; value: string }) {
  return <div className="rounded-xl bg-[#fff0e7] px-3 py-3">
    <dt className="text-xs text-[#835c71]">{label}</dt>
    <dd className="mt-1 break-words text-sm font-medium text-[#351b35]">{value}</dd>
  </div>;
}

function ImagePlaceholder({ compact = false, large = false }: { compact?: boolean; large?: boolean }) {
  const size = compact ? "size-12" : large ? "size-24" : "size-14";
  return <span aria-label="暂无商品图" className={`grid ${size} shrink-0 place-items-center rounded-lg border border-dashed border-[var(--garden-border-strong)] bg-[var(--garden-surface)] text-[10px] text-[var(--garden-muted)]`}>暂无图</span>;
}

function ProductImage({ src, alt, compact = false, large = false }: { src: string; alt: string; compact?: boolean; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <ImagePlaceholder compact={compact} large={large} />;
  const size = compact ? "size-12" : large ? "size-24" : "size-14";
  return <img src={src} alt={alt} onError={() => setFailed(true)} className={`${size} shrink-0 rounded-lg border border-[var(--garden-border)] object-cover`} />;
}

function assetUrl(sourceProductId: string, resourceRef: string) {
  return `/api/collection/shared-products/${encodeURIComponent(sourceProductId)}/assets?ref=${encodeURIComponent(resourceRef)}`;
}

const inputClass = "mt-2 block min-h-10 w-full rounded-xl border border-[var(--garden-border-strong)] bg-[var(--garden-surface)] px-3 py-2.5 font-sans text-sm text-[var(--garden-plum)] outline-none placeholder:text-[var(--garden-muted)] focus:border-[var(--garden-rose)] focus:ring-2 focus:ring-[var(--garden-rose)]/20";
const searchInputClass = "block min-h-10 w-full rounded-xl border border-[var(--garden-border-strong)] bg-[var(--garden-surface)] px-3 py-2.5 font-sans text-sm text-[var(--garden-plum)] outline-none placeholder:text-[var(--garden-muted)] focus:border-[var(--garden-rose)] focus:ring-2 focus:ring-[var(--garden-rose)]/20";
const labelClass = "mt-5 block text-xs font-medium text-[#5d3a5a]";
const primaryButtonClass = "whitespace-nowrap rounded-full bg-[#c24b61] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#a93750] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-40";

function platformLabel(platform: string) {
  return platform === "shein-us-marketplace" ? "SHEIN US Marketplace" : platform;
}

function formatMoney(amount: string, currency: string) {
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(Number(amount));
}
