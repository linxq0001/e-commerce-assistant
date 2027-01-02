"use client";

import { ShoeBoards } from "./shoe-market";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { AutoSelectionKeywordEntry } from "@/lib/auto-selection-types";
import type { ManagedStore } from "@/lib/store-service-client";
import type { AutoSelectionWorkspaceState } from "./use-auto-selection-workspace";

export function TaskLauncherTrackInputs({
  stores,
  state,
}: {
  stores: ManagedStore[];
  state: AutoSelectionWorkspaceState;
}) {
  const {
    activeStrategyPack,
    keywordsOverview,
    discoveryTrack,
    setDiscoveryTrack,
    trendingFetchLimit,
    setTrendingFetchLimit,
    benchmarkPriceUsd,
    setBenchmarkPriceUsd,
    competitorCsvText,
    setCompetitorCsvText,
    sourceMode,
    setSourceMode,
    selectedStoreId,
    setSelectedStoreId,
    selectedKeywords,
    setSelectedKeywords,
    manualKeywordsText,
    setManualKeywordsText,
    refreshingKeywords,
    activeSnapshot,
    displayedKeywordList,
    refreshStoreKeywords,
  } = state;

  return (
    <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={discoveryTrack === "platform_channels" ? "default" : "outline"}
                  onClick={() => setDiscoveryTrack("platform_channels")}
                >
                  平台动态频道（新品/促销/热销）
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={discoveryTrack === "keyword_search" ? "default" : "outline"}
                  onClick={() => setDiscoveryTrack("keyword_search")}
                >
                  按关键词搜前台
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={discoveryTrack === "trending" ? "default" : "outline"}
                  onClick={() => setDiscoveryTrack("trending")}
                >
                  商家后台热销榜
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={discoveryTrack === "csv_import" ? "default" : "outline"}
                  onClick={() => setDiscoveryTrack("csv_import")}
                >
                  导入竞品 CSV
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={selectedStoreId}
                  onChange={(e) => setSelectedStoreId(e.target.value)}
                  className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                >
                  {stores.length === 0 ? (
                    <option value="">暂无已绑定店铺</option>
                  ) : (
                    stores.map((s) => (
                      <option key={s.storeId} value={s.storeId}>
                        {s.name} ({s.platformStoreId})
                      </option>
                    ))
                  )}
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void refreshStoreKeywords()}
                  disabled={refreshingKeywords || !selectedStoreId}
                >
                  {refreshingKeywords ? "正在从紫鸟同步..." : "同步市场热词"}
                </Button>
              </div>
            </div>

            {discoveryTrack === "trending" ? (
              <div className="rounded-md border border-emerald-200 bg-emerald-50/60 p-3 text-xs space-y-2">
                <div className="font-medium text-emerald-950">
                  读取已绑定紫鸟店铺的 SHEIN 商家后台「热销商品榜 ({activeStrategyPack.displayName})」。
                </div>
                {activeStrategyPack.categoryCode === "women_shoes" && (
                  <div className="space-y-2">
                    <label><input type="checkbox" checked={state.storeMarket} onChange={e=>state.setStoreMarket(e.target.checked)} /> 联动人气、增速和商品榜</label>
                    {state.storeMarket && <p>各榜需完整 200 名和相同日期，短榜请用 CSV。全店共享每日目标 <input type="number" className="w-16 border" min={10} max={20}
                      value={state.boards.target} onChange={e=>state.setBoards({...state.boards,target:Number(e.target.value)})}/> 款，每鞋型最多 4 款，覆盖本批数量，不启用定时任务。</p>}
                  </div>
                )}
                <div hidden={activeStrategyPack.categoryCode === "women_shoes" && state.storeMarket} className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2">
                    <span className="text-[var(--text-secondary)]">拉取榜单前</span>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={trendingFetchLimit}
                      onChange={(e) => setTrendingFetchLimit(Math.max(1, Math.min(200, Number(e.target.value) || 50)))}
                      className="h-8 w-20 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                    />
                    <span className="text-[var(--text-secondary)]">名商品（按策略包边界自动过滤）</span>
                  </label>
                  <label className="flex items-center gap-2">
                    <span className="text-[var(--text-secondary)]">对标参考售价 ($)</span>
                    <input
                      type="number"
                      min={1}
                      step="0.5"
                      value={benchmarkPriceUsd}
                      onChange={(e) => setBenchmarkPriceUsd(Math.max(1, Number(e.target.value) || 25))}
                      className="h-8 w-20 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                    />
                    <span className="text-[var(--text-secondary)]">（女鞋仅作前台价参考）</span>
                  </label>
                </div>
              </div>
            ) : discoveryTrack === "csv_import" ? (
              <div className="space-y-2 rounded-md border border-[var(--border)] p-3">
                {activeStrategyPack.categoryCode === "women_shoes" && <ShoeBoards state={state} />}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-[var(--text-secondary)]">
                    支持外部选品表格 CSV，必填列：`url, title, priceUsd, imageUrl`（女鞋可省略 priceUsd，可选 `reviews, keyword, productId`）。
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      type="file"
                      accept=".csv,text/csv"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        void file.text().then((text) => setCompetitorCsvText(text));
                      }}
                      className="text-xs"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setCompetitorCsvText(
                          [
                            "url,title,priceUsd,imageUrl,reviews,keyword",
                            "https://us.shein.com/Women-Mesh-Ballet-Flats-p-12345678.html,Women Mesh Ballet Flats,24.5,https://img.ltwebstatic.com/images3_pi/2026/01/01/sample.jpg,12,mesh ballet flats",
                          ].join("\n"),
                        )
                      }
                      className="underline text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      填入示例模板
                    </button>
                  </div>
                </div>
                <textarea
                  value={competitorCsvText}
                  onChange={(e) => setCompetitorCsvText(e.target.value)}
                  rows={4}
                  placeholder="粘贴 CSV 内容，或选择本地 .csv 文件..."
                  className="w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] p-2.5 font-mono text-xs"
                />
              </div>
            ) : discoveryTrack === "keyword_search" ? (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={sourceMode === "latest" ? "default" : "outline"}
                    onClick={() => setSourceMode("latest")}
                  >
                    店铺最新快照 ({keywordsOverview.latestSnapshot ? `${keywordsOverview.latestSnapshot.fastGrowing.length} 飙升` : "未同步"})
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={sourceMode === "csv" ? "default" : "outline"}
                    onClick={() => setSourceMode("csv")}
                  >
                    本地 CSV 词库 ({keywordsOverview.localCsvSnapshot ? `${keywordsOverview.localCsvSnapshot.fastGrowing.length} 飙升` : "无"})
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={sourceMode === "manual" ? "default" : "outline"}
                    onClick={() => setSourceMode("manual")}
                  >
                    手动输入关键词
                  </Button>
                </div>
                {sourceMode === "manual" ? (
                  <textarea
                    value={manualKeywordsText}
                    onChange={(e) => setManualKeywordsText(e.target.value)}
                    rows={3}
                    placeholder="每行或逗号分隔一个英文关键词，例如：&#10;mesh ballet flats&#10;kitten heel sandals"
                    className="w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] p-3 text-sm"
                  />
                ) : (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
                      <span>
                        已选 {Object.keys(selectedKeywords).length} 个关键词
                        {activeSnapshot ? ` · 统计周期：${activeSnapshot.statisticsPeriod}` : ""}
                      </span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const next: Record<string, AutoSelectionKeywordEntry> = {};
                            for (const item of displayedKeywordList.slice(0, 5)) next[item.keyword] = item;
                            setSelectedKeywords(next);
                          }}
                          className="underline hover:text-[var(--text-primary)]"
                        >
                          选中前 5 个飙升词
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedKeywords({})}
                          className="underline hover:text-[var(--text-primary)]"
                        >
                          清空选择
                        </button>
                      </div>
                    </div>
                    <div className="grid max-h-48 grid-cols-1 gap-2 overflow-y-auto rounded-md border border-[var(--border)] p-3 sm:grid-cols-2 lg:grid-cols-3">
                      {displayedKeywordList.length === 0 ? (
                        <p className="col-span-full text-sm text-[var(--text-secondary)]">
                          当前来源暂无词库，请先点击「同步市场热词」或切换其他词库。
                        </p>
                      ) : (
                        displayedKeywordList.map((entry) => {
                          const checked = Boolean(selectedKeywords[entry.keyword]);
                          return (
                            <label
                              key={`${entry.rankingType}:${entry.keyword}`}
                              className={`flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-2 text-xs ${
                                checked ? "border-stone-900 bg-stone-50" : "border-[var(--border)]"
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  setSelectedKeywords((prev) => {
                                    const next = { ...prev };
                                    if (e.target.checked) next[entry.keyword] = entry;
                                    else delete next[entry.keyword];
                                    return next;
                                  });
                                }}
                                className="mt-0.5"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                                  <span className="truncate">{entry.keyword}</span>
                                  <StatusBadge tone={entry.rankingType === "fast_growing" ? "info" : "neutral"}>
                                    {entry.rankingType === "fast_growing" ? "飙升" : "热搜"} #{entry.rank}
                                  </StatusBadge>
                                </div>
                                <div className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)]">
                                  {entry.translation || "-"} · 热度 {entry.searchPopularity} · 增速 {entry.searchGrowthRate}
                                </div>
                              </div>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            ) : null}

    </>
  );
}
