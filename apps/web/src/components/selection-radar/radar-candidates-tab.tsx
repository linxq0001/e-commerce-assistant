"use client";
/* eslint-disable @next/next/no-img-element */

import {
  DUPLICATE_STATUS_LABELS,
  ENGINE_LABELS,
  VERDICT_META,
  formatDimensionLabel,
  formatMissing,
  formatMissingField,
  formatScoreTier,
  type BadgeTone,
} from "./radar-labels";
import type { CandidateItem } from "./radar-types";
import { REJECT_REASONS, radarApi, toneStyle } from "./radar-api";

export function RadarCandidatesTab({
  busy,
  candidates,
  verdictFilter,
  setVerdictFilter,
  engineFilter,
  setEngineFilter,
  expandedCandidateIds,
  toggleCandidateExpanded,
  runAction,
}: {
  busy: boolean;
  candidates: CandidateItem[];
  verdictFilter: string;
  setVerdictFilter: (v: string) => void;
  engineFilter: string;
  setEngineFilter: (v: string) => void;
  expandedCandidateIds: Record<string, boolean>;
  toggleCandidateExpanded: (id: string) => void;
  runAction: (label: string, fn: () => Promise<string | void>) => Promise<void>;
}) {
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label="按决策结论筛选"
          value={verdictFilter}
          onChange={(e) => setVerdictFilter(e.target.value)}
          className="rounded-lg border px-3 py-1.5 text-xs font-medium"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}
        >
          <option value="">全部结论（建议上架 / 先观察 / 不建议做）</option>
          <option value="go">仅建议上架 (GO)</option>
          <option value="watch">仅先观察 / 待补数据</option>
          <option value="reject">仅不建议做</option>
        </select>

        <select
          aria-label="按选品来源筛选"
          value={engineFilter}
          onChange={(e) => setEngineFilter(e.target.value)}
          className="rounded-lg border px-3 py-1.5 text-xs font-medium"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}
        >
          <option value="">全部来源渠道</option>
          <option value="hybrid_verified">市场+货源双验证</option>
          <option value="market_pull">市场热搜找款</option>
          <option value="supplier_push">1688 货源测款</option>
        </select>
      </div>

      {candidates.length === 0 ? (
        <div
          className="rounded-xl border p-8 text-center text-sm"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)", color: "var(--text-subtle)" }}
        >
          暂无待决策的选品单。你可以先去「① 找方向」里点击某个方向的「找 1688 同款并算利润」，或去「③ 测 1688 货源」提交链接测算。
        </div>
      ) : (
        <div className="space-y-4">
          {candidates.map((cand) => {
            const verdictMeta = VERDICT_META[cand.verdict] ?? { label: cand.verdict, tone: "muted" as BadgeTone };
            const scoreTier = formatScoreTier(Number(cand.opportunityScore));
            const best = cand.profitSimulation?.bestForwarder;
            const matrix = cand.profitSimulation?.sensitivityMatrix3x3 ?? [];
            const primarySupplier = cand.suppliers.find((s) => s.isPrimary) ?? cand.suppliers[0] ?? null;
            const isExpanded = Boolean(expandedCandidateIds[cand.id]);

            return (
              <article
                key={cand.id}
                className="space-y-3 rounded-xl border p-4"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)", boxShadow: "var(--shadow-card)" }}
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex min-w-0 flex-1 items-start gap-3.5">
                    {cand.primaryImageUrl ? (
                      <img src={cand.primaryImageUrl} alt={cand.title} className="size-20 shrink-0 rounded-lg border object-cover" style={{ borderColor: "var(--border-default)" }} />
                    ) : (
                      <div className="flex size-20 shrink-0 items-center justify-center rounded-lg border text-[11px]" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-default)", color: "var(--text-subtle)" }}>
                        暂无图片
                      </div>
                    )}

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="rounded px-2 py-0.5 font-bold" style={toneStyle(verdictMeta.tone)}>{verdictMeta.label}</span>
                        <span className="rounded px-2 py-0.5 font-medium" style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }}>
                          {ENGINE_LABELS[cand.engineOrigin] ?? cand.engineOrigin}
                        </span>
                        {cand.inStoreDuplicateStatus !== "none" && (
                          <span className="rounded px-2 py-0.5 font-semibold" style={toneStyle("danger")}>
                            {DUPLICATE_STATUS_LABELS[cand.inStoreDuplicateStatus] ?? `店内撞款提示 (${cand.inStoreDuplicateStatus})`}
                          </span>
                        )}
                      </div>
                      <h3 className="text-sm font-bold leading-snug" style={{ color: "var(--text-primary)" }}>{cand.title}</h3>
                      {cand.scoreBreakdown?.verdictReason && (
                        <p className="text-xs" style={{ color: "var(--text-muted)" }}>{cand.scoreBreakdown.verdictReason}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || cand.reviewStatus === "promoted" || cand.gateStatus === "blocked"}
                      onClick={() =>
                        void runAction(`已确认入选「${cand.title}」，并生成正式选品记录。`, async () => {
                          await radarApi(`candidates/${cand.id}/promote`, {
                            method: "POST",
                            body: JSON.stringify({ triggerCollection: false }),
                          });
                        })
                      }
                      className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
                      style={{ background: "var(--status-success-text)" }}
                    >
                      {cand.reviewStatus === "promoted" ? "已确认入选" : "确认入选"}
                    </button>
                    <button
                      type="button"
                      disabled={busy || cand.reviewStatus === "watchlist"}
                      onClick={() =>
                        void runAction("已加入竞品盯盘，后续按周跟踪价格与差评变化。", async () => {
                          await radarApi(`candidates/${cand.id}/watchlist`, { method: "POST", body: "{}" });
                        })
                      }
                      className="rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-40"
                      style={{ borderColor: "var(--border-strong)" }}
                    >
                      {cand.reviewStatus === "watchlist" ? "正在盯盘" : "加入盯盘"}
                    </button>
                    <select
                      aria-label="放弃该款并选择原因"
                      value=""
                      disabled={busy}
                      onChange={(e) => {
                        const code = e.target.value;
                        if (!code) return;
                        const label = REJECT_REASONS.find((r) => r.code === code)?.label ?? code;
                        void runAction(`已放弃该款（原因：${label}）。`, async () => {
                          await radarApi(`candidates/${cand.id}/reject`, {
                            method: "POST",
                            body: JSON.stringify({ rejectReasonCode: code }),
                          });
                        });
                      }}
                      className="rounded-lg border px-2 py-1.5 text-xs"
                      style={{ borderColor: "var(--border-default)" }}
                    >
                      <option value="">放弃（选原因）...</option>
                      {REJECT_REASONS.map((r) => (
                        <option key={r.code} value={r.code}>{r.label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-lg border px-3 py-2" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
                    <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>综合推荐分</div>
                    <div className="mt-0.5 flex items-center gap-2">
                      <span className="font-mono text-base font-bold" style={{ color: "var(--accent-primary)" }}>{Number(cand.opportunityScore).toFixed(1)}</span>
                      <span className="text-xs" style={{ color: "var(--text-muted)" }}>/ 100</span>
                      <span className="rounded px-1.5 py-0.5 text-[11px] font-semibold" style={toneStyle(scoreTier.tone)}>{scoreTier.label}</span>
                    </div>
                  </div>

                  <div className="rounded-lg border px-3 py-2" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
                    <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>对标售价 / 1688 拿货价</div>
                    <div className="mt-0.5 font-mono text-sm font-bold" style={{ color: "var(--text-primary)" }}>
                      {formatMissing(cand.benchmarkPriceUsd, (v) => `$${v}`)} / {primarySupplier ? `¥${primarySupplier.unitCostCny}` : "暂无数据"}
                    </div>
                  </div>

                  <div className="rounded-lg border px-3 py-2" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
                    <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>预估净毛利率（含保本价）</div>
                    <div className="mt-0.5 font-mono text-sm font-bold" style={{ color: "var(--text-primary)" }}>
                      {best ? `${best.netMarginPct}%（保本 $${best.breakevenPriceUsd}）` : "暂无数据"}
                    </div>
                  </div>

                  <div className="rounded-lg border px-3 py-2" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
                    <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>候选工厂 & 数据完整度</div>
                    <div className="mt-0.5 font-mono text-sm font-bold" style={{ color: "var(--text-primary)" }}>
                      {cand.suppliers.length} 家 · 完整度 {Math.round(Number(cand.dataCompletenessRatio) * 100)}%
                    </div>
                  </div>
                </div>

                {cand.missingFields.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 rounded-lg px-3 py-2 text-xs" style={{ background: "var(--status-warning-bg)", color: "var(--status-warning-text)" }}>
                    <span className="font-semibold">缺少以下真实数据，暂不直接推荐上架：</span>
                    {cand.missingFields.map((field) => (
                      <span key={field} className="rounded bg-white/80 px-1.5 py-0.5 text-[11px] font-medium">
                        {formatMissingField(field)}
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex justify-end border-t pt-2" style={{ borderColor: "var(--border-cell)" }}>
                  <button
                    type="button"
                    onClick={() => toggleCandidateExpanded(cand.id)}
                    className="rounded-lg border px-3 py-1.5 text-xs font-semibold transition"
                    style={{
                      background: isExpanded ? "var(--bg-subtle)" : "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {isExpanded ? "收起详细分析" : "展开详细分析（利润试算 / 1688 比价 / 买家评论 / 六维评分）"}
                  </button>
                </div>

                {isExpanded && (
                  <div className="space-y-4 border-t pt-3" style={{ borderColor: "var(--border-cell)" }}>
                    <div className="grid gap-3 lg:grid-cols-2">
                      <div className="rounded-lg border p-3" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
                        <div className="mb-2 text-xs font-bold">六维评估明细</div>
                        <div className="space-y-2 text-xs">
                          {Object.entries(cand.scoreBreakdown?.dimensions ?? {}).map(([dim, info]) => (
                            <div key={dim} className="space-y-0.5">
                              <div className="flex justify-between">
                                <span className="font-medium">{formatDimensionLabel(dim)}</span>
                                <span className="font-mono font-semibold">{info.score} / 100</span>
                              </div>
                              <div className="h-1.5 w-full rounded bg-stone-200">
                                <div className="h-1.5 rounded" style={{ width: `${Math.min(100, info.score)}%`, background: "var(--accent-primary)" }} />
                              </div>
                              <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>{info.summary}</div>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="rounded-lg border p-3" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
                        <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-xs">
                          <span className="font-bold">不同售价与退货率下的利润试算表</span>
                          {best && (
                            <span className="font-mono text-[11px]" style={{ color: "var(--text-secondary)" }}>
                              最优物流 {best.forwarderName}: 净利 {best.netMarginPct}% · 保本 ${best.breakevenPriceUsd}
                              {best.ppCodeBreakevenUsd ? ` · PP码底价 $${best.ppCodeBreakevenUsd}` : ""}
                            </span>
                          )}
                        </div>
                        <p className="mb-2 text-[11px]" style={{ color: "var(--text-muted)" }}>
                          绿色表示盈利，红色表示亏损；左侧是售价档位，表头是不同退货率。
                        </p>
                        {matrix.length > 0 ? (
                          <table className="w-full border-collapse text-center font-mono text-[11px]">
                            <thead>
                              <tr>
                                <th className="border p-1">售价 \ 退货率</th>
                                {matrix[0]!.map((cell) => (
                                  <th key={cell.returnRate} className="border p-1">{Math.round(cell.returnRate * 100)}%</th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {matrix.map((row, idx) => (
                                <tr key={idx}>
                                  <td className="border p-1 font-semibold">${row[0]!.priceUsd} ({Math.round(row[0]!.priceFactor * 100)}%)</td>
                                  {row.map((cell) => (
                                    <td
                                      key={`${cell.priceFactor}-${cell.returnRate}`}
                                      className="border p-1 font-semibold"
                                      style={{
                                        background: cell.profitable ? "var(--status-success-bg)" : "var(--status-danger-bg)",
                                        color: cell.profitable ? "var(--status-success-text)" : "var(--status-danger-text)",
                                      }}
                                    >
                                      {cell.netMarginPct}% (${cell.netProfitUsd})
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        ) : (
                          <div className="text-xs" style={{ color: "var(--text-subtle)" }}>缺少竞品售价或 1688 采购价，暂不生成利润试算表。</div>
                        )}
                      </div>
                    </div>

                    {cand.suppliers.length > 0 && (
                      <div className="overflow-x-auto rounded-lg border" style={{ borderColor: "var(--border-cell)" }}>
                        <table className="w-full text-left text-xs">
                          <thead style={{ background: "var(--bg-table-head)" }}>
                            <tr>
                              <th className="px-2.5 py-1.5">1688 候选工厂 ({cand.suppliers.length} 家)</th>
                              <th className="px-2.5 py-1.5">拿货价</th>
                              <th className="px-2.5 py-1.5">起订量</th>
                              <th className="px-2.5 py-1.5">美区尺码覆盖</th>
                              <th className="px-2.5 py-1.5">重量(g)</th>
                              <th className="px-2.5 py-1.5">供货稳定分</th>
                            </tr>
                          </thead>
                          <tbody>
                            {cand.suppliers.map((sup) => (
                              <tr key={sup.id} className="border-t" style={{ borderColor: "var(--border-cell)" }}>
                                <td className="px-2.5 py-1.5">
                                  <a href={sup.offerUrl} target="_blank" rel="noreferrer" className="font-medium underline" style={{ color: "var(--accent-primary)" }}>
                                    {sup.isPrimary ? "★ 主供 " : ""}{sup.supplierName || sup.offerId}
                                  </a>
                                </td>
                                <td className="px-2.5 py-1.5 font-mono">¥{sup.unitCostCny}</td>
                                <td className="px-2.5 py-1.5 font-mono">{formatMissing(sup.moq)}</td>
                                <td className="px-2.5 py-1.5 font-mono">{formatMissing(sup.usSizeCoverageRatio, (v) => `${Math.round(v * 100)}%`)}</td>
                                <td className="px-2.5 py-1.5 font-mono">{formatMissing(sup.weightGrams)}</td>
                                <td className="px-2.5 py-1.5 font-mono font-bold">{sup.supplyResilienceScore}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {cand.voc && (
                      <div className="grid gap-3 md:grid-cols-2">
                        <div className="rounded-lg border p-3 text-xs" style={{ borderColor: "var(--border-cell)" }}>
                          <div className="mb-1.5 font-bold" style={{ color: "var(--status-danger-text)" }}>买家最常吐槽的问题（选品避坑参考）</div>
                          {cand.voc.categoryCommonComplaints.map((c) => (
                            <div key={c.topic} className="py-0.5">• [品类通病 · 严重度 {c.severity1To5}/5] {c.topic}（提及 {c.freqPct}%）</div>
                          ))}
                          {cand.voc.competitorUniqueWeaknesses.map((w) => (
                            <div key={w.topic} className="py-0.5">• [竞品弱点 · 严重度 {w.severity1To5}/5] {w.topic}（提及 {w.freqPct}%）</div>
                          ))}
                        </div>
                        <div className="rounded-lg border p-3 text-xs" style={{ borderColor: "var(--border-cell)" }}>
                          <div className="mb-1.5 font-bold" style={{ color: "var(--status-success-text)" }}>买家最常夸的卖点与文案建议</div>
                          {cand.voc.mustHaveSellingPoints.map((p) => (
                            <div key={p.point} className="py-0.5">✓ {p.point}（好评提及 {p.mentionPct}%）</div>
                          ))}
                          {cand.voc.listingCopyHints.length > 0 && (
                            <div className="mt-1.5 border-t pt-1.5 text-[11px]" style={{ borderColor: "var(--border-cell)", color: "var(--text-muted)" }}>
                              标题/卖点写法建议：{cand.voc.listingCopyHints.join("；")}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
