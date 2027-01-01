"use client";

import { ForwarderSelect } from "@/components/product-selection-evaluation";
import type { ForwarderDirectory } from "@/lib/product-selection-types";
import type { AutoSelectionWorkspaceState } from "./use-auto-selection-workspace";

export function TaskLauncherParamsGrid({
  forwarders,
  state,
}: {
  forwarders: ForwarderDirectory | null;
  state: AutoSelectionWorkspaceState;
}) {
  const {
    activeStrategyPack,
    bypassCache,
    setBypassCache,
    enableVlmReview,
    setEnableVlmReview,
    sort,
    setSort,
    minReviewCount,
    setMinReviewCount,
    maxReviewCount,
    setMaxReviewCount,
    minSalesCount,
    setMinSalesCount,
    maxSalesCount,
    setMaxSalesCount,
    maxListingAgeDays,
    setMaxListingAgeDays,
    minPriceUsd,
    setMinPriceUsd,
    maxPriceUsd,
    setMaxPriceUsd,
    maxCompetitors,
    setMaxCompetitors,
    perKeywordLimit,
    setPerKeywordLimit,
    imageSearchLimit,
    setImageSearchLimit,
    maxMoq,
    setMaxMoq,
    forwarderId,
    setForwarderId,
    scheduleEnabled,
    setScheduleEnabled,
    scheduleCron,
    setScheduleCron,
  } = state;
  const shoes = activeStrategyPack.categoryCode === "women_shoes";

  return (
    <>
            <div className="grid grid-cols-2 gap-3 pt-1 sm:grid-cols-4 lg:grid-cols-8">
              <label className="text-xs space-y-1">
                <span className="text-[var(--text-secondary)]">前台排序</span>
                <select
                  value={sort}
                  onChange={(e) => {
                    const nextSort = e.target.value === "recommend" ? "recommend" : "newest";
                    setSort(nextSort);
                    if (nextSort === "newest" && minReviewCount === 5) {
                      setMinReviewCount(0);
                    } else if (nextSort === "recommend" && minReviewCount === 0) {
                      setMinReviewCount(5);
                    }
                  }}
                  className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                >
                  <option value="newest">最新上架</option>
                  <option value="recommend">综合推荐</option>
                </select>
              </label>
              {activeStrategyPack.categoryCode !== "women_bags" && (<>
                <label className="text-xs space-y-1">
                  <span className="text-[var(--text-secondary)]">新品评论上限</span>
                  <input
                    type="number"
                    value={maxReviewCount}
                    onChange={(e) => setMaxReviewCount(Number(e.target.value) || 0)}
                    className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                  />
                </label>
                {shoes ? <p className="col-span-2 text-xs">前台价仅供参考。报价按综合成本加价 10% 后反推 65 折，不计运补。</p> : <>
                <label className="text-xs space-y-1">
                  <span className="text-[var(--text-secondary)]">最低价 ($)</span>
                  <input
                    type="number"
                    value={minPriceUsd}
                    onChange={(e) => setMinPriceUsd(Number(e.target.value) || 0)}
                    className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                  />
                </label>
                <label className="text-xs space-y-1">
                  <span className="text-[var(--text-secondary)]">最高价 ($)</span>
                  <input
                    type="number"
                    value={maxPriceUsd}
                    onChange={(e) => setMaxPriceUsd(Number(e.target.value) || 0)}
                    className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                  />
                </label>
                </>}
              </>)}
              <label className="text-xs space-y-1">
                <span className="text-[var(--text-secondary)]">单批竞品上限</span>
                <input
                  type="number"
                  disabled={state.dailyShoes}
                  value={state.dailyShoes ? state.boards.target : maxCompetitors}
                  onChange={(e) => setMaxCompetitors(Number(e.target.value) || 1)}
                  className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
              </label>
              <label className="text-xs space-y-1">
                <span className="text-[var(--text-secondary)]">每频道/词抓数</span>
                <input
                  type="number"
                  value={perKeywordLimit}
                  onChange={(e) => setPerKeywordLimit(Number(e.target.value) || 1)}
                  className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
              </label>
              <label className="text-xs space-y-1">
                <span className="text-[var(--text-secondary)]">起批量上限</span>
                <input
                  type="number"
                  disabled={shoes}
                  value={shoes ? 1 : maxMoq}
                  onChange={(e) => setMaxMoq(Number(e.target.value) || 1)}
                  className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
              </label>
              <label className="text-xs space-y-1">
                <span className="text-[var(--text-secondary)]">1688 搜图数</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={imageSearchLimit}
                  onChange={(e) => setImageSearchLimit(Number(e.target.value) || 1)}
                  className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs">
              <div className="w-56">
                <ForwarderSelect
                  directory={forwarders}
                  value={forwarderId}
                  onChange={(e) => setForwarderId(e.target.value)}
                  className="h-8 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                />
              </div>
              <label className="flex items-center gap-1.5 text-[var(--text-secondary)]" title="仅当页面展示销量时按此区间过滤；填 0 表示不限">
                <span>销量大于</span>
                <input
                  type="number"
                  min={0}
                  value={minSalesCount}
                  onChange={(e) => setMinSalesCount(Math.max(0, Number(e.target.value) || 0))}
                  className="h-8 w-20 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
              </label>
              <label className="flex items-center gap-1.5 text-[var(--text-secondary)]" title="仅当页面展示销量时按此区间过滤；填 0 表示不限">
                <span>销量小于</span>
                <input
                  type="number"
                  min={0}
                  value={maxSalesCount}
                  onChange={(e) => setMaxSalesCount(Math.max(0, Number(e.target.value) || 0))}
                  className="h-8 w-20 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
              </label>
              <label className="flex items-center gap-1.5 text-[var(--text-secondary)]" title="页面未展示销量时，至少需要达到此评价数才入池（避免 0 评 0 销款）；填 0 表示不限">
                <span>无销量时评价 ≥</span>
                <input
                  type="number"
                  min={0}
                  value={minReviewCount}
                  onChange={(e) => setMinReviewCount(Math.max(0, Number(e.target.value) || 0))}
                  className="h-8 w-16 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
                {sort === "newest" && minReviewCount > 1 && (
                  <span className="text-[11px] text-amber-700">最新上架多为 0 评论，建议设 0~1</span>
                )}
              </label>
              <label className="flex items-center gap-1.5 text-[var(--text-secondary)]" title="若抓到上架时间，过滤超过该天数的老款；抓不到不误杀，填 0 表示不限">
                <span>上架 ≤</span>
                <input
                  type="number"
                  min={0}
                  value={maxListingAgeDays}
                  onChange={(e) => setMaxListingAgeDays(Math.max(0, Number(e.target.value) || 0))}
                  className="h-8 w-16 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
                <span>天</span>
              </label>
              <label className="flex items-center gap-2 text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={enableVlmReview}
                  onChange={(e) => setEnableVlmReview(e.target.checked)}
                />
                <span>启用 VLM 视觉对比与侵权复检（仅对通过硬门槛的款调用）</span>
              </label>
              <label className="flex items-center gap-2 text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={bypassCache}
                  onChange={(e) => setBypassCache(e.target.checked)}
                />
                <span>跳过缓存强制抓最新</span>
              </label>
              <label className="flex items-center gap-2 text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  disabled={state.dailyShoes}
                  checked={!state.dailyShoes && scheduleEnabled}
                  onChange={(e) => setScheduleEnabled(e.target.checked)}
                />
                <span>启用定时自动跑批</span>
              </label>
              {!state.dailyShoes && scheduleEnabled && (
                <select
                  aria-label="定时跑批频率"
                  value={scheduleCron}
                  onChange={(e) => setScheduleCron(e.target.value)}
                  className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                >
                  <option value="0 9 * * *">每天 09:00</option>
                  <option value="0 8,20 * * *">每天 08:00 / 20:00</option>
                  <option value="0 9 * * 1,3,5">每周一/三/五 09:00</option>
                  <option value="0 9 * * 1">每周一 09:00</option>
                </select>
              )}
            </div>

    </>
  );
}
