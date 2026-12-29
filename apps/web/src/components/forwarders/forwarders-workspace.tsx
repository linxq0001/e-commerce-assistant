"use client";

import {
  CheckCircle2,
  Pencil,
  Plus,
  Power,
  PowerOff,
  Scale,
  Search,
  Star,
  TrendingDown,
  Truck,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertBanner } from "@/components/ui/alert-banner";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageShell } from "@/components/ui/page-shell";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { ForwarderDirectory } from "@/lib/product-selection-types";
import { cn } from "@/lib/utils";
import {
  DEFAULT_PREVIEW_WEIGHT_KG,
  estimateShipmentCostCny,
  fixedFeeTotalCny,
  formatCny,
  formatForwarderTimestamp,
  formatSignedCnyDelta,
  PRESET_WEIGHTS_KG,
  sortForwardersForComparison,
  type ForwarderItem,
} from "./forwarder-pricing-helpers";
import { ForwarderQuoteDialog } from "./forwarder-quote-dialog";

type StatusFilter = "all" | "enabled" | "disabled";

export function ForwardersWorkspace({
  directory,
  notice,
  error,
}: {
  directory: ForwarderDirectory | null;
  notice?: string;
  error?: string;
}) {
  const router = useRouter();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [weightInput, setWeightInput] = useState(String(DEFAULT_PREVIEW_WEIGHT_KG));
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ForwarderItem | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const previewWeightKg = useMemo(() => {
    const parsed = Number(weightInput);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_PREVIEW_WEIGHT_KG;
  }, [weightInput]);

  const items = useMemo(() => directory?.items ?? [], [directory]);
  const enabledItems = useMemo(() => items.filter((item) => item.enabled), [items]);
  const disabledCount = items.length - enabledItems.length;

  const primaryForwarder = useMemo(
    () => items.find((item) => item.isPrimary) ?? null,
    [items],
  );

  const primaryEstimatedCost = primaryForwarder
    ? estimateShipmentCostCny(primaryForwarder, previewWeightKg)
    : null;

  const bestEnabled = useMemo(() => {
    if (enabledItems.length === 0) return null;
    let best = enabledItems[0]!;
    let bestCost = estimateShipmentCostCny(best, previewWeightKg);
    for (const candidate of enabledItems.slice(1)) {
      const cost = estimateShipmentCostCny(candidate, previewWeightKg);
      if (cost < bestCost) {
        best = candidate;
        bestCost = cost;
      }
    }
    return { item: best, cost: bestCost };
  }, [enabledItems, previewWeightKg]);

  const freightRange = useMemo(() => {
    if (enabledItems.length === 0) return null;
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const item of enabledItems) {
      if (item.internationalFreightCnyPerKg < min) min = item.internationalFreightCnyPerKg;
      if (item.internationalFreightCnyPerKg > max) max = item.internationalFreightCnyPerKg;
    }
    return { min, max };
  }, [enabledItems]);

  const visibleItems = useMemo(() => {
    const keyword = searchQuery.trim().toLowerCase();
    const filtered = items.filter((item) => {
      if (statusFilter === "enabled" && !item.enabled) return false;
      if (statusFilter === "disabled" && item.enabled) return false;
      if (keyword && !item.name.toLowerCase().includes(keyword)) return false;
      return true;
    });
    return sortForwardersForComparison(filtered, previewWeightKg);
  }, [items, previewWeightKg, searchQuery, statusFilter]);

  function openCreateDialog() {
    setEditingItem(null);
    setDialogOpen(true);
  }

  function openEditDialog(item: ForwarderItem) {
    setEditingItem(item);
    setDialogOpen(true);
  }

  async function handleSetPrimary(item: ForwarderItem) {
    setBusyKey(`primary:${item.forwarderId}`);
    try {
      const res = await fetch("/api/selection/primary-forwarder", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ forwarderId: item.forwarderId }),
      });
      const body = (await res.json().catch(() => null)) as { detail?: string } | null;
      if (!res.ok) {
        toast.error(body?.detail ?? "设置主货代失败。");
        return;
      }
      toast.success(`已将「${item.name}」设为主货代，关联选品成本将同步重算`);
      router.refresh();
    } catch {
      toast.error("请求失败，请稍后重试。");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleEnabled(item: ForwarderItem) {
    if (item.isPrimary) return;
    const nextEnabled = !item.enabled;
    setBusyKey(`toggle:${item.forwarderId}`);
    try {
      const res = await fetch(`/api/selection/forwarders/${encodeURIComponent(item.forwarderId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      const body = (await res.json().catch(() => null)) as { detail?: string } | null;
      if (!res.ok) {
        toast.error(body?.detail ?? (nextEnabled ? "启用货代失败。" : "停用货代失败。"));
        return;
      }
      toast.success(nextEnabled ? `已启用「${item.name}」` : `已停用「${item.name}」`);
      router.refresh();
    } catch {
      toast.error("请求失败，请稍后重试。");
    } finally {
      setBusyKey(null);
    }
  }

  const banners = (
    <>
      {notice ? <AlertBanner tone="success">{notice}</AlertBanner> : null}
      {error ? <AlertBanner tone="danger">{error}</AlertBanner> : null}
      {!directory ? (
        <AlertBanner tone="danger">
          暂时读不到货代目录，请确认选品服务已启动后再刷新本页。
        </AlertBanner>
      ) : null}
    </>
  );

  const weightLabel = Number(previewWeightKg.toFixed(2));
  const savingsVsPrimary =
    bestEnabled && primaryEstimatedCost !== null
      ? primaryEstimatedCost - bestEnabled.cost
      : 0;

  return (
    <PageShell
      width="wide"
      eyebrow="基础与系统"
      title="货代报价"
      description="统一维护货代四项费用、主货代基准与按重量试算比价；改价后已入选商品将自动重算成本与建议价。"
      actions={
        <Button variant="primary" size="sm" type="button" onClick={openCreateDialog} disabled={!directory}>
          <Plus className="size-4" aria-hidden="true" />
          新建货代
        </Button>
      }
      banner={notice || error || !directory ? banners : undefined}
    >
      {directory ? (
        <div className="space-y-4">
          {/* 顶部 KPI 概览 */}
          <section aria-label="货代报价概览" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Card className="p-4">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-muted)]">
                <span>当前主货代</span>
                <span className="inline-flex size-7 items-center justify-center rounded-lg bg-[var(--status-warning-bg)] text-[var(--status-warning-text)]">
                  <Star className="size-3.5 fill-current" aria-hidden="true" />
                </span>
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="truncate text-lg font-semibold text-[var(--text-primary)]">
                  {primaryForwarder ? primaryForwarder.name : "未设置"}
                </span>
              </div>
              <p className="mt-1 font-mono text-xs text-[var(--text-secondary)] tabular-nums">
                {primaryForwarder && primaryEstimatedCost !== null
                  ? `${weightLabel}kg 预估 ${formatCny(primaryEstimatedCost)} · ${formatCny(primaryForwarder.internationalFreightCnyPerKg)}/kg`
                  : "请从下方卡片选择一家启用货代设为主货代"}
              </p>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-muted)]">
                <span>货代目录规模</span>
                <span className="inline-flex size-7 items-center justify-center rounded-lg bg-[var(--accent-brand-soft)] text-[var(--accent-brand)]">
                  <Truck className="size-3.5" aria-hidden="true" />
                </span>
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-mono text-lg font-semibold text-[var(--text-primary)] tabular-nums">
                  {items.length} 家
                </span>
                <StatusBadge tone="success" className="px-2 py-0 text-xs">
                  {enabledItems.length} 启用
                </StatusBadge>
              </div>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                {disabledCount > 0 ? `${disabledCount} 家已停用，不参与选品自动比价` : "全部货代均处于启用比价状态"}
              </p>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-muted)]">
                <span>{weightLabel}kg 最低预估</span>
                <span className="inline-flex size-7 items-center justify-center rounded-lg bg-[var(--status-success-bg)] text-[var(--status-success-text)]">
                  <TrendingDown className="size-3.5" aria-hidden="true" />
                </span>
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-mono text-lg font-semibold text-[var(--text-primary)] tabular-nums">
                  {bestEnabled ? formatCny(bestEnabled.cost) : "—"}
                </span>
                {bestEnabled ? (
                  <span className="truncate text-xs font-medium text-[var(--text-secondary)]">
                    {bestEnabled.item.name}
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                {!bestEnabled
                  ? "暂无启用货代"
                  : savingsVsPrimary >= 0.01
                    ? `较主货代每票可省 ${formatCny(savingsVsPrimary)}`
                    : "主货代即为当前重量最低成本"}
              </p>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-muted)]">
                <span>国际运费单价区间</span>
                <span className="inline-flex size-7 items-center justify-center rounded-lg bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <Scale className="size-3.5" aria-hidden="true" />
                </span>
              </div>
              <div className="mt-2 font-mono text-lg font-semibold text-[var(--text-primary)] tabular-nums">
                {freightRange
                  ? freightRange.min === freightRange.max
                    ? `${formatCny(freightRange.min)}/kg`
                    : `${formatCny(freightRange.min)} ~ ${formatCny(freightRange.max)}`
                  : "—"}
              </div>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                {freightRange && freightRange.max > freightRange.min
                  ? `极差 ${formatCny(freightRange.max - freightRange.min)}/kg（仅统计启用货代）`
                  : "仅统计当前启用中的货代报价"}
              </p>
            </Card>
          </section>

          {/* 筛选与试算重量工具栏 */}
          <Card className="px-4 py-3">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-2.5">
                <SegmentedControl
                  ariaLabel="按货代状态筛选"
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={[
                    ["all", `全部 (${items.length})`],
                    ["enabled", `启用中 (${enabledItems.length})`],
                    ["disabled", `已停用 (${disabledCount})`],
                  ]}
                />
                <div className="relative min-w-[200px] flex-1 sm:flex-initial">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索货代名称…"
                    aria-label="搜索货代名称"
                    className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] pr-3 pl-8 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-subtle)] focus:border-[var(--border-focus)] focus:outline-none sm:w-52"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                  <Scale className="size-3.5 text-[var(--text-muted)]" aria-hidden="true" />
                  试算重量
                </span>
                <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-0.5">
                  {PRESET_WEIGHTS_KG.map((preset) => {
                    const active = Math.abs(previewWeightKg - preset) < 0.001;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setWeightInput(String(preset))}
                        className={cn(
                          "rounded-md px-2 py-1 font-mono text-xs font-medium transition-colors",
                          active
                            ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                        )}
                      >
                        {preset}kg
                      </button>
                    );
                  })}
                </div>
                <div className="relative w-24">
                  <input
                    type="number"
                    step="0.05"
                    min="0.05"
                    max="30"
                    value={weightInput}
                    onChange={(e) => setWeightInput(e.target.value)}
                    aria-label="自定义试算重量（公斤）"
                    className="h-8 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] pr-7 pl-2.5 font-mono text-xs text-[var(--text-primary)] tabular-nums"
                  />
                  <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-[11px] text-[var(--text-muted)]">
                    kg
                  </span>
                </div>
              </div>
            </div>
          </Card>

          {/* 货代卡片网格 */}
          {visibleItems.length === 0 ? (
            <EmptyState
              title={items.length === 0 ? "还没有配置任何货代" : "没有符合筛选条件的货代"}
              description={
                items.length === 0
                  ? "先新建一家货代并录入四项核心费用，即可开始选品成本核算与比价。"
                  : "尝试清空搜索词或切换状态筛选。"
              }
              action={
                items.length === 0 ? (
                  <Button variant="primary" size="sm" type="button" onClick={openCreateDialog}>
                    <Plus className="size-4" aria-hidden="true" />
                    新建货代
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    onClick={() => {
                      setStatusFilter("all");
                      setSearchQuery("");
                    }}
                  >
                    重置筛选
                  </Button>
                )
              }
            />
          ) : (
            <section
              aria-label="货代报价卡片列表"
              className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"
            >
              {visibleItems.map((item) => {
                const fixedFee = fixedFeeTotalCny(item);
                const weightFreight = item.internationalFreightCnyPerKg * previewWeightKg;
                const estimated = estimateShipmentCostCny(item, previewWeightKg);
                const deltaVsPrimary =
                  primaryEstimatedCost !== null ? estimated - primaryEstimatedCost : null;
                const isBest =
                  item.enabled
                  && bestEnabled !== null
                  && enabledItems.length > 1
                  && Math.abs(estimated - bestEnabled.cost) < 0.005;
                const updatedLabel = formatForwarderTimestamp(item.updatedAt);
                const isSettingPrimary = busyKey === `primary:${item.forwarderId}`;
                const isToggling = busyKey === `toggle:${item.forwarderId}`;

                return (
                  <Card
                    key={item.forwarderId}
                    className={cn(
                      "flex flex-col overflow-hidden transition-shadow hover:shadow-md",
                      item.isPrimary && "border-[var(--accent-brand)]/45 ring-1 ring-[var(--accent-brand)]/15",
                      !item.enabled && "bg-[var(--bg-subtle)]/35 opacity-80",
                    )}
                  >
                    {/* 卡片头部：名称、身份与状态 */}
                    <div
                      className={cn(
                        "flex items-start justify-between gap-3 border-b border-[var(--border-default)] px-5 py-4",
                        item.isPrimary && "bg-[var(--accent-brand-soft)]/45",
                      )}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="truncate text-base font-semibold tracking-tight text-[var(--text-primary)]">
                            {item.name}
                          </h2>
                          {item.isPrimary ? (
                            <StatusBadge tone="warning" className="gap-1 px-2 py-0 text-xs">
                              <Star className="size-3 fill-current" aria-hidden="true" />
                              主货代
                            </StatusBadge>
                          ) : null}
                          {isBest ? (
                            <StatusBadge tone="success" className="px-2 py-0 text-xs">
                              当前最省
                            </StatusBadge>
                          ) : null}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[var(--text-muted)]">
                          {item.enabled ? (
                            <span className="inline-flex items-center gap-1 text-[var(--status-success-text)]">
                              <CheckCircle2 className="size-3" aria-hidden="true" />
                              启用中
                            </span>
                          ) : (
                            <StatusBadge tone="neutral" className="px-2 py-0 text-[11px]">
                              已停用
                            </StatusBadge>
                          )}
                          {updatedLabel ? <span>更新于 {updatedLabel}</span> : null}
                        </div>
                      </div>
                    </div>

                    {/* 卡片主体：预估总运费 + 四项报价网格 */}
                    <div className="flex flex-1 flex-col gap-4 p-5">
                      <div className="flex items-end justify-between gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/60 px-3.5 py-3">
                        <div>
                          <div className="text-xs font-medium text-[var(--text-muted)]">
                            预估运费（{weightLabel}kg）
                          </div>
                          <div className="mt-0.5 font-mono text-2xl font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
                            {formatCny(estimated)}
                          </div>
                        </div>
                        <div className="text-right">
                          {item.isPrimary ? (
                            <span className="inline-flex rounded-md bg-[var(--bg-surface)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)] ring-1 ring-[var(--border-default)]">
                              基准报价
                            </span>
                          ) : deltaVsPrimary !== null ? (
                            <span
                              className={cn(
                                "inline-flex rounded-md px-2 py-0.5 font-mono text-xs font-medium tabular-nums",
                                deltaVsPrimary < -0.005
                                  ? "bg-[var(--status-success-bg)] text-[var(--status-success-text)]"
                                  : "bg-[var(--bg-surface)] text-[var(--text-secondary)] ring-1 ring-[var(--border-default)]",
                              )}
                            >
                              {Math.abs(deltaVsPrimary) < 0.005
                                ? "与主货代持平"
                                : `较主货代 ${formatSignedCnyDelta(deltaVsPrimary)}`}
                            </span>
                          ) : null}
                          <div className="mt-1 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                            运费 {formatCny(weightFreight)} + 固定 {formatCny(fixedFee)}
                          </div>
                        </div>
                      </div>

                      <dl className="grid grid-cols-2 gap-2.5">
                        <div className="rounded-lg border border-[var(--border-cell)] bg-[var(--bg-canvas)] px-3 py-2">
                          <dt className="text-[11px] text-[var(--text-muted)]">国际物流费（元/公斤）</dt>
                          <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)] tabular-nums">
                            {formatCny(item.internationalFreightCnyPerKg)}
                            <span className="ml-0.5 text-[11px] font-normal text-[var(--text-muted)]">/kg</span>
                          </dd>
                        </div>

                        <div className="rounded-lg border border-[var(--border-cell)] bg-[var(--bg-canvas)] px-3 py-2">
                          <dt className="text-[11px] text-[var(--text-muted)]">尾程费（元/票）</dt>
                          <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)] tabular-nums">
                            {formatCny(item.lastMileFeeCny)}
                          </dd>
                        </div>

                        <div className="rounded-lg border border-[var(--border-cell)] bg-[var(--bg-canvas)] px-3 py-2">
                          <dt className="text-[11px] text-[var(--text-muted)]">打包费（元/票）</dt>
                          <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)] tabular-nums">
                            {formatCny(item.packingFeeCny)}
                          </dd>
                        </div>

                        <div className="rounded-lg border border-[var(--border-cell)] bg-[var(--bg-canvas)] px-3 py-2">
                          <dt className="text-[11px] text-[var(--text-muted)]">操作费（元/票）</dt>
                          <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)] tabular-nums">
                            {formatCny(item.operationFeeCny)}
                          </dd>
                        </div>
                      </dl>

                      <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                        <span>固定费小计（打包 + 操作 + 尾程）</span>
                        <span className="font-mono font-medium text-[var(--text-secondary)] tabular-nums">
                          {formatCny(fixedFee)}/票
                        </span>
                      </div>
                    </div>

                    {/* 卡片底部操作栏 */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-table-head)] px-5 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="secondary"
                          size="xs"
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => openEditDialog(item)}
                        >
                          <Pencil className="size-3" aria-hidden="true" />
                          编辑报价
                        </Button>

                        {!item.isPrimary && item.enabled ? (
                          <Button
                            variant="outline"
                            size="xs"
                            type="button"
                            loading={isSettingPrimary}
                            disabled={busyKey !== null}
                            onClick={() => handleSetPrimary(item)}
                          >
                            设为主货代
                          </Button>
                        ) : null}
                      </div>

                      {!item.isPrimary ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          type="button"
                          loading={isToggling}
                          disabled={busyKey !== null}
                          onClick={() => handleToggleEnabled(item)}
                          title={item.enabled ? "停用该货代（不再参与选品比价）" : "重新启用该货代"}
                          className={cn(
                            item.enabled
                              ? "text-[var(--text-muted)] hover:text-[var(--status-danger-text)]"
                              : "text-[var(--status-success-text)] hover:text-[var(--status-success-text)]",
                          )}
                        >
                          {item.enabled ? (
                            <>
                              <PowerOff className="size-3" aria-hidden="true" />
                              停用
                            </>
                          ) : (
                            <>
                              <Power className="size-3" aria-hidden="true" />
                              启用
                            </>
                          )}
                        </Button>
                      ) : (
                        <span className="text-[11px] text-[var(--text-muted)]">默认计价基准</span>
                      )}
                    </div>
                  </Card>
                );
              })}
            </section>
          )}

          <p className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-[var(--text-muted)]">
            <span>计算公式：单票预估运费 = 国际物流费 × 试算重量 + 打包费 + 操作费 + 尾程费</span>
            <span>排序规则：主货代置顶，启用货代按当前试算运费从低到高排列</span>
          </p>
        </div>
      ) : null}

      <ForwarderQuoteDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        item={editingItem}
      />
    </PageShell>
  );
}
