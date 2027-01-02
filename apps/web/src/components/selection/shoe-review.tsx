"use client";

import { useEffect, useState } from "react";
import type { AutoSelectionCandidateRecord as Candidate } from "@/lib/auto-selection-types";
import { SelectionProductImage } from "./selection-product-image";

type Day = { day: string; selected: number; target: number | null; remaining: number | null; runId?: string };

export function ShoeDay({ runId, selected }: { runId: string | undefined; selected: number }) {
  const [day, setDay] = useState<Day | null>();
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/selection/auto/shoe-day", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw Error();
        setDay(await response.json());
      } catch {
        if (!controller.signal.aborted) setDay(null);
      }
    }
    void load();
    const timer = setInterval(load, 60000);
    window.addEventListener("focus", load);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [runId, selected]);
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b pb-3 text-xs tabular-nums">
      <div>
        <strong>今日选款 · 七店共享</strong>
        <div className="text-[var(--text-secondary)]">北京时间 {day?.day} · 仅当天美站女鞋三榜任务</div>
      </div>
      {!day ? (
        day === null ? (
          "进度暂不可用，请刷新"
        ) : (
          "读取进度…"
        )
      ) : day.target === null ? (
        "今日尚未创建联动任务"
      ) : (
        <>
          <span>
            目标 <b className="text-lg">{day.target}</b> 款
          </span>
          <span>
            去重已入选 <b className="text-lg text-emerald-700">{day.selected}</b>
          </span>
          <span>
            剩余 <b className="text-lg">{day.remaining}</b>
          </span>
          <progress
            aria-label="今日入选进度"
            className="h-2 min-w-24 flex-1 accent-emerald-700"
            max={day.target}
            value={day.selected}
          />
          {day.runId !== runId && <span>当前范围与今日任务不同</span>}
        </>
      )}
    </div>
  );
}

export function ShoeComparison({
  candidate: c,
  busy,
  onSwitch,
}: {
  candidate: Candidate;
  busy: boolean;
  onSwitch: (index: number) => void;
}) {
  const current = c.supplierMatches[c.selectedSupplierIndex];
  const offers = c.supplierMatches.map((offer, index) => {
    const selected = index === c.selectedSupplierIndex;
    const level = (offer.shoeVlm ?? (selected ? c.aiScoreDetail?.vlm : null))?.matchLevel;
    const proof = offer.shoeVerification;
    const group =
      level === "mismatch"
        ? "不匹配"
        : level === "close_variant"
          ? "相似款"
          : level === "exact" || proof?.exact
            ? "同款"
            : "待比对";
    const missing = [
      !proof?.dropship && "代发",
      !proof?.singlePair && "起批",
      !proof?.dispatch48h && "48h",
      !(proof?.inStock && proof.target) && "色码",
      !proof?.packedWeight && "包装重",
      !proof?.unitPrice && "单价",
      !proof?.freight && "运费",
    ].filter(Boolean);
    return { offer, index, group, selected, missing };
  });
  const e = c.evaluation,
    plan = c.currentPricingPlan;
  return (
    <section className="space-y-3 text-xs tabular-nums">
      <div className="grid grid-cols-2 gap-2 sm:gap-4">
        {[
          {
            label: "SHEIN US · 对标",
            url: c.competitorProductUrl,
            image: c.competitorImageUrl,
            title: c.competitorTitle,
          },
          {
            label: "1688 · 当前货源",
            url: current?.canonicalUrl,
            image: current?.mainImageUrl,
            title: current?.title,
          },
        ].map((photo) => (
          <a key={photo.label} target="_blank" rel="noreferrer" href={photo.url} className="min-w-0 space-y-2">
            <strong>{photo.label}</strong>
            <SelectionProductImage recoverEarlyFailure
              src={photo.image}
              alt={photo.title || "待寻源"}
              className="h-40 w-full rounded-lg bg-[var(--bg-subtle)] object-contain sm:h-72"
            />
            <span className="line-clamp-2 break-words">{photo.title || c.sourcingError || "尚未匹配货源"}</span>
          </a>
        ))}
      </div>
      {["同款", "相似款", "待比对", "不匹配"].map((group) => {
        const matches = offers.filter((o) => o.group === group);
        return (
          matches.length > 0 && (
            <div key={group}>
              <h3 className="mb-1 font-semibold">
                {group} · {matches.length}
              </h3>
              <div className="grid gap-2 xl:grid-cols-2">
                {matches.map(({ offer, index, selected, missing }) => {
                  const diff = offer.supplierPriceCny - (current?.supplierPriceCny ?? 0);
                  return (
                    <button
                      key={offer.productId}
                      type="button"
                      aria-pressed={selected}
                      className={`flex min-w-0 items-center gap-3 rounded-lg border p-2 text-left ${selected ? "border-emerald-600 bg-emerald-50/60" : "hover:border-emerald-500"}`}
                      disabled={busy || selected || c.reviewStatus !== "pending"}
                      onClick={() => onSwitch(index)}
                    >
                      <SelectionProductImage recoverEarlyFailure
                        src={offer.mainImageUrl}
                        alt={offer.title}
                        className="size-16 shrink-0 rounded object-contain"
                      />
                      <span className="min-w-0 space-y-1 break-words">
                        <span className="block font-semibold">
                          {selected ? "当前 · " : ""}
                          {offer.supplierName || "供应商待核"} · #{offer.productId}
                        </span>
                        <span className="block">
                          ¥{offer.supplierPriceCny.toFixed(2)}/双{!offer.shoeVerification?.unitPrice && " 待核"}{" "}
                          {!selected && current && "（较当前 " + (diff > 0 ? "+" : "") + diff.toFixed(2) + " 元）"}{" "}
                          · {offer.weightKg ? offer.weightKg + " kg" : "重量待核"}
                        </span>
                        <span className="block text-[var(--text-secondary)]">
                          {offer.shoeSales?.status === "priority"
                            ? "百双优先"
                            : offer.shoeSales?.status === "pass"
                              ? "成交达标"
                              : offer.shoeSales?.status === "reject"
                                ? "不足30双"
                                : "成交待核"}{" "}
                          ·{" "}
                          {missing.length
                            ? "待核 " + missing.join(" / ")
                            : "已核 " + offer.shoeVerification?.target}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )
        );
      })}
      {e && plan && (
        <div className="space-y-2 rounded-md bg-[var(--bg-subtle)] p-3">
          <strong>
            {e.forwarder.name} · 人民币成本{" "}
            {c.weightEstimated || c.shippingEstimated || !current?.shoeVerification?.unitPrice
              ? "（含待核估值）"
              : ""}
          </strong>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {Object.entries({
              采购: e.input.supplierPriceCny,
              国内运费: e.input.shippingCostCny,
              国际运费: e.calculations.internationalFreightCny,
              包装: e.parameters.packingFeeCny,
              操作: e.parameters.operationFeeCny,
              尾程: e.parameters.lastMileFeeCny,
              综合成本: e.calculations.totalCostCny,
            }).map(([label, value]) => (
              <span key={label}>
                {label} ¥{value.toFixed(2)}
              </span>
            ))}
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 border-t pt-2 font-medium">
            <span>折前 USD ${plan.quoteUsd.toFixed(2)}</span>
            <span>
              65 折供货 USD ${plan.effectivePriceUsd.toFixed(2)} ≈ ¥{plan.supplyPriceCny.toFixed(2)}
            </span>
            <span>预计利润 ¥{plan.profitCny.toFixed(2)}</span>
            <span>
              成本加价 {(plan.profitRate * 100).toFixed(1)}% · 汇率 {e.parameters.exchangeRateCnyPerUsd} · 无运补
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
