"use client";
/* eslint-disable @next/next/no-img-element */

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  DUPLICATE_STATUS_LABELS,
  ENGINE_LABELS,
  LIFECYCLE_META,
  PROPOSAL_STATUS_LABELS,
  RULE_TYPE_LABELS,
  TIMELINE_SIGNAL_META,
  VERDICT_META,
  formatDimensionLabel,
  formatIntentLabel,
  formatLifecycleMeta,
  formatMissing,
  formatMissingField,
  formatRiskStatusMeta,
  formatScoreTier,
  type BadgeTone,
} from "./radar-labels";
import type {
  CalibrationProposalItem,
  CandidateItem,
  NicheItem,
  RiskRuleItem,
  StrategyPackItem,
  SupplierWatchItem,
  TimelineCandidate,
  VisualComboItem,
} from "./radar-types";

type TabId = "niches" | "candidates" | "push_timeline" | "guardrails";

const REJECT_REASONS = [
  { code: "ip_risk", label: "商标/外观侵权风险" },
  { code: "low_margin", label: "净毛利偏低" },
  { code: "outdated_style", label: "款式过时/审美不符" },
  { code: "bad_supply", label: "货源不稳定/断码" },
  { code: "wrong_season", label: "季节窗口不匹配" },
  { code: "high_return_risk", label: "高退货风险" },
  { code: "incomplete_data", label: "关键数据缺失" },
] as const;

function toneStyle(tone: BadgeTone): CSSProperties {
  switch (tone) {
    case "success":
      return { background: "var(--status-success-bg)", color: "var(--status-success-text)" };
    case "warning":
      return { background: "var(--status-warning-bg)", color: "var(--status-warning-text)" };
    case "danger":
      return { background: "var(--status-danger-bg)", color: "var(--status-danger-text)" };
    case "info":
      return { background: "var(--status-info-bg)", color: "var(--status-info-text)" };
    case "muted":
    default:
      return { background: "var(--bg-subtle)", color: "var(--text-muted)" };
  }
}

async function radarApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/selection/radar/${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
    cache: "no-store",
  });
  const data = (await response.json().catch(() => ({}))) as T & { detail?: string };
  if (!response.ok) {
    throw new Error(data.detail ?? `请求失败 (HTTP ${response.status})`);
  }
  return data;
}

export function SelectionRadarWorkbench() {
  const [activeTab, setActiveTab] = useState<TabId>("niches");
  const [packs, setPacks] = useState<StrategyPackItem[]>([]);
  const [packId, setPackId] = useState("shein-us-women-shoes");
  const [niches, setNiches] = useState<NicheItem[]>([]);
  const [combos, setCombos] = useState<VisualComboItem[]>([]);
  const [candidates, setCandidates] = useState<CandidateItem[]>([]);
  const [timeline, setTimeline] = useState<TimelineCandidate[]>([]);
  const [riskRules, setRiskRules] = useState<RiskRuleItem[]>([]);
  const [supplierWatchlist, setSupplierWatchlist] = useState<SupplierWatchItem[]>([]);
  const [proposals, setProposals] = useState<CalibrationProposalItem[]>([]);

  const [verdictFilter, setVerdictFilter] = useState<string>("");
  const [engineFilter, setEngineFilter] = useState<string>("");
  const [nicheKeyword, setNicheKeyword] = useState<string>("");
  const [nicheLifecycleFilter, setNicheLifecycleFilter] = useState<string>("");
  const [hideBlocked, setHideBlocked] = useState<boolean>(true);
  const [showImportPanel, setShowImportPanel] = useState<boolean>(false);
  const [expandedCandidateIds, setExpandedCandidateIds] = useState<Record<string, boolean>>({});

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [csvText, setCsvText] = useState("");
  const [csvFormat, setCsvFormat] = useState("auto");

  const [pushTitle, setPushTitle] = useState("");
  const [pushUrl, setPushUrl] = useState("");
  const [pushCostCny, setPushCostCny] = useState("35");
  const [pushWeightG, setPushWeightG] = useState("600");
  const [pushSizes, setPushSizes] = useState("36,37,38,39,40,41,42,43");

  const [newRulePattern, setNewRulePattern] = useState("");
  const [newRuleType, setNewRuleType] = useState("trademark_term");

  const [newSupplierName, setNewSupplierName] = useState("");
  const [newSupplierUrl, setNewSupplierUrl] = useState("");

  const fetchRadarData = useCallback(async (selectedPackId: string) => {
    const [packsRes, nichesRes, combosRes, candsRes, timelineRes, rulesRes, watchRes, propRes] = await Promise.all([
      radarApi<{ items: StrategyPackItem[] }>("strategy-packs"),
      radarApi<{ items: NicheItem[] }>(`niches?strategyPackId=${encodeURIComponent(selectedPackId)}&limit=120`),
      radarApi<{ items: VisualComboItem[] }>(`visual-combos?strategyPackId=${encodeURIComponent(selectedPackId)}&limit=30`),
      radarApi<{ items: CandidateItem[] }>(
        `candidates?strategyPackId=${encodeURIComponent(selectedPackId)}${verdictFilter ? `&verdict=${verdictFilter}` : ""}${engineFilter ? `&engineOrigin=${engineFilter}` : ""}`,
      ),
      radarApi<{ items: TimelineCandidate[] }>(`watchlist/timeline?strategyPackId=${encodeURIComponent(selectedPackId)}`),
      radarApi<{ items: RiskRuleItem[] }>(`risk-rules?strategyPackId=${encodeURIComponent(selectedPackId)}`),
      radarApi<{ items: SupplierWatchItem[] }>(`supplier-watchlist?strategyPackId=${encodeURIComponent(selectedPackId)}`),
      radarApi<{ items: CalibrationProposalItem[] }>(`calibration/proposals?strategyPackId=${encodeURIComponent(selectedPackId)}`),
    ]);
    return { packsRes, nichesRes, combosRes, candsRes, timelineRes, rulesRes, watchRes, propRes };
  }, [verdictFilter, engineFilter]);

  const loadAll = useCallback(async (selectedPackId: string) => {
    setBusy(true);
    setError(null);
    try {
      const data = await fetchRadarData(selectedPackId);
      setPacks(data.packsRes.items);
      setNiches(data.nichesRes.items);
      setCombos(data.combosRes.items);
      setCandidates(data.candsRes.items);
      setTimeline(data.timelineRes.items);
      setRiskRules(data.rulesRes.items);
      setSupplierWatchlist(data.watchRes.items);
      setProposals(data.propRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载选品数据失败");
    } finally {
      setBusy(false);
    }
  }, [fetchRadarData]);

  useEffect(() => {
    let active = true;
    fetchRadarData(packId)
      .then((data) => {
        if (!active) return;
        setPacks(data.packsRes.items);
        setNiches(data.nichesRes.items);
        setCombos(data.combosRes.items);
        setCandidates(data.candsRes.items);
        setTimeline(data.timelineRes.items);
        setRiskRules(data.rulesRes.items);
        setSupplierWatchlist(data.watchRes.items);
        setProposals(data.propRes.items);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "加载选品数据失败");
      });
    return () => {
      active = false;
    };
  }, [packId, fetchRadarData]);

  const runAction = async (label: string, fn: () => Promise<string | void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const customNotice = await fn();
      setNotice(typeof customNotice === "string" && customNotice ? customNotice : label);
      await loadAll(packId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };

  const activePack = packs.find((p) => p.id === packId);

  const clearNiches = useMemo(
    () => niches.filter((n) => !n.riskStatus.startsWith("blocked")),
    [niches],
  );
  const blockedNiches = useMemo(
    () => niches.filter((n) => n.riskStatus.startsWith("blocked")),
    [niches],
  );
  const filteredNiches = useMemo(() => {
    const kw = nicheKeyword.trim().toLowerCase();
    return niches.filter((n) => {
      if (hideBlocked && n.riskStatus.startsWith("blocked")) return false;
      if (nicheLifecycleFilter && n.lifecycleStage !== nicheLifecycleFilter) return false;
      if (kw) {
        const hay = [n.displayName, ...n.canonicalKeywords].join(" ").toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [niches, hideBlocked, nicheLifecycleFilter, nicheKeyword]);

  const goCount = useMemo(() => candidates.filter((c) => c.verdict === "go").length, [candidates]);
  const watchCount = useMemo(() => candidates.filter((c) => c.verdict === "watch").length, [candidates]);

  const toggleCandidateExpanded = (id: string) => {
    setExpandedCandidateIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <main className="mx-auto max-w-[1440px] space-y-5 px-4 py-6 sm:px-6">
      {/* 顶部标题与全局操作 */}
      <header
        className="flex flex-wrap items-center justify-between gap-4 rounded-xl border p-5"
        style={{
          background: "var(--bg-surface)",
          borderColor: "var(--border-default)",
          boxShadow: "var(--shadow-card)",
        }}
      >
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight" style={{ color: "var(--text-primary)" }}>
              智能选品工作台
            </h1>
            <span
              className="rounded-md px-2 py-0.5 text-xs font-semibold"
              style={{ background: "var(--accent-brand-soft)", color: "var(--accent-primary)" }}
            >
              自动找款 · 算利润 · 排雷
            </span>
          </div>
          <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
            3 步选好款：① 看近期好卖的方向 → ② 找 1688 同款算利润 → ③ 确认上架或持续盯盘
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="选择目标类目"
            value={packId}
            onChange={(e) => setPackId(e.target.value)}
            className="rounded-lg border px-3 py-2 text-sm font-medium"
            style={{ background: "var(--bg-subtle)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
          >
            {packs.length === 0 ? (
              <option value="shein-us-women-shoes">SHEIN US 女鞋</option>
            ) : (
              packs.map((pack) => (
                <option key={pack.id} value={pack.id}>
                  {pack.config.displayName} (v{pack.version})
                </option>
              ))
            )}
          </select>

          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void runAction("已刷新市场热搜数据，并整理好可做方向。", async () => {
                const res = await radarApi<{
                  snapshot?: { status?: string; itemCount?: number };
                  errorMessage?: string | null;
                  nicheCount?: number;
                  blockedNicheCount?: number;
                }>("signals/refresh", {
                  method: "POST",
                  body: JSON.stringify({ strategyPackId: packId, sourceType: "shein_market_analysis", mode: "local_csv" }),
                });
                if (res.snapshot?.status === "failed" || res.errorMessage) {
                  throw new Error(res.errorMessage || "刷新市场数据失败");
                }
                const total = res.nicheCount ?? 0;
                const blocked = res.blockedNicheCount ?? 0;
                const usable = Math.max(0, total - blocked);
                return `已更新市场热搜：读入 ${res.snapshot?.itemCount ?? 0} 条词条，整理出 ${usable} 个可做选品方向（已自动屏蔽 ${blocked} 个侵权/品牌词）。`;
              })
            }
            className="rounded-lg px-4 py-2 text-sm font-semibold text-white transition disabled:opacity-50"
            style={{ background: "var(--accent-primary)" }}
          >
            刷新市场数据
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("niches");
              setShowImportPanel((prev) => !prev);
            }}
            className="rounded-lg border px-3 py-2 text-sm font-medium transition"
            style={{
              background: showImportPanel ? "var(--accent-brand-soft)" : "var(--bg-surface)",
              borderColor: showImportPanel ? "var(--accent-primary)" : "var(--border-strong)",
              color: showImportPanel ? "var(--accent-primary)" : "var(--text-primary)",
            }}
          >
            {showImportPanel ? "收起导入框" : "导入外部数据"}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void loadAll(packId)}
            className="rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-50"
            style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)", color: "var(--text-secondary)" }}
          >
            重新加载
          </button>
        </div>
      </header>

      {/* 顶部 4 张 KPI 概览卡 */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => {
            setActiveTab("niches");
            setHideBlocked(true);
          }}
          className="rounded-xl border p-4 text-left transition hover:opacity-95"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)", boxShadow: "var(--shadow-card)" }}
        >
          <div className="text-xs font-medium" style={{ color: "var(--text-subtle)" }}>
            可做选品方向
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold" style={{ color: "var(--text-primary)" }}>
              {clearNiches.length}
            </span>
            <span className="text-xs" style={{ color: "var(--text-muted)" }}>
              个方向
            </span>
          </div>
          <div className="mt-1 text-[11px]" style={{ color: "var(--text-subtle)" }}>
            已自动屏蔽 {blockedNiches.length} 个侵权/品牌词
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab("candidates");
            setVerdictFilter("go");
          }}
          className="rounded-xl border p-4 text-left transition hover:opacity-95"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)", boxShadow: "var(--shadow-card)" }}
        >
          <div className="text-xs font-medium" style={{ color: "var(--text-subtle)" }}>
            建议上架 (GO)
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold" style={{ color: "var(--status-success-text)" }}>
              {goCount}
            </span>
            <span className="text-xs" style={{ color: "var(--text-muted)" }}>
              款达标
            </span>
          </div>
          <div className="mt-1 text-[11px]" style={{ color: "var(--text-subtle)" }}>
            利润、货源与合规全达标，点击查看
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab("candidates");
            setVerdictFilter("watch");
          }}
          className="rounded-xl border p-4 text-left transition hover:opacity-95"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)", boxShadow: "var(--shadow-card)" }}
        >
          <div className="text-xs font-medium" style={{ color: "var(--text-subtle)" }}>
            先观察 / 待补数据
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold" style={{ color: "var(--status-warning-text)" }}>
              {watchCount}
            </span>
            <span className="text-xs" style={{ color: "var(--text-muted)" }}>
              款待确认
            </span>
          </div>
          <div className="mt-1 text-[11px]" style={{ color: "var(--text-subtle)" }}>
            缺实测数据或窗口未明，点击查看
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("push_timeline")}
          className="rounded-xl border p-4 text-left transition hover:opacity-95"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)", boxShadow: "var(--shadow-card)" }}
        >
          <div className="text-xs font-medium" style={{ color: "var(--text-subtle)" }}>
            正在盯盘竞品
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold" style={{ color: "var(--accent-primary)" }}>
              {timeline.length}
            </span>
            <span className="text-xs" style={{ color: "var(--text-muted)" }}>
              款追踪中
            </span>
          </div>
          <div className="mt-1 text-[11px]" style={{ color: "var(--text-subtle)" }}>
            每周自动对比竞品价格与差评走势
          </div>
        </button>
      </section>

      {notice && (
        <div
          className="rounded-lg border px-4 py-2.5 text-sm font-medium"
          style={{
            background: "var(--status-success-bg)",
            borderColor: "var(--status-success-border)",
            color: "var(--status-success-text)",
          }}
        >
          {notice}
        </div>
      )}
      {error && (
        <div
          className="rounded-lg border px-4 py-2.5 text-sm font-medium"
          style={{
            background: "var(--status-danger-bg)",
            borderColor: "var(--status-danger-border)",
            color: "var(--status-danger-text)",
          }}
        >
          {error}
        </div>
      )}

      {/* 4 个业务导向 Tab */}
      <nav className="flex flex-wrap gap-2 border-b pb-2" style={{ borderColor: "var(--border-default)" }}>
        {(
          [
            ["niches", `① 找方向（热搜商机 ${clearNiches.length}）`],
            ["candidates", `② 看选品单（利润与决策 ${candidates.length}）`],
            ["push_timeline", `③ 测 1688 货源 & 盯盘 (${timeline.length})`],
            ["guardrails", `④ 禁卖词与规则设置`],
          ] as Array<[TabId, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className="rounded-lg px-4 py-2 text-sm font-semibold transition"
            style={
              activeTab === id
                ? { background: "var(--accent-ink)", color: "#ffffff" }
                : { background: "var(--bg-surface)", color: "var(--text-secondary)", border: "1px solid var(--border-default)" }
            }
          >
            {label}
          </button>
        ))}
      </nav>

      {/* Tab 1: 找方向 */}
      {activeTab === "niches" && (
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

          {combos.length > 0 && (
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

          {/* 商机表筛选栏 */}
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
                  <option key={key} value={key}>
                    {meta.label}
                  </option>
                ))}
              </select>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              <input
                type="checkbox"
                checked={hideBlocked}
                onChange={(e) => setHideBlocked(e.target.checked)}
                className="size-4 rounded"
              />
              <span>
                隐藏已拦截的品牌/侵权词
                {blockedNiches.length > 0 ? `（已隐藏 ${blockedNiches.length} 条）` : ""}
              </span>
            </label>
          </div>

          <div
            className="overflow-x-auto rounded-xl border"
            style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}
          >
            <table className="w-full text-left text-xs">
              <thead style={{ background: "var(--bg-table-head)", color: "var(--text-secondary)" }}>
                <tr>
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
                    <td colSpan={6} className="px-4 py-8 text-center" style={{ color: "var(--text-subtle)" }}>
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

                    return (
                      <tr key={niche.id} className="border-t" style={{ borderColor: "var(--border-cell)" }}>
                        <td className="px-3 py-3">
                          <div className="font-semibold text-sm" style={{ color: "var(--text-primary)" }}>
                            {niche.displayName}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            {niche.intentClusters.map((intent) => (
                              <span
                                key={intent}
                                className="rounded px-1.5 py-0.5 text-[11px] font-medium"
                                style={{ background: "var(--status-info-bg)", color: "var(--status-info-text)" }}
                              >
                                {formatIntentLabel(intent)}
                              </span>
                            ))}
                            {niche.canonicalKeywords.slice(0, 3).map((kw) => (
                              <span
                                key={kw}
                                className="rounded px-1.5 py-0.5 text-[11px]"
                                style={{ background: "var(--bg-subtle)", color: "var(--text-muted)" }}
                              >
                                {kw}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className="inline-block rounded px-2 py-0.5 font-semibold"
                            style={toneStyle(lifecycle.tone)}
                            title={lifecycle.hint}
                          >
                            {lifecycle.label}
                          </span>
                          <div className="mt-0.5 max-w-[160px] text-[11px]" style={{ color: "var(--text-subtle)" }}>
                            {lifecycle.hint}
                          </div>
                        </td>
                        <td className="px-3 py-3 font-mono font-medium">
                          {formatMissing(niche.weightedSearchVolume, (v) => Number(v).toLocaleString())}
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-sm font-bold" style={{ color: "var(--accent-primary)" }}>
                              {Number(niche.nicheOpportunityScore).toFixed(1)}
                            </span>
                            <span className="rounded px-1.5 py-0.5 text-[11px] font-semibold" style={toneStyle(tier.tone)}>
                              {tier.label}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px]" style={{ color: "var(--text-subtle)" }}>
                            蓝海缺口 {Number(niche.blueOceanGapScore).toFixed(0)} · 站外热度{" "}
                            {Number(niche.externalConvergenceScore).toFixed(0)}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <span className="inline-block rounded px-2 py-0.5 font-semibold" style={toneStyle(risk.tone)}>
                            {risk.label}
                          </span>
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
                            onClick={() =>
                              void runAction(`已为方向「${niche.displayName}」找到 1688 同款并完成利润测算。`, async () => {
                                await radarApi("runs/pull", {
                                  method: "POST",
                                  body: JSON.stringify({ strategyPackId: packId, nicheId: niche.id, limit: 8 }),
                                });
                                setActiveTab("candidates");
                              })
                            }
                            className="rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-40"
                            style={{
                              background: isBlocked ? "var(--bg-subtle)" : "var(--accent-brand-soft)",
                              borderColor: isBlocked ? "var(--border-default)" : "var(--accent-primary)",
                              color: isBlocked ? "var(--text-subtle)" : "var(--accent-primary)",
                            }}
                          >
                            {isBlocked ? "高风险不可选" : "找 1688 同款并算利润"}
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
      )}

      {/* Tab 2: 看选品单 */}
      {activeTab === "candidates" && (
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
                    {/* 摘要区 */}
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="flex min-w-0 flex-1 items-start gap-3.5">
                        {cand.primaryImageUrl ? (
                          <img
                            src={cand.primaryImageUrl}
                            alt={cand.title}
                            className="size-20 shrink-0 rounded-lg border object-cover"
                            style={{ borderColor: "var(--border-default)" }}
                          />
                        ) : (
                          <div
                            className="flex size-20 shrink-0 items-center justify-center rounded-lg border text-[11px]"
                            style={{
                              background: "var(--bg-subtle)",
                              borderColor: "var(--border-default)",
                              color: "var(--text-subtle)",
                            }}
                          >
                            暂无图片
                          </div>
                        )}

                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="rounded px-2 py-0.5 font-bold" style={toneStyle(verdictMeta.tone)}>
                              {verdictMeta.label}
                            </span>
                            <span className="rounded px-2 py-0.5 font-medium" style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }}>
                              {ENGINE_LABELS[cand.engineOrigin] ?? cand.engineOrigin}
                            </span>
                            {cand.inStoreDuplicateStatus !== "none" && (
                              <span className="rounded px-2 py-0.5 font-semibold" style={toneStyle("danger")}>
                                {DUPLICATE_STATUS_LABELS[cand.inStoreDuplicateStatus] ?? `店内撞款提示 (${cand.inStoreDuplicateStatus})`}
                              </span>
                            )}
                          </div>

                          <h3 className="text-sm font-bold leading-snug" style={{ color: "var(--text-primary)" }}>
                            {cand.title}
                          </h3>

                          {cand.scoreBreakdown?.verdictReason && (
                            <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                              {cand.scoreBreakdown.verdictReason}
                            </p>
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
                            <option key={r.code} value={r.code}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* 4 格核心指标摘要条 */}
                    <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                      <div className="rounded-lg border px-3 py-2" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
                        <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>
                          综合推荐分
                        </div>
                        <div className="mt-0.5 flex items-center gap-2">
                          <span className="font-mono text-base font-bold" style={{ color: "var(--accent-primary)" }}>
                            {Number(cand.opportunityScore).toFixed(1)}
                          </span>
                          <span className="text-xs" style={{ color: "var(--text-muted)" }}>
                            / 100
                          </span>
                          <span className="rounded px-1.5 py-0.5 text-[11px] font-semibold" style={toneStyle(scoreTier.tone)}>
                            {scoreTier.label}
                          </span>
                        </div>
                      </div>

                      <div className="rounded-lg border px-3 py-2" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
                        <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>
                          对标售价 / 1688 拿货价
                        </div>
                        <div className="mt-0.5 font-mono text-sm font-bold" style={{ color: "var(--text-primary)" }}>
                          {formatMissing(cand.benchmarkPriceUsd, (v) => `$${v}`)} /{" "}
                          {primarySupplier ? `¥${primarySupplier.unitCostCny}` : "暂无数据"}
                        </div>
                      </div>

                      <div className="rounded-lg border px-3 py-2" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
                        <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>
                          预估净毛利率（含保本价）
                        </div>
                        <div className="mt-0.5 font-mono text-sm font-bold" style={{ color: "var(--text-primary)" }}>
                          {best ? `${best.netMarginPct}%（保本 $${best.breakevenPriceUsd}）` : "暂无数据"}
                        </div>
                      </div>

                      <div className="rounded-lg border px-3 py-2" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-cell)" }}>
                        <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>
                          候选工厂 & 数据完整度
                        </div>
                        <div className="mt-0.5 font-mono text-sm font-bold" style={{ color: "var(--text-primary)" }}>
                          {cand.suppliers.length} 家 · 完整度 {Math.round(Number(cand.dataCompletenessRatio) * 100)}%
                        </div>
                      </div>
                    </div>

                    {cand.missingFields.length > 0 && (
                      <div
                        className="flex flex-wrap items-center gap-1.5 rounded-lg px-3 py-2 text-xs"
                        style={{ background: "var(--status-warning-bg)", color: "var(--status-warning-text)" }}
                      >
                        <span className="font-semibold">缺少以下真实数据，暂不直接推荐上架：</span>
                        {cand.missingFields.map((field) => (
                          <span
                            key={field}
                            className="rounded bg-white/80 px-1.5 py-0.5 text-[11px] font-medium"
                          >
                            {formatMissingField(field)}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* 折叠开关 */}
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
                        {isExpanded
                          ? "收起详细分析"
                          : "展开详细分析（利润试算 / 1688 比价 / 买家评论 / 六维评分）"}
                      </button>
                    </div>

                    {/* 折叠详情区 */}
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
                                    <div
                                      className="h-1.5 rounded"
                                      style={{ width: `${Math.min(100, info.score)}%`, background: "var(--accent-primary)" }}
                                    />
                                  </div>
                                  <div className="text-[11px]" style={{ color: "var(--text-subtle)" }}>
                                    {info.summary}
                                  </div>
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
                                      <th key={cell.returnRate} className="border p-1">
                                        {Math.round(cell.returnRate * 100)}%
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  {matrix.map((row, idx) => (
                                    <tr key={idx}>
                                      <td className="border p-1 font-semibold">
                                        ${row[0]!.priceUsd} ({Math.round(row[0]!.priceFactor * 100)}%)
                                      </td>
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
                              <div className="text-xs" style={{ color: "var(--text-subtle)" }}>
                                缺少竞品售价或 1688 采购价，暂不生成利润试算表。
                              </div>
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
                                      <a
                                        href={sup.offerUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="font-medium underline"
                                        style={{ color: "var(--accent-primary)" }}
                                      >
                                        {sup.isPrimary ? "★ 主供 " : ""}
                                        {sup.supplierName || sup.offerId}
                                      </a>
                                    </td>
                                    <td className="px-2.5 py-1.5 font-mono">¥{sup.unitCostCny}</td>
                                    <td className="px-2.5 py-1.5 font-mono">{formatMissing(sup.moq)}</td>
                                    <td className="px-2.5 py-1.5 font-mono">
                                      {formatMissing(sup.usSizeCoverageRatio, (v) => `${Math.round(v * 100)}%`)}
                                    </td>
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
                              <div className="mb-1.5 font-bold" style={{ color: "var(--status-danger-text)" }}>
                                买家最常吐槽的问题（选品避坑参考）
                              </div>
                              {cand.voc.categoryCommonComplaints.map((c) => (
                                <div key={c.topic} className="py-0.5">
                                  • [品类通病 · 严重度 {c.severity1To5}/5] {c.topic}（提及 {c.freqPct}%）
                                </div>
                              ))}
                              {cand.voc.competitorUniqueWeaknesses.map((w) => (
                                <div key={w.topic} className="py-0.5">
                                  • [竞品弱点 · 严重度 {w.severity1To5}/5] {w.topic}（提及 {w.freqPct}%）
                                </div>
                              ))}
                            </div>
                            <div className="rounded-lg border p-3 text-xs" style={{ borderColor: "var(--border-cell)" }}>
                              <div className="mb-1.5 font-bold" style={{ color: "var(--status-success-text)" }}>
                                买家最常夸的卖点与文案建议
                              </div>
                              {cand.voc.mustHaveSellingPoints.map((p) => (
                                <div key={p.point} className="py-0.5">
                                  ✓ {p.point}（好评提及 {p.mentionPct}%）
                                </div>
                              ))}
                              {cand.voc.listingCopyHints.length > 0 && (
                                <div
                                  className="mt-1.5 border-t pt-1.5 text-[11px]"
                                  style={{ borderColor: "var(--border-cell)", color: "var(--text-muted)" }}
                                >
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
      )}

      {/* Tab 3: 测 1688 货源 & 盯盘 */}
      {activeTab === "push_timeline" && (
        <section className="grid gap-5 lg:grid-cols-2">
          <div className="space-y-4 rounded-xl border p-4" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}>
            <div>
              <h2 className="text-sm font-bold">我有 1688 链接，测算能不能卖</h2>
              <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
                填入拿货价和商品信息，自动匹配海外市场热度并试算净毛利
              </p>
            </div>
            <div className="grid gap-3 text-xs">
              <label className="grid gap-1">
                <span className="font-medium" style={{ color: "var(--text-secondary)" }}>商品标题（建议含英文关键词）</span>
                <input
                  value={pushTitle}
                  onChange={(e) => setPushTitle(e.target.value)}
                  placeholder="例如：Burgundy Pointed Toe Bow Kitten Heel Sandals"
                  className="rounded border px-3 py-2"
                  style={{ borderColor: "var(--border-default)" }}
                />
              </label>
              <label className="grid gap-1">
                <span className="font-medium" style={{ color: "var(--text-secondary)" }}>1688 商品链接</span>
                <input
                  value={pushUrl}
                  onChange={(e) => setPushUrl(e.target.value)}
                  placeholder="https://detail.1688.com/offer/..."
                  className="rounded border px-3 py-2"
                  style={{ borderColor: "var(--border-default)" }}
                />
              </label>
              <div className="grid grid-cols-3 gap-2">
                <label className="grid gap-1">
                  <span className="font-medium" style={{ color: "var(--text-secondary)" }}>拿货价（元）</span>
                  <input
                    value={pushCostCny}
                    onChange={(e) => setPushCostCny(e.target.value)}
                    placeholder="35"
                    className="rounded border px-2.5 py-1.5"
                    style={{ borderColor: "var(--border-default)" }}
                  />
                </label>
                <label className="grid gap-1">
                  <span className="font-medium" style={{ color: "var(--text-secondary)" }}>单双重量（克）</span>
                  <input
                    value={pushWeightG}
                    onChange={(e) => setPushWeightG(e.target.value)}
                    placeholder="600"
                    className="rounded border px-2.5 py-1.5"
                    style={{ borderColor: "var(--border-default)" }}
                  />
                </label>
                <label className="grid gap-1">
                  <span className="font-medium" style={{ color: "var(--text-secondary)" }}>尺码段（逗号分隔）</span>
                  <input
                    value={pushSizes}
                    onChange={(e) => setPushSizes(e.target.value)}
                    placeholder="36,37,38,39,40,41,42,43"
                    className="rounded border px-2.5 py-1.5"
                    style={{ borderColor: "var(--border-default)" }}
                  />
                </label>
              </div>
              <button
                type="button"
                disabled={busy || !pushTitle.trim() || !pushUrl.trim()}
                onClick={() =>
                  void runAction("已测算完成并加入选品单，请查看利润与建议结论。", async () => {
                    await radarApi("runs/push", {
                      method: "POST",
                      body: JSON.stringify({
                        strategyPackId: packId,
                        offers: [{
                          offerId: `push-${Date.now()}`,
                          offerUrl: pushUrl.trim(),
                          title: pushTitle.trim(),
                          unitCostCny: Number(pushCostCny) || 35,
                          weightGrams: Number(pushWeightG) || null,
                          availableSizes: pushSizes.split(",").map((s) => s.trim()).filter(Boolean),
                        }],
                      }),
                    });
                    setPushTitle("");
                    setPushUrl("");
                    setActiveTab("candidates");
                  })
                }
                className="rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-40"
                style={{ background: "var(--accent-primary)" }}
              >
                开始测算利润与市场匹配度
              </button>
            </div>

            <div className="border-t pt-3" style={{ borderColor: "var(--border-cell)" }}>
              <div className="mb-2 text-xs font-bold">常合作 / 优质 1688 工厂收藏夹 ({supplierWatchlist.length})</div>
              <div className="mb-2 flex gap-2 text-xs">
                <input
                  value={newSupplierName}
                  onChange={(e) => setNewSupplierName(e.target.value)}
                  placeholder="工厂名称"
                  className="flex-1 rounded border px-2.5 py-1.5"
                  style={{ borderColor: "var(--border-default)" }}
                />
                <input
                  value={newSupplierUrl}
                  onChange={(e) => setNewSupplierUrl(e.target.value)}
                  placeholder="1688 店铺主页链接"
                  className="flex-1 rounded border px-2.5 py-1.5"
                  style={{ borderColor: "var(--border-default)" }}
                />
                <button
                  type="button"
                  disabled={busy || !newSupplierName.trim() || !newSupplierUrl.trim()}
                  onClick={() =>
                    void runAction("已添加优质工厂到收藏夹。", async () => {
                      await radarApi("supplier-watchlist", {
                        method: "POST",
                        body: JSON.stringify({
                          strategyPackId: packId,
                          supplierName: newSupplierName.trim(),
                          supplierUrl: newSupplierUrl.trim(),
                          reliabilityTier: "gold",
                        }),
                      });
                      setNewSupplierName("");
                      setNewSupplierUrl("");
                    })
                  }
                  className="rounded border px-3 py-1.5 font-medium"
                  style={{ borderColor: "var(--border-strong)" }}
                >
                  收藏工厂
                </button>
              </div>
              <ul className="space-y-1 text-xs">
                {supplierWatchlist.map((s) => (
                  <li key={s.id} className="flex items-center justify-between rounded border px-2.5 py-1.5" style={{ borderColor: "var(--border-cell)" }}>
                    <span>
                      <strong>{s.supplierName}</strong> · {s.supplierUrl}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void runAction("已移除工厂收藏。", async () => {
                          await radarApi(`supplier-watchlist/${s.id}`, { method: "DELETE" });
                        })
                      }
                      className="text-red-700 underline"
                    >
                      删除
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="space-y-3 rounded-xl border p-4" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}>
            <div>
              <h2 className="text-sm font-bold">正在盯盘的竞品（每周变化）</h2>
              <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
                在选品单点击「加入盯盘」的款式会出现在这里，方便观察竞品是否降价或差评变多
              </p>
            </div>
            {timeline.length === 0 ? (
              <p className="text-xs" style={{ color: "var(--text-subtle)" }}>
                目前还没有盯盘款式。你可以在「② 看选品单」里对感兴趣但暂未决定的商品点击「加入盯盘」。
              </p>
            ) : (
              timeline.map((item) => {
                const sigMeta = TIMELINE_SIGNAL_META[item.latestSignal] ?? { label: "暂无明显变化", tone: "muted" as BadgeTone };
                return (
                  <div key={item.candidateId} className="rounded-lg border p-3 text-xs" style={{ borderColor: "var(--border-cell)" }}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold">{item.title}</span>
                      <span className="rounded px-2 py-0.5 font-semibold" style={toneStyle(sigMeta.tone)}>
                        {sigMeta.label}
                      </span>
                    </div>
                    {item.latestReason && (
                      <p className="mt-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                        {item.latestReason}
                      </p>
                    )}
                    <div className="mt-2 space-y-1">
                      {item.snapshots.map((snap) => (
                        <div key={snap.id} className="flex justify-between font-mono text-[11px]" style={{ color: "var(--text-subtle)" }}>
                          <span>{snap.observedDate}</span>
                          <span>售价 {formatMissing(snap.priceUsd, (v) => `$${v}`)}</span>
                          <span>评论 {snap.reviewCount ?? "暂无"}</span>
                          <span>差评率 {snap.negativeReviewRatePct !== null ? `${snap.negativeReviewRatePct}%` : "暂无"}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}

      {/* Tab 4: 禁卖词与规则设置 */}
      {activeTab === "guardrails" && (
        <section className="grid gap-5 lg:grid-cols-2">
          <div className="space-y-3 rounded-xl border p-4" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}>
            <div>
              <h2 className="text-sm font-bold">自动拦截的禁卖词（商标/大牌/自营品牌 {riskRules.length} 条）</h2>
              <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
                命中这些词的选品方向会被自动标红拦截，防止侵权或和平台自营撞品牌
              </p>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              <input
                value={newRulePattern}
                onChange={(e) => setNewRulePattern(e.target.value)}
                placeholder="新增禁卖词（如 red bottom / cuccoo）"
                className="flex-1 rounded border px-2.5 py-1.5"
                style={{ borderColor: "var(--border-default)" }}
              />
              <select
                value={newRuleType}
                onChange={(e) => setNewRuleType(e.target.value)}
                className="rounded border px-2 py-1.5"
                style={{ borderColor: "var(--border-default)" }}
              >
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
                      body: JSON.stringify({
                        strategyPackId: packId,
                        ruleType: newRuleType,
                        pattern: newRulePattern.trim(),
                        severity: "block",
                      }),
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
                <span
                  key={rule.id}
                  className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs"
                  style={{ background: "var(--bg-subtle)", borderColor: "var(--border-default)" }}
                >
                  <span className="font-medium">{rule.pattern}</span>
                  <span className="text-[10px]" style={{ color: "var(--text-subtle)" }}>
                    {RULE_TYPE_LABELS[rule.ruleType] ?? rule.ruleType}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void runAction("已删除该禁卖词。", async () => {
                        await radarApi(`risk-rules/${rule.id}`, { method: "DELETE" });
                      })
                    }
                    className="text-red-700"
                    title="删除"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>

          <div className="space-y-3 rounded-xl border p-4" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}>
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold">选品门槛与利润自动校准</h2>
                <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
                  根据近 30 天真实出单和退货账单，自动校准下期选品评分门槛
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction("已按近期真实结算利润与退货数据生成最新校准建议。", async () => {
                    await radarApi("calibration/proposals", {
                      method: "POST",
                      body: JSON.stringify({ strategyPackId: packId }),
                    });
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
                      <span className="font-semibold">
                        {prop.periodStart} ~ {prop.periodEnd}（核对样本 {prop.sampleSelectionCount} 款）
                      </span>
                      {prop.status === "pending" ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void runAction("已将校准后的评分标准应用到当前类目。", async () => {
                              await radarApi(`calibration/proposals/${prop.id}/apply`, { method: "POST", body: "{}" });
                            })
                          }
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
                      预估毛利 {prop.performanceSummary.avgPredictedMarginPct}% vs 实得毛利{" "}
                      {prop.performanceSummary.avgRealizedMarginPct}% · 建议退货损耗率{" "}
                      {Math.round(prop.performanceSummary.recommendedReturnBufferRate * 100)}%
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>
      )}
    </main>
  );
}
