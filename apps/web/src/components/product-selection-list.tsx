"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { PublishStoreDialog } from "@/components/product-selection-row-details";
import { SelectedProductRow } from "@/components/selection/selected-product-row";
import { Button, buttonVariants } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { PaginationNav } from "@/components/ui/pagination-nav";
import type { SelectionProductImage } from "@/lib/collection-service-client";
import type {
  ForwarderDirectory,
  ProductSelectionPageData,
  ProductSelectionRecord,
} from "@/lib/product-selection-types";
import type { PublishingStoreOption } from "@/lib/publishing-service-client";

const inputClassName =
  "min-h-11 w-full rounded-md border border-stone-300 bg-white px-3 text-sm text-stone-950 outline-none placeholder:text-stone-400 focus:border-amber-600 focus:ring-2 focus:ring-amber-200";

export function ProductSelectionList({
  data,
  currentPage,
  pageCount,
  pageSize = 10,
  productCode = "",
  category = "",
  recommended = "",
  createdDate = "",
  publishingStores = [],
  collectionImages = [],
  forwarders = null,
}: {
  data: ProductSelectionPageData;
  currentPage: number;
  pageCount: number;
  pageSize?: number;
  productCode?: string | undefined;
  category?: string | undefined;
  recommended?: string | undefined;
  createdDate?: string | undefined;
  publishingStores?: PublishingStoreOption[];
  collectionImages?: SelectionProductImage[];
  forwarders?: ForwarderDirectory | null;
}) {
  const { items, page } = data;
  const total = page.total;
  const router = useRouter();
  const [filtering, startFilterTransition] = useTransition();
  const confirm = useConfirm();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [deleting, setDeleting] = useState(false);
  const [publishingItem, setPublishingItem] = useState<ProductSelectionRecord>();
  const collectionImagesByProductId = new Map(collectionImages.map((image) => [image.sourceProductId, image]));
  const filters = { productCode, category, recommended, createdDate };
  const hasFilters = Boolean(productCode || category || recommended || createdDate);
  const visibleIds = items.map((item) => item.selectionId);
  const visibleIdSet = new Set(visibleIds);
  const visibleSelectedIds = visibleIds.filter((id) => selectedIds.has(id));
  const allVisibleSelected = visibleIds.length > 0 && visibleSelectedIds.length === visibleIds.length;

  function toggleSelection(selectionId: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(selectionId)) next.delete(selectionId);
      else next.add(selectionId);
      return next;
    });
  }

  function toggleAllVisible() {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (allVisibleSelected) visibleIds.forEach((id) => next.delete(id));
      else visibleIds.forEach((id) => next.add(id));
      return next;
    });
  }

  return (
    <section className="border-y border-stone-200 bg-white sm:border-x">
      <div className="grid gap-4 border-b border-stone-200 px-5 py-5 sm:px-6 lg:grid-cols-[minmax(180px,1fr)_minmax(0,820px)] lg:items-end">
        <div>
          <p className="font-mono text-lg font-semibold text-[#351b35]">{total} 条</p>
          <p className="mt-1 text-xs leading-5 text-stone-600">已确认入选的商品记录</p>
        </div>
        <form
          key={`${productCode}|${category}|${recommended}|${createdDate}|${pageSize}`}
          action="/selections"
          method="get"
          onSubmit={(event) => {
            event.preventDefault();
            const formData = new FormData(event.currentTarget);
            const nextLimit = Number.parseInt(String(formData.get("limit") ?? pageSize), 10) || pageSize;
            const targetHref = selectionPageHref(1, {
              productCode: String(formData.get("productCode") ?? "").trim(),
              category: String(formData.get("category") ?? ""),
              recommended: String(formData.get("recommended") ?? ""),
              createdDate: String(formData.get("createdDate") ?? ""),
            }, nextLimit);
            startFilterTransition(() => {
              router.push(targetHref);
            });
          }}
          className="grid w-full grid-cols-2 items-end gap-3 lg:grid-cols-[minmax(180px,1fr)_128px_128px_160px_80px_80px]"
        >
          <input type="hidden" name="limit" value={pageSize} />
          <label className="col-span-2 min-w-0 text-xs font-medium text-stone-700 lg:col-span-1">
            <span className="mb-1.5 block">货号</span>
            <input name="productCode" type="search" defaultValue={productCode} placeholder="按货号检索" className={`${inputClassName} min-w-0`} />
          </label>
          <label className="min-w-0 text-xs font-medium text-stone-700">
            <span className="mb-1.5 block">类别</span>
            <select name="category" defaultValue={category} className={inputClassName}>
              <option value="">全部类别</option>
              <option value="women_apparel">女装</option>
              <option value="women_shoes">女鞋</option>
              <option value="women_bags">女包</option>
              <option value="women_brooches">女士胸针</option>
            </select>
          </label>
          <label className="min-w-0 text-xs font-medium text-stone-700">
            <span className="mb-1.5 block">建议</span>
            <select name="recommended" defaultValue={recommended} className={inputClassName}>
              <option value="">全部建议</option>
              <option value="true">建议入选</option>
              <option value="false">不建议入选</option>
            </select>
          </label>
          <label className="col-span-2 min-w-0 text-xs font-medium text-stone-700 lg:col-span-1">
            <span className="mb-1.5 block">创建日期</span>
            <input name="createdDate" type="date" defaultValue={createdDate} className={inputClassName} />
          </label>
          <Button type="submit" size="md" loading={filtering} className={`w-full ${hasFilters ? "" : "col-span-2 lg:col-span-1"}`}>{filtering ? "筛选中…" : "筛选"}</Button>
          {hasFilters ? <Link href={selectionPageHref(1, { productCode: "", category: "", recommended: "", createdDate: "" }, pageSize)} className={buttonVariants({ variant: "outline", size: "md", className: "w-full" })}>清除</Link> : null}
        </form>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#fffaf7] px-5 py-3 sm:px-6">
        <div>
          <label className="inline-flex min-h-9 items-center gap-2 text-sm font-medium text-stone-700">
            <input
              type="checkbox"
              checked={allVisibleSelected}
              onChange={toggleAllVisible}
              disabled={items.length === 0}
              aria-label="选择当前页全部商品"
              className="size-4 rounded border-stone-300 accent-amber-700"
            />
            <span>全选当前页</span>
            {visibleSelectedIds.length ? <span className="font-normal text-stone-500">已选 {visibleSelectedIds.length} 条</span> : null}
          </label>
          <p className="text-[11px] text-stone-500 sm:hidden">表格可左右滑动查看全部数据</p>
        </div>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            const ids = visibleSelectedIds.filter((id) => visibleIdSet.has(id));
            if (!ids.length || deleting) return;
            const ok = await confirm({
              title: ids.length > 1 ? `确定删除所选的 ${ids.length} 条选品吗？` : "确定删除这条选品吗？",
              description: "删除后不可恢复，采集任务不会被删除。",
              confirmLabel: "确认删除",
              variant: "destructive",
            });
            if (!ok) return;
            setDeleting(true);
            try {
              const res = await fetch("/api/selection/product-selections/bulk-delete", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ selectionIds: ids }),
              });
              if (!res.ok) {
                const body = await res.json().catch(() => null) as { detail?: string } | null;
                toast.error(body?.detail ?? "删除选品失败。");
                return;
              }
              toast.success("已删除所选选品");
              window.location.reload();
            } finally {
              setDeleting(false);
            }
          }}
        >
          {visibleSelectedIds.filter((id) => visibleIdSet.has(id)).map((selectionId) => <input key={selectionId} type="hidden" name="selectionId" value={selectionId} />)}
          <Button
            type="submit"
            variant="danger"
            size="sm"
            loading={deleting}
            disabled={visibleSelectedIds.length === 0}
          >
            {deleting ? "删除中…" : "删除所选"}
          </Button>
        </form>
      </div>

      {items.length === 0 ? (
        <div className="border-t border-stone-200 px-6 py-14 text-center">
          <p className="font-medium text-stone-800">{hasFilters ? "没有找到匹配的商品" : "还没有入选商品"}</p>
          <p className="mt-2 text-sm text-stone-500">{hasFilters ? "请调整日期、类别、建议或货号筛选条件后重试。" : "先在上方生成评估，再确认是否入选。"}</p>
        </div>
      ) : (
        <div className="selection-table-scroll overflow-x-auto border-t border-[var(--border-strong)] xl:overflow-x-hidden">
          <table aria-label="已入选商品列表" className="w-full min-w-[1040px] table-fixed xl:min-w-0">
            <colgroup>
              <col style={{ width: "3.5%" }} />
              <col style={{ width: "6.5%" }} />
              <col style={{ width: "10.5%" }} />
              <col style={{ width: "7%" }} />
              <col style={{ width: "14%" }} />
              <col style={{ width: "6.5%" }} />
              <col style={{ width: "7.5%" }} />
              <col style={{ width: "7.5%" }} />
              <col style={{ width: "7%" }} />
              <col style={{ width: "9.5%" }} />
              <col style={{ width: "7%" }} />
              <col style={{ width: "13.5%" }} />
            </colgroup>
            <thead className="sticky top-0 z-10 bg-[var(--bg-table-head)] text-left text-sm font-semibold text-[var(--text-primary)] shadow-[0_2px_0_var(--border-strong)]">
              <tr>
                <th scope="col" className="px-5 py-3"><span className="sr-only">选择</span></th>
                <th scope="col" className="px-3 py-3">商品图片</th>
                <th scope="col" className="px-3 py-3">货号</th>
                <th scope="col" className="px-3 py-3">货代</th>
                <th scope="col" className="px-3 py-3">供货价</th>
                <th scope="col" className="px-3 py-3">重量</th>
                <th scope="col" className="px-3 py-3">总成本</th>
                <th scope="col" className="px-3 py-3">系统建议价</th>
                <th scope="col" className="px-3 py-3">目标毛利率</th>
                <th scope="col" className="px-3 py-3">SHEIN 竞品价</th>
                <th scope="col" className="px-3 py-3">竞品毛利率</th>
                <th scope="col" className="px-3 py-3"><span className="sr-only">操作与状态</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-default)] text-sm">
              {items.map((item) => (
                <SelectedProductRow
                  key={item.selectionId}
                  item={item}
                  image={item.collection.sourceProductId ? collectionImagesByProductId.get(item.collection.sourceProductId) : undefined}
                  selected={selectedIds.has(item.selectionId)}
                  onToggle={() => toggleSelection(item.selectionId)}
                  onPublish={() => setPublishingItem(item)}
                  forwarders={forwarders}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <PaginationNav
        ariaLabel="选品记录分页"
        page={currentPage}
        pageCount={pageCount}
        pageSize={pageSize}
        totalCount={total}
        selectedCount={selectedIds.size}
        hrefForPage={(target) => selectionPageHref(target, filters, pageSize)}
        formAction="/selections"
        sizeSelectId="selection-page-size"
        hiddenFields={[
          ...(productCode ? [{ name: "productCode", value: productCode }] : []),
          ...(category ? [{ name: "category", value: category }] : []),
          ...(recommended ? [{ name: "recommended", value: recommended }] : []),
          ...(createdDate ? [{ name: "createdDate", value: createdDate }] : []),
        ]}
      />
      {publishingItem ? <PublishStoreDialog item={publishingItem} stores={publishingStores} onClose={() => setPublishingItem(undefined)} /> : null}
    </section>
  );
}

function selectionPageHref(page: number, filters: { productCode: string; category: string; recommended: string; createdDate?: string }, pageSize = 10): string {
  const params = new URLSearchParams({ page: String(page) });
  if (pageSize !== 10) params.set("limit", String(pageSize));
  if (filters.productCode) params.set("productCode", filters.productCode);
  if (filters.category) params.set("category", filters.category);
  if (filters.recommended) params.set("recommended", filters.recommended);
  if (filters.createdDate) params.set("createdDate", filters.createdDate);
  return `/selections?${params}`;
}
