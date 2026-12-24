"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ProductSelectionPricingDrawer } from "@/components/product-selection-pricing-drawer";
import { ForwarderSelect } from "@/components/product-selection-evaluation";
import {
  ExternalLink,
  ProductImage,
  PublishingStatus,
  PublishStoreDialog,
  SelectionDataPanel,
} from "@/components/product-selection-row-details";
import { PaginationNav } from "@/components/ui/pagination-nav";
import type { SelectionProductImage } from "@/lib/collection-service-client";
import { moneyCny, moneyUsd, percent } from "@/lib/money-format";
import { productSettingsForForwarder } from "@/lib/product-selection-pricing";
import type {
  ForwarderDirectory,
  ProductSelectionEvaluation,
  ProductSelectionPageData,
  ProductSelectionRecord,
} from "@/lib/product-selection-types";
import type { PublishingStoreOption } from "@/lib/publishing-service-client";

const categoryLabels = {
  women_apparel: "女装",
  women_shoes: "女鞋",
} as const;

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
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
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
          <button className={`inline-flex min-h-11 w-full items-center justify-center rounded-md bg-stone-900 px-4 text-sm font-semibold text-white hover:bg-stone-800 active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${hasFilters ? "" : "col-span-2 lg:col-span-1"}`}>筛选</button>
          {hasFilters ? <Link href={selectionPageHref(1, { productCode: "", category: "", recommended: "", createdDate: "" }, pageSize)} className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-[#d9c0c6] bg-white px-4 text-sm font-semibold text-[#835c71] hover:border-[#cbaeb5] hover:bg-[#fff0e7] hover:text-[#351b35] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]">清除</Link> : null}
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
        <form action="/api/collection/product-selections/delete" method="post" onSubmit={confirmDeleteSelected}>
          {visibleSelectedIds.filter((id) => visibleIdSet.has(id)).map((selectionId) => <input key={selectionId} type="hidden" name="selectionId" value={selectionId} />)}
          <button
            type="submit"
            disabled={visibleSelectedIds.length === 0}
            className="inline-flex min-h-9 items-center justify-center rounded-md border border-[#d9c0c6] bg-white px-3 text-sm font-medium text-[#d94a62] transition-colors hover:border-[#c24b61] hover:bg-[#fff0e7] disabled:cursor-not-allowed disabled:border-[#e2cfd0] disabled:bg-white disabled:text-[#b8a7af]"
          >
            删除所选
          </button>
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

function SelectedProductRow({
  item: savedItem,
  image,
  selected,
  onToggle,
  onPublish,
  forwarders,
}: {
  item: ProductSelectionRecord;
  image?: SelectionProductImage | undefined;
  selected: boolean;
  onToggle: () => void;
  onPublish: () => void;
  forwarders?: ForwarderDirectory | null;
}) {
  const [baselineItem, setBaselineItem] = useState(savedItem);
  const [item, setItem] = useState(savedItem);
  const editorRef = useRef<HTMLDialogElement>(null);
  const publishing = item.publishing ?? {
    status: "not_started", storeId: null, storeIds: [], platform: null, draftId: null,
    sourceProductId: null, result: null, errorDetail: null,
  };
  const [supplierPriceCny, setSupplierPriceCny] = useState(String(item.input.supplierPriceCny));
  const [shippingCostCny, setShippingCostCny] = useState(String(item.input.shippingCostCny));
  const [weightKg, setWeightKg] = useState(String(item.input.weightKg));
  const [forwarderId, setForwarderId] = useState(savedItem.forwarderId ?? "");
  const [competitorProductUrl, setCompetitorProductUrl] = useState(item.input.competitorProductUrl);
  const [backupLinks, setBackupLinks] = useState<string[]>(savedItem.backupSupplierProductUrls);
  const [backupDraft, setBackupDraft] = useState("");
  const [backupEditorOpen, setBackupEditorOpen] = useState(false);
  const [savingBackupLink, setSavingBackupLink] = useState(false);
  const [backupError, setBackupError] = useState("");
  const [backupNotice, setBackupNotice] = useState("");
  const [savingCost, setSavingCost] = useState(false);
  const [costError, setCostError] = useState("");
  const [saveNotice, setSaveNotice] = useState("");
  const [previewError, setPreviewError] = useState("");
  const forwarderSettings = productSettingsForForwarder(baselineItem, forwarders, forwarderId);
  const costChanged =
    Number(supplierPriceCny) !== (forwarderSettings?.supplierPriceCny ?? baselineItem.input.supplierPriceCny) ||
    Number(shippingCostCny) !== (forwarderSettings?.shippingCostCny ?? baselineItem.input.shippingCostCny) ||
    Number(weightKg) !== (forwarderSettings?.weightKg ?? baselineItem.input.weightKg);
  const forwarderChanged = forwarderId !== (baselineItem.forwarderId ?? "");
  const competitorLinkChanged = competitorProductUrl.trim() !== baselineItem.input.competitorProductUrl;
  const calculationPending =
    Number(supplierPriceCny) !== item.input.supplierPriceCny ||
    Number(shippingCostCny) !== item.input.shippingCostCny ||
    Number(weightKg) !== item.input.weightKg;
  const forwarderSelectionPending = forwarderId !== (item.forwarderId ?? "");
  const costValid = Number.isFinite(Number(supplierPriceCny)) && Number(supplierPriceCny) > 0 &&
    Number.isFinite(Number(shippingCostCny)) && Number(shippingCostCny) >= 0 &&
    Number.isFinite(Number(weightKg)) && Number(weightKg) > 0;

  useEffect(() => {
    if (!calculationPending && !forwarderSelectionPending) return;
    const price = Number(supplierPriceCny);
    const shipping = Number(shippingCostCny);
    const weight = Number(weightKg);
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(shipping) || shipping < 0 || !Number.isFinite(weight) || weight <= 0) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setPreviewError("");
      try {
        const response = await fetch("/api/collection/product-selection-previews", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...baselineItem.input,
            supplierPriceCny: price,
            shippingCostCny: shipping,
            weightKg: weight,
            ...(forwarderId ? { forwarderId } : {}),
          }),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("无法重新计算，请检查输入或稍后重试。");
        const evaluation = await response.json() as ProductSelectionEvaluation;
        if (controller.signal.aborted) return;
        setItem({ ...baselineItem, ...evaluation, forwarderId: forwarderId || null });
      } catch {
        if (!controller.signal.aborted) setPreviewError("无法重新计算，当前仍显示上次结果；请检查输入后重试。");
      }
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [supplierPriceCny, shippingCostCny, weightKg, forwarderId, baselineItem, calculationPending, forwarderSelectionPending]);

  function confirmDiscard(changed: boolean) {
    return !changed || window.confirm("还有未保存的修改。确定放弃这些修改吗？");
  }

  function showForwarder(nextForwarderId: string) {
    const settings = productSettingsForForwarder(baselineItem, forwarders, nextForwarderId);
    setSaveNotice("");
    setCostError("");
    setPreviewError("");
    setForwarderId(nextForwarderId);
    setSupplierPriceCny(String(settings?.supplierPriceCny ?? baselineItem.input.supplierPriceCny));
    setShippingCostCny(String(settings?.shippingCostCny ?? baselineItem.input.shippingCostCny));
    setWeightKg(String(settings?.weightKg ?? baselineItem.input.weightKg));
  }

  function changeForwarder(nextForwarderId: string) {
    if (!confirmDiscard(costChanged || competitorLinkChanged)) return;
    setCompetitorProductUrl(baselineItem.input.competitorProductUrl);
    showForwarder(nextForwarderId);
  }

  function closeEditor() {
    if (savingCost || !confirmDiscard(productChanged)) return;
    editorRef.current?.close();
    setItem(baselineItem);
    setCompetitorProductUrl(baselineItem.input.competitorProductUrl);
    showForwarder(baselineItem.forwarderId ?? "");
  }

  async function saveBackupLinks(nextLinks: string[]): Promise<boolean> {
    setSavingBackupLink(true);
    setBackupError("");
    setBackupNotice("");
    try {
      const response = await fetch(
        `/api/collection/product-selections/${encodeURIComponent(item.selectionId)}/backup-links`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ backupSupplierProductUrls: nextLinks }),
        },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => undefined)) as { detail?: unknown } | undefined;
        setBackupError(typeof body?.detail === "string" ? body.detail : "备用链接保存失败。");
        return false;
      }
      const updated = await response.json() as ProductSelectionRecord;
      setBackupLinks(updated.backupSupplierProductUrls);
      setBackupNotice(updated.backupSupplierProductUrls.length ? "备用链接已保存" : "已清空备用链接");
      return true;
    } catch {
      setBackupError("备用链接保存失败，请稍后重试。");
      return false;
    } finally {
      setSavingBackupLink(false);
    }
  }

  async function addBackupLink() {
    const candidate = backupDraft.trim();
    if (!candidate) return;
    if (!await saveBackupLinks([...backupLinks, candidate])) return;
    setBackupDraft("");
    setBackupEditorOpen(false);
  }

  async function saveChanges() {
    if (!costValid || !productChanged || calculationPending || forwarderSelectionPending) return;
    setSavingCost(true);
    setCostError("");
    setSaveNotice("");
    try {
      const response = await fetch(
        `/api/collection/product-selections/${encodeURIComponent(item.selectionId)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            supplierPriceCny: Number(supplierPriceCny),
            shippingCostCny: Number(shippingCostCny),
            weightKg: Number(weightKg),
            competitorProductUrl: competitorProductUrl.trim(),
            forwarderId: forwarderId || null,
          }),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => undefined) as { detail?: string } | undefined;
        throw new Error(body?.detail ?? "商品调整保存失败。");
      }
      applySavedRecord(await response.json() as ProductSelectionRecord);
      setSaveNotice("商品调整已保存");
    } catch (error) {
      setCostError(error instanceof Error ? error.message : "商品调整保存失败，请稍后重试。");
    } finally {
      setSavingCost(false);
    }
  }

  const productChanged = costChanged || competitorLinkChanged || forwarderChanged;

  function applySavedRecord(updated: ProductSelectionRecord) {
    setBaselineItem(updated);
    setItem(updated);
    setSupplierPriceCny(String(updated.input.supplierPriceCny));
    setShippingCostCny(String(updated.input.shippingCostCny));
    setWeightKg(String(updated.input.weightKg));
    setForwarderId(updated.forwarderId ?? "");
    setCompetitorProductUrl(updated.input.competitorProductUrl);
  }

  const collectionFailed = item.collection.itemStatus === "failed" || item.collection.batchStatus === "failed" || Boolean(item.collection.errorDetail);
  return (
    <>
      <tr className="align-middle transition-colors hover:bg-[#fffaf7]">
        <td className="px-5 py-5">
          <input type="checkbox" checked={selected} onChange={onToggle} aria-label={`选择货号 ${baselineItem.input.productCode}`} className="size-4 rounded border-stone-300 accent-[#c24b61]" />
        </td>
        <td className="px-3 py-5">
          <ProductImage image={image} sourceProductId={baselineItem.collection.sourceProductId} selectionId={baselineItem.selectionId} />
        </td>
        <td className="px-3 py-5">
          <p className="break-all font-mono text-sm font-semibold text-[#351b35]">{baselineItem.input.productCode}</p>
          <p className="mt-1 text-xs text-[#835c71]">{categoryLabels[baselineItem.input.category]} · {formatDate(baselineItem.createdAt)}</p>
          <p className={`mt-1 text-xs font-medium ${baselineItem.recommendation.recommended ? "text-emerald-700" : "text-rose-700"}`}>{baselineItem.recommendation.recommended ? "建议入选" : "不建议入选"}</p>
        </td>
        <td className="px-3 py-5">
          <p className="text-sm font-semibold text-[#351b35]">{baselineItem.forwarder.name}</p>
          <p className="mt-1 text-xs text-[#835c71]">{baselineItem.forwarderId ? "指定货代" : "跟随主货代"}</p>
        </td>
        <td className="px-3 py-5">
          <p className="font-mono text-sm font-semibold text-[#351b35]">{moneyCny(baselineItem.input.supplierPriceCny)}</p>
          <span className="mt-1.5 block"><ExternalLink href={baselineItem.input.supplierProductUrl} label="1688" copyable copyLabel="复制 1688 商品链接" /></span>
          <div className="mt-1.5 space-y-1 border-t border-[#f1dfe3] pt-1.5">
            {backupLinks.length ? (
              <>
                <p className="text-[11px] leading-4 font-medium text-[#835c71]">备用链接</p>
                <ul className="space-y-0.5">
                  {backupLinks.map((url, index) => (
                    <li key={url} className="flex items-center gap-1.5">
                      <ExternalLink href={url} label={`备用 ${index + 1}`} copyable copyLabel={`复制备用 1688 链接 ${index + 1}`} />
                      <button
                        type="button"
                        onClick={() => void saveBackupLinks(backupLinks.filter((link) => link !== url))}
                        disabled={savingBackupLink}
                        aria-label={`移除备用 1688 链接 ${index + 1}`}
                        title={`移除备用 1688 链接 ${index + 1}`}
                        className="shrink-0 text-[11px] font-medium text-[#835c71] underline decoration-[#d9c0c6] underline-offset-2 transition-colors hover:text-[#c24b61] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]"
                      >
                        移除
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {backupEditorOpen ? (
              <div className="space-y-1">
                <input
                  aria-label="备用 1688 链接"
                  type="url"
                  inputMode="url"
                  placeholder="https://detail.1688.com/offer/....html"
                  value={backupDraft}
                  onChange={(event) => { setBackupError(""); setBackupNotice(""); setBackupDraft(event.target.value); }}
                  className="min-h-8 w-full rounded-md border border-[#d9c0c6] bg-white px-2 py-1 text-[11px] text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60"
                />
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void addBackupLink()}
                    disabled={savingBackupLink || !backupDraft.trim()}
                    className="inline-flex min-h-7 items-center justify-center rounded-md bg-[#351b35] px-2.5 text-[11px] font-semibold text-[#fff0e7] transition-colors hover:bg-[#4b2c4b] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]"
                  >
                    {savingBackupLink ? "保存中…" : "保存"}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setBackupEditorOpen(false); setBackupDraft(""); setBackupError(""); }}
                    className="inline-flex min-h-7 items-center justify-center rounded-md border border-[#d9c0c6] bg-white px-2.5 text-[11px] font-medium text-[#835c71] transition-colors hover:border-[#c24b61] hover:bg-[#fff0e7] hover:text-[#351b35] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]"
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => { setBackupNotice(""); setBackupError(""); setBackupEditorOpen(true); }}
                aria-label="添加备用链接"
                className="block text-[11px] leading-4 font-semibold text-[#9a3d58] underline decoration-[#d9c0c6] underline-offset-4 transition-colors hover:text-[#351b35] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]"
              >
                添加备用链接
              </button>
            )}
            {backupError ? <p role="alert" className="text-[11px] leading-4 text-rose-700">{backupError}</p> : null}
            {backupNotice ? <p role="status" className="text-[11px] leading-4 text-emerald-700">{backupNotice}</p> : null}
          </div>
        </td>
        <td className="px-3 py-5 font-mono text-sm font-medium text-[#4b2c4b]">{baselineItem.input.weightKg} kg</td>
        <td className="px-3 py-5 font-mono text-sm font-semibold text-[#351b35]">{moneyCny(baselineItem.calculations.totalCostCny)}</td>
        <td className="px-3 py-5">
          <p className="font-mono text-base font-semibold text-[#8b324e]">{moneyUsd(baselineItem.calculations.suggestedSalePriceUsd)}</p>
          <p className="mt-1 text-[11px] text-[#6d4a78]">无运补 {moneyUsd(baselineItem.calculations.unsubsidizedSuggestedSalePriceUsd)}</p>
          {baselineItem.marketingPricing ? (
            <p className="mt-1 text-[11px] text-[#835c71]">
              当前报价 {moneyUsd(baselineItem.marketingPricing.quoteUsd)} · {percent(baselineItem.marketingPricing.discountRate)}
            </p>
          ) : null}
        </td>
        <td className="px-3 py-5 font-mono text-sm font-semibold text-[#351b35]">{percent(baselineItem.calculations.targetGrossMargin)}</td>
        <td className="px-3 py-5">
          <p className="font-mono text-sm font-semibold text-[#351b35]">{moneyUsd(baselineItem.input.competitorPriceUsd)}</p>
          {baselineItem.input.competitorProductUrl
            ? <span className="mt-1.5 block"><ExternalLink href={baselineItem.input.competitorProductUrl} label="SHEIN" copyable copyLabel="复制 SHEIN 商品链接" /></span>
            : <button type="button" aria-label="补充 SHEIN 竞品链接" onClick={() => editorRef.current?.showModal()} className="mt-1.5 text-xs font-semibold text-[#9a3d58] underline decoration-[#d9c0c6] underline-offset-4 hover:text-[#351b35] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]">补充链接</button>}
        </td>
        <td className="px-3 py-5 font-mono text-sm font-semibold text-[#351b35]">{percent(baselineItem.calculations.competitorMargin)}</td>
        <td className="px-3 py-5">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => editorRef.current?.showModal()} className="inline-flex min-h-9 min-w-14 items-center justify-center rounded-md border border-[#d9c0c6] bg-white px-3 text-xs font-semibold text-[#835c71] transition-colors hover:border-[#c24b61] hover:bg-[#fff0e7] hover:text-[#351b35] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]">调整</button>
            <ProductSelectionPricingDrawer item={baselineItem} forwarders={forwarders} onUpdate={applySavedRecord} />
            <form action="/api/collection/product-selections/delete" method="post" onSubmit={confirmDeleteSelected}>
              <input type="hidden" name="selectionId" value={baselineItem.selectionId} />
              <button type="submit" className="inline-flex min-h-9 min-w-14 items-center justify-center rounded-md border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-[#c43f58] transition-colors hover:border-rose-300 hover:bg-rose-100 active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-200">删除</button>
            </form>
            <button type="button" onClick={onPublish} disabled={productChanged || savingCost} title={productChanged ? "请先更新保存修改" : undefined} className="inline-flex min-h-9 min-w-14 items-center justify-center whitespace-nowrap rounded-md bg-[#351b35] px-3 text-xs font-semibold text-[#fff0e7] transition-colors hover:bg-[#4b2c4b] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]">{publishing.status === "failed" ? "重试发布" : "发布"}</button>
          </div>
          <div className="mt-2 flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {baselineItem.collection.sourceProductId
              ? <Link href={`/collection/products/${encodeURIComponent(baselineItem.collection.sourceProductId)}`} className="font-semibold text-[#9a3d58] underline decoration-[#d9c0c6] underline-offset-4 hover:text-[#351b35]">查看采集商品</Link>
              : <span className={`font-medium ${collectionFailed ? "text-rose-700" : "text-[#835c71]"}`}>{collectionFailed ? "采集失败" : "待采集"}</span>}
            {productChanged ? <span className="font-medium text-[#9a3d58]">修改未保存</span> : null}
            {publishing.status !== "not_started" ? <PublishingStatus status={publishing.status} errorDetail={publishing.errorDetail} /> : null}
            {publishing.status === "draft_created" && publishing.draftId
              ? <Link href={`/publishing/drafts/${encodeURIComponent(publishing.draftId)}`} className="font-semibold text-[#9a3d58] underline decoration-[#d9c0c6] underline-offset-4 hover:text-[#351b35]">编辑发布草稿</Link>
              : null}
          </div>
          <dialog ref={editorRef} aria-label={`调整商品 ${item.input.productCode}`} className="selection-editor-drawer" onCancel={(event) => { event.preventDefault(); closeEditor(); }}>
            <header className="flex items-center justify-between gap-3 border-b border-[#e2cfd0] px-5 py-4">
              <h2 className="text-lg font-semibold">调整商品</h2>
              <button type="button" onClick={closeEditor} disabled={savingCost} aria-label="关闭调整面板" className="min-h-9 rounded-md border border-[#d9c0c6] px-3 text-sm">关闭</button>
            </header>
            <fieldset className="selection-editor-content min-w-0" disabled={savingCost}>
              <div className="flex items-center gap-3">
                <ProductImage image={image} sourceProductId={item.collection.sourceProductId} selectionId={item.selectionId} />
                <div><p className="break-all font-mono text-sm font-semibold">{item.input.productCode}</p><p className="mt-1 text-xs text-[#835c71]">{categoryLabels[item.input.category]}</p></div>
              </div>
              <section aria-label="供货成本" className="min-w-0">
                <p className="text-xs font-semibold text-[#351b35]">供货成本</p>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <label className="min-w-0 text-[11px] font-medium text-[#835c71]">
                    <span className="mb-1 block">供货价</span>
                    <span className="relative block">
                      <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center font-mono text-xs text-[#835c71]">¥</span>
                      <input aria-label="供货价（人民币）" type="number" min="0.01" step="0.01" inputMode="decimal" value={supplierPriceCny} onChange={(event) => { setSaveNotice(""); setSupplierPriceCny(event.target.value); }} className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-[#fffaf7] py-1 pl-5 pr-2 font-mono text-sm font-semibold text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60" />
                    </span>
                  </label>
                  <label className="min-w-0 text-[11px] font-medium text-[#835c71]">
                    <span className="mb-1 block">重量</span>
                    <span className="relative block">
                      <input aria-label="重量（kg）" type="number" min="0.001" step="0.001" inputMode="decimal" value={weightKg} onChange={(event) => { setSaveNotice(""); setWeightKg(event.target.value); }} className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-[#fffaf7] py-1 pl-2 pr-7 font-mono text-sm font-semibold text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60" />
                      <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center font-mono text-xs text-[#835c71]">kg</span>
                    </span>
                  </label>
                  <label className="min-w-0 text-[11px] font-medium text-[#835c71]">
                    <span className="mb-1 block">运费</span>
                    <span className="relative block">
                      <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center font-mono text-xs text-[#835c71]">¥</span>
                      <input aria-label="运费（人民币）" type="number" min="0" step="0.01" inputMode="decimal" value={shippingCostCny} onChange={(event) => { setSaveNotice(""); setShippingCostCny(event.target.value); }} className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-[#fffaf7] py-1 pl-5 pr-2 font-mono text-sm font-semibold text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60" />
                    </span>
                  </label>
                  <label className="min-w-0 text-[11px] font-medium text-[#835c71]">
                    <span className="mb-1 block">货代</span>
                    <ForwarderSelect
                      directory={forwarders}
                      followLabel="跟随主货代"
                      value={forwarderId}
                      onChange={(event) => changeForwarder(event.target.value)}
                      className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-[#fffaf7] px-2 text-sm font-semibold text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60"
                    />
                  </label>
                </div>
                <dl className="mt-3 flex flex-wrap items-baseline justify-between gap-2 border-t border-[#e2cfd0] pt-2">
                  <dt className="text-[11px] text-[#835c71]">总成本</dt>
                  <dd className="font-mono text-sm font-semibold text-[#351b35]">{moneyCny(item.calculations.totalCostCny)}</dd>
                </dl>
                <p role="status" className="mt-2 min-h-5 text-[11px] leading-5 text-[#835c71]">{!costValid ? "供货价和重量必须大于 0" : previewError ? "重新计算失败" : calculationPending || forwarderSelectionPending ? "正在重新计算；当前为上次结果" : costChanged ? "已重新计算，可保存商品调整" : "修改后自动重新计算"}</p>
                {costError ? <p role="alert" className="mt-2 text-xs leading-5 text-rose-700">{costError}</p> : null}
                {previewError ? <p role="alert" className="mt-2 text-xs leading-5 text-rose-700">{previewError}</p> : null}
              </section>
              <section aria-label="竞品参考" className="min-w-0">
                <p className="text-xs font-semibold text-[#351b35]">竞品参考</p>
                <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 gap-y-2">
                  <div>
                    <dt className="text-[11px] text-[#835c71]">竞品毛利率</dt>
                    <dd className="mt-0.5 font-mono text-sm font-semibold text-[#351b35]">{percent(item.calculations.competitorMargin)}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[11px] text-[#835c71]">SHEIN 竞品价</dt>
                    <dd className="mt-0.5 font-mono text-sm font-semibold text-[#351b35]">{moneyUsd(item.input.competitorPriceUsd)}</dd>
                  </div>
                </dl>
                <label className="mt-3 block min-w-0 text-[11px] font-medium text-[#835c71]">
                  <span className="mb-1 block">SHEIN 竞品链接</span>
                  <input aria-label="SHEIN 竞品链接" type="url" placeholder="https://us.shein.com/...-p-....html" value={competitorProductUrl} onChange={(event) => { setSaveNotice(""); setCompetitorProductUrl(event.target.value); }} className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-white px-3 py-1 text-sm text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60" />
                </label>
              </section>
            </fieldset>
            <footer className="border-t border-[#e2cfd0] px-5 py-4">
              <button type="button" onClick={() => void saveChanges()} disabled={!productChanged || savingCost || !costValid || calculationPending || forwarderSelectionPending} className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-[#351b35] px-4 text-sm font-semibold text-[#fff0e7] transition-colors hover:bg-[#4b2c4b] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]">{savingCost ? "保存中…" : "保存商品调整"}</button>
              {saveNotice ? <p role="status" className="mt-2 text-xs font-medium text-emerald-700">{saveNotice}</p> : null}
            </footer>
          </dialog>
        </td>
      </tr>
      <tr className="bg-[#fffdfb]">
        <td colSpan={12} className="px-5 py-3">
          <SelectionDataPanel item={baselineItem} compact />
        </td>
      </tr>
    </>
  );
}

function confirmDeleteSelected(event: FormEvent<HTMLFormElement>) {
  if (!window.confirm("确定删除选中的选品记录吗？采集任务不会被删除。")) event.preventDefault();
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

function formatDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}
