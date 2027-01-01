"use client";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { ForwarderDirectory } from "@/lib/product-selection-types";
import type { ManagedStore } from "@/lib/store-service-client";
import type { AutoSelectionWorkspaceState } from "./use-auto-selection-workspace";
import { TaskLauncherTrackInputs } from "./task-launcher-track-inputs";
import { TaskLauncherParamsGrid } from "./task-launcher-params-grid";

export function TaskLauncherPanel({
  forwarders,
  stores,
  state,
}: {
  forwarders: ForwarderDirectory | null;
  stores: ManagedStore[];
  state: AutoSelectionWorkspaceState;
}) {
  const {
    strategyPacks,
    activeStrategyPack,
    channelOptions,
    runs,
    discoveryTrack,
    selectedChannels,
    setSelectedChannels,
    includeMarketRanking,
    setIncludeMarketRanking,
    showAdvanced,
    setShowAdvanced,
    selectedStoreId,
    setSelectedStoreId,
    maxCompetitors,
    setMaxCompetitors,
    startingRun,
    setShowLauncher,
    handleStrategyChange,
    startAutoRun,
  } = state;

  return (
      <Card className="p-5 space-y-4 border-stone-300">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">新建自动选品任务</h2>
            <p className="text-xs text-[var(--text-secondary)]">
              选择抓取来源（平台新品/促销品/热销排行/关键词/CSV）并启动任务，启动后自动收起并展示 4 阶段实时进度。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setShowAdvanced((v) => !v)}
            >
              {showAdvanced ? "收起高级筛选与更多来源" : "高级筛选与更多来源"}
            </Button>
            {runs.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setShowLauncher(false)}
              >
                收起
              </Button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs">
          <label className="flex items-center gap-2">
            <span className="font-medium text-[var(--text-primary)]">品类策略包</span>
            <select
              aria-label="选择品类策略包"
              value={activeStrategyPack.id}
              onChange={(e) => void handleStrategyChange(e.target.value)}
              className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs font-medium"
            >
              {strategyPacks.map((pack) => (
                <option key={pack.id} value={pack.id}>
                  {pack.displayName} ({pack.categoryCode})
                </option>
              ))}
            </select>
          </label>
          <span className="text-[var(--text-secondary)]">
            {activeStrategyPack.categoryScope?.searchAnchorTerm
              ? `搜索锚点：${activeStrategyPack.categoryScope.searchAnchorTerm}`
              : "未配置搜索锚点"}
          </span>
        </div>

        {discoveryTrack === "platform_channels" && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {channelOptions.slice(0, 2).map((option) => {
                const checked = selectedChannels.includes(option.id);
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      setSelectedChannels((prev) =>
                        prev.includes(option.id)
                          ? prev.filter((id) => id !== option.id)
                          : [...prev, option.id],
                      );
                    }}
                    className={`flex items-start gap-3 rounded-lg border p-3.5 text-left transition ${
                      checked
                        ? "border-stone-900 bg-stone-50 shadow-xs"
                        : "border-[var(--border)] hover:bg-[var(--bg-subtle)]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      readOnly
                      className="mt-1 h-4 w-4 accent-stone-900"
                    />
                    <div>
                      <div className="text-sm font-semibold text-[var(--text-primary)]">{option.label}</div>
                      <div className="mt-0.5 text-xs text-[var(--text-secondary)]">{option.description}</div>
                    </div>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setIncludeMarketRanking((v) => !v)}
                className={`flex items-start gap-3 rounded-lg border p-3.5 text-left transition ${
                  includeMarketRanking
                    ? "border-stone-900 bg-stone-50 shadow-xs"
                    : "border-[var(--border)] hover:bg-[var(--bg-subtle)]"
                }`}
              >
                <input
                  type="checkbox"
                  checked={includeMarketRanking}
                  readOnly
                  className="mt-1 h-4 w-4 accent-stone-900"
                />
                <div>
                  <div className="text-sm font-semibold text-[var(--text-primary)]">热销排行（市场分析）</div>
                  <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    商家后台「热销排行 · {activeStrategyPack.displayName}」，优先复用快照价格，零前台风控
                  </div>
                </div>
              </button>

              {channelOptions.slice(2).map((option) => {
                const checked = selectedChannels.includes(option.id);
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      setSelectedChannels((prev) =>
                        prev.includes(option.id)
                          ? prev.filter((id) => id !== option.id)
                          : [...prev, option.id],
                      );
                    }}
                    className={`flex items-start gap-3 rounded-lg border p-3.5 text-left transition ${
                      checked
                        ? "border-stone-900 bg-stone-50 shadow-xs"
                        : "border-[var(--border)] hover:bg-[var(--bg-subtle)]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      readOnly
                      className="mt-1 h-4 w-4 accent-stone-900"
                    />
                    <div>
                      <div className="text-sm font-semibold text-[var(--text-primary)]">{option.label}</div>
                      <div className="mt-0.5 text-xs text-[var(--text-secondary)]">{option.description}</div>
                    </div>
                  </button>
                );
              })}
            </div>
            {includeMarketRanking && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
                <span>市场分析店铺：</span>
                {stores.length > 0 ? (
                  <select
                    value={selectedStoreId}
                    onChange={(e) => setSelectedStoreId(e.target.value)}
                    className="h-7 rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs text-[var(--text-primary)]"
                  >
                    {stores.map((s) => (
                      <option key={s.storeId} value={s.storeId}>
                        {s.name} ({s.platformStoreId})
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-amber-700">暂无已绑定紫鸟 SHEIN 店铺，请先在店铺管理绑定或取消勾选此项。</span>
                )}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[var(--text-secondary)]">{state.dailyShoes ? "全店每日目标" : "本批数量："}</span>
            {(state.dailyShoes ? [10, 15, 20] : [20, 30, 50]).map((count) => (
              <Button
                key={count}
                type="button"
                size="sm"
                variant={(state.dailyShoes ? state.boards.target : maxCompetitors) === count ? "default" : "outline"}
                onClick={() => state.dailyShoes ? state.setBoards({ ...state.boards, target: count }) : setMaxCompetitors(count)}
              >
                {count} 款
              </Button>
            ))}
          </div>
          <Button type="button" onClick={() => void startAutoRun()} disabled={startingRun}>
            {startingRun ? "正在启动..." : "一键开始自动选品"}
          </Button>
        </div>

        {showAdvanced && (
          <div className="space-y-4 border-t border-[var(--border)] pt-4">

            <TaskLauncherTrackInputs stores={stores} state={state} />
            <TaskLauncherParamsGrid forwarders={forwarders} state={state} />
          </div>
        )}
      </Card>
  );
}
