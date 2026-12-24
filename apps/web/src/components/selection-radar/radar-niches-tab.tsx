"use client";

import { useState, type Dispatch, type SetStateAction } from "react";
import {
  LIFECYCLE_META,
  formatIntentLabel,
  formatLifecycleMeta,
  formatMissing,
  formatRiskStatusMeta,
  formatScoreTier,
} from "./radar-labels";
import type { NicheItem, VisualComboItem } from "./radar-types";
import { radarApi, toneStyle } from "./radar-api";

export function RadarNichesTab({
  packId,
  busy,
  showImportPanel,
  setShowImportPanel,
  showExperimentalTabs,
  combos,
  niches,
  blockedNichesCount,
  filteredNiches,
  selectableFilteredNiches,
  nicheKeyword,
  setNicheKeyword,
  nicheLifecycleFilter,
  setNicheLifecycleFilter,
  onlyDelta,
  setOnlyDelta,
  hideBlocked,
  setHideBlocked,
  selectedNicheIds,
  setSelectedNicheIds,
  selectedNicheIdList,
  allFilteredSelected,
  runAction,
  dispatchNichesToAutoSelection,
}: {
  packId: string;
  busy: boolean;
  showImportPanel: boolean;
  setShowImportPanel: (v: boolean) => void;
  showExperimentalTabs: boolean;
  combos: VisualComboItem[];
  niches: NicheItem[];
  blockedNichesCount: number;
  filteredNiches: NicheItem[];
  selectableFilteredNiches: NicheItem[];
  nicheKeyword: string;
  setNicheKeyword: (v: string) => void;
  nicheLifecycleFilter: string;
  setNicheLifecycleFilter: (v: string) => void;
  onlyDelta: boolean;
  setOnlyDelta: (v: boolean) => void;
  hideBlocked: boolean;
  setHideBlocked: (v: boolean) => void;
  selectedNicheIds: Record<string, boolean>;
  setSelectedNicheIds: Dispatch<SetStateAction<Record<string, boolean>>>;
  selectedNicheIdList: string[];
  allFilteredSelected: boolean;
  runAction: (label: string, fn: () => Promise<string | void>) => Promise<void>;
  dispatchNichesToAutoSelection: (ids: string[], labelPrefix?: string) => Promise<void>;
}) {
  const [csvText, setCsvText] = useState("");
  const [csvFormat, setCsvFormat] = useState("auto");

  return (
    <section className="space-y-5">
      {showImportPanel && (
        <div
          className="rounded-xl border p-4"
          style={{ background: "var(--bg-surface)", borderColor: "var(--accent-primary)" }}
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold" style={{ color: "var(--text-primary)" }}>
                导入外部选品表格数据
              </h2>
              <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                支持直接粘贴从 SHEIN、卖家精灵、Kalodata、FastMoss、Helium 10 或 1688 导出的 CSV 表格文本；缺失的数值会严格保留为“暂无数据”，不会凭空估算。
              </p>
            </div>
            <select
              value={csvFormat}
              onChange={(e) => setCsvFormat(e.target.value)}
              className="rounded border px-2 py-1 text-xs"
              style={{ borderColor: "var(--border-default)" }}
            >
              <option value="auto">自动识别表头格式</option>
              <option value="shein_popular_csv">SHEIN 热搜词表</option>
              <option value="shein_fast_growing_csv">SHEIN 飙升词表</option>
              <option value="shein_trending_csv">SHEIN 热销商品榜</option>
              <option value="sellersprite_csv">卖家精灵导出表</option>
              <option value="kalodata_csv">Kalodata 导出表</option>
              <option value="fastmoss_csv">FastMoss 导出表</option>
              <option value="helium10_csv">Helium 10 导出表</option>
              <option value="supplier_1688_csv">1688 货盘表</option>
            </select>
          </div>
          <textarea
            rows={4}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder="请把带表头的 CSV 表格内容粘贴到这里..."
            className="w-full rounded-lg border p-2 font-mono text-xs"
            style={{ borderColor: "var(--border-default)", background: "var(--bg-subtle)" }}
          />
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowImportPanel(false)}
              className="rounded-lg border px-3 py-1.5 text-xs font-medium"
              style={{ borderColor: "var(--border-default)", color: "var(--text-secondary)" }}
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy || !csvText.trim()}
              onClick={() =>
                void runAction("外部数据已导入，并重新整理出选品方向。", async () => {
                  await radarApi("signals/import", {
                    method: "POST",
                    body: JSON.stringify({ strategyPackId: packId, format: csvFormat, csvText }),
                  });
                  setCsvText("");
                  setShowImportPanel(false);
                })
              }
              className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
              style={{ background: "var(--accent-primary)" }}
            >
              导入并更新选品方向
            </button>
          </div>
        </div>
      )}

      {showExperimentalTabs && combos.length > 0 && (
        <div
          className="rounded-xl border p-4"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}
        >
          <div className="mb-3">
            <h2 className="text-sm font-bold" style={{ color: "var(--text-primary)" }}>
              近期飙升的设计元素组合
            </h2>
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>
              带有这些热门鞋头、鞋跟、材质或装饰元素的款式近期增长最快
            </p>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {combos.slice(0, 8).map((combo) => (
              <div
                key={combo.id}
                className="rounded-lg border p-3"
                style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold" style={{ color: "var(--accent-primary)" }}>
                    {combo.comboArity} 个热门元素搭配
                  </span>
                  <span className="font-mono font-bold" style={{ color: "var(--status-success-text)" }}>
                    {combo.wowSlopePct !== null
                      ? `周增长 ${combo.wowSlopePct >= 0 ? "+" : ""}${combo.wowSlopePct}%`
                      : "新上榜组合"}
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {combo.comboLabels.map((lbl) => (
                    <span
                      key={lbl}
                      className="rounded bg-white px-1.5 py-0.5 text-[11px] font-medium"
                      style={{ border: "1px solid var(--border-default)" }}
                    >
                      {lbl}
                    </span>
                  ))}
                </div>
                <div className="mt-2 text-[11px]" style={{ color: "var(--text-subtle)" }}>
                  本周热销 {combo.itemCount} 款（上周 {combo.prevWeekItemCount} 款）· 均价{" "}
                  {formatMissing(combo.avgPriceUsd, (v) => `$${v}`)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3"
        style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="search"
            value={nicheKeyword}
            onChange={(e) => setNicheKeyword(e.target.value)}
            placeholder="搜选品方向或英文热词（如 boots / heel）..."
            className="w-64 rounded-lg border px-3 py-1.5 text-xs"
            style={{ background: "var(--bg-subtle)", borderColor: "var(--border-default)" }}
          />
          <select
            aria-label="按趋势阶段筛选"
            value={nicheLifecycleFilter}
            onChange={(e) => setNicheLifecycleFilter(e.target.value)}
            className="rounded-lg border px-2.5 py-1.5 text-xs"
            style={{ background: "var(--bg-subtle)", borderColor: "var(--border-default)" }}
          >
            <option value="">全部趋势阶段</option>
            {Object.entries(LIFECYCLE_META).map(([key, meta]) => (
              <option key={key} value={key}>{meta.label}</option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
            <input type="checkbox" checked={onlyDelta} onChange={(e) => setOnlyDelta(e.target.checked)} className="size-4 rounded" />
            <span>仅看异动（新上榜/飙升）</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
            <input type="checkbox" checked={hideBlocked} onChange={(e) => setHideBlocked(e.target.checked)} className="size-4 rounded" />
            <span>
              隐藏已拦截的品牌/侵权词
              {blockedNichesCount > 0 ? `（已隐藏 ${blockedNichesCount} 条）` : ""}
            </span>
          </label>
          <button
            type="button"
            disabled={busy || selectedNicheIdList.length === 0}
            onClick={() => void dispatchNichesToAutoSelection(selectedNicheIdList)}
            className="rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white transition disabled:opacity-40"
            style={{ background: "var(--accent-primary)" }}
          >
            一键下发自动选品{selectedNicheIdList.length > 0 ? ` (已选 ${selectedNicheIdList.length} 个方向)` : ""}
          </button>
        </div>
      </div>

      <div
        className="overflow-x-auto rounded-xl border"
        style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}
      >
        <table className="w-full text-left text-xs">
          <thead style={{ background: "var(--bg-table-head)", color: "var(--text-secondary)" }}>
            <tr>
              <th className="w-10 px-3 py-2.5">
                <input
                  type="checkbox"
                  aria-label="全选当前可做方向"
                  checked={allFilteredSelected}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setSelectedNicheIds((prev) => {
                      const next = { ...prev };
                      for (const n of selectableFilteredNiches) {
                        if (checked) next[n.id] = true;
                        else delete next[n.id];
                      }
                      return next;
                    });
                  }}
                  className="size-4 rounded"
                />
              </th>
              <th className="px-3 py-2.5">选品方向与搜索词</th>
              <th className="px-3 py-2.5">趋势阶段</th>
              <th className="px-3 py-2.5">月搜索量</th>
              <th className="px-3 py-2.5">推荐指数 (0-100)</th>
              <th className="px-3 py-2.5">合规状态</th>
              <th className="px-3 py-2.5 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {filteredNiches.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center" style={{ color: "var(--text-subtle)" }}>
                  {niches.length === 0
                    ? "当前还没有市场数据。请点击右上角「刷新市场数据」，或点「导入外部数据」粘贴选品表格。"
                    : "没有符合当前筛选条件的方向；你可以清空搜索词或取消勾选「隐藏已拦截词」查看全部。"}
                </td>
              </tr>
            ) : (
              filteredNiches.map((niche) => {
                const lifecycle = formatLifecycleMeta(niche.lifecycleStage);
                const tier = formatScoreTier(Number(niche.nicheOpportunityScore));
                const risk = formatRiskStatusMeta(niche.riskStatus);
                const isBlocked = niche.riskStatus.startsWith("blocked");
                const isSelected = Boolean(selectedNicheIds[niche.id]);

                return (
                  <tr key={niche.id} className="border-t" style={{ borderColor: "var(--border-cell)" }}>
                    <td className="px-3 py-3">
                      <input
                        type="checkbox"
                        aria-label={`选择方向 ${niche.displayName}`}
                        disabled={isBlocked}
                        checked={isSelected}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setSelectedNicheIds((prev) => {
                            const next = { ...prev };
                            if (checked) next[niche.id] = true;
                            else delete next[niche.id];
                            return next;
                          });
                        }}
                        className="size-4 rounded disabled:opacity-30"
                      />
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-sm" style={{ color: "var(--text-primary)" }}>{niche.displayName}</span>
                        {niche.deltaStatus === "new_entry" && (
                          <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold" style={toneStyle("success")}>新上榜</span>
                        )}
                        {niche.deltaStatus === "surging" && (
                          <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold" style={toneStyle("warning")}>
                            热度飙升
                            {typeof niche.prevOpportunityScore === "number"
                              ? ` +${(Number(niche.nicheOpportunityScore) - Number(niche.prevOpportunityScore)).toFixed(1)}`
                              : ""}
                          </span>
                        )}
                        {niche.lastDispatchedAt && (
                          <span className="rounded px-1.5 py-0.5 text-[10px] font-medium" style={toneStyle("muted")}>已下发</span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {niche.intentClusters.map((intent) => (
                          <span key={intent} className="rounded px-1.5 py-0.5 text-[11px] font-medium" style={{ background: "var(--status-info-bg)", color: "var(--status-info-text)" }}>
                            {formatIntentLabel(intent)}
                          </span>
                        ))}
                        {niche.canonicalKeywords.slice(0, 3).map((kw) => (
                          <span key={kw} className="rounded px-1.5 py-0.5 text-[11px]" style={{ background: "var(--bg-subtle)", color: "var(--text-muted)" }}>
                            {kw}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <span className="inline-block rounded px-2 py-0.5 font-semibold" style={toneStyle(lifecycle.tone)} title={lifecycle.hint}>
                        {lifecycle.label}
                      </span>
                      <div className="mt-0.5 max-w-[160px] text-[11px]" style={{ color: "var(--text-subtle)" }}>{lifecycle.hint}</div>
                    </td>
                    <td className="px-3 py-3 font-mono font-medium">
                      {formatMissing(niche.weightedSearchVolume, (v) => Number(v).toLocaleString())}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-sm font-bold" style={{ color: "var(--accent-primary)" }}>{Number(niche.nicheOpportunityScore).toFixed(1)}</span>
                        <span className="rounded px-1.5 py-0.5 text-[11px] font-semibold" style={toneStyle(tier.tone)}>{tier.label}</span>
                      </div>
                      <div className="mt-0.5 text-[11px]" style={{ color: "var(--text-subtle)" }}>
                        蓝海缺口 {Number(niche.blueOceanGapScore).toFixed(0)} · 站外热度 {Number(niche.externalConvergenceScore).toFixed(0)}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <span className="inline-block rounded px-2 py-0.5 font-semibold" style={toneStyle(risk.tone)}>{risk.label}</span>
                      {niche.riskReasons.length > 0 && (
                        <div className="mt-1 max-w-[200px] text-[11px]" style={{ color: "var(--status-danger-text)" }}>
                          {niche.riskReasons.join("；")}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right">
                      <button
                        type="button"
                        disabled={busy || isBlocked}
                        onClick={() => void dispatchNichesToAutoSelection([niche.id], `已下发方向「${niche.displayName}」`)}
                        className="rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-40"
                        style={{
                          background: isBlocked ? "var(--bg-subtle)" : "var(--accent-brand-soft)",
                          borderColor: isBlocked ? "var(--border-default)" : "var(--accent-primary)",
                          color: isBlocked ? "var(--text-subtle)" : "var(--accent-primary)",
                        }}
                      >
                        {isBlocked ? "高风险不可选" : "下发自动选品"}
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
