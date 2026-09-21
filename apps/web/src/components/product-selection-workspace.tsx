"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { PaginationNav } from "@/components/ui/pagination-nav";
import { ForwarderComparisonTable, ForwarderSelect, ProductSelectionEvaluationDetails } from "@/components/product-selection-evaluation";
import { moneyCny, moneyUsd, percent } from "@/lib/money-format";
import type {
  ForwarderDirectory,
  ProductSelectionEvaluation,
  ProductSelectionInput,
  ProductSelectionPageData,
  ProductSelectionRecord,
} from "@/lib/product-selection-types";
import type { PublishingStoreOption } from "@/lib/publishing-service-client";
import type { SelectionProductImage } from "@/lib/collection-service-client";

const categoryLabels = {
  women_apparel: "女装",
  women_shoes: "女鞋",
} as const;

const lastSelectionCategoryKey = "commerce-assistant:last-selection-category";

interface ProductSelectionWorkspaceProps {
  notice?: string;
  error?: string;
  forwarders?: ForwarderDirectory | null;
}

export function ProductSelectionWorkspace({
  notice,
  error,
  forwarders,
}: ProductSelectionWorkspaceProps) {
  const [evaluation, setEvaluation] = useState<ProductSelectionEvaluation>();
  const [selectionKey, setSelectionKey] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [loading, setLoading] = useState(false);
  const [category, setCategory] = useState<ProductSelectionInput["category"]>("women_apparel");
  const [forwarderId, setForwarderId] = useState("");

  useEffect(() => {
    const lastCategory = window.localStorage.getItem(lastSelectionCategoryKey);
    if (lastCategory !== "women_apparel" && lastCategory !== "women_shoes") return;
    const frame = window.requestAnimationFrame(() => setCategory(lastCategory));
    return () => window.cancelAnimationFrame(frame);
  }, []);

  function selectCategory(value: ProductSelectionInput["category"]) {
    setCategory(value);
    window.localStorage.setItem(lastSelectionCategoryKey, value);
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setPreviewError("");
    const formData = new FormData(event.currentTarget);
    const input = formInput(formData);
    const forwarderId = String(formData.get("forwarderId") ?? "");
    setForwarderId(forwarderId);
    try {
      const response = await fetch("/api/collection/product-selection-previews", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(forwarderId ? { ...input, forwarderId } : input),
      });
      const body = await response.json() as ProductSelectionEvaluation | { detail?: string };
      if (!response.ok) {
        setEvaluation(undefined);
        setPreviewError("detail" in body && body.detail ? body.detail : "无法生成选品评估。");
        return;
      }
      setEvaluation(body as ProductSelectionEvaluation);
      setSelectionKey(crypto.randomUUID());
    } catch {
      setEvaluation(undefined);
      setPreviewError("选品服务暂时无法生成评估，请稍后重试。");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="garden-page min-h-[100dvh] bg-[#f9f0ed] px-4 py-5 text-[#351b35] sm:px-7 sm:py-7 lg:px-10">
      <div className="mx-auto max-w-[1500px]">
        <header className="flex flex-col gap-5 border-b border-stone-300 pb-6 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="font-[Iowan_Old_Style,Songti_SC,serif] text-4xl tracking-[-0.05em] sm:text-5xl">选品评估</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-stone-600">
              录入供货商品和 SHEIN 竞品数据，系统计算成本、毛利与建议价。系统只给建议，最终入选由你确认。
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link href="/selections" className="inline-flex min-h-10 items-center justify-center rounded-md bg-stone-900 px-4 text-sm font-medium text-stone-50 hover:bg-stone-800">
              查看已入选商品
            </Link>
          </div>
        </header>

        {notice ? <p role="status" className="mt-5 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{notice}</p> : null}
        {error ? <p role="alert" className="mt-5 rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">{error}</p> : null}

        <section className="mt-7 grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(360px,0.9fr)]">
          <div className="rounded-xl border border-stone-200 bg-white shadow-[0_18px_45px_-35px_rgba(28,25,23,0.38)]">
            <div className="border-b border-stone-200 px-5 py-4 sm:px-6">
              <h2 className="text-lg font-semibold">录入观察值</h2>
              <p className="mt-1 text-sm text-stone-600">黄色输入带对应原表中需要人工填写的数据。</p>
            </div>
            <form onSubmit={preview} className="space-y-6 p-5 sm:p-6">
              <fieldset className="grid gap-4 border-l-4 border-amber-400 pl-4 sm:grid-cols-2">
                <legend className="mb-3 text-sm font-semibold text-stone-800">供货商品</legend>
                <Field label="品类">
                  <select name="category" required value={category} onChange={(event) => selectCategory(event.target.value as ProductSelectionInput["category"])} className={inputClassName}>
                    <option value="women_apparel">女装</option>
                    <option value="women_shoes">女鞋</option>
                  </select>
                </Field>
                <Field label="1688 供货链接（保存时必填）" className="sm:col-span-2">
                  <input name="supplierProductUrl" type="url" placeholder="https://detail.1688.com/offer/..." className={inputClassName} />
                </Field>
                <Field label="货号" className="sm:col-span-2">
                  <input name="productCode" type="text" placeholder="留空则使用 1688 商品 ID" className={inputClassName} />
                </Field>
                <Field label="供货价（人民币）">
                  <input name="supplierPriceCny" type="number" required min="0.01" step="0.01" inputMode="decimal" className={inputClassName} />
                </Field>
                <Field label="运费（人民币）">
                  <input name="shippingCostCny" type="number" required min="0" step="0.01" inputMode="decimal" defaultValue="0" className={inputClassName} />
                </Field>
                <Field label="重量（kg）">
                  <input name="weightKg" type="number" required min="0.001" step="0.001" inputMode="decimal" className={inputClassName} />
                </Field>
                <Field label="货代">
                  <ForwarderSelect directory={forwarders} className={inputClassName} />
                </Field>
              </fieldset>

              <fieldset className="grid gap-4 border-l-4 border-stone-300 pl-4 sm:grid-cols-2">
                <legend className="mb-3 text-sm font-semibold text-stone-800">SHEIN 竞品</legend>
                <Field label="竞品链接（可后补）" className="sm:col-span-2">
                  <input name="competitorProductUrl" type="url" placeholder="https://us.shein.com/...-p-....html" className={inputClassName} />
                </Field>
                <Field label="竞品价格（美元）">
                  <input name="competitorPriceUsd" type="number" required min="0.01" step="0.01" inputMode="decimal" className={inputClassName} />
                </Field>
              </fieldset>

              {previewError ? <p role="alert" className="text-sm font-medium text-rose-700">{previewError}</p> : null}
              <Button type="submit" disabled={loading} className="w-full sm:w-auto">
                {loading ? "正在计算" : "生成评估"}
              </Button>
            </form>
          </div>

          <EvaluationPanel key={selectionKey} evaluation={evaluation} selectionKey={selectionKey} forwarderId={forwarderId} />
        </section>

        <section className="mt-6 flex flex-col gap-4 rounded-xl border border-amber-200 bg-amber-50 px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div>
            <h2 className="text-lg font-semibold text-amber-950">已入选商品</h2>
            <p className="mt-1 text-sm leading-6 text-amber-900">查看已确认保存的选品、最终 SHEIN 报价和供货商品采集进度。</p>
          </div>
          <Link href="/selections" className="inline-flex min-h-10 shrink-0 items-center justify-center rounded-md bg-amber-700 px-4 text-sm font-medium text-white hover:bg-amber-800">
            进入已入选商品
          </Link>
        </section>
      </div>
    </main>
  );
}

function EvaluationPanel({
  evaluation,
  selectionKey,
  forwarderId,
}: {
  evaluation: ProductSelectionEvaluation | undefined;
  selectionKey: string;
  forwarderId: string;
}) {
  const [saveError, setSaveError] = useState("");
  if (!evaluation) {
    return (
      <aside className="min-h-[430px] rounded-xl border border-dashed border-stone-300 bg-stone-50 p-6">
        <h2 className="text-lg font-semibold">等待计算</h2>
        <p className="mt-2 max-w-md text-sm leading-6 text-stone-600">
          填写左侧数据后生成评估。这里会显示完整成本链、竞品毛利率、建议上架价和各项判断结果。
        </p>
      </aside>
    );
  }
  const { input } = evaluation;

  function saveSelection(event: FormEvent<HTMLFormElement>) {
    const missing = missingSelectionLinkLabels(input);
    if (!missing.length) return;
    event.preventDefault();
    setSaveError(`请先填写${missing.join("和")}，再确认入选。`);
  }

  return (
    <aside className="rounded-xl border border-stone-200 bg-white shadow-[0_18px_45px_-35px_rgba(28,25,23,0.38)]">
      <ProductSelectionEvaluationDetails evaluation={evaluation}>

        <form action="/api/collection/product-selections" method="post" onSubmit={saveSelection}>
          <input type="hidden" name="selectionKey" value={selectionKey} />
          {Object.entries(input).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
          {forwarderId ? <input type="hidden" name="forwarderId" value={forwarderId} /> : null}
          {saveError ? <p id="selection-save-error" role="alert" className="mb-3 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-800">{saveError}</p> : null}
          <Button type="submit" className="w-full" aria-describedby={saveError ? "selection-save-error" : undefined}>确认入选并采集</Button>
          <p className="mt-2 text-center text-xs leading-5 text-stone-500">保存后会自动采集 1688 商品到共享商品库；发布仍需在已入选商品中手动操作。</p>
        </form>
      </ProductSelectionEvaluationDetails>
    </aside>
  );
}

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
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));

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
        <form action="/selections" method="get" className="grid w-full grid-cols-2 items-end gap-3 lg:grid-cols-[minmax(180px,1fr)_128px_128px_160px_80px_80px]">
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
          {selectedIds.size ? <span className="font-normal text-stone-500">已选 {selectedIds.size} 条</span> : null}
        </label>
        <p className="text-[11px] text-stone-500 sm:hidden">表格可左右滑动查看全部数据</p>
        </div>
        <form action="/api/collection/product-selections/delete" method="post" onSubmit={confirmDeleteSelected}>
          {[...selectedIds].map((selectionId) => <input key={selectionId} type="hidden" name="selectionId" value={selectionId} />)}
          <button
            type="submit"
            disabled={selectedIds.size === 0}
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
        <div className="selection-table-scroll max-h-[65dvh] overflow-auto border-t border-stone-200">
          <table aria-label="已入选商品列表" className="w-full min-w-[1384px] table-fixed">
            <colgroup>
              <col className="w-11" />
              <col className="w-24" />
              <col className="w-40" />
              <col className="w-24" />
              <col className="w-48" />
              <col className="w-24" />
              <col className="w-28" />
              <col className="w-28" />
              <col className="w-24" />
              <col className="w-36" />
              <col className="w-28" />
              <col className="w-[220px]" />
            </colgroup>
            <thead className="sticky top-0 z-10 bg-[#fffaf7] text-left text-xs font-semibold text-[#835c71] shadow-[0_1px_0_#e2cfd0]">
              <tr>
                <th scope="col" className="px-5 py-3"><span className="sr-only">选择</span></th>
                <th scope="col" className="px-3 py-3">商品图片</th>
                <th scope="col" className="px-3 py-3">货号</th>
                <th scope="col" className="px-3 py-3">货代</th>
                <th scope="col" className="px-3 py-3">供货价</th>
                <th scope="col" className="px-3 py-3">重量</th>
                <th scope="col" className="px-3 py-3">总成本</th>
                <th scope="col" className="px-3 py-3">报价</th>
                <th scope="col" className="px-3 py-3">毛利率</th>
                <th scope="col" className="px-3 py-3">SHEIN 竞品价</th>
                <th scope="col" className="px-3 py-3">竞品毛利率</th>
                <th scope="col" className="px-3 py-3"><span className="sr-only">操作与状态</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200">
              {items.map((item) => <SelectedProductRow key={item.selectionId} item={item} image={item.collection.sourceProductId ? collectionImagesByProductId.get(item.collection.sourceProductId) : undefined} selected={selectedIds.has(item.selectionId)} onToggle={() => toggleSelection(item.selectionId)} onPublish={() => setPublishingItem(item)} forwarders={forwarders} />)}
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
  const initialQuoteUsd = savedItem.marketingPricing?.quoteUsd ?? savedItem.calculations.suggestedSalePriceUsd;
  const initialMarketingDiscountRate = savedItem.marketingPricing?.discountRate ?? savedItem.parameters.marketingDiscountRate;
  const initialPricingItem = { ...savedItem, parameters: { ...savedItem.parameters, marketingDiscountRate: initialMarketingDiscountRate } };
  const [quoteUsd, setQuoteUsd] = useState(initialQuoteUsd.toFixed(2));
  const [grossMarginPercent, setGrossMarginPercent] = useState(((savedItem.marketingPricing?.grossMargin ?? temporaryGrossMargin(initialQuoteUsd, initialPricingItem)) * 100).toFixed(1));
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
  const [discountPercent, setDiscountPercent] = useState(String(initialMarketingDiscountRate * 100));
  const discountValid = Number.isFinite(Number(discountPercent)) && Number(discountPercent) > 0 && Number(discountPercent) <= 100;
  const quoteValid = Number.isFinite(Number(quoteUsd)) && Number(quoteUsd) > 0;
  const pricingItem = { ...item, parameters: { ...item.parameters, marketingDiscountRate: discountValid ? Number(discountPercent) / 100 : item.parameters.marketingDiscountRate } };
  const costChanged =
    Number(supplierPriceCny) !== baselineItem.input.supplierPriceCny ||
    Number(shippingCostCny) !== baselineItem.input.shippingCostCny ||
    Number(weightKg) !== baselineItem.input.weightKg;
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
        setItem({ ...baselineItem, ...evaluation });
        const marketingDiscountRate = Number(discountPercent) / 100;
        setGrossMarginPercent((temporaryGrossMargin(Number(quoteUsd), {
          ...evaluation,
          parameters: { ...evaluation.parameters, marketingDiscountRate },
        }) * 100).toFixed(1));
      } catch {
        if (!controller.signal.aborted) setPreviewError("无法重新计算，当前仍显示上次结果；请检查输入后重试。");
      }
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [supplierPriceCny, shippingCostCny, weightKg, forwarderId, quoteUsd, discountPercent, baselineItem, calculationPending, forwarderSelectionPending]);

  function updateQuote(value: string) {
    setSaveNotice("");
    setQuoteUsd(value);
    const quote = Number(value);
    if (!Number.isFinite(quote) || quote <= 0) return;
    setGrossMarginPercent((temporaryGrossMargin(quote, pricingItem) * 100).toFixed(1));
  }

  function updateGrossMargin(value: string) {
    setSaveNotice("");
    setGrossMarginPercent(value);
    const margin = Number(value) / 100;
    if (!Number.isFinite(margin) || margin < 0 || margin >= 1) return;
    setQuoteUsd(temporaryQuoteUsd(margin, pricingItem).toFixed(2));
  }

  function updateDiscount(value: string) {
    setSaveNotice("");
    setDiscountPercent(value);
    const discountRate = Number(value) / 100;
    if (!Number.isFinite(discountRate) || discountRate <= 0 || discountRate > 1) return;
    setGrossMarginPercent((temporaryGrossMargin(Number(quoteUsd), { ...item, parameters: { ...item.parameters, marketingDiscountRate: discountRate } }) * 100).toFixed(1));
  }

  function restorePricing() {
    setSaveNotice("");
    const savedQuoteUsd = baselineItem.marketingPricing?.quoteUsd ?? baselineItem.calculations.suggestedSalePriceUsd;
    const savedDiscountRate = baselineItem.marketingPricing?.discountRate ?? baselineItem.parameters.marketingDiscountRate;
    const savedPricingItem = { ...baselineItem, parameters: { ...baselineItem.parameters, marketingDiscountRate: savedDiscountRate } };
    setDiscountPercent(String(savedDiscountRate * 100));
    setQuoteUsd(savedQuoteUsd.toFixed(2));
    setGrossMarginPercent(((baselineItem.marketingPricing?.grossMargin ?? temporaryGrossMargin(savedQuoteUsd, savedPricingItem)) * 100).toFixed(1));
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
    const price = Number(supplierPriceCny);
    const shipping = Number(shippingCostCny);
    const weight = Number(weightKg);
    const quote = Number(quoteUsd);
    const discountRate = Number(discountPercent) / 100;
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(shipping) || shipping < 0 || !Number.isFinite(weight) || weight <= 0 ||
      !Number.isFinite(quote) || quote <= 0 || !Number.isFinite(discountRate) || discountRate <= 0 || discountRate > 1) {
      setCostError("供货价、运费、重量、报价和折扣必须填写有效值。");
      return;
    }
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
            supplierPriceCny: price,
            shippingCostCny: shipping,
            weightKg: weight,
            competitorProductUrl: competitorProductUrl.trim(),
            suggestedSalePriceUsd: quote,
            marketingDiscountRate: discountRate,
            forwarderId: forwarderId || null,
          }),
        },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => undefined)) as { detail?: unknown } | undefined;
        setCostError(typeof body?.detail === "string" ? body.detail : "更新保存失败。");
        return;
      }
      const updated = await response.json() as ProductSelectionRecord;
      setBaselineItem(updated);
      setItem(updated);
      setSupplierPriceCny(String(updated.input.supplierPriceCny));
      setShippingCostCny(String(updated.input.shippingCostCny));
      setWeightKg(String(updated.input.weightKg));
      setForwarderId(updated.forwarderId ?? "");
      setCompetitorProductUrl(updated.input.competitorProductUrl);
      const updatedQuoteUsd = updated.marketingPricing?.quoteUsd ?? updated.calculations.suggestedSalePriceUsd;
      const updatedDiscountRate = updated.marketingPricing?.discountRate ?? updated.parameters.marketingDiscountRate;
      setQuoteUsd(updatedQuoteUsd.toFixed(2));
      setGrossMarginPercent(((updated.marketingPricing?.grossMargin ?? temporaryGrossMargin(updatedQuoteUsd, updated)) * 100).toFixed(1));
      setDiscountPercent(String(updatedDiscountRate * 100));
      setSaveNotice("已更新保存");
    } catch {
      setCostError("更新保存失败，请稍后重试。");
    } finally {
      setSavingCost(false);
    }
  }

  const savedQuoteUsd = baselineItem.marketingPricing?.quoteUsd ?? baselineItem.calculations.suggestedSalePriceUsd;
  const savedDiscountRate = baselineItem.marketingPricing?.discountRate ?? baselineItem.parameters.marketingDiscountRate;
  const savedPricingItem = { ...baselineItem, parameters: { ...baselineItem.parameters, marketingDiscountRate: savedDiscountRate } };
  const savedGrossMargin = baselineItem.marketingPricing?.grossMargin ?? temporaryGrossMargin(savedQuoteUsd, savedPricingItem);
  const pricingChanged = Number(quoteUsd) !== Number(savedQuoteUsd.toFixed(2)) ||
    Number(grossMarginPercent) !== Number((savedGrossMargin * 100).toFixed(1)) ||
    Number(discountPercent) !== savedDiscountRate * 100;
  const parsedQuoteUsd = Number(quoteUsd);
  const temporaryPricing = temporaryPricingFromQuote(
    Number.isFinite(parsedQuoteUsd) && parsedQuoteUsd > 0
      ? parsedQuoteUsd
      : item.calculations.suggestedSalePriceUsd,
    pricingItem,
  );
  const savedPricing = temporaryPricingFromQuote(savedQuoteUsd, savedPricingItem);
  const hasChanges = costChanged || competitorLinkChanged || pricingChanged || forwarderChanged;

  const collectionFailed = item.collection.itemStatus === "failed" || item.collection.batchStatus === "failed" || Boolean(item.collection.errorDetail);

  return (
    <>
    <tr className="align-middle transition-colors hover:bg-[#fffaf7]">
      <td className="px-5 py-5">
        <input type="checkbox" checked={selected} onChange={onToggle} aria-label={`选择货号 ${item.input.productCode}`} className="size-4 rounded border-stone-300 accent-[#c24b61]" />
      </td>
      <td className="px-3 py-5">
        <ProductImage image={image} sourceProductId={item.collection.sourceProductId} selectionId={item.selectionId} />
      </td>
      <td className="px-3 py-5">
        <p className="break-all font-mono text-sm font-semibold text-[#351b35]">{item.input.productCode}</p>
        <p className="mt-1 text-xs text-[#835c71]">{categoryLabels[item.input.category]} · {formatDate(item.createdAt)}</p>
        <p className={`mt-1 text-xs font-medium ${item.recommendation.recommended ? "text-emerald-700" : "text-rose-700"}`}>{item.recommendation.recommended ? "建议入选" : "不建议入选"}</p>
      </td>
      <td className="px-3 py-5">
        <p className="text-sm font-semibold text-[#351b35]">{item.forwarder.name}</p>
        <p className="mt-1 text-xs text-[#835c71]">{item.forwarderId ? "指定货代" : "跟随主货代"}</p>
      </td>
      <td className="px-3 py-5">
        <p className="font-mono text-sm font-semibold text-[#351b35]">{moneyCny(Number(supplierPriceCny))}</p>
        <span className="mt-1.5 block"><ExternalLink href={item.input.supplierProductUrl} label="1688" copyable copyLabel="复制 1688 商品链接" /></span>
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
      <td className="px-3 py-5 font-mono text-sm font-medium text-[#4b2c4b]">{weightKg} kg</td>
      <td className="px-3 py-5 font-mono text-sm font-semibold text-[#351b35]">{moneyCny(item.calculations.totalCostCny)}</td>
      <td className="px-3 py-5 font-mono text-base font-semibold text-[#8b324e]">{moneyUsd(baselineItem.calculations.suggestedSalePriceUsd)}</td>
      <td className="px-3 py-5 font-mono text-sm font-semibold text-[#351b35]">{percent(baselineItem.calculations.targetGrossMargin)}</td>
      <td className="px-3 py-5">
        <p className="font-mono text-sm font-semibold text-[#351b35]">{moneyUsd(item.input.competitorPriceUsd)}</p>
        {item.input.competitorProductUrl
          ? <span className="mt-1.5 block"><ExternalLink href={item.input.competitorProductUrl} label="SHEIN" copyable copyLabel="复制 SHEIN 商品链接" /></span>
          : <button type="button" aria-label="补充 SHEIN 竞品链接" onClick={() => editorRef.current?.showModal()} className="mt-1.5 text-xs font-semibold text-[#9a3d58] underline decoration-[#d9c0c6] underline-offset-4 hover:text-[#351b35] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]">补充链接</button>}
      </td>
      <td className="px-3 py-5 font-mono text-sm font-semibold text-[#351b35]">{percent(item.calculations.competitorMargin)}</td>
      <td className="px-3 py-5">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => editorRef.current?.showModal()} className="inline-flex min-h-9 min-w-14 items-center justify-center rounded-md border border-[#d9c0c6] bg-white px-3 text-xs font-semibold text-[#835c71] transition-colors hover:border-[#c24b61] hover:bg-[#fff0e7] hover:text-[#351b35] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]">调整</button>
          <form action="/api/collection/product-selections/delete" method="post" onSubmit={confirmDeleteSelected}>
            <input type="hidden" name="selectionId" value={item.selectionId} />
            <button type="submit" className="inline-flex min-h-9 min-w-14 items-center justify-center rounded-md border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-[#c43f58] transition-colors hover:border-rose-300 hover:bg-rose-100 active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-200">删除</button>
          </form>
          <button type="button" onClick={onPublish} disabled={hasChanges || savingCost} title={hasChanges ? "请先更新保存修改" : undefined} className="inline-flex min-h-9 min-w-14 items-center justify-center whitespace-nowrap rounded-md bg-[#351b35] px-3 text-xs font-semibold text-[#fff0e7] transition-colors hover:bg-[#4b2c4b] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]">{publishing.status === "failed" ? "重试发布" : "发布"}</button>
        </div>
        <div className="mt-2 flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {item.collection.sourceProductId
            ? <Link href={`/collection/products/${encodeURIComponent(item.collection.sourceProductId)}`} className="font-semibold text-[#9a3d58] underline decoration-[#d9c0c6] underline-offset-4 hover:text-[#351b35]">查看采集商品</Link>
            : <span className={`font-medium ${collectionFailed ? "text-rose-700" : "text-[#835c71]"}`}>{collectionFailed ? "采集失败" : "待采集"}</span>}
          {hasChanges ? <span className="font-medium text-[#9a3d58]">修改未保存</span> : null}
          {publishing.status !== "not_started" ? <PublishingStatus status={publishing.status} errorDetail={publishing.errorDetail} /> : null}
          {publishing.status === "draft_created" && publishing.draftId && publishing.sourceProductId
            ? <Link href={`/collection/products/${encodeURIComponent(publishing.sourceProductId)}?platformProductId=${encodeURIComponent(publishing.draftId)}&platform=${encodeURIComponent(publishing.platform ?? "")}`} className="font-semibold text-[#9a3d58] underline decoration-[#d9c0c6] underline-offset-4 hover:text-[#351b35]">编辑发布草稿</Link>
            : null}
        </div>
      <dialog ref={editorRef} aria-label={`调整商品 ${item.input.productCode}`} className="selection-editor-drawer">
        <header className="flex items-center justify-between gap-3 border-b border-[#e2cfd0] px-5 py-4">
          <h2 className="text-lg font-semibold">调整商品</h2>
          <button type="button" onClick={() => editorRef.current?.close()} aria-label="关闭调整面板" className="min-h-9 rounded-md border border-[#d9c0c6] px-3 text-sm">关闭</button>
        </header>
        <div className="selection-editor-content">
          <div className="flex items-center gap-3">
            <ProductImage image={image} sourceProductId={item.collection.sourceProductId} />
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
                onChange={(event) => { setSaveNotice(""); setForwarderId(event.target.value); }}
                className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-[#fffaf7] px-2 text-sm font-semibold text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60"
              />
            </label>
          </div>
          <dl className="mt-3 flex flex-wrap items-baseline justify-between gap-2 border-t border-[#e2cfd0] pt-2">
            <dt className="text-[11px] text-[#835c71]">总成本</dt>
            <dd className="font-mono text-sm font-semibold text-[#351b35]">{moneyCny(item.calculations.totalCostCny)}</dd>
          </dl>
          <p role="status" className="mt-2 min-h-5 text-[11px] leading-5 text-[#835c71]">{!costValid ? "供货价和重量必须大于 0" : previewError ? "重新计算失败" : calculationPending ? "正在重新计算；当前为上次结果" : costChanged ? "已重新计算，点击底部更新保存" : "修改后自动重新计算"}</p>
          {costError ? <p role="alert" className="mt-2 text-xs leading-5 text-rose-700">{costError}</p> : null}
          {previewError ? <p role="alert" className="mt-2 text-xs leading-5 text-rose-700">{previewError}</p> : null}
        </section>
          <section aria-label="定价设置" className="min-w-0">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-[#351b35]">定价设置</p>
            {pricingChanged ? <button type="button" onClick={restorePricing} className="text-xs font-semibold text-[#835c71] underline decoration-[#d9c0c6] underline-offset-4 hover:text-[#351b35] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]">恢复建议值</button> : null}
          </div>
          <div className="selected-product-pricing-fields mt-2 grid grid-cols-2 gap-3">
            <label className="min-w-0 text-[11px] font-medium text-[#835c71]">
              <span className="mb-1 block">SHEIN 报价</span>
              <span className="relative block">
                <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center font-mono text-xs text-[#835c71]">$</span>
                <input aria-label="临时报价（美元）" type="number" min="0.01" step="0.01" value={quoteUsd} onChange={(event) => updateQuote(event.target.value)} className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-white py-1 pl-5 pr-2 font-mono text-sm font-semibold text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60" />
              </span>
            </label>
            <label className="min-w-0 text-[11px] font-medium text-[#835c71]">
              <span className="mb-1 block">营销毛利率</span>
              <span className="relative block">
                <input aria-label="临时毛利率（百分比）" type="number" min="0" max="99.9" step="0.1" value={grossMarginPercent} onChange={(event) => updateGrossMargin(event.target.value)} className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-white py-1 pl-2 pr-6 font-mono text-sm font-semibold text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60" />
                <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center font-mono text-xs text-[#835c71]">%</span>
              </span>
            </label>
          <label className="col-span-2 min-w-0 block text-[11px] font-medium text-[#835c71]">
            <span className="mb-1 block">营销打折（默认 50%，即五折）</span>
            <span className="relative block">
              <input aria-label="营销打折（百分比）" type="number" min="0.1" max="100" step="0.1" inputMode="decimal" value={discountPercent} onChange={(event) => updateDiscount(event.target.value)} className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-white py-1 pl-2 pr-7 font-mono text-sm font-semibold text-[#351b35] outline-none focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60" />
              <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center">%</span>
            </span>
          </label>
          </div>
          {!discountValid ? <p role="alert" className="mt-2 text-xs text-rose-700">折扣必须大于 0 且不超过 100%。</p> : null}
          <dl className="mt-3 space-y-2 border-t border-[#e2cfd0] pt-2 text-xs">
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-[#835c71]">最终供货价（人民币）</dt>
              <dd className="flex flex-wrap items-baseline justify-end gap-1 font-mono font-semibold">
                {discountValid ? (
                  <>
                    <span>{moneyCny(temporaryPricing.productRevenueCny)}</span>
                    <span aria-label="最终供货价美元" className="text-[11px] font-medium text-[#835c71]">（{moneyUsd(temporaryPricing.productRevenueCny / item.parameters.exchangeRateCnyPerUsd)}）</span>
                  </>
                ) : "待填写"}
              </dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2"><dt className="text-[#835c71]">运补</dt><dd className="font-mono font-semibold">{discountValid ? moneyCny(temporaryPricing.shippingSubsidyCny) : "待填写"}</dd></div>
            <div className="flex flex-wrap justify-between gap-2"><dt className="font-semibold">预计收入（扣除总成本）</dt><dd className="font-mono font-semibold">{discountValid ? moneyCny(temporaryPricing.grossProfitCny) : "待填写"}</dd></div>
          </dl>
          <p className="mt-3 text-[11px] leading-4 text-[#835c71]">修改后点击底部“更新保存”。营销定价单独保存，列表中的原始评估保持不变。</p>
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
        </div>
        <footer className="border-t border-[#e2cfd0] px-5 py-4">
          <button type="button" onClick={() => void saveChanges()} disabled={!hasChanges || savingCost || !costValid || !quoteValid || !discountValid || calculationPending} className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-[#351b35] px-4 text-sm font-semibold text-[#fff0e7] transition-colors hover:bg-[#4b2c4b] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]">{savingCost ? "保存中…" : "更新保存"}</button>
          {saveNotice ? <p role="status" className="mt-2 text-xs font-medium text-emerald-700">{saveNotice}</p> : null}
        </footer>
      </dialog>
      </td>
    </tr>
    <tr className="bg-[#fffdfb]">
      <td colSpan={12} className="px-5 py-3">
        <SelectionDataPanel item={baselineItem} pricing={savedPricing} compact />
      </td>
    </tr>
    </>
  );
}

export function ProductImage({ image, sourceProductId, selectionId }: { image?: SelectionProductImage | undefined; sourceProductId: string | null; selectionId?: string }) {
  const [collecting, setCollecting] = useState(false);
  const [collectionError, setCollectionError] = useState<string | null>(null);
  const [collectedImage, setCollectedImage] = useState<SelectionProductImage | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [completed, setCompleted] = useState(false);

  useEffect(() => {
    if (!collecting || !selectionId) return;
    let cancelled = false;
    let timeout: number | undefined;
    const poll = async () => {
      try {
        const response = await fetch(`/api/collection/product-selections/${encodeURIComponent(selectionId)}/collect`);
        if (!response.ok) throw new Error("无法查询采集状态");
        const item = await response.json() as { image?: SelectionProductImage | null; collection?: { sourceProductId?: string | null; itemStatus?: string | null; batchStatus?: string | null; errorDetail?: string | null } };
        if (cancelled) return;
        if (item.collection?.sourceProductId) {
          setCollectedImage(item.image ?? null);
          setCompleted(true);
          setCollecting(false);
          return;
        }
        const status = item.collection?.itemStatus ?? item.collection?.batchStatus;
        if (["failed", "cancelled", "completed_with_errors", "succeeded", "duplicate", "needs_login", "interrupted"].includes(status ?? "")) {
          setCollecting(false);
          setCollectionError(status === "needs_login" ? "请先在采集服务重新连接来源账号。" : item.collection?.errorDetail ?? "采集失败，请点击图片重试。");
          return;
        }
      } catch {
        if (!cancelled) {
          setCollecting(false);
          setCollectionError("无法查询采集状态，请点击图片重试。");
          return;
        }
      }
      timeout = window.setTimeout(poll, 2_000);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timeout) window.clearTimeout(timeout);
    };
  }, [collecting, selectionId]);

  async function restartCollection() {
    if (!selectionId || collecting || submitting) return;
    setCollectionError(null);
    setSubmitting(true);
    try {
      const response = await fetch(`/api/collection/product-selections/${encodeURIComponent(selectionId)}/collect`, {
        method: "POST",
        headers: { accept: "application/json" },
      });
      if (response.ok) {
        setCollecting(true);
        return;
      }
      const body = await response.json().catch(() => undefined) as { detail?: unknown } | undefined;
      setCollectionError(typeof body?.detail === "string" ? body.detail : "无法重新采集商品信息，请重试。");
    } catch {
      setCollectionError("提交采集失败，请点击图片重试。");
    } finally {
      setSubmitting(false);
    }
  }

  const displayedImage = collectedImage ?? image;
  if (!displayedImage) {
    const label = submitting ? "提交中" : collecting ? "采集中" : collectionError ? "采集失败" : completed || sourceProductId ? "暂无图片" : "待采集";
    const placeholder = <span className={`grid size-16 place-items-center rounded-md border border-dashed px-1 text-center text-[11px] ${collectionError ? "border-rose-300 bg-rose-50 text-rose-700" : "border-stone-300 bg-stone-50 text-stone-500"}`}>{label}</span>;
    if (!selectionId) return placeholder;
    return (
      <div>
      <button type="button" onClick={() => void restartCollection()} disabled={collecting || submitting} aria-label={collecting ? "正在采集商品信息" : "重新采集商品信息"} title={collectionError ?? "点击重新采集商品信息"} className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-wait">
        {placeholder}
      </button>
      {collectionError ? <p role="alert" className="mt-1 text-[11px] leading-4 text-rose-700">{collectionError.includes("404") ? "原图不存在（404）" : /Timeout|ETIMEDOUT/.test(collectionError) ? "来源响应超时，请重试" : /ERR_CONNECTION/.test(collectionError) ? "来源连接断开，请重试" : collectionError.split("\n")[0]}</p> : null}
      </div>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element -- local authenticated media uses a resource query string.
  return <img src={`/api/collection/shared-products/${encodeURIComponent(displayedImage.sourceProductId)}/assets?ref=${encodeURIComponent(displayedImage.resourceRef)}`} alt={displayedImage.alt} width={64} height={64} className="size-16 rounded-md border border-[#e2cfd0] object-cover" />;
}

export function temporaryGrossMargin(quoteUsd: number, item: Pick<ProductSelectionRecord, "parameters" | "calculations">): number {
  return temporaryPricingFromQuote(quoteUsd, item).grossMargin;
}

export function temporaryPricingFromQuote(quoteUsd: number, item: Pick<ProductSelectionRecord, "parameters" | "calculations">) {
  const productRevenueCny = Math.round(quoteUsd * item.parameters.exchangeRateCnyPerUsd * item.parameters.marketingDiscountRate * 100) / 100;
  const shippingSubsidyCny = productRevenueCny < item.parameters.targetShippingSubsidyThresholdCny
    ? item.parameters.shippingSubsidyCny
    : 0;
  const revenueCny = productRevenueCny + shippingSubsidyCny;
  const grossProfitCny = revenueCny - item.calculations.totalCostCny;
  return {
    quoteUsd,
    productOriginalPriceCny: quoteUsd * item.parameters.exchangeRateCnyPerUsd,
    shippingSubsidyCny,
    totalRevenueCny: revenueCny,
    productRevenueCny,
    grossProfitCny,
    grossMargin: grossProfitCny / revenueCny,
  };
}

export function temporaryQuoteUsd(grossMargin: number, item: Pick<ProductSelectionRecord, "parameters" | "calculations">): number {
  const targetRevenueCny = item.calculations.totalCostCny / (1 - grossMargin);
  const shippingSubsidyCny = targetRevenueCny - item.parameters.shippingSubsidyCny < item.parameters.targetShippingSubsidyThresholdCny
    ? item.parameters.shippingSubsidyCny
    : 0;
  return (targetRevenueCny - shippingSubsidyCny)
    / item.parameters.marketingDiscountRate
    / item.parameters.exchangeRateCnyPerUsd;
}

export function hasTemporaryPricing(
  quoteUsd: string,
  grossMarginPercent: string,
  item: Pick<ProductSelectionRecord, "calculations">,
): boolean {
  return Number(quoteUsd) !== Number(item.calculations.suggestedSalePriceUsd.toFixed(2)) ||
    Number(grossMarginPercent) !== Number((item.calculations.targetGrossMargin * 100).toFixed(1));
}

function PublishStoreDialog({
  item,
  stores,
  onClose,
}: {
  item: ProductSelectionRecord;
  stores: PublishingStoreOption[];
  onClose: () => void;
}) {
  const platforms = [...new Set(["shein-us-marketplace", ...stores.map((store) => store.platform)])];
  const [platform, setPlatform] = useState("");

  return (
    <div role="presentation" className="fixed inset-0 z-50 grid place-items-center bg-[#351b35]/45 p-4" onMouseDown={onClose}>
      <section role="dialog" aria-modal="true" aria-labelledby="publish-store-title" className="w-full max-w-md rounded-2xl border border-[#e2cfd0] bg-[#fffaf7] p-5 shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
        <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-[#a35165]">草稿目标</p>
        <h2 id="publish-store-title" className="mt-2 text-xl font-semibold text-[#351b35]">选择目标平台</h2>
        <p className="mt-2 text-sm leading-6 text-[#835c71]">货号 {item.input.productCode} 只采集一次，完成后会生成该平台的发布草稿。店铺在真正发布时再选择。</p>

        {platforms.length ? (
          <form action={`/api/collection/product-selections/${encodeURIComponent(item.selectionId)}/publish`} method="post" className="mt-5 space-y-3">
            <div className="space-y-2">
              {platforms.map((option) => <label key={option} className="flex cursor-pointer items-center gap-3 rounded-xl border border-[#e2cfd0] bg-white px-4 py-3 text-sm font-semibold text-[#351b35] hover:bg-[#fff4f0]">
                <input name="platform" type="radio" value={option} checked={platform === option} onChange={() => setPlatform(option)} className="size-4 border-[#b78492] accent-[#8b324e]" />
                <span>{publishingPlatformLabel(option)}</span>
              </label>)}
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button type="button" onClick={onClose} className="inline-flex min-h-10 items-center rounded-lg px-4 text-sm font-medium text-[#835c71] hover:bg-[#f4e4df]">取消</button>
              <button type="submit" disabled={!platform} className="inline-flex min-h-10 items-center rounded-lg bg-[#351b35] px-4 text-sm font-semibold text-[#fff0e7] hover:bg-[#4b2c4b] disabled:cursor-not-allowed disabled:bg-stone-300">生成发布草稿</button>
            </div>
          </form>
        ) : (
          <div className="mt-5 rounded-xl border border-dashed border-[#d9c0c6] bg-[#fff0e7] p-4">
            <p className="text-sm font-medium text-[#7b283a]">还没有可选择的目标平台</p>
          </div>
        )}
      </section>
    </div>
  );
}

function PublishingStatus({ status, errorDetail }: { status: string; errorDetail: string | null }) {
  if (status === "not_started") return null;
  const labels: Record<string, string> = {
    collecting: "采集中",
    publishing: "正在生成草稿",
    draft_created: "发布草稿已生成",
    failed: errorDetail ?? "发布失败",
  };
  const tone = status === "failed" ? "text-rose-700" : status === "draft_created" ? "text-emerald-700" : "text-amber-800";
  return <span className={`text-xs font-medium ${tone}`}>{labels[status] ?? status}</span>;
}

function SelectionDataPanel({
  item,
  pricing,
  compact = false,
}: {
  item: ProductSelectionRecord;
  pricing: ReturnType<typeof temporaryPricingFromQuote>;
  compact?: boolean;
}) {
  const { calculations, parameters } = item;
  return (
    <details data-placement={compact ? "selection-row" : undefined} className={compact ? "group" : "mt-2 border-t border-stone-200 pt-2"}>
      <summary className={compact ? "cursor-pointer text-sm font-semibold text-[#8b324e] marker:text-[#8b324e]" : "cursor-pointer text-xs font-medium text-amber-900"}>查看计算与规则明细</summary>
      <p className="mt-3 text-xs leading-5 text-[#835c71]">最终供货价 = 报价 × 汇率 × 营销折扣；折后价低于 {moneyCny(parameters.targetShippingSubsidyThresholdCny)} 补 {moneyCny(parameters.shippingSubsidyCny)}。</p>
      <div className="mt-3 grid gap-3 border-t border-stone-200 pt-3 lg:grid-cols-2 2xl:grid-cols-4">
        <DetailGroup title="成本与履约" description="商品进入 SHEIN 前的实际成本">
          <Data label="供货价" value={moneyCny(item.input.supplierPriceCny)} />
          <Data label="运费" value={moneyCny(item.input.shippingCostCny)} />
          <Data label="国际物流费" value={moneyCny(calculations.internationalFreightCny)} />
          <Data label="打包费" value={moneyCny(parameters.packingFeeCny)} />
          <Data label="操作费" value={moneyCny(parameters.operationFeeCny)} />
          <Data label="尾程运费" value={moneyCny(parameters.lastMileFeeCny)} />
          <Data label="总成本" value={moneyCny(calculations.totalCostCny)} emphasis />
        </DetailGroup>
        <DetailGroup title="竞品表现" description="用于判断当前竞品价格是否有利润空间">
          <Data label="竞品人民币价" value={moneyCny(calculations.competitorPriceCny)} />
          <Data label="竞品运补" value={moneyCny(calculations.competitorShippingSubsidyCny)} />
          <Data label="竞品总收入" value={moneyCny(calculations.competitorRevenueCny)} />
          <Data label="竞品利润" value={moneyCny(calculations.competitorProfitCny)} />
          <Data label="竞品毛利率" value={percent(calculations.competitorMargin)} emphasis />
        </DetailGroup>
        <DetailGroup title="SHEIN 定价" description="最终要在 SHEIN 填写的价格及其目标利润" accent>
          <Data label="SHEIN 重新报价" value={moneyUsd(pricing.quoteUsd)} emphasis />
          <Data label="产品原价（美元）" value={moneyUsd(pricing.quoteUsd)} />
          <Data label="产品原价（人民币）" value={moneyCny(pricing.productOriginalPriceCny)} />
          <Data label="目标运补" value={moneyCny(pricing.shippingSubsidyCny)} />
          <Data label="目标总收入" value={moneyCny(pricing.totalRevenueCny)} />
          <Data label="产品收入" value={moneyCny(pricing.productRevenueCny)} />
          <Data label="目标毛利润" value={moneyCny(pricing.grossProfitCny)} />
          <Data label="目标毛利率" value={percent(pricing.grossMargin)} emphasis />
        </DetailGroup>
        <DetailGroup title="计算规则" description="本记录入选时锁定的判断参数">
          <Data label="美元汇率" value={`${parameters.exchangeRateCnyPerUsd}`} />
          <Data label="目标运补规则" value={`折后供货价低于 ${moneyCny(parameters.targetShippingSubsidyThresholdCny)} 补 ${moneyCny(parameters.shippingSubsidyCny)}`} />
          <Data label="国际运费/kg" value={moneyCny(parameters.internationalFreightCnyPerKg)} />
          <Data label="供货价上限" value={moneyCny(calculations.purchaseLimitCny)} />
          <Data label="重量范围" value={`${parameters.minimumWeightKg}-${parameters.maximumWeightKg} kg`} />
          <Data label="最低竞品毛利率" value={percent(parameters.minimumCompetitorMargin)} />
          <Data label="原始产品折扣" value={percent(parameters.discountRate)} />
          <Data label="营销折扣" value={percent(parameters.marketingDiscountRate)} />
        </DetailGroup>
      </div>
      <div className="mt-3 border-t border-stone-200 pt-3">
        <ForwarderComparisonTable entries={item.forwarderComparison} />
      </div>
    </details>
  );
}

function DetailGroup({
  title,
  description,
  children,
  accent = false,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
  accent?: boolean;
}) {
  return (
    <section className={`border-l-2 bg-stone-50 px-4 py-3 ${accent ? "border-amber-500 bg-amber-50" : "border-stone-300"}`}>
      <h3 className={`text-sm font-semibold ${accent ? "text-amber-950" : "text-stone-900"}`}>{title}</h3>
      <p className="mt-1 text-xs text-stone-500">{description}</p>
      <dl className="mt-3 grid grid-cols-2 gap-x-5 gap-y-3">{children}</dl>
    </section>
  );
}

function Field({ label, className = "", children }: { label: string; className?: string; children: React.ReactNode }) {
  return <label className={`grid gap-2 text-sm font-medium text-stone-800 ${className}`}><span>{label}</span>{children}</label>;
}

function Data({ label, value, emphasis = false }: { label: string; value: string; emphasis?: boolean }) {
  return <div><dt className="text-xs text-stone-500">{label}</dt><dd className={`mt-1 font-mono ${emphasis ? "font-semibold text-stone-950" : "font-medium text-stone-900"}`}>{value}</dd></div>;
}

function ExternalLink({
  href,
  label,
  copyable = false,
  copyLabel = "复制商品链接",
}: {
  href: string;
  label: string;
  copyable?: boolean;
  copyLabel?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      setCopied(false);
    }
  }

  const link = <a href={href} target="_blank" rel="noreferrer" className="text-xs font-medium text-amber-800 underline decoration-amber-300 underline-offset-4 hover:text-amber-950">{label}</a>;
  if (!copyable) return link;

  return (
    <span className="inline-flex items-center gap-1.5">
      {link}
      <button
        type="button"
        aria-label={copyLabel}
        title={copyLabel}
        onClick={copyLink}
        className="inline-flex min-h-6 items-center rounded-md border border-[#d9c0c6] bg-white px-1.5 text-[11px] font-medium text-[#835c71] hover:border-[#c24b61] hover:bg-[#fff0e7] hover:text-[#351b35] active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]"
      >
        {copied ? "已复制" : "复制"}
      </button>
    </span>
  );
}

function confirmDeleteSelected(event: FormEvent<HTMLFormElement>) {
  if (!window.confirm("确定删除选中的选品记录吗？采集任务不会被删除。")) event.preventDefault();
}

function formInput(formData: FormData): ProductSelectionInput {
  return {
    category: String(formData.get("category")) as ProductSelectionInput["category"],
    productCode: String(formData.get("productCode") ?? ""),
    supplierProductUrl: String(formData.get("supplierProductUrl") ?? ""),
    supplierPriceCny: Number(formData.get("supplierPriceCny")),
    shippingCostCny: Number(formData.get("shippingCostCny") ?? 0),
    weightKg: Number(formData.get("weightKg")),
    competitorProductUrl: String(formData.get("competitorProductUrl") ?? ""),
    competitorPriceUsd: Number(formData.get("competitorPriceUsd")),
  };
}

export function missingSelectionLinkLabels(input: Pick<ProductSelectionInput, "supplierProductUrl" | "competitorProductUrl">): string[] {
  return [
    ...(!input.supplierProductUrl.trim() ? ["1688 供货链接"] : []),
  ];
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

function formatDate(value: string) { return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(value)); }
function publishingPlatformLabel(platform: string) {
  return platform === "shein-us-marketplace" ? "SHEIN 美国站"
    : platform === "aliexpress-global" ? "AliExpress 全球"
      : platform;
}

const inputClassName = "min-h-11 w-full rounded-md border border-stone-300 bg-white px-3 text-sm text-stone-950 outline-none placeholder:text-stone-400 focus:border-amber-600 focus:ring-2 focus:ring-amber-200";
