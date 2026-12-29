"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { SelectionCenterSubnav } from "@/components/navigation/domain-subnav";
import { Button } from "@/components/ui/button";
import { PageShell } from "@/components/ui/page-shell";
import { ForwarderSelect, ProductSelectionEvaluationDetails } from "@/components/product-selection-evaluation";
import { ProductSelectionList } from "@/components/product-selection-list";
import { ProductImage } from "@/components/product-selection-row-details";
import type {
  ForwarderDirectory,
  ProductSelectionEvaluation,
  ProductSelectionInput,
} from "@/lib/product-selection-types";
import {
  calculateTemporaryPpCodePricing,
  hasTemporaryPricing,
  minimumFloorPricing,
  missingSelectionLinkLabels,
  productSettingsForForwarder,
  temporaryGrossMargin,
  temporaryPricingFromQuote,
  temporaryQuoteUsd,
} from "@/lib/product-selection-pricing";

export {
  calculateTemporaryPpCodePricing,
  hasTemporaryPricing,
  minimumFloorPricing,
  missingSelectionLinkLabels,
  ProductImage,
  ProductSelectionList,
  productSettingsForForwarder,
  temporaryGrossMargin,
  temporaryPricingFromQuote,
  temporaryQuoteUsd,
};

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
      const response = await fetch("/api/selection/product-selection-previews", {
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
    <PageShell
      eyebrow="选品与采集"
      title="选品评估"
      description="录入供货商品和 SHEIN 竞品数据，系统计算成本、毛利与建议价。系统只给建议，最终入选由你确认。"
      subnav={<SelectionCenterSubnav />}
      actions={
        <Link
          href="/selections"
          prefetch={false}
          className="inline-flex min-h-9 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 text-sm font-medium text-[var(--text-primary)] shadow-2xs transition-colors hover:bg-[var(--bg-subtle)]"
        >
          查看已入选商品
        </Link>
      }
      banner={
        notice || error ? (
          <>
            {notice ? <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{notice}</p> : null}
            {error ? <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">{error}</p> : null}
          </>
        ) : undefined
      }
    >
      <section className="grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(360px,0.9fr)]">
        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)]">
          <div className="border-b border-[var(--border-default)] px-5 py-4 sm:px-6">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">录入观察值</h2>
            <p className="mt-0.5 text-sm text-[var(--text-secondary)]">黄色输入带对应原表中需要人工填写的数据。</p>
          </div>
          <form onSubmit={preview} className="space-y-6 p-5 sm:p-6">
              <fieldset className="grid gap-4 border-l-4 border-amber-400 pl-4 sm:grid-cols-2">
                <legend className="mb-3 text-sm font-semibold text-stone-800">供货商品</legend>
                <Field label="品类">
                  <select name="category" required value={category} onChange={(event) => selectCategory(event.target.value as ProductSelectionInput["category"])} className={inputClassName}>
                    <option value="women_apparel">女装</option>
                    <option value="women_shoes">女鞋</option>
                    <option value="women_bags">女包</option>
                    <option value="women_brooches">服饰装饰品 &gt; 女士配饰 &gt; 女士胸针</option>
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

        <section className="mt-6 flex flex-col gap-4 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-5 py-4 shadow-[var(--shadow-card)] sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">已入选商品</h2>
            <p className="mt-0.5 text-sm leading-5 text-[var(--text-secondary)]">查看已确认保存的选品、最终 SHEIN 报价和供货商品采集进度。</p>
          </div>
          <Link href="/selections" prefetch={false} className="inline-flex min-h-9 shrink-0 items-center justify-center rounded-md bg-[var(--accent-primary)] px-4 text-sm font-medium text-white shadow-2xs transition-colors hover:bg-[var(--accent-primary-hover)]">
            进入已入选商品
          </Link>
        </section>
    </PageShell>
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
          填写左侧数据后生成评估。这里会显示完整成本链、竞品毛利率、建议价和各项判断结果。
        </p>
      </aside>
    );
  }
  const { input } = evaluation;

  async function saveSelection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const missing = missingSelectionLinkLabels(input);
    if (missing.length) {
      setSaveError(`请先填写${missing.join("和")}，再确认入选。`);
      return;
    }
    setSaveError("");
    const res = await fetch("/api/selection/product-selections", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": selectionKey || crypto.randomUUID(),
      },
      body: JSON.stringify({
        ...input,
        ...(forwarderId ? { forwarderId } : {}),
      }),
    });
    const body = await res.json().catch(() => null) as { detail?: string } | null;
    if (!res.ok) {
      setSaveError(body?.detail ?? "保存选品失败，请稍后重试。");
      return;
    }
    window.location.href = "/selections";
  }

  return (
    <aside className="rounded-xl border border-stone-200 bg-white shadow-[0_18px_45px_-35px_rgba(28,25,23,0.38)]">
      <ProductSelectionEvaluationDetails evaluation={evaluation}>
        <form onSubmit={saveSelection}>
          <input type="hidden" name="selectionKey" value={selectionKey} />
          {Object.entries(input).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
          {forwarderId ? <input type="hidden" name="forwarderId" value={forwarderId} /> : null}
          {saveError ? <p id="selection-save-error" role="alert" className="mb-3 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-800">{saveError}</p> : null}
          <Button type="submit" className="w-full" aria-describedby={saveError ? "selection-save-error" : undefined}>确认入选并采集</Button>
          <p className="mt-2 text-center text-xs leading-5 text-stone-500">保存后会自动采集 1688 商品到共享商品池；发布仍需在已入选商品中手动操作。</p>
        </form>
      </ProductSelectionEvaluationDetails>
    </aside>
  );
}

function Field({ label, className = "", children }: { label: string; className?: string; children: React.ReactNode }) {
  return <label className={`grid gap-2 text-sm font-medium text-stone-800 ${className}`}><span>{label}</span>{children}</label>;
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

const inputClassName =
  "min-h-11 w-full rounded-md border border-stone-300 bg-white px-3 text-sm text-stone-950 outline-none placeholder:text-stone-400 focus:border-amber-600 focus:ring-2 focus:ring-amber-200";
