"use client";

import { useState } from "react";
import type { ManagedStore } from "@/lib/store-service-client";
import { PROPOSAL_STATUS_LABELS, RULE_TYPE_LABELS } from "./radar-labels";
import type { CalibrationProposalItem, RiskRuleItem, StrategyPackItem } from "./radar-types";
import { radarApi } from "./radar-api";

export function RadarGuardrailsTab({
  packId,
  activePack,
  stores,
  riskRules,
  proposals,
  busy,
  runAction,
}: {
  packId: string;
  activePack: StrategyPackItem | undefined;
  stores: ManagedStore[];
  riskRules: RiskRuleItem[];
  proposals: CalibrationProposalItem[];
  busy: boolean;
  runAction: (label: string, fn: () => Promise<string | void>) => Promise<void>;
}) {
  const [newRulePattern, setNewRulePattern] = useState("");
  const [newRuleType, setNewRuleType] = useState("trademark_term");

  const [prevPack, setPrevPack] = useState(activePack);
  const initialScope = activePack?.config.categoryScope;
  const initialAuto = activePack?.config.automation;
  const [scopeAnchor, setScopeAnchor] = useState(initialScope?.searchAnchorTerm ?? "");
  const [scopeIncludeText, setScopeIncludeText] = useState((initialScope?.includeTerms ?? []).join(", "));
  const [scopeExcludeText, setScopeExcludeText] = useState((initialScope?.excludeTerms ?? []).join(", "));
  const [scopeCategoryUrl, setScopeCategoryUrl] = useState(initialScope?.platformCategoryUrl ?? "");

  const [autoRefreshEnabled, setAutoRefreshEnabled] = useState(Boolean(initialAuto?.autoRefreshEnabled));
  const [autoRefreshMode, setAutoRefreshMode] = useState<"local_csv" | "live_store" | "external_google_trends">(initialAuto?.refreshMode ?? "local_csv");
  const [autoRefreshStoreId, setAutoRefreshStoreId] = useState(initialAuto?.refreshStoreId ?? "");
  const [autoRefreshIntervalHours, setAutoRefreshIntervalHours] = useState(String(initialAuto?.refreshIntervalHours ?? 24));
  const [autoDispatchEnabled, setAutoDispatchEnabled] = useState(Boolean(initialAuto?.autoDispatchEnabled));
  const [autoDispatchMinScore, setAutoDispatchMinScore] = useState(String(initialAuto?.autoDispatchMinScore ?? 75));
  const [autoDispatchCooldownDays, setAutoDispatchCooldownDays] = useState(String(initialAuto?.autoDispatchCooldownDays ?? 14));
  const [autoDispatchMaxNiches, setAutoDispatchMaxNiches] = useState(String(initialAuto?.autoDispatchMaxNichesPerCycle ?? 3));
  const [watchlistAutoCheckEnabled, setWatchlistAutoCheckEnabled] = useState(Boolean(initialAuto?.watchlistAutoCheckEnabled));
  const [watchlistCheckIntervalHours, setWatchlistCheckIntervalHours] = useState(String(initialAuto?.watchlistCheckIntervalHours ?? 168));

  if (activePack !== prevPack) {
    setPrevPack(activePack);
    const scope = activePack?.config.categoryScope;
    setScopeAnchor(scope?.searchAnchorTerm ?? "");
    setScopeIncludeText((scope?.includeTerms ?? []).join(", "));
    setScopeExcludeText((scope?.excludeTerms ?? []).join(", "));
    setScopeCategoryUrl(scope?.platformCategoryUrl ?? "");
    const auto = activePack?.config.automation;
    setAutoRefreshEnabled(Boolean(auto?.autoRefreshEnabled));
    setAutoRefreshMode(auto?.refreshMode ?? "local_csv");
    setAutoRefreshStoreId(auto?.refreshStoreId ?? "");
    setAutoRefreshIntervalHours(String(auto?.refreshIntervalHours ?? 24));
    setAutoDispatchEnabled(Boolean(auto?.autoDispatchEnabled));
    setAutoDispatchMinScore(String(auto?.autoDispatchMinScore ?? 75));
    setAutoDispatchCooldownDays(String(auto?.autoDispatchCooldownDays ?? 14));
    setAutoDispatchMaxNiches(String(auto?.autoDispatchMaxNichesPerCycle ?? 3));
    setWatchlistAutoCheckEnabled(Boolean(auto?.watchlistAutoCheckEnabled));
    setWatchlistCheckIntervalHours(String(auto?.watchlistCheckIntervalHours ?? 168));
  }

  return (
    <section className="grid gap-5 lg:grid-cols-2">
      <div className="space-y-3 rounded-xl border p-4 lg:col-span-2" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold">类目范围与防跑偏配置（全品类通用）</h2>
            <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
              不同类目各自配置搜索锚点词、必含类目词与排除词（存于当前类目策略包中，无需改代码即可扩展任意品类）
            </p>
          </div>
          <button
            type="button"
            disabled={busy || !activePack}
            onClick={() =>
              void runAction("已保存类目防跑偏配置，下次自动选品搜索将立即生效。", async () => {
                const parseTerms = (raw: string) => raw.split(/[,，\n]+/).map((item) => item.trim()).filter(Boolean);
                await radarApi(`strategy-packs/${packId}`, {
                  method: "PUT",
                  body: JSON.stringify({
                    categoryScope: {
                      ...(activePack?.config.categoryScope ?? {}),
                      searchAnchorTerm: scopeAnchor.trim() || undefined,
                      platformCategoryUrl: scopeCategoryUrl.trim() || undefined,
                      includeTerms: parseTerms(scopeIncludeText),
                      excludeTerms: parseTerms(scopeExcludeText),
                    },
                  }),
                });
              })
            }
            className="rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
            style={{ background: "var(--accent-primary)" }}
          >
            保存类目防跑偏配置
          </button>
        </div>

        <div className="grid gap-3 text-xs md:grid-cols-2">
          <label className="grid gap-1">
            <span className="font-medium" style={{ color: "var(--text-secondary)" }}>搜索锚点词（搜索词太宽泛时自动追加，例如 women shoes / women dress）</span>
            <input value={scopeAnchor} onChange={(e) => setScopeAnchor(e.target.value)} placeholder="例如：women shoes" className="rounded border px-2.5 py-1.5" style={{ borderColor: "var(--border-default)", background: "var(--bg-subtle)" }} />
          </label>
          <label className="grid gap-1">
            <span className="font-medium" style={{ color: "var(--text-secondary)" }}>平台频道类目页 URL（新品/热销频道采集时使用）</span>
            <input value={scopeCategoryUrl} onChange={(e) => setScopeCategoryUrl(e.target.value)} placeholder="例如：https://us.shein.com/Women-Shoes-c-1745.html" className="rounded border px-2.5 py-1.5 font-mono" style={{ borderColor: "var(--border-default)", background: "var(--bg-subtle)" }} />
          </label>
          <label className="grid gap-1">
            <span className="font-medium" style={{ color: "var(--text-secondary)" }}>类目必含词（逗号分隔；竞品标题或类目名至少命中一个才放行，留空则不限制）</span>
            <textarea rows={2} value={scopeIncludeText} onChange={(e) => setScopeIncludeText(e.target.value)} placeholder="例如：shoe, shoes, heel, heels, sandal, boot, loafer, sneaker, flat" className="rounded border px-2.5 py-1.5 font-mono" style={{ borderColor: "var(--border-default)", background: "var(--bg-subtle)" }} />
          </label>
          <label className="grid gap-1">
            <span className="font-medium" style={{ color: "var(--text-secondary)" }}>类目排除词（逗号分隔；命中即拦截配件/跨类目商品，例如 sock, insole, bag）</span>
            <textarea rows={2} value={scopeExcludeText} onChange={(e) => setScopeExcludeText(e.target.value)} placeholder="例如：sock, insole, shoelace, shoe rack, handbag, earrings" className="rounded border px-2.5 py-1.5 font-mono" style={{ borderColor: "var(--border-default)", background: "var(--bg-subtle)" }} />
          </label>
        </div>
      </div>

      <div className="space-y-3 rounded-xl border p-4 lg:col-span-2" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold">雷达自动化调度（定时拉新 / 高潜自动派单 / 盯盘巡检）</h2>
            <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
              开启后由后台 Worker 按周期自动拉取市场信号、检测异动、把高分蓝海方向自动下发至自动选品，并定期巡检盯盘竞品。
            </p>
          </div>
          <button
            type="button"
            disabled={busy || !activePack}
            onClick={() =>
              void runAction("已保存雷达自动化调度配置，后台 Worker 将按周期执行。", async () => {
                await radarApi(`strategy-packs/${packId}`, {
                  method: "PUT",
                  body: JSON.stringify({
                    automation: {
                      autoRefreshEnabled,
                      refreshMode: autoRefreshMode,
                      refreshStoreId: autoRefreshStoreId.trim() || "",
                      refreshIntervalHours: Number(autoRefreshIntervalHours) || 24,
                      autoDispatchEnabled,
                      autoDispatchMinScore: Number(autoDispatchMinScore) || 75,
                      autoDispatchCooldownDays: Number(autoDispatchCooldownDays) || 14,
                      autoDispatchMaxNichesPerCycle: Number(autoDispatchMaxNiches) || 3,
                      watchlistAutoCheckEnabled,
                      watchlistCheckIntervalHours: Number(watchlistCheckIntervalHours) || 168,
                    },
                  }),
                });
              })
            }
            className="rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
            style={{ background: "var(--accent-primary)" }}
          >
            保存自动化调度
          </button>
        </div>

        <div className="grid gap-3 text-xs md:grid-cols-3">
          <div className="space-y-2 rounded-lg border p-3" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
            <label className="flex cursor-pointer items-center gap-2 font-semibold">
              <input type="checkbox" checked={autoRefreshEnabled} onChange={(e) => setAutoRefreshEnabled(e.target.checked)} className="size-4 rounded" />
              <span>1. 定时拉取市场信号</span>
            </label>
            <select value={autoRefreshMode} onChange={(e) => setAutoRefreshMode(e.target.value as "local_csv" | "live_store" | "external_google_trends")} className="w-full rounded border px-2 py-1.5" style={{ borderColor: "var(--border-default)", background: "var(--bg-surface)" }}>
              <option value="local_csv">本地热词 CSV</option>
              <option value="live_store">紫鸟店铺实时市场分析</option>
              <option value="external_google_trends">Google Trends 站外趋势</option>
            </select>
            {autoRefreshMode === "live_store" && (
              <select aria-label="定时拉取紫鸟店铺" value={autoRefreshStoreId} onChange={(e) => setAutoRefreshStoreId(e.target.value)} className="w-full rounded border px-2 py-1.5" style={{ borderColor: "var(--border-default)", background: "var(--bg-surface)" }}>
                <option value="">自动选择已连接店铺</option>
                {stores.map((s) => (
                  <option key={s.storeId} value={s.storeId}>{s.name} ({s.platformStoreId}){s.connectionStatus === "connected" ? "" : "（未连接）"}</option>
                ))}
                {autoRefreshStoreId && !stores.some((s) => s.storeId === autoRefreshStoreId) && (
                  <option value={autoRefreshStoreId}>{autoRefreshStoreId}</option>
                )}
              </select>
            )}
            <label className="flex items-center justify-between gap-2">
              <span style={{ color: "var(--text-secondary)" }}>拉取间隔（小时）</span>
              <input type="number" min={1} max={168} value={autoRefreshIntervalHours} onChange={(e) => setAutoRefreshIntervalHours(e.target.value)} className="w-20 rounded border px-2 py-1 font-mono" style={{ borderColor: "var(--border-default)", background: "var(--bg-surface)" }} />
            </label>
            {activePack?.config.automation?.lastAutoRefreshAt && (
              <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>
                上次执行：{activePack.config.automation.lastAutoRefreshAt.slice(0, 19).replace("T", " ")}
              </div>
            )}
          </div>

          <div className="space-y-2 rounded-lg border p-3" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
            <label className="flex cursor-pointer items-center gap-2 font-semibold">
              <input type="checkbox" checked={autoDispatchEnabled} onChange={(e) => setAutoDispatchEnabled(e.target.checked)} className="size-4 rounded" />
              <span>2. 高潜异动自动派单</span>
            </label>
            <label className="flex items-center justify-between gap-2">
              <span style={{ color: "var(--text-secondary)" }}>触发最低分 (0-100)</span>
              <input type="number" min={0} max={100} value={autoDispatchMinScore} onChange={(e) => setAutoDispatchMinScore(e.target.value)} className="w-20 rounded border px-2 py-1 font-mono" style={{ borderColor: "var(--border-default)", background: "var(--bg-surface)" }} />
            </label>
            <label className="flex items-center justify-between gap-2">
              <span style={{ color: "var(--text-secondary)" }}>同方向冷却期（天）</span>
              <input type="number" min={1} max={90} value={autoDispatchCooldownDays} onChange={(e) => setAutoDispatchCooldownDays(e.target.value)} className="w-20 rounded border px-2 py-1 font-mono" style={{ borderColor: "var(--border-default)", background: "var(--bg-surface)" }} />
            </label>
            <label className="flex items-center justify-between gap-2">
              <span style={{ color: "var(--text-secondary)" }}>每轮最多下发方向数</span>
              <input type="number" min={1} max={8} value={autoDispatchMaxNiches} onChange={(e) => setAutoDispatchMaxNiches(e.target.value)} className="w-20 rounded border px-2 py-1 font-mono" style={{ borderColor: "var(--border-default)", background: "var(--bg-surface)" }} />
            </label>
          </div>

          <div className="space-y-2 rounded-lg border p-3" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
            <label className="flex cursor-pointer items-center gap-2 font-semibold">
              <input type="checkbox" checked={watchlistAutoCheckEnabled} onChange={(e) => setWatchlistAutoCheckEnabled(e.target.checked)} className="size-4 rounded" />
              <span>3. 盯盘竞品定期巡检</span>
            </label>
            <label className="flex items-center justify-between gap-2">
              <span style={{ color: "var(--text-secondary)" }}>巡检间隔（小时）</span>
              <input type="number" min={6} max={720} value={watchlistCheckIntervalHours} onChange={(e) => setWatchlistCheckIntervalHours(e.target.value)} className="w-20 rounded border px-2 py-1 font-mono" style={{ borderColor: "var(--border-default)", background: "var(--bg-surface)" }} />
            </label>
            {activePack?.config.automation?.lastWatchlistCheckAt && (
              <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>
                上次巡检：{activePack.config.automation.lastWatchlistCheckAt.slice(0, 19).replace("T", " ")}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="space-y-3 rounded-xl border p-4" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}>
        <div>
          <h2 className="text-sm font-bold">自动拦截的禁卖词（商标/大牌/自营品牌 {riskRules.length} 条）</h2>
          <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
            命中这些词的选品方向会被自动标红拦截，防止侵权或和平台自营撞品牌
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          <input value={newRulePattern} onChange={(e) => setNewRulePattern(e.target.value)} placeholder="新增禁卖词（如 red bottom / cuccoo）" className="flex-1 rounded border px-2.5 py-1.5" style={{ borderColor: "var(--border-default)" }} />
          <select value={newRuleType} onChange={(e) => setNewRuleType(e.target.value)} className="rounded border px-2 py-1.5" style={{ borderColor: "var(--border-default)" }}>
            <option value="trademark_term">商标侵权词</option>
            <option value="self_brand_term">平台自营品牌词</option>
            <option value="design_patent_keyword">外观专利词</option>
          </select>
          <button
            type="button"
            disabled={busy || !newRulePattern.trim()}
            onClick={() =>
              void runAction("已添加禁卖词规则。", async () => {
                await radarApi("risk-rules", {
                  method: "POST",
                  body: JSON.stringify({ strategyPackId: packId, ruleType: newRuleType, pattern: newRulePattern.trim(), severity: "block" }),
                });
                setNewRulePattern("");
              })
            }
            className="rounded px-3 py-1.5 font-semibold text-white disabled:opacity-40"
            style={{ background: "var(--accent-primary)" }}
          >
            添加禁卖词
          </button>
        </div>
        <div className="flex max-h-64 flex-wrap gap-1.5 overflow-y-auto pt-1">
          {riskRules.map((rule) => (
            <span key={rule.id} className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-default)" }}>
              <span className="font-medium">{rule.pattern}</span>
              <span className="text-[10px]" style={{ color: "var(--text-subtle)" }}>{RULE_TYPE_LABELS[rule.ruleType] ?? rule.ruleType}</span>
              <button type="button" onClick={() => void runAction("已删除该禁卖词。", async () => { await radarApi(`risk-rules/${rule.id}`, { method: "DELETE" }); })} className="text-red-700" title="删除">×</button>
            </span>
          ))}
        </div>
      </div>

      <div className="space-y-3 rounded-xl border p-4" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}>
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold">选品门槛与利润自动校准</h2>
            <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>根据近 30 天真实出单和退货账单，自动校准下期选品评分门槛</p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void runAction("已按近期真实结算利润与退货数据生成最新校准建议。", async () => {
                await radarApi("calibration/proposals", { method: "POST", body: JSON.stringify({ strategyPackId: packId }) });
              })
            }
            className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
            style={{ background: "var(--accent-primary)" }}
          >
            生成新一期校准建议
          </button>
        </div>

        {activePack && (
          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
            <div className="rounded-lg border p-2.5" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
              <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>最低净毛利要求</div>
              <div className="mt-0.5 font-mono text-sm font-bold">{activePack.config.hardGates.minNetMarginPct}%</div>
            </div>
            <div className="rounded-lg border p-2.5" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
              <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>默认退货损耗预估</div>
              <div className="mt-0.5 font-mono text-sm font-bold">{Math.round(activePack.config.returnBufferRate * 100)}%</div>
            </div>
            <div className="rounded-lg border p-2.5" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
              <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>季节提前卡位天数</div>
              <div className="mt-0.5 font-mono text-sm font-bold">{activePack.config.seasonLeadDays} 天</div>
            </div>
            <div className="rounded-lg border p-2.5" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
              <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>建议上架分数线</div>
              <div className="mt-0.5 font-mono text-sm font-bold">{activePack.config.verdictThresholds.goMinOpportunityScore} 分</div>
            </div>
          </div>
        )}

        <div className="space-y-2">
          {proposals.length === 0 ? (
            <p className="text-xs" style={{ color: "var(--text-subtle)" }}>
              暂无校准建议。点击右上角「生成新一期校准建议」，系统会自动对比真实结算账单和预估利润的偏差。
            </p>
          ) : (
            proposals.map((prop) => (
              <div key={prop.id} className="rounded-lg border p-3 text-xs" style={{ borderColor: "var(--border-cell)" }}>
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{prop.periodStart} ~ {prop.periodEnd}（核对样本 {prop.sampleSelectionCount} 款）</span>
                  {prop.status === "pending" ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void runAction("已将校准后的评分标准应用到当前类目。", async () => { await radarApi(`calibration/proposals/${prop.id}/apply`, { method: "POST", body: "{}" }); })}
                      className="rounded px-2.5 py-1 font-semibold text-white"
                      style={{ background: "var(--status-success-text)" }}
                    >
                      一键应用校准
                    </button>
                  ) : (
                    <span className="rounded px-2 py-0.5 font-medium" style={{ background: "var(--bg-subtle)" }}>
                      {PROPOSAL_STATUS_LABELS[prop.status] ?? prop.status}
                    </span>
                  )}
                </div>
                <div className="mt-1.5 font-mono text-[11px]" style={{ color: "var(--text-muted)" }}>
                  预估毛利 {prop.performanceSummary.avgPredictedMarginPct}% vs 实得毛利 {prop.performanceSummary.avgRealizedMarginPct}% · 建议退货损耗率 {Math.round(prop.performanceSummary.recommendedReturnBufferRate * 100)}%
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
