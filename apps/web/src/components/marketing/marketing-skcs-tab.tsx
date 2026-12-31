"use client";

import { useMemo, useState } from "react";
import type { MarketingStoreSkcView } from "@commerce/contracts";
import {
  formatMoneyCny,
  formatMoneyUsd,
  formatPct,
  matchSourceLabel,
  riskFlagBadgeClass,
  riskFlagLabel,
} from "./marketing-helpers";

export interface MarketingSkcsTabProps {
  skcs: MarketingStoreSkcView[];
}

export function MarketingSkcsTab({ skcs }: MarketingSkcsTabProps) {
  const [query, setQuery] = useState("");
  const [coverage, setCoverage] = useState<"all" | "covered" | "uncovered">("all");
  const [riskFilter, setRiskFilter] = useState<string>("all");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return skcs.filter((s) => {
      if (coverage === "covered" && !s.activeActivityId && !s.pendingActivityId) return false;
      if (coverage === "uncovered" && (s.activeActivityId || s.pendingActivityId || s.totalInventory <= 0)) {
        return false;
      }
      if (riskFilter !== "all" && !s.riskFlags.includes(riskFilter as typeof s.riskFlags[number])) {
        return false;
      }
      if (!q) return true;
      return [
        s.skc,
        s.spu,
        s.productCode,
        s.color,
        s.title,
        s.activeActivityId ?? "",
        s.pendingActivityId ?? "",
      ].some((field) => field.toLowerCase().includes(q));
    });
  }, [skcs, query, coverage, riskFilter]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索 SKC / SPU / 货号 / 活动ID…"
          className="h-8 w-64 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/40 px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
        />
        <select
          aria-label="覆盖筛选"
          value={coverage}
          onChange={(e) => setCoverage(e.target.value as "all" | "covered" | "uncovered")}
          className="h-8 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
        >
          <option value="all">全部覆盖状态</option>
          <option value="covered">已覆盖（在跑或待生效）</option>
          <option value="uncovered">未覆盖有库存</option>
        </select>
        <select
          aria-label="风险筛选"
          value={riskFilter}
          onChange={(e) => setRiskFilter(e.target.value)}
          className="h-8 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
        >
          <option value="all">全部风险</option>
          <option value="loss_risk">估算亏损</option>
          <option value="legacy_plan_mismatch">报价/方案漂移</option>
          <option value="limited_stock_existing">现有活动为限量</option>
          <option value="unmatched_plan">未匹配方案</option>
        </select>
        <span className="ml-auto text-xs text-[var(--text-muted)]">
          显示 {filtered.length} / {skcs.length} 个 SKC
        </span>
      </div>

      <div className="overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)]">
        {filtered.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-[var(--text-muted)]">
            没有符合条件的 SKC 快照。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-default)] bg-[var(--bg-subtle)]/60 text-[var(--text-muted)]">
                  <th className="px-3 py-2 font-medium">SKC / SPU / 货号</th>
                  <th className="px-3 py-2 font-medium">颜色</th>
                  <th className="px-3 py-2 font-medium">主码报价 (PP)</th>
                  <th className="px-3 py-2 font-medium">库存 (主/PP)</th>
                  <th className="px-3 py-2 font-medium">当前 / 待生效活动</th>
                  <th className="px-3 py-2 font-medium">匹配方案 & 目标降幅</th>
                  <th className="px-3 py-2 font-medium">目标利润 / 成本毛利</th>
                  <th className="px-3 py-2 font-medium">风险标记</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-default)]">
                {filtered.map((s) => (
                  <tr key={s.skc} className="hover:bg-[var(--bg-subtle)]/40">
                    <td className="px-3 py-2 font-mono">
                      <div className="font-medium text-[var(--text-primary)]">{s.skc}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {s.spu} · {s.productCode || "-"}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">{s.color || "-"}</td>
                    <td className="px-3 py-2 font-mono">
                      <div>{formatMoneyUsd(s.mainPriceUsd)}</div>
                      {s.ppPriceUsd !== null ? (
                        <div className="text-[11px] text-[var(--text-muted)]">
                          PP {formatMoneyUsd(s.ppPriceUsd)}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 font-mono text-[var(--text-secondary)]">
                      {s.totalInventory} ({s.mainInventory}/{s.ppInventory})
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px]">
                      {s.activeActivityId ? (
                        <div className="text-emerald-700">
                          在跑 {s.activeActivityId} ({s.activeDropPct ?? "?"}%)
                        </div>
                      ) : (
                        <div className="text-amber-700">未在跑</div>
                      )}
                      {s.pendingActivityId ? (
                        <div className="text-violet-700">
                          接档 {s.pendingActivityId} ({s.pendingDropPct ?? "?"}%)
                        </div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <div className="text-[var(--text-primary)]">
                        {s.matchedPlanName ?? "未匹配"}
                        {s.targetDropPct !== null ? ` · 降${s.targetDropPct}%` : ""}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {matchSourceLabel(s.matchSource)}
                        {s.matchedPlanQuoteUsd !== null
                          ? ` · 方案 ${formatMoneyUsd(s.matchedPlanQuoteUsd)}`
                          : ""}
                      </div>
                    </td>
                    <td className="px-3 py-2 font-mono">
                      <div
                        className={
                          s.estimatedProfitCny !== null && s.estimatedProfitCny < 0
                            ? "font-semibold text-rose-600"
                            : "text-emerald-700"
                        }
                      >
                        {formatMoneyCny(s.estimatedProfitCny)}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {formatPct(s.estimatedCostMarginPct)}
                      </div>
                    </td>
                    <td className="max-w-[240px] px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        {s.riskFlags.map((flag) => (
                          <span
                            key={flag}
                            className={`inline-flex rounded border px-1 py-0.5 text-[10px] font-medium ${riskFlagBadgeClass(flag)}`}
                          >
                            {riskFlagLabel(flag)}
                          </span>
                        ))}
                      </div>
                      {s.quoteDriftNote ? (
                        <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                          {s.quoteDriftNote}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
