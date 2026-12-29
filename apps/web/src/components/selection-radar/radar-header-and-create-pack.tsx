"use client";

import Link from "next/link";
import { useState } from "react";
import type { ManagedStore } from "@/lib/store-service-client";
import type { StrategyPackItem } from "./radar-types";
import { radarApi, type TabId } from "./radar-api";

type RadarRefreshResult = {
  snapshot?: { status?: string; itemCount?: number };
  errorMessage?: string | null;
  nicheCount?: number;
  blockedNicheCount?: number;
};

type ControlPlaneJobResponse = {
  job?: {
    id: string;
    status: string;
    result?: { data?: RadarRefreshResult } | null;
    checkpoint?: { reason?: string } | null;
    errorDetail?: string | null;
  };
};

async function waitForRadarRefreshJob(jobId: string): Promise<RadarRefreshResult> {
  const maxAttempts = 90;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const response = await fetch(`/api/control-plane/jobs/${encodeURIComponent(jobId)}`, {
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error(`查询刷新任务进度失败 (HTTP ${response.status})`);
    }
    const payload = (await response.json().catch(() => ({}))) as ControlPlaneJobResponse;
    const job = payload.job;
    if (!job) {
      throw new Error("未找到对应的市场数据刷新任务。");
    }
    if (job.status === "succeeded") {
      return job.result?.data ?? {};
    }
    if (job.status === "paused_auth") {
      const reason = job.checkpoint?.reason || job.errorDetail || "请在紫鸟客户端完成登录或验证";
      throw new Error(`刷新市场数据已暂停（需在紫鸟完成店铺登录/授权）：${reason}`);
    }
    if (job.status === "failed" || job.status === "dead_letter" || job.status === "cancelled") {
      throw new Error(job.errorDetail || "刷新市场数据任务执行失败");
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error("刷新市场数据仍在后台执行中，请稍后点击「重新加载」或在「任务控制面」查看进度。");
}

export function RadarHeaderAndSummary({
  stores,
  packs,
  packId,
  setPackId,
  refreshSource,
  setRefreshSource,
  refreshStoreId,
  setRefreshStoreId,
  defaultStoreId,
  showCreatePack,
  setShowCreatePack,
  showImportPanel,
  setShowImportPanel,
  setActiveTab,
  setHideBlocked,
  setVerdictFilter,
  clearNichesCount,
  blockedNichesCount,
  goCount,
  watchCount,
  timelineCount,
  busy,
  notice,
  error,
  lastDispatchedRunId,
  loadAll,
  runAction,
}: {
  stores: ManagedStore[];
  packs: StrategyPackItem[];
  packId: string;
  setPackId: (id: string) => void;
  refreshSource: "local_csv" | "live_store" | "external_google_trends";
  setRefreshSource: (v: "local_csv" | "live_store" | "external_google_trends") => void;
  refreshStoreId: string;
  setRefreshStoreId: (v: string) => void;
  defaultStoreId: string;
  showCreatePack: boolean;
  setShowCreatePack: (updater: (prev: boolean) => boolean) => void;
  showImportPanel: boolean;
  setShowImportPanel: (updater: (prev: boolean) => boolean) => void;
  setActiveTab: (tab: TabId) => void;
  setHideBlocked: (v: boolean) => void;
  setVerdictFilter: (v: string) => void;
  clearNichesCount: number;
  blockedNichesCount: number;
  goCount: number;
  watchCount: number;
  timelineCount: number;
  busy: boolean;
  notice: string | null;
  error: string | null;
  lastDispatchedRunId: string | null;
  loadAll: (id: string) => Promise<void>;
  runAction: (label: string, fn: () => Promise<string | void>) => Promise<void>;
}) {
  const [newPackDisplayName, setNewPackDisplayName] = useState("");
  const [newPackCategoryCode, setNewPackCategoryCode] = useState("");
  const [newPackAnchor, setNewPackAnchor] = useState("");
  const [newPackInclude, setNewPackInclude] = useState("");
  const [newPackExclude, setNewPackExclude] = useState("");
  const [newPackMinMargin, setNewPackMinMargin] = useState("22");

  return (
    <>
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
            日常 3 步选好款：① 选品雷达挑方向 → ② 一键下发自动选品 → ③ 去自动选品审核池极速审图入选
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/selection/auto"
            className="rounded-lg border px-3 py-2 text-sm font-semibold transition"
            style={{
              background: "var(--accent-brand-soft)",
              borderColor: "var(--accent-primary)",
              color: "var(--accent-primary)",
            }}
          >
            前往自动选品审核池 →
          </Link>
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
            onClick={() => setShowCreatePack((prev) => !prev)}
            className="rounded-lg border px-3 py-2 text-sm font-medium transition"
            style={{
              background: showCreatePack ? "var(--accent-brand-soft)" : "var(--bg-surface)",
              borderColor: showCreatePack ? "var(--accent-primary)" : "var(--border-strong)",
              color: showCreatePack ? "var(--accent-primary)" : "var(--text-primary)",
            }}
          >
            {showCreatePack ? "收起新建品类" : "+ 新建品类"}
          </button>

          <select
            aria-label="选择数据源"
            value={refreshSource}
            onChange={(e) => setRefreshSource(e.target.value as "local_csv" | "live_store" | "external_google_trends")}
            className="rounded-lg border px-2.5 py-2 text-xs font-medium"
            style={{ background: "var(--bg-subtle)", borderColor: "var(--border-default)", color: "var(--text-primary)" }}
          >
            <option value="local_csv">数据源：本地热词 CSV</option>
            <option value="live_store">数据源：紫鸟店铺实时市场分析</option>
            <option value="external_google_trends">数据源：Google Trends 站外趋势</option>
          </select>

          {refreshSource === "live_store" && (
            stores.length > 0 ? (
              <select
                aria-label="选择紫鸟店铺"
                value={refreshStoreId || defaultStoreId}
                onChange={(e) => setRefreshStoreId(e.target.value)}
                className="rounded-lg border px-2.5 py-2 text-xs font-medium"
                style={{ background: "var(--bg-subtle)", borderColor: "var(--border-default)", color: "var(--text-primary)" }}
              >
                {stores.map((s) => (
                  <option key={s.storeId} value={s.storeId}>
                    店铺：{s.name}{s.connectionStatus === "connected" ? "" : "（未连接）"}
                  </option>
                ))}
              </select>
            ) : (
              <span
                className="rounded-lg border px-2.5 py-2 text-xs"
                style={{ background: "var(--bg-subtle)", borderColor: "var(--border-default)", color: "var(--text-muted)" }}
              >
                暂无已绑定紫鸟店铺
              </span>
            )
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void runAction("已刷新市场热搜数据，并整理好可做方向。", async () => {
                const effectiveStoreId = refreshStoreId || defaultStoreId;
                const payload =
                  refreshSource === "external_google_trends"
                    ? { strategyPackId: packId, sourceType: "external_google_trends" }
                    : {
                        strategyPackId: packId,
                        sourceType: "shein_market_analysis",
                        mode: refreshSource,
                        ...(refreshSource === "live_store" && effectiveStoreId ? { storeId: effectiveStoreId } : {}),
                      };
                const res = await radarApi<
                  RadarRefreshResult & {
                    queued?: boolean;
                    jobId?: string;
                    status?: string;
                  }
                >("signals/refresh", { method: "POST", body: JSON.stringify(payload) });
                const resultData =
                  res.queued && res.jobId
                    ? await waitForRadarRefreshJob(res.jobId)
                    : res;
                if (resultData.snapshot?.status === "failed" || resultData.errorMessage) {
                  throw new Error(resultData.errorMessage || "刷新市场数据失败");
                }
                const total = resultData.nicheCount ?? 0;
                const blocked = resultData.blockedNicheCount ?? 0;
                const usable = Math.max(0, total - blocked);
                return `已更新市场信号：读入 ${resultData.snapshot?.itemCount ?? 0} 条词条，整理出 ${usable} 个可做选品方向（已自动屏蔽 ${blocked} 个侵权/品牌词）。`;
              })
            }
            className="rounded-lg px-4 py-2 text-sm font-semibold text-white transition disabled:opacity-50"
            style={{ background: "var(--accent-primary)" }}
          >
            {busy ? "刷新中..." : "刷新市场数据"}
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

      {showCreatePack && (
        <section
          className="space-y-3 rounded-xl border p-4"
          style={{ background: "var(--bg-surface)", borderColor: "var(--accent-primary)" }}
        >
          <div>
            <h2 className="text-sm font-bold" style={{ color: "var(--text-primary)" }}>
              新建全品类策略包（免改代码扩展新品类）
            </h2>
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>
              为任意品类配置专属搜索锚点、类目必含词与排除词；保存后立即可在雷达和自动选品中生效。
            </p>
          </div>
          <div className="grid gap-3 text-xs md:grid-cols-3">
            <label className="grid gap-1">
              <span className="font-medium" style={{ color: "var(--text-secondary)" }}>品类显示名称 *</span>
              <input value={newPackDisplayName} onChange={(e) => setNewPackDisplayName(e.target.value)} placeholder="例如：SHEIN US 宠物用品" className="rounded border px-2.5 py-1.5" style={{ borderColor: "var(--border-default)", background: "var(--bg-subtle)" }} />
            </label>
            <label className="grid gap-1">
              <span className="font-medium" style={{ color: "var(--text-secondary)" }}>英文品类编码 *</span>
              <input value={newPackCategoryCode} onChange={(e) => setNewPackCategoryCode(e.target.value)} placeholder="例如：pet_supplies / home_decor" className="rounded border px-2.5 py-1.5 font-mono" style={{ borderColor: "var(--border-default)", background: "var(--bg-subtle)" }} />
            </label>
            <label className="grid gap-1">
              <span className="font-medium" style={{ color: "var(--text-secondary)" }}>最低净毛利门槛 (%)</span>
              <input type="number" value={newPackMinMargin} onChange={(e) => setNewPackMinMargin(e.target.value)} className="rounded border px-2.5 py-1.5 font-mono" style={{ borderColor: "var(--border-default)", background: "var(--bg-subtle)" }} />
            </label>
            <label className="grid gap-1">
              <span className="font-medium" style={{ color: "var(--text-secondary)" }}>搜索锚点词</span>
              <input value={newPackAnchor} onChange={(e) => setNewPackAnchor(e.target.value)} placeholder="例如：pet supplies / kitchen storage" className="rounded border px-2.5 py-1.5" style={{ borderColor: "var(--border-default)", background: "var(--bg-subtle)" }} />
            </label>
            <label className="grid gap-1">
              <span className="font-medium" style={{ color: "var(--text-secondary)" }}>类目必含词（逗号分隔）</span>
              <input value={newPackInclude} onChange={(e) => setNewPackInclude(e.target.value)} placeholder="例如：dog, cat, pet, collar, leash" className="rounded border px-2.5 py-1.5 font-mono" style={{ borderColor: "var(--border-default)", background: "var(--bg-subtle)" }} />
            </label>
            <label className="grid gap-1">
              <span className="font-medium" style={{ color: "var(--text-secondary)" }}>类目排除词（逗号分隔）</span>
              <input value={newPackExclude} onChange={(e) => setNewPackExclude(e.target.value)} placeholder="例如：shoes, dress, phone case" className="rounded border px-2.5 py-1.5 font-mono" style={{ borderColor: "var(--border-default)", background: "var(--bg-subtle)" }} />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowCreatePack(() => false)} className="rounded-lg border px-3 py-1.5 text-xs font-medium" style={{ borderColor: "var(--border-default)", color: "var(--text-secondary)" }}>取消</button>
            <button
              type="button"
              disabled={busy || !newPackDisplayName.trim() || !newPackCategoryCode.trim()}
              onClick={() =>
                void runAction("已创建新品类策略包并切换至该品类。", async () => {
                  const parseTerms = (raw: string) => raw.split(/[,，\n]+/).map((item) => item.trim()).filter(Boolean);
                  const created = await radarApi<{ id: string }>("strategy-packs", {
                    method: "POST",
                    body: JSON.stringify({
                      displayName: newPackDisplayName.trim(),
                      categoryCode: newPackCategoryCode.trim(),
                      minNetMarginPct: Number(newPackMinMargin) || 22,
                      categoryScope: {
                        ...(newPackAnchor.trim() ? { searchAnchorTerm: newPackAnchor.trim() } : {}),
                        includeTerms: parseTerms(newPackInclude),
                        excludeTerms: parseTerms(newPackExclude),
                      },
                    }),
                  });
                  setNewPackDisplayName("");
                  setNewPackCategoryCode("");
                  setNewPackAnchor("");
                  setNewPackInclude("");
                  setNewPackExclude("");
                  setShowCreatePack(() => false);
                  setPackId(created.id);
                  return `已创建新品类策略包「${created.id}」，可直接导入数据或配置定时监控。`;
                })
              }
              className="rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
              style={{ background: "var(--accent-primary)" }}
            >
              创建并切换品类
            </button>
          </div>
        </section>
      )}

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <button type="button" onClick={() => { setActiveTab("niches"); setHideBlocked(true); }} className="rounded-xl border p-4 text-left transition hover:opacity-95" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)", boxShadow: "var(--shadow-card)" }}>
          <div className="text-xs font-medium" style={{ color: "var(--text-subtle)" }}>可做选品方向</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold" style={{ color: "var(--text-primary)" }}>{clearNichesCount}</span>
            <span className="text-xs" style={{ color: "var(--text-muted)" }}>个方向</span>
          </div>
          <div className="mt-1 text-[11px]" style={{ color: "var(--text-subtle)" }}>已自动屏蔽 {blockedNichesCount} 个侵权/品牌词</div>
        </button>

        <button type="button" onClick={() => { setActiveTab("candidates"); setVerdictFilter("go"); }} className="rounded-xl border p-4 text-left transition hover:opacity-95" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)", boxShadow: "var(--shadow-card)" }}>
          <div className="text-xs font-medium" style={{ color: "var(--text-subtle)" }}>建议上架 (GO)</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold" style={{ color: "var(--status-success-text)" }}>{goCount}</span>
            <span className="text-xs" style={{ color: "var(--text-muted)" }}>款达标</span>
          </div>
          <div className="mt-1 text-[11px]" style={{ color: "var(--text-subtle)" }}>利润、货源与合规全达标，点击查看</div>
        </button>

        <button type="button" onClick={() => { setActiveTab("candidates"); setVerdictFilter("watch"); }} className="rounded-xl border p-4 text-left transition hover:opacity-95" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)", boxShadow: "var(--shadow-card)" }}>
          <div className="text-xs font-medium" style={{ color: "var(--text-subtle)" }}>先观察 / 待补数据</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold" style={{ color: "var(--status-warning-text)" }}>{watchCount}</span>
            <span className="text-xs" style={{ color: "var(--text-muted)" }}>款待确认</span>
          </div>
          <div className="mt-1 text-[11px]" style={{ color: "var(--text-subtle)" }}>缺实测数据或窗口未明，点击查看</div>
        </button>

        <button type="button" onClick={() => setActiveTab("watchlist")} className="rounded-xl border p-4 text-left transition hover:opacity-95" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)", boxShadow: "var(--shadow-card)" }}>
          <div className="text-xs font-medium" style={{ color: "var(--text-subtle)" }}>正在盯盘竞品</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold" style={{ color: "var(--accent-primary)" }}>{timelineCount}</span>
            <span className="text-xs" style={{ color: "var(--text-muted)" }}>款追踪中</span>
          </div>
          <div className="mt-1 text-[11px]" style={{ color: "var(--text-subtle)" }}>每周自动对比竞品价格与差评走势</div>
        </button>
      </section>

      {notice && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-sm font-medium"
          style={{
            background: "var(--status-success-bg)",
            borderColor: "var(--status-success-border)",
            color: "var(--status-success-text)",
          }}
        >
          <span>{notice}</span>
          {lastDispatchedRunId && (
            <Link href="/selection/auto" className="rounded-md border px-2.5 py-1 text-xs font-semibold underline" style={{ borderColor: "var(--status-success-border)" }}>
              立即查看自动选品进度与审核池 →
            </Link>
          )}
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
    </>
  );
}
