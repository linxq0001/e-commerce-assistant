"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ForwarderSelect, ProductSelectionEvaluationDetails } from "@/components/product-selection-evaluation";
import type { SharedProduct } from "@/lib/collection-service-client";
import type { ForwarderDirectory, ProductSelectionEvaluation, ProductSelectionInput } from "@/lib/product-selection-types";

const defaultWeightKg = "0.5";

interface ProductSelectionDialogProps {
  product: SharedProduct;
  onClose: () => void;
  onSaved: (notice: string) => void;
}

export function ProductSelectionDialog({ product, onClose, onSaved }: ProductSelectionDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [category, setCategory] = useState<ProductSelectionInput["category"]>(defaultSelectionCategory(product.standardCategoryId));
  const [evaluation, setEvaluation] = useState<ProductSelectionEvaluation>();
  const [selectionKey, setSelectionKey] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [forwarders, setForwarders] = useState<ForwarderDirectory | null>(null);
  const [forwarderId, setForwarderId] = useState("");
  const prefilledPrice = useMemo(() => {
    const amount = product.purchasePrice?.money.amount.trim();
    return amount && Number(amount) > 0 ? amount : "";
  }, [product]);
  const prefilledWeightKg = useMemo(() => {
    const grams = product.package?.weightGrams;
    return grams && grams > 0 ? String(Math.round(grams / 1000 * 1000) / 1000) : category === "women_brooches" ? "0.01" : defaultWeightKg;
  }, [category, product]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/selection/forwarders");
        if (!response.ok) return;
        const directory = await response.json() as ForwarderDirectory;
        if (!cancelled) setForwarders(directory);
      } catch {
        // 目录加载失败时仍可用主货代评估。
      }
    })();
    return () => { cancelled = true; };
  }, []);

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setPreviewError("");
    setSaveError("");
    const formData = new FormData(event.currentTarget);
    const selectedForwarderId = String(formData.get("forwarderId") ?? "");
    setForwarderId(selectedForwarderId);
    try {
      const response = await fetch("/api/selection/product-selection-previews", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...formInput(formData), category, ...(selectedForwarderId ? { forwarderId: selectedForwarderId } : {}) }),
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

  async function save() {
    if (!evaluation || saving) return;
    setSaving(true);
    setSaveError("");
    const inputPayload = {
      ...evaluation.input,
      ...(forwarderId ? { forwarderId } : {}),
    };
    try {
      const response = await fetch("/api/selection/product-selections", {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "idempotency-key": selectionKey || crypto.randomUUID(),
        },
        body: JSON.stringify(inputPayload),
      });
      const body = await response.json().catch(() => undefined) as { notice?: string; error?: string } | undefined;
      if (!response.ok) {
        setSaveError(body?.error ?? "选品服务暂时无法完成这项操作。");
        return;
      }
      onSaved(body?.notice ?? "已确认入选。");
    } catch {
      setSaveError("提交入选失败，请稍后重试。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialogRef} aria-labelledby="product-selection-dialog-title" onCancel={onClose} className="m-auto w-[min(56rem,100%)] rounded-2xl border border-[#e2cfd0] bg-[#fffaf7] p-0 text-[#351b35] backdrop:bg-[#351b35]/45">
      <div className="flex items-start justify-between gap-4 border-b border-[#e2cfd0] px-5 py-4">
        <div>
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-[#c24b61]">选品评估</p>
          <h2 id="product-selection-dialog-title" className="mt-2 text-lg font-semibold">{product.title.text}</h2>
          <p className="mt-1 text-xs text-[#835c71]">{product.source.platform} / {product.source.productId}</p>
        </div>
        <button type="button" onClick={onClose} className="rounded-full border border-[#cbaeb5] px-3 py-1.5 text-xs font-semibold text-[#835c71] hover:bg-[#fff0e7]">关闭</button>
      </div>

      <div className="grid gap-5 px-5 py-5 lg:grid-cols-2">
        <form onSubmit={preview} className="space-y-4">
          <fieldset className="grid gap-3 border-l-4 border-amber-400 pl-4">
            <legend className="mb-1 text-sm font-semibold">供货商品</legend>
            <Field label="品类">
              <select name="category" value={category} onChange={(event) => setCategory(event.target.value as ProductSelectionInput["category"])} className={inputClassName}>
                <option value="women_apparel">女装</option>
                <option value="women_shoes">女鞋</option>
                <option value="women_bags">女包</option>
                <option value="women_brooches">服饰装饰品 &gt; 女士配饰 &gt; 女士胸针</option>
              </select>
            </Field>
            <Field label="1688 供货链接">
              <input name="supplierProductUrl" type="url" defaultValue={supplierProductUrl(product)} required className={inputClassName} />
            </Field>
            <Field label="货号">
              <input name="productCode" type="text" defaultValue={product.source.productId} className={inputClassName} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="供货价（人民币）">
                <input name="supplierPriceCny" type="number" min="0.01" step="0.01" inputMode="decimal" defaultValue={prefilledPrice} required className={inputClassName} />
              </Field>
              <Field label="运费（人民币）">
                <input name="shippingCostCny" type="number" min="0" step="0.01" inputMode="decimal" defaultValue="0" required className={inputClassName} />
              </Field>
              <Field label="重量（kg）">
                <input key={prefilledWeightKg} name="weightKg" type="number" min="0.001" step="0.001" inputMode="decimal" defaultValue={prefilledWeightKg} required className={inputClassName} />
              </Field>
            </div>
          </fieldset>

          <fieldset className="grid gap-3 border-l-4 border-stone-300 pl-4">
            <legend className="mb-1 text-sm font-semibold">SHEIN 竞品</legend>
            <Field label="竞品链接（可后补）">
              <input name="competitorProductUrl" type="url" placeholder="https://us.shein.com/...-p-....html" className={inputClassName} />
            </Field>
            <Field label="竞品价格（美元）">
              <input name="competitorPriceUsd" type="number" min="0.01" step="0.01" inputMode="decimal" required className={inputClassName} />
            </Field>
          </fieldset>

          <fieldset className="grid gap-3 border-l-4 border-[#cbaeb5] pl-4">
            <legend className="mb-1 text-sm font-semibold">货代</legend>
            <Field label="货代">
              <ForwarderSelect directory={forwarders} className={inputClassName} />
            </Field>
          </fieldset>

          {previewError ? <p role="alert" className="text-sm font-medium text-rose-700">{previewError}</p> : null}
          <button type="submit" disabled={loading} className="inline-flex min-h-10 items-center justify-center rounded-md bg-stone-900 px-4 text-sm font-medium text-stone-50 hover:bg-stone-800 disabled:cursor-wait disabled:opacity-60">
            {loading ? "正在计算" : "生成评估"}
          </button>
        </form>

        <SelectionResult evaluation={evaluation} saveError={saveError} saving={saving} onConfirm={save} />
      </div>
    </dialog>
  );
}

function SelectionResult({
  evaluation,
  saveError,
  saving,
  onConfirm,
}: {
  evaluation: ProductSelectionEvaluation | undefined;
  saveError: string;
  saving: boolean;
  onConfirm: () => void;
}) {
  if (!evaluation) {
    return (
      <aside className="rounded-xl border border-dashed border-[#cbaeb5] bg-white p-5">
        <h3 className="text-sm font-semibold">等待计算</h3>
        <p className="mt-2 text-sm leading-6 text-[#835c71]">补齐重量与竞品价格后生成评估，这里会显示系统建议、完整成本链、判断明细和全部计算数据。</p>
      </aside>
    );
  }
  return (
    <aside className="flex flex-col rounded-xl border border-[#e2cfd0] bg-white">
      <ProductSelectionEvaluationDetails evaluation={evaluation}>
        {saveError ? <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-800">{saveError}</p> : null}
        <button type="button" onClick={onConfirm} disabled={saving} className="inline-flex min-h-10 w-full items-center justify-center rounded-md bg-[#c24b61] px-4 text-sm font-semibold text-white hover:bg-[#a93f54] disabled:cursor-wait disabled:opacity-60">
          {saving ? "正在确认入选" : "确认入选并采集"}
        </button>
        <p className="text-center text-xs leading-5 text-stone-500">确认后仍停留在共享商品池，可继续评估其他商品。</p>
      </ProductSelectionEvaluationDetails>
    </aside>
  );
}

export function defaultSelectionCategory(standardCategoryId: string | null | undefined): ProductSelectionInput["category"] {
  if (standardCategoryId?.startsWith("women-shoes")) return "women_shoes";
  if (standardCategoryId?.startsWith("women-accessories")) return "women_brooches";
  return "women_apparel";
}

function supplierProductUrl(product: SharedProduct): string {
  return `https://detail.1688.com/offer/${product.source.productId}.html`;
}

function formInput(formData: FormData): Omit<ProductSelectionInput, "category"> {
  return {
    productCode: String(formData.get("productCode") ?? ""),
    supplierProductUrl: String(formData.get("supplierProductUrl") ?? ""),
    supplierPriceCny: Number(formData.get("supplierPriceCny")),
    shippingCostCny: Number(formData.get("shippingCostCny") ?? 0),
    weightKg: Number(formData.get("weightKg")),
    competitorProductUrl: String(formData.get("competitorProductUrl") ?? ""),
    competitorPriceUsd: Number(formData.get("competitorPriceUsd")),
  };
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="grid gap-1.5 text-xs font-medium text-stone-800"><span>{label}</span>{children}</label>;
}

const inputClassName = "min-h-10 w-full rounded-md border border-stone-300 bg-white px-3 text-sm text-stone-950 outline-none placeholder:text-stone-400 focus:border-amber-600 focus:ring-2 focus:ring-amber-200";
