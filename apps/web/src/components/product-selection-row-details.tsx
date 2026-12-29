"use client";

import { useEffect, useState } from "react";
import { ForwarderComparisonTable } from "@/components/product-selection-evaluation";
import type { SelectionProductImage } from "@/lib/collection-service-client";
import { moneyCny, moneyUsd, percent } from "@/lib/money-format";
import type { ProductSelectionRecord } from "@/lib/product-selection-types";
import type { PublishingStoreOption } from "@/lib/publishing-service-client";

export function ProductImage({
  image,
  sourceProductId,
  selectionId,
}: {
  image?: SelectionProductImage | undefined;
  sourceProductId: string | null;
  selectionId?: string;
}) {
  const [collecting, setCollecting] = useState(false);
  const [collectionError, setCollectionError] = useState<string | null>(null);
  const [collectedImage, setCollectedImage] = useState<SelectionProductImage | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [failedImageKey, setFailedImageKey] = useState<string | null>(null);
  const [imageVersion, setImageVersion] = useState(0);

  const displayedImage = collectedImage ?? image;
  const currentImageKey = displayedImage
    ? `${displayedImage.sourceProductId}:${displayedImage.resourceRef}:${imageVersion}`
    : null;
  const imageError = Boolean(currentImageKey && failedImageKey === currentImageKey);

  useEffect(() => {
    if (!collecting || !selectionId) return;
    let cancelled = false;
    let timeout: number | undefined;
    const poll = async () => {
      try {
        const response = await fetch(`/api/selection/product-selections/${encodeURIComponent(selectionId)}`);
        if (!response.ok) throw new Error("无法查询采集状态");
        const item = await response.json() as {
          image?: SelectionProductImage | null;
          collection?: { sourceProductId?: string | null; itemStatus?: string | null; batchStatus?: string | null; errorDetail?: string | null };
        };
        if (cancelled) return;
        const status = item.collection?.itemStatus ?? item.collection?.batchStatus ?? "";
        if (status === "queued" || status === "collecting") {
          timeout = window.setTimeout(poll, 2_000);
          return;
        }
        if (
          item.collection?.sourceProductId
          && !["failed", "cancelled", "completed_with_errors", "needs_login", "interrupted"].includes(status)
        ) {
          setCollectedImage(item.image ?? null);
          setFailedImageKey(null);
          setImageVersion((version) => version + 1);
          setCompleted(true);
          setCollecting(false);
          return;
        }
        if (["failed", "cancelled", "completed_with_errors", "succeeded", "duplicate", "needs_login", "interrupted"].includes(status)) {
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
      const force = Boolean(sourceProductId || imageError);
      const response = await fetch(`/api/selection/product-selections/${encodeURIComponent(selectionId)}/collection`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ force }),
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

  if (!displayedImage || imageError || collecting || submitting) {
    const label = submitting ? "提交中" : collecting ? "采集中" : collectionError ? "采集失败" : imageError ? "未采集" : completed || sourceProductId ? "暂无图片" : "待采集";
    const placeholder = <span className={`grid size-16 place-items-center rounded-md border border-dashed px-1 text-center text-[11px] ${collectionError ? "border-rose-300 bg-rose-50 text-rose-700" : "border-stone-300 bg-stone-50 text-stone-500"}`}>{label}</span>;
    if (!selectionId) return placeholder;
    return (
      <div>
        <button
          type="button"
          onClick={() => void restartCollection()}
          disabled={collecting || submitting}
          aria-label={collecting ? "正在采集商品信息" : "重新采集商品信息"}
          title={collectionError ?? "点击自动采集商品信息"}
          className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-wait"
        >
          {placeholder}
        </button>
        {collectionError ? (
          <p role="alert" className="mt-1 max-w-28 break-words text-[11px] leading-4 text-rose-700">
            {collectionError.includes("404")
              ? "原图不存在（404）"
              : /Target page, context or browser has been closed|Browser has been closed/i.test(collectionError)
                ? "采集浏览器已关闭，请点击重试"
                : /Timeout|ETIMEDOUT/.test(collectionError)
                  ? "来源响应超时，请重试"
                  : /ERR_CONNECTION/.test(collectionError)
                    ? "来源连接断开，请重试"
                    : collectionError.split("\n")[0]}
          </p>
        ) : null}
      </div>
    );
  }
  const cacheBust = imageVersion > 0 ? `&v=${imageVersion}` : "";
  // eslint-disable-next-line @next/next/no-img-element -- local authenticated media uses a resource query string.
  return <img src={`/api/collection/shared-products/${encodeURIComponent(displayedImage.sourceProductId)}/assets?ref=${encodeURIComponent(displayedImage.resourceRef)}&w=128${cacheBust}`} alt={displayedImage.alt} width={64} height={64} loading="lazy" decoding="async" onError={() => setFailedImageKey(currentImageKey)} className="size-16 rounded-md border border-[#e2cfd0] object-cover" />;
}

export function PublishStoreDialog({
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
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | undefined>();

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!platform || submitting) return;
    setSubmitting(true);
    setError(undefined);
    try {
      const response = await fetch(
        `/api/selection/product-selections/${encodeURIComponent(item.selectionId)}/publish`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ platform }),
        },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          detail?: unknown;
          title?: unknown;
        } | null;
        setError(
          typeof body?.detail === "string" && body.detail.trim()
            ? body.detail
            : typeof body?.title === "string" && body.title.trim()
              ? body.title
              : "生成发布草稿失败",
        );
        return;
      }
      onClose();
      window.location.reload();
    } catch {
      setError("请求失败，请检查网络连接后重试。");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div role="presentation" className="fixed inset-0 z-50 grid place-items-center bg-[#351b35]/45 p-4" onMouseDown={onClose}>
      <section role="dialog" aria-modal="true" aria-labelledby="publish-store-title" className="w-full max-w-md rounded-2xl border border-[#e2cfd0] bg-[#fffaf7] p-5 shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
        <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-[#a35165]">草稿目标</p>
        <h2 id="publish-store-title" className="mt-2 text-xl font-semibold text-[#351b35]">选择目标平台</h2>
        <p className="mt-2 text-sm leading-6 text-[#835c71]">货号 {item.input.productCode} 只采集一次，完成后会生成该平台的发布草稿。店铺在真正发布时再选择。</p>

        {platforms.length ? (
          <form onSubmit={handleSubmit} className="mt-5 space-y-3">
            <div className="space-y-2">
              {platforms.map((option) => (
                <label key={option} className="flex cursor-pointer items-center gap-3 rounded-xl border border-[#e2cfd0] bg-white px-4 py-3 text-sm font-semibold text-[#351b35] hover:bg-[#fff4f0]">
                  <input name="platform" type="radio" value={option} checked={platform === option} onChange={() => setPlatform(option)} className="size-4 border-[#b78492] accent-[#8b324e]" />
                  <span>{publishingPlatformLabel(option)}</span>
                </label>
              ))}
            </div>
            {error ? <p role="alert" className="text-xs text-rose-700">{error}</p> : null}
            <div className="flex items-center justify-end gap-2 pt-2">
              <button type="button" onClick={onClose} className="inline-flex min-h-10 items-center rounded-lg px-4 text-sm font-medium text-[#835c71] hover:bg-[#f4e4df]">取消</button>
              <button type="submit" disabled={!platform || submitting} className="inline-flex min-h-10 items-center rounded-lg bg-[#351b35] px-4 text-sm font-semibold text-[#fff0e7] hover:bg-[#4b2c4b] disabled:cursor-not-allowed disabled:bg-stone-300">
                {submitting ? "生成中..." : "生成发布草稿"}
              </button>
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

export function PublishingStatus({ status, errorDetail }: { status: string; errorDetail: string | null }) {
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

export function SelectionDataPanel({
  item,
  compact = false,
}: {
  item: ProductSelectionRecord;
  compact?: boolean;
}) {
  const { calculations, parameters } = item;
  return (
    <details data-placement={compact ? "selection-row" : undefined} className={compact ? "group" : "mt-2 border-t border-stone-200 pt-2"}>
      <summary className={compact ? "cursor-pointer text-sm font-semibold text-[#8b324e] marker:text-[#8b324e]" : "cursor-pointer text-xs font-medium text-amber-900"}>查看计算与规则明细</summary>
      <p className="mt-3 text-xs leading-5 text-[#835c71]">建议产品收入 = 系统建议价 × 汇率 × 原始产品折扣 × 有效折扣；折后价低于 {moneyCny(parameters.targetShippingSubsidyThresholdCny)} 补 {moneyCny(parameters.shippingSubsidyCny)}。无运补建议价固定按运补为 0 反推。</p>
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
        <DetailGroup title="系统建议定价" description="按入选时锁定的系统参数计算，不受人工营销定价影响" accent>
          <Data label="系统建议价" value={moneyUsd(calculations.suggestedSalePriceUsd)} emphasis />
          <Data label="无运补建议价" value={moneyUsd(calculations.unsubsidizedSuggestedSalePriceUsd)} emphasis />
          <Data label="PP 码价" value={moneyUsd(calculations.ppCodePriceUsd)} emphasis />
          <Data label="50% 价格" value={moneyUsd(calculations.ppCodeHalfPriceUsd)} />
          <Data label={calculations.ppCodeHalfPriceProfitCny >= 0 ? "50% 价格预计盈利" : "50% 价格预计亏损"} value={moneyCny(Math.abs(calculations.ppCodeHalfPriceProfitCny))} />
          <Data label="PP 码保本价" value={moneyUsd(calculations.ppCodeBreakEvenPriceUsd)} />
          <Data label="普通物流新成本" value={moneyCny(calculations.ppCodeTotalCostCny)} />
          <Data label="PP 码运补" value={moneyCny(calculations.ppCodeShippingSubsidyCny)} />
          <Data label="产品原价（美元）" value={moneyUsd(calculations.suggestedListPriceUsd)} />
          <Data label="产品原价（人民币）" value={moneyCny(calculations.suggestedListPriceCny)} />
          <Data label="目标运补" value={moneyCny(calculations.targetShippingSubsidyCny)} />
          <Data label="目标总收入" value={moneyCny(calculations.targetRevenueCny)} />
          <Data label="产品收入" value={moneyCny(calculations.targetProductRevenueCny)} />
          <Data label="目标毛利润" value={moneyCny(calculations.targetGrossProfitCny)} />
          <Data label="目标毛利率" value={percent(calculations.targetGrossMargin)} emphasis />
        </DetailGroup>
        <DetailGroup title="计算规则" description="本记录入选时锁定的判断参数">
          <Data label="美元汇率" value={`${parameters.exchangeRateCnyPerUsd}`} />
          <Data label="目标运补规则" value={`折后供货价低于 ${moneyCny(parameters.targetShippingSubsidyThresholdCny)} 补 ${moneyCny(parameters.shippingSubsidyCny)}`} />
          <Data label="国际运费/kg" value={moneyCny(parameters.internationalFreightCnyPerKg)} />
          <Data label="供货价上限" value={moneyCny(calculations.purchaseLimitCny)} />
          <Data label="重量范围" value={`${parameters.minimumWeightKg}-${parameters.maximumWeightKg} kg`} />
          <Data label="最低竞品毛利率" value={percent(parameters.minimumCompetitorMargin)} />
          <Data label="原始产品折扣" value={percent(parameters.discountRate)} />
          <Data label="有效折扣" value={percent(parameters.effectiveDiscountRate)} />
          <Data label="PP 码普通物流/kg" value={moneyCny(parameters.ppCodeInternationalFreightCnyPerKg)} />
        </DetailGroup>
      </div>
      <div className="mt-3 border-t border-stone-200 pt-3">
        <ForwarderComparisonTable entries={item.forwarderComparison} />
      </div>
    </details>
  );
}

export function DetailGroup({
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

export function Data({ label, value, emphasis = false }: { label: string; value: string; emphasis?: boolean }) {
  return <div><dt className="text-xs text-stone-500">{label}</dt><dd className={`mt-1 font-mono ${emphasis ? "font-semibold text-stone-950" : "font-medium text-stone-900"}`}>{value}</dd></div>;
}

export function ExternalLink({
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

function publishingPlatformLabel(platform: string) {
  return platform === "shein-us-marketplace" ? "SHEIN 美国站"
    : platform === "aliexpress-global" ? "AliExpress 全球"
      : platform;
}
