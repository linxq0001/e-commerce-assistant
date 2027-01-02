"use client";

import { ShoePublishing } from "./shoe-publishing";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ProductSelectionPricingDrawer } from "@/components/product-selection-pricing-drawer";
import {
  ExternalLink,
  ProductImage,
  PublishingStatus,
  SelectionDataPanel,
} from "@/components/product-selection-row-details";
import { SelectedProductEditorDialog } from "@/components/selection/selected-product-editor-dialog";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import type { SelectionProductImage } from "@/lib/collection-service-client";
import { moneyCny, moneyUsd, percent } from "@/lib/money-format";
import { productSettingsForForwarder } from "@/lib/product-selection-pricing";
import type {
  ForwarderDirectory,
  ProductSelectionEvaluation,
  ProductSelectionRecord,
} from "@/lib/product-selection-types";

const categoryLabels: Record<string, string> = {
  women_apparel: "女装",
  women_shoes: "女鞋",
  women_bags: "女包",
  women_brooches: "女士胸针",
};

export function confirmDeleteSelected(event: FormEvent<HTMLFormElement>) {
  if (!window.confirm("确定删除选中的选品记录吗？采集任务不会被删除。")) event.preventDefault();
}

export function SelectedProductRow({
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
  const confirm = useConfirm();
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
  const [backupLinksExpanded, setBackupLinksExpanded] = useState(false);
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
  const productChanged = costChanged || competitorLinkChanged || forwarderChanged;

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
        const response = await fetch("/api/selection/product-selection-previews", {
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
        `/api/selection/product-selections/${encodeURIComponent(item.selectionId)}/backup-links`,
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
        `/api/selection/product-selections/${encodeURIComponent(item.selectionId)}`,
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
  const visibleBackupLinks = backupLinksExpanded ? backupLinks : backupLinks.slice(0, 2);
  const hiddenBackupCount = backupLinks.length - visibleBackupLinks.length;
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
          <p className="mt-1 text-xs text-[#835c71]">{categoryLabels[baselineItem.input.category] ?? baselineItem.input.category} · {formatDate(baselineItem.createdAt)}</p>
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
                  {visibleBackupLinks.map((url, index) => (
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
                {backupLinks.length > 2 ? (
                  <button
                    type="button"
                    onClick={() => setBackupLinksExpanded((expanded) => !expanded)}
                    className="block text-[11px] leading-4 font-medium text-[#835c71] underline decoration-[#d9c0c6] underline-offset-2 transition-colors hover:text-[#351b35] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]"
                  >
                    {backupLinksExpanded ? "收起备用链接" : `展开其余 ${hiddenBackupCount} 个`}
                  </button>
                ) : null}
              </>
            ) : null}
            {backupEditorOpen ? (
              <div className="space-y-1">
                <input
                  aria-label="备用 1688 链接"
                  type="url"
                  inputMode="url"
                  placeholder="输入 1688 备用货源链接"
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
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                const ok = await confirm({
                  title: "确定删除这条选品吗？",
                  description: "删除后不可恢复，采集任务不会被删除。",
                  confirmLabel: "确认删除",
                  variant: "destructive",
                });
                if (!ok) return;
                const res = await fetch("/api/selection/product-selections/bulk-delete", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ selectionIds: [baselineItem.selectionId] }),
                });
                if (!res.ok) {
                  const body = await res.json().catch(() => null) as { detail?: string } | null;
                  toast.error(body?.detail ?? "删除选品失败。");
                  return;
                }
                toast.success("已删除选品");
                window.location.reload();
              }}
            >
              <input type="hidden" name="selectionId" value={baselineItem.selectionId} />
              <Button type="submit" variant="danger" size="sm" className="min-w-14 px-3 text-xs">删除</Button>
            </form>
            {publishing.result?.kind !== "shoe-us-v1" && <button type="button" onClick={onPublish} disabled={productChanged || savingCost} title={productChanged ? "请先更新保存修改" : undefined} className="inline-flex min-h-9 min-w-14 items-center justify-center whitespace-nowrap rounded-md bg-[#351b35] px-3 text-xs font-semibold text-[#fff0e7] transition-colors hover:bg-[#4b2c4b] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4]">{publishing.status === "failed" ? "重试发布" : "发布"}</button>}
          </div>
          <div className="mt-2 flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {baselineItem.collection.sourceProductId
              ? <Link href={`/collection/products/${encodeURIComponent(baselineItem.collection.sourceProductId)}`} className="font-semibold text-[#9a3d58] underline decoration-[#d9c0c6] underline-offset-4 hover:text-[#351b35]">查看采集商品</Link>
              : <span className={`font-medium ${collectionFailed ? "text-rose-700" : "text-[#835c71]"}`}>{collectionFailed ? "采集失败" : "待采集"}</span>}
            {productChanged ? <span className="font-medium text-[#9a3d58]">修改未保存</span> : null}
            {publishing.result?.kind !== "shoe-us-v1" && publishing.status !== "not_started" ? <PublishingStatus status={publishing.status} errorDetail={publishing.errorDetail} /> : null}
            {publishing.status === "draft_created" && publishing.draftId
              ? <Link href={`/publishing/drafts/${encodeURIComponent(publishing.draftId)}`} className="font-semibold text-[#9a3d58] underline decoration-[#d9c0c6] underline-offset-4 hover:text-[#351b35]">编辑发布草稿</Link>
              : null}
          </div>
          <SelectedProductEditorDialog
            editorRef={editorRef}
            item={item}
            image={image}
            forwarders={forwarders}
            supplierPriceCny={supplierPriceCny}
            shippingCostCny={shippingCostCny}
            weightKg={weightKg}
            forwarderId={forwarderId}
            competitorProductUrl={competitorProductUrl}
            savingCost={savingCost}
            costValid={costValid}
            costChanged={costChanged}
            productChanged={productChanged}
            calculationPending={calculationPending}
            forwarderSelectionPending={forwarderSelectionPending}
            costError={costError}
            previewError={previewError}
            saveNotice={saveNotice}
            onSupplierPriceChange={(value) => { setSaveNotice(""); setSupplierPriceCny(value); }}
            onShippingCostChange={(value) => { setSaveNotice(""); setShippingCostCny(value); }}
            onWeightChange={(value) => { setSaveNotice(""); setWeightKg(value); }}
            onForwarderChange={changeForwarder}
            onCompetitorUrlChange={(value) => { setSaveNotice(""); setCompetitorProductUrl(value); }}
            onClose={closeEditor}
            onSave={() => void saveChanges()}
          />
        </td>
      </tr>
      <tr className="bg-[#fffdfb]">
        <td colSpan={12} className="px-5 py-3">
          {publishing.result?.kind === "shoe-us-v1" && <ShoePublishing item={baselineItem} disabled={productChanged || savingCost} />}
          <SelectionDataPanel item={baselineItem} compact />
        </td>
      </tr>
    </>
  );
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}
