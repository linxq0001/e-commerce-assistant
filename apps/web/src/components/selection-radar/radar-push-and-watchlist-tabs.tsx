"use client";

import { useState } from "react";
import {
  TIMELINE_SIGNAL_META,
  formatMissing,
  type BadgeTone,
} from "./radar-labels";
import type { SupplierWatchItem, TimelineCandidate } from "./radar-types";
import { radarApi, toneStyle, type TabId } from "./radar-api";

export function RadarPushTimelineTab({
  packId,
  busy,
  supplierWatchlist,
  timeline,
  setActiveTab,
  runAction,
}: {
  packId: string;
  busy: boolean;
  supplierWatchlist: SupplierWatchItem[];
  timeline: TimelineCandidate[];
  setActiveTab: (tab: TabId) => void;
  runAction: (label: string, fn: () => Promise<string | void>) => Promise<void>;
}) {
  const [pushTitle, setPushTitle] = useState("");
  const [pushUrl, setPushUrl] = useState("");
  const [pushCostCny, setPushCostCny] = useState("35");
  const [pushWeightG, setPushWeightG] = useState("600");
  const [pushSizes, setPushSizes] = useState("36,37,38,39,40,41,42,43");
  const [newSupplierName, setNewSupplierName] = useState("");
  const [newSupplierUrl, setNewSupplierUrl] = useState("");

  return (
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
            <input value={pushTitle} onChange={(e) => setPushTitle(e.target.value)} placeholder="例如：Burgundy Pointed Toe Bow Kitten Heel Sandals" className="rounded border px-3 py-2" style={{ borderColor: "var(--border-default)" }} />
          </label>
          <label className="grid gap-1">
            <span className="font-medium" style={{ color: "var(--text-secondary)" }}>1688 商品链接</span>
            <input value={pushUrl} onChange={(e) => setPushUrl(e.target.value)} placeholder="https://detail.1688.com/offer/..." className="rounded border px-3 py-2" style={{ borderColor: "var(--border-default)" }} />
          </label>
          <div className="grid grid-cols-3 gap-2">
            <label className="grid gap-1">
              <span className="font-medium" style={{ color: "var(--text-secondary)" }}>拿货价（元）</span>
              <input value={pushCostCny} onChange={(e) => setPushCostCny(e.target.value)} placeholder="35" className="rounded border px-2.5 py-1.5" style={{ borderColor: "var(--border-default)" }} />
            </label>
            <label className="grid gap-1">
              <span className="font-medium" style={{ color: "var(--text-secondary)" }}>单双重量（克）</span>
              <input value={pushWeightG} onChange={(e) => setPushWeightG(e.target.value)} placeholder="600" className="rounded border px-2.5 py-1.5" style={{ borderColor: "var(--border-default)" }} />
            </label>
            <label className="grid gap-1">
              <span className="font-medium" style={{ color: "var(--text-secondary)" }}>尺码段（逗号分隔）</span>
              <input value={pushSizes} onChange={(e) => setPushSizes(e.target.value)} placeholder="36,37,38,39,40,41,42,43" className="rounded border px-2.5 py-1.5" style={{ borderColor: "var(--border-default)" }} />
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
            <input value={newSupplierName} onChange={(e) => setNewSupplierName(e.target.value)} placeholder="工厂名称" className="flex-1 rounded border px-2.5 py-1.5" style={{ borderColor: "var(--border-default)" }} />
            <input value={newSupplierUrl} onChange={(e) => setNewSupplierUrl(e.target.value)} placeholder="1688 店铺主页链接" className="flex-1 rounded border px-2.5 py-1.5" style={{ borderColor: "var(--border-default)" }} />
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
                <span><strong>{s.supplierName}</strong> · {s.supplierUrl}</span>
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
                  <span className="rounded px-2 py-0.5 font-semibold" style={toneStyle(sigMeta.tone)}>{sigMeta.label}</span>
                </div>
                {item.latestReason && <p className="mt-1 text-[11px]" style={{ color: "var(--text-muted)" }}>{item.latestReason}</p>}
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
  );
}

export function RadarWatchlistTab({
  packId,
  busy,
  timeline,
  runAction,
}: {
  packId: string;
  busy: boolean;
  timeline: TimelineCandidate[];
  runAction: (label: string, fn: () => Promise<string | void>) => Promise<void>;
}) {
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}>
        <div>
          <h2 className="text-sm font-bold" style={{ color: "var(--text-primary)" }}>竞品盯盘预警（价格与评论变化监控）</h2>
          <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
            在自动选品审核池点击「加入雷达盯盘」的竞品会集中在这里；支持随时手动巡检或在规则页开启后台定时巡检。
          </p>
        </div>
        <button
          type="button"
          disabled={busy || timeline.length === 0}
          onClick={() =>
            void runAction("已完成盯盘竞品巡检。", async () => {
              const res = await radarApi<{
                checkedCount: number;
                openingAlerts: number;
                closingWarnings: number;
                errors: number;
              }>("watchlist/inspect", {
                method: "POST",
                body: JSON.stringify({ strategyPackId: packId }),
              });
              return `已完成巡检：核对 ${res.checkedCount} 款竞品（窗口打开预警 ${res.openingAlerts}、窗口收紧提醒 ${res.closingWarnings}${res.errors > 0 ? `、失败 ${res.errors}` : ""}）。`;
            })
          }
          className="rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-40"
          style={{ background: "var(--accent-primary)" }}
        >
          立即巡检最新价格与评论
        </button>
      </div>

      {timeline.length === 0 ? (
        <div className="rounded-xl border p-8 text-center text-sm" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)", color: "var(--text-subtle)" }}>
          目前还没有盯盘竞品。你可以前往「自动选品审核池」，对想持续观察价格和评论走势的款式点击「加入雷达盯盘」。
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {timeline.map((item) => {
            const sigMeta = TIMELINE_SIGNAL_META[item.latestSignal] ?? { label: "暂无明显变化", tone: "muted" as BadgeTone };
            return (
              <div key={item.candidateId} className="rounded-xl border p-4 text-xs" style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-sm" style={{ color: "var(--text-primary)" }}>{item.title}</span>
                  <span className="shrink-0 rounded px-2 py-0.5 font-semibold" style={toneStyle(sigMeta.tone)}>{sigMeta.label}</span>
                </div>
                {item.latestReason && <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>{item.latestReason}</p>}
                <div className="mt-3 space-y-1 border-t pt-2" style={{ borderColor: "var(--border-cell)" }}>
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
          })}
        </div>
      )}
    </section>
  );
}
