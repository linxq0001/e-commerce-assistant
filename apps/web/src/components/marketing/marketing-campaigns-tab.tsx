"use client";

import type {
  MarketingDiscountCampaignView,
  MarketingPlatformCampaignView,
} from "@commerce/contracts";
import {
  campaignStatusLabel,
  formatDateTimeCn,
  formatDateTimeLa,
  platformRecommendationLabel,
  stockModeLabel,
} from "./marketing-helpers";

export interface MarketingCampaignsTabProps {
  discountCampaigns: MarketingDiscountCampaignView[];
  platformCampaigns: MarketingPlatformCampaignView[];
}

export function MarketingCampaignsTab({
  discountCampaigns,
  platformCampaigns,
}: MarketingCampaignsTabProps) {
  const skipRecommended = platformCampaigns.filter(
    (c) => c.recommendation === "skip_recommended",
  );

  return (
    <div className="space-y-6">
      {skipRecommended.length > 0 ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800"
        >
          <div className="font-semibold">
            高叠加风险提醒：发现 {skipRecommended.length} 个商家 100% 承担且可与限时折扣叠加的平台活动
          </div>
          <p className="mt-1 leading-relaxed">
            {skipRecommended.map((c) => `${c.campaignId}（${c.name}）`).join("、")}
            。此类优惠券审核通过后不可撤销，系统已标记为「建议跳过」，请勿误报。
          </p>
        </div>
      ) : null}

      <section className="overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)]">
        <div className="flex items-center justify-between border-b border-[var(--border-default)] px-4 py-3">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            SellerHub 限时折扣活动（tool_id=30）
          </h2>
          <span className="text-xs text-[var(--text-muted)]">共 {discountCampaigns.length} 个</span>
        </div>
        {discountCampaigns.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
            暂无限时折扣镜像数据，请先执行一次只读巡检。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-default)] bg-[var(--bg-subtle)]/60 text-[var(--text-muted)]">
                  <th className="px-3 py-2 font-medium">活动ID / 名称</th>
                  <th className="px-3 py-2 font-medium">状态</th>
                  <th className="px-3 py-2 font-medium">降幅</th>
                  <th className="px-3 py-2 font-medium">库存 / 限购</th>
                  <th className="px-3 py-2 font-medium">SKC数</th>
                  <th className="px-3 py-2 font-medium">结束时间（北京 / LA）</th>
                  <th className="px-3 py-2 font-medium">剩余倒计时</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-default)]">
                {discountCampaigns.map((c) => (
                  <tr key={c.activityId} className="hover:bg-[var(--bg-subtle)]/40">
                    <td className="px-3 py-2.5">
                      <div className="font-mono font-semibold text-[var(--text-primary)]">
                        {c.activityId}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">{c.name}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-flex rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                          c.status === "active"
                            ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                            : c.status === "pending"
                              ? "border-violet-200 bg-violet-50 text-violet-700"
                              : "border-slate-200 bg-slate-100 text-slate-600"
                        }`}
                      >
                        {campaignStatusLabel(c.status)}
                      </span>
                      {c.hasPendingRenewal ? (
                        <span className="ml-1 inline-flex rounded border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[10px] font-medium text-violet-700">
                          已建无缝接档
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2.5 font-mono font-semibold text-[var(--text-primary)]">
                      {c.dropPct !== null ? `${c.dropPct}%` : "-"}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-flex rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                          c.stockMode === "limited"
                            ? "border-amber-200 bg-amber-50 text-amber-800"
                            : "border-slate-200 bg-slate-50 text-slate-700"
                        }`}
                      >
                        {stockModeLabel(c.stockMode)} / {stockModeLabel(c.purchaseLimitMode)}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[var(--text-secondary)]">
                      {c.skcCount}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-[var(--text-secondary)]">
                      <div>{formatDateTimeCn(c.endAt)}</div>
                      <div className="text-[var(--text-muted)]">LA {formatDateTimeLa(c.endAt)}</div>
                    </td>
                    <td className="px-3 py-2.5 font-mono">
                      {c.remainingDays === null ? (
                        "-"
                      ) : c.expiringSoon ? (
                        <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">
                          剩 {c.remainingDays.toFixed(1)} 天{c.hasPendingRenewal ? "" : "（需接档）"}
                        </span>
                      ) : (
                        <span className="text-[var(--text-secondary)]">
                          剩 {c.remainingDays.toFixed(1)} 天
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)]">
        <div className="flex items-center justify-between border-b border-[var(--border-default)] px-4 py-3">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            平台营销活动与托管状态
          </h2>
          <span className="text-xs text-[var(--text-muted)]">共 {platformCampaigns.length} 个</span>
        </div>
        {platformCampaigns.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
            暂无平台活动镜像数据。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-default)] bg-[var(--bg-subtle)]/60 text-[var(--text-muted)]">
                  <th className="px-3 py-2 font-medium">活动ID / 名称</th>
                  <th className="px-3 py-2 font-medium">状态</th>
                  <th className="px-3 py-2 font-medium">托管覆盖</th>
                  <th className="px-3 py-2 font-medium">商家承担 / 叠加</th>
                  <th className="px-3 py-2 font-medium">建议与风险说明</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-default)]">
                {platformCampaigns.map((c) => (
                  <tr
                    key={c.campaignId}
                    className={
                      c.recommendation === "skip_recommended"
                        ? "bg-rose-50/40"
                        : "hover:bg-[var(--bg-subtle)]/40"
                    }
                  >
                    <td className="px-3 py-2.5">
                      <div className="font-mono font-semibold text-[var(--text-primary)]">
                        {c.campaignId}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">{c.name}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-flex rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                          c.status === "hosted" || c.status === "enrolled"
                            ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                            : c.status === "ended" || c.status === "unknown"
                              ? "border-slate-200 bg-slate-100 text-slate-600"
                              : "border-slate-200 bg-slate-50 text-slate-700"
                        }`}
                      >
                        {c.status === "hosted"
                          ? "活动托管中"
                          : c.status === "enrolled"
                            ? "已报名"
                            : c.status === "available"
                              ? "可报名"
                              : c.status === "ended"
                                ? "已结束"
                                : "未知"}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[var(--text-secondary)]">
                      {c.hostedCount !== null || c.eligibleCount !== null
                        ? `${c.hostedCount ?? 0} / ${c.eligibleCount ?? 0}`
                        : "-"}
                    </td>
                    <td className="px-3 py-2.5 text-[var(--text-secondary)]">
                      {c.merchantFundedPct !== null ? `${c.merchantFundedPct}% 承担` : "-"}
                      {c.stacksWithLimitedDiscount ? (
                        <span className="ml-1.5 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">
                          与限时折扣叠加
                        </span>
                      ) : null}
                      {c.nonCancellable ? (
                        <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                          不可撤销
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-flex rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                          c.recommendation === "skip_recommended"
                            ? "border-rose-200 bg-rose-50 text-rose-700"
                            : c.recommendation === "hosted_ok"
                              ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                              : "border-slate-200 bg-slate-50 text-slate-700"
                        }`}
                      >
                        {platformRecommendationLabel(c.recommendation)}
                      </span>
                      {c.riskReason ? (
                        <div className="mt-1 text-[11px] text-rose-700">{c.riskReason}</div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
