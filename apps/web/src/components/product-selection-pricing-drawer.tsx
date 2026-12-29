"use client";

import { useRef, useState } from "react";
import { moneyCny, moneyUsd, percent } from "@/lib/money-format";
import {
  calculateTemporaryPpCodePricing,
  minimumFloorPricing,
  temporaryGrossMargin,
  temporaryPricingFromQuote,
  temporaryQuoteUsd,
} from "@/lib/product-selection-pricing";
import type {
  ForwarderDirectory,
  ProductSelectionEvaluation,
  ProductSelectionPricingPlan,
  ProductSelectionRecord,
} from "@/lib/product-selection-types";

const planButtonClassName = "min-h-9 rounded-md border border-[#d9c0c6] px-3 text-xs font-semibold text-[#835c71] hover:border-[#c24b61] disabled:opacity-45";
const inputClassName = "min-h-11 w-full rounded-md border border-stone-300 bg-white px-3 text-sm text-stone-950 outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-200";

export function ProductSelectionPricingDrawer({
  item,
  forwarders,
  onUpdate,
}: {
  item: ProductSelectionRecord;
  forwarders: ForwarderDirectory | null | undefined;
  onUpdate: (item: ProductSelectionRecord) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [forwarderEvaluation, setForwarderEvaluation] = useState<ProductSelectionEvaluation | null>(null);
  const actualForwarderId = item.forwarder.forwarderId;
  const forwarderId = forwarderEvaluation?.forwarder.forwarderId ?? actualForwarderId;
  const allPlans = item.pricingPlans ?? [];
  const plans = allPlans.filter((plan) => plan.forwarderId === forwarderId);
  const currentPlan = plans.find((plan) => plan.isCurrent);
  const activePlan = allPlans.find((plan) => plan.forwarderId === actualForwarderId && plan.isCurrent);
  const configuredForwarders = (forwarders?.items ?? []).filter((forwarder) =>
    forwarder.enabled && forwarder.forwarderId !== actualForwarderId &&
    allPlans.some((plan) => plan.forwarderId === forwarder.forwarderId && plan.isCurrent),
  );
  const initialQuoteUsd = activePlan?.quoteUsd ?? item.marketingPricing?.quoteUsd ?? item.calculations.suggestedSalePriceUsd;
  const initialDiscountRate = activePlan?.discountRate ?? item.marketingPricing?.discountRate ?? item.parameters.marketingDiscountRate;
  const [quoteUsd, setQuoteUsd] = useState(initialQuoteUsd.toFixed(2));
  const [discountPercent, setDiscountPercent] = useState(discountInputValue(initialDiscountRate));
  const [grossMarginPercent, setGrossMarginPercent] = useState("");
  const [planId, setPlanId] = useState<string | null>(null);
  const [planNameDraft, setPlanNameDraft] = useState<string | null>(null);
  const [creatingPlan, setCreatingPlan] = useState(false);
  const [savingPlan, setSavingPlan] = useState(false);
  const [loadingForwarder, setLoadingForwarder] = useState(false);
  const [planError, setPlanError] = useState("");
  const [saveNotice, setSaveNotice] = useState("");
  const busy = savingPlan || loadingForwarder;
  const viewedPlan = plans.find((plan) => plan.planId === planId) ?? currentPlan;
  const planName = planNameDraft ?? viewedPlan?.name ?? "";
  const discountValid = Number.isFinite(Number(discountPercent)) && Number(discountPercent) > 0 && Number(discountPercent) <= 100;
  const quoteValid = Number.isFinite(Number(quoteUsd)) && Number(quoteUsd) > 0;
  const evaluation = forwarderEvaluation ?? item;
  const pricingItem = {
    ...evaluation,
    parameters: {
      ...evaluation.parameters,
      marketingDiscountRate: discountValid ? Number(discountPercent) / 100 : evaluation.parameters.marketingDiscountRate,
    },
  };

  const savedQuoteUsd = viewedPlan?.quoteUsd ?? initialQuoteUsd;
  const savedDiscountRate = viewedPlan?.discountRate ?? initialDiscountRate;
  const pricingChanged = creatingPlan || Number(quoteUsd) !== Number(savedQuoteUsd.toFixed(2)) ||
    Number(discountPercent) !== Number(discountInputValue(savedDiscountRate)) || planName !== (viewedPlan?.name ?? "");
  const parsedQuoteUsd = Number(quoteUsd);
  const previewQuote = quoteValid ? parsedQuoteUsd : pricingItem.calculations.suggestedSalePriceUsd;
  const temporaryPricing = temporaryPricingFromQuote(previewQuote, pricingItem);
  const floorPricing = minimumFloorPricing(previewQuote, pricingItem);
  const temporaryPpCodePricing = calculateTemporaryPpCodePricing(previewQuote, pricingItem);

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
    const profitRate = Number(value) / 100;
    if (!Number.isFinite(profitRate) || profitRate <= -1) return;
    setQuoteUsd(temporaryQuoteUsd(profitRate, pricingItem).toFixed(2));
  }

  function updateDiscount(value: string) {
    setSaveNotice("");
    setDiscountPercent(value);
    const discountRate = Number(value) / 100;
    if (!Number.isFinite(discountRate) || discountRate <= 0 || discountRate > 1) return;
    if (!quoteValid) return;
    setGrossMarginPercent((temporaryGrossMargin(Number(quoteUsd), {
      ...pricingItem,
      parameters: { ...pricingItem.parameters, marketingDiscountRate: discountRate },
    }) * 100).toFixed(1));
  }

  function showPricing(quote: number, discountRate: number, pricingEvaluation: ProductSelectionEvaluation = pricingItem) {
    const displayedQuote = quote.toFixed(2);
    setQuoteUsd(displayedQuote);
    setDiscountPercent(discountInputValue(discountRate));
    setGrossMarginPercent((temporaryGrossMargin(Number(displayedQuote), {
      ...pricingEvaluation,
      parameters: { ...pricingEvaluation.parameters, marketingDiscountRate: discountRate },
    }) * 100).toFixed(1));
  }

  function showPlan(plan: ProductSelectionPricingPlan, pricingEvaluation = pricingItem) {
    setPlanId(plan.planId);
    setPlanNameDraft(null);
    setCreatingPlan(false);
    showPricing(plan.quoteUsd, plan.discountRate, pricingEvaluation);
  }

  function restorePricing() {
    setSaveNotice("");
    setPlanError("");
    showPricing(savedQuoteUsd, savedDiscountRate);
  }

  function choosePlan(nextPlanId: string) {
    const target = plans.find((plan) => plan.planId === nextPlanId);
    if (!target || !confirmDiscard(pricingChanged)) return;
    setSaveNotice("");
    setPlanError("");
    showPlan(target);
  }

  function startNewPlan() {
    if (!viewedPlan || !confirmDiscard(pricingChanged)) return;
    setSaveNotice("");
    setPlanError("");
    showPlan(viewedPlan);
    setCreatingPlan(true);
    setPlanNameDraft("");
  }

  function confirmDiscard(changed: boolean) {
    return !changed || window.confirm("还有未保存的修改。确定放弃这些修改吗？");
  }

  function openPricing() {
    setForwarderEvaluation(null);
    setSaveNotice("");
    setPlanError("");
    if (activePlan) showPlan(activePlan, item);
    dialogRef.current?.showModal();
  }

  function closePricing() {
    if (busy || !confirmDiscard(pricingChanged)) return;
    dialogRef.current?.close();
  }

  async function changeForwarder(nextForwarderId: string) {
    if (busy || !confirmDiscard(pricingChanged)) return;
    const plan = allPlans.find((option) => option.forwarderId === nextForwarderId && option.isCurrent);
    if (!plan) return;
    setSaveNotice("");
    setPlanError("");
    if (nextForwarderId === actualForwarderId) {
      setForwarderEvaluation(null);
      showPlan(plan, item);
      return;
    }

    const costs = item.forwarderSettings?.find((setting) => setting.forwarderId === nextForwarderId);
    if (!costs) {
      setPlanError("无法读取该货代已保存的供货成本。");
      return;
    }
    setLoadingForwarder(true);
    try {
      const response = await fetch("/api/selection/product-selection-previews", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({
          ...item.input,
          supplierPriceCny: costs.supplierPriceCny,
          shippingCostCny: costs.shippingCostCny,
          weightKg: costs.weightKg,
          forwarderId: nextForwarderId,
        }),
      });
      if (!response.ok) throw new Error(`Preview failed (${response.status})`);
      const nextEvaluation = await response.json() as ProductSelectionEvaluation;
      setForwarderEvaluation(nextEvaluation);
      showPlan(plan, nextEvaluation);
    } catch {
      setPlanError("无法计算该货代的定价，请稍后重试。");
    } finally {
      setLoadingForwarder(false);
    }
  }

  async function changePlan(action: "create" | "update" | "delete" | "activate") {
    if (!viewedPlan || busy) return;
    if (action === "delete" && !window.confirm(`删除方案「${viewedPlan.name}」？`)) return;
    if (action === "activate" && !confirmDiscard(pricingChanged)) return;
    setSavingPlan(true);
    setPlanError("");
    setSaveNotice("");
    try {
      const response = await fetch(
        `/api/selection/product-selections/${encodeURIComponent(item.selectionId)}/pricing-plans/${encodeURIComponent(forwarderId)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action,
            planId: viewedPlan.planId,
            ...(action === "create" || action === "update" ? {
              name: planName.trim(),
              quoteUsd: Number(quoteUsd) === Number(savedQuoteUsd.toFixed(2)) ? savedQuoteUsd : Number(quoteUsd),
              discountRate: Number(discountPercent) === Number(discountInputValue(savedDiscountRate))
                ? savedDiscountRate : Number(discountPercent) / 100,
            } : {}),
          }),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => undefined) as { detail?: string } | undefined;
        throw new Error(body?.detail ?? "方案操作失败。");
      }
      const result = await response.json() as { item: ProductSelectionRecord; planId: string; plans: ProductSelectionPricingPlan[] };
      const nextPlan = result.plans.find((plan) => plan.planId === result.planId);
      onUpdate(result.item);
      if (nextPlan) showPlan(nextPlan);
      setSaveNotice(action === "delete" ? "方案已删除" : action === "activate" ? "已设为当前方案" : "方案已保存");
    } catch (error) {
      setPlanError(error instanceof Error ? error.message : "方案操作失败，请稍后重试。");
    } finally {
      setSavingPlan(false);
    }
  }

  return (
    <>
      <button type="button" onClick={openPricing} aria-haspopup="dialog" className={planButtonClassName}>定价方案</button>
      <dialog ref={dialogRef} aria-label={`定价方案 ${item.input.productCode}`} className="selection-editor-drawer" onCancel={(event) => { event.preventDefault(); closePricing(); }}>
        <header className="flex items-center justify-between gap-3 border-b border-[#e2cfd0] px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">定价方案</h2>
            <p className="mt-1 break-all font-mono text-xs text-[#835c71]">{item.input.productCode}</p>
          </div>
          <button type="button" onClick={closePricing} disabled={busy} aria-label="关闭定价面板" className="min-h-9 rounded-md border border-[#d9c0c6] bg-[var(--bg-surface)] px-3 text-sm font-medium text-[var(--text-primary)] shadow-xs hover:bg-[var(--bg-subtle)] active:bg-[var(--bg-muted)]">关闭</button>
        </header>
        <fieldset className="selection-editor-content min-w-0" disabled={busy}>
          <section aria-label="方案所属货代">
            <label className="block text-[11px] font-medium text-[#835c71]">
              <span className="mb-1 block">方案所属货代</span>
              <select aria-label="方案所属货代" value={forwarderId} onChange={(event) => void changeForwarder(event.target.value)} className={inputClassName}>
                <option value={actualForwarderId}>{item.forwarder.name}（商品使用中）</option>
                {configuredForwarders.map((forwarder) => <option key={forwarder.forwarderId} value={forwarder.forwarderId}>{forwarder.name}</option>)}
              </select>
            </label>
            {viewedPlan ? <p className="mt-2 text-xs text-[#835c71]">已保存总成本 {moneyCny(evaluation.calculations.totalCostCny)}</p> : null}
          </section>
          {viewedPlan ? (
            <section aria-label="定价设置">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-[#351b35]">定价设置</p>
                {pricingChanged ? <button type="button" onClick={restorePricing} className="text-xs font-semibold text-[#835c71] underline decoration-[#d9c0c6] underline-offset-4 hover:text-[#351b35] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]">恢复方案定价</button> : null}
              </div>
              <div className="mt-3 space-y-2">
                <div className="flex items-end gap-2">
                  <label className="min-w-0 flex-1 text-[11px] font-medium text-[#835c71]">
                    <span className="mb-1 block">定价方案</span>
                    <select aria-label="定价方案" value={creatingPlan ? "" : viewedPlan.planId} onChange={(event) => choosePlan(event.target.value)} className={inputClassName}>
                      {creatingPlan ? <option value="">新方案</option> : null}
                      {plans.map((plan) => <option key={plan.planId} value={plan.planId}>{plan.name}{plan.isCurrent ? "（当前）" : ""}</option>)}
                    </select>
                  </label>
                  <button type="button" className={planButtonClassName} onClick={startNewPlan} disabled={creatingPlan}>新增方案</button>
                </div>
                <label className="block text-[11px] font-medium text-[#835c71]">
                  <span className="mb-1 block">方案名称</span>
                  <input value={planName} onChange={(event) => setPlanNameDraft(event.target.value)} className={inputClassName} />
                </label>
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
                  <span className="mb-1 block">利润率（成本加成）</span>
                  <span className="relative block">
                    <input aria-label="临时利润率（百分比）" type="number" min="-99.9" step="0.1" value={grossMarginPercent} onChange={(event) => updateGrossMargin(event.target.value)} className="min-h-10 w-full rounded-md border border-[#d9c0c6] bg-white py-1 pl-2 pr-6 font-mono text-sm font-semibold text-[#351b35] outline-none transition-colors focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60" />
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
              <div className="mt-3 rounded-md border border-[#e2cfd0] bg-[#fffaf7] px-3 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold text-[#351b35]">PP 码价格</p>
                    <p className="mt-0.5 text-[10px] text-[#835c71]">{quoteValid && discountValid ? `占主产品价 ${percent(temporaryPpCodePricing.unsubsidizedBreakEvenPriceUsd / parsedQuoteUsd)} · ` : ""}折扣后为成本价</p>
                  </div>
                  <p className="shrink-0 font-mono text-base font-semibold text-[#351b35]">{quoteValid && discountValid ? moneyUsd(temporaryPpCodePricing.unsubsidizedBreakEvenPriceUsd) : "待填写"}</p>
                </div>
                {quoteValid && discountValid ? (
                  <p className="mt-2 text-[11px] leading-5 text-[#835c71]">
                    普通物流新成本 {moneyCny(temporaryPpCodePricing.totalCostCny)} · 折后 {moneyCny(temporaryPpCodePricing.unsubsidizedBreakEvenProductRevenueCny)}，与成本持平，折扣跟随主产品，无需另外设置。
                  </p>
                ) : null}
              </div>
              <dl className="mt-3 space-y-2 border-t border-[#e2cfd0] pt-2 text-xs">
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-[#835c71]">最终供货价（人民币）</dt>
                  <dd className="flex flex-wrap items-baseline justify-end gap-1 font-mono font-semibold">
                    {discountValid ? (
                      <>
                        <span>{moneyCny(temporaryPricing.productRevenueCny)}</span>
                        <span aria-label="最终供货价美元" className="text-[11px] font-medium text-[#835c71]">（{moneyUsd(temporaryPricing.productRevenueCny / evaluation.parameters.exchangeRateCnyPerUsd)}）</span>
                      </>
                    ) : "待填写"}
                  </dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2"><dt className="font-semibold">预计收入（扣除总成本）</dt><dd className="font-mono font-semibold">{discountValid ? moneyCny(temporaryPricing.grossProfitCny) : "待填写"}</dd></div>
              </dl>
              {quoteValid && discountValid && floorPricing.isBelowFloor ? (
                <div
                  role="alert"
                  className={floorPricing.isBelowCost
                    ? "mt-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-3"
                    : "mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-3"}
                >
                  <p className={floorPricing.isBelowCost ? "text-xs font-semibold text-rose-800" : "text-xs font-semibold text-amber-900"}>
                    {floorPricing.isBelowCost ? "低于总成本，当前方案亏本" : "低于 10% 利润目标"}
                  </p>
                  <p className={floorPricing.isBelowCost ? "mt-1 text-[11px] leading-5 text-rose-700" : "mt-1 text-[11px] leading-5 text-amber-800"}>
                    {floorPricing.isBelowCost ? `总成本为 ${moneyCny(evaluation.calculations.totalCostCny)}，` : ""}
                    10% 保底供货价为 {moneyCny(floorPricing.minSupplyPriceCny)}（成本 + 10% 利润），当前折扣下保底报价为 {moneyUsd(floorPricing.minQuoteUsd)}。
                  </p>
                  <button
                    type="button"
                    onClick={() => updateQuote(floorPricing.minQuoteUsd.toFixed(2))}
                    className={floorPricing.isBelowCost
                      ? "mt-2 min-h-8 rounded-md border border-rose-300 bg-white px-2.5 text-xs font-semibold text-rose-800 hover:border-rose-500"
                      : "mt-2 min-h-8 rounded-md border border-amber-300 bg-white px-2.5 text-xs font-semibold text-amber-900 hover:border-amber-500"}
                  >
                    应用 10% 保底报价
                  </button>
                </div>
              ) : null}
            </section>
          ) : (
            <p className="text-sm text-[#835c71]">请先在「调整商品」中保存该货代的供货成本。</p>
          )}
        </fieldset>
        <footer className="border-t border-[#e2cfd0] px-5 py-4">
          {viewedPlan ? (
            <fieldset className="flex flex-wrap gap-2" disabled={busy}>
              <button type="button" className={planButtonClassName} onClick={() => void changePlan(creatingPlan ? "create" : "update")} disabled={!pricingChanged || !planName.trim() || !quoteValid || !discountValid}>保存方案</button>
              {creatingPlan ? (
                <button type="button" className={planButtonClassName} onClick={() => { if (confirmDiscard(pricingChanged)) showPlan(viewedPlan); }}>取消新增</button>
              ) : !viewedPlan.isCurrent ? (
                <>
                  <button type="button" className={planButtonClassName} onClick={() => void changePlan("activate")}>设为当前</button>
                  <button type="button" className={planButtonClassName} onClick={() => void changePlan("delete")}>删除方案</button>
                </>
              ) : null}
            </fieldset>
          ) : null}
          {loadingForwarder ? <p role="status" className="mt-2 text-xs text-[#835c71]">正在计算货代定价…</p> : null}
          {saveNotice ? <p role="status" className="mt-2 text-xs font-medium text-emerald-700">{saveNotice}</p> : null}
          {planError ? <p role="alert" className="mt-2 text-xs text-rose-700">{planError}</p> : null}
        </footer>
      </dialog>
    </>
  );
}

function discountInputValue(rate: number) {
  return String(Number((rate * 100).toFixed(8)));
}
