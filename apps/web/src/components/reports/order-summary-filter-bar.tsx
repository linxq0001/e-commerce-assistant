"use client";

import { useMemo } from "react";
import {
  clampDateValue,
  getMonthDateBounds,
  getUsPacificTodayDateKey,
  type OrderSummaryFilterState,
  type OrderSummaryStoreOption,
} from "./order-summary-shared";

interface OrderSummaryFilterBarProps {
  draftFilters: OrderSummaryFilterState;
  onChangeDraft: (
    updater: (prev: OrderSummaryFilterState) => OrderSummaryFilterState,
  ) => void;
  onSubmit: (event?: React.FormEvent) => void;
  onReset: () => void;
  stores: readonly OrderSummaryStoreOption[];
  activeMonth: string;
}

export function OrderSummaryFilterBar({
  draftFilters,
  onChangeDraft,
  onSubmit,
  onReset,
  stores,
  activeMonth,
}: OrderSummaryFilterBarProps) {
  const usPacificToday = useMemo(() => getUsPacificTodayDateKey(), []);
  const orderDateBounds = useMemo(
    () => getMonthDateBounds(activeMonth, usPacificToday),
    [activeMonth, usPacificToday],
  );
  const orderFromMax =
    draftFilters.orderDateTo && draftFilters.orderDateTo < orderDateBounds.max
      ? draftFilters.orderDateTo
      : orderDateBounds.max;
  const orderToMin =
    draftFilters.orderDateFrom &&
    (!orderDateBounds.min || draftFilters.orderDateFrom > orderDateBounds.min)
      ? draftFilters.orderDateFrom
      : orderDateBounds.min;
  const afterSaleFromMax =
    draftFilters.afterSaleDateTo && draftFilters.afterSaleDateTo < usPacificToday
      ? draftFilters.afterSaleDateTo
      : usPacificToday;
  const afterSaleToMin = draftFilters.afterSaleDateFrom || orderDateBounds.min;
  const draftOrderNumberCount = useMemo(
    () =>
      draftFilters.orderNumber
        .split(/\r?\n/)
        .map((token) => token.trim())
        .filter(Boolean).length,
    [draftFilters.orderNumber],
  );

  return (
    <form
      onSubmit={onSubmit}
      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-xs"
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
        <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
          <span>货号</span>
          <input
            type="text"
            value={draftFilters.productCode}
            onChange={(e) => onChangeDraft((prev) => ({ ...prev, productCode: e.target.value }))}
            placeholder="输入货号模糊搜索"
            className="h-9 rounded-lg border border-[var(--border-default)] bg-white px-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-stone-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
          <span className="flex items-center justify-between gap-2">
            <span>订单号</span>
            {draftOrderNumberCount > 1 ? (
              <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-600">
                已输入 {draftOrderNumberCount} 个
              </span>
            ) : null}
          </span>
          <textarea
            rows={1}
            value={draftFilters.orderNumber}
            onChange={(e) => onChangeDraft((prev) => ({ ...prev, orderNumber: e.target.value }))}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                onSubmit();
              }
            }}
            placeholder="多个订单号用 Enter 隔开"
            className="min-h-[36px] max-h-[120px] resize-y rounded-lg border border-[var(--border-default)] bg-white px-2.5 py-1.5 text-sm leading-5 text-[var(--text-primary)] outline-none focus:border-stone-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
          <span>店铺</span>
          <select
            aria-label="店铺"
            value={draftFilters.storeId}
            onChange={(e) => onChangeDraft((prev) => ({ ...prev, storeId: e.target.value }))}
            className="h-9 rounded-lg border border-[var(--border-default)] bg-white px-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-stone-900"
          >
            <option value="">全部店铺</option>
            {stores.map((store) => (
              <option key={store.storeId} value={store.storeId}>
                {store.storeName}
              </option>
            ))}
          </select>
        </label>

        <div className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
          <span title={usPacificToday ? `当前美西日期上限：${usPacificToday}` : undefined}>
            订单创建时间（美西）
          </span>
          <div className="flex items-center gap-1">
            <input
              type="date"
              aria-label="订单创建开始日期"
              value={draftFilters.orderDateFrom}
              min={orderDateBounds.min}
              max={orderFromMax || undefined}
              onChange={(e) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  orderDateFrom: clampDateValue(e.target.value, orderDateBounds.min, orderFromMax),
                }))
              }
              className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-white px-2 text-xs text-[var(--text-primary)] outline-none focus:border-stone-900"
            />
            <span className="text-stone-400">-</span>
            <input
              type="date"
              aria-label="订单创建结束日期"
              value={draftFilters.orderDateTo}
              min={orderToMin}
              max={orderDateBounds.max || undefined}
              onChange={(e) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  orderDateTo: clampDateValue(e.target.value, orderToMin, orderDateBounds.max),
                }))
              }
              className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-white px-2 text-xs text-[var(--text-primary)] outline-none focus:border-stone-900"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
          <span title={usPacificToday ? `当前美西日期上限：${usPacificToday}` : undefined}>
            售后时间（美西）
          </span>
          <div className="flex items-center gap-1">
            <input
              type="date"
              aria-label="售后开始日期"
              value={draftFilters.afterSaleDateFrom}
              min={orderDateBounds.min}
              max={afterSaleFromMax || undefined}
              onChange={(e) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  afterSaleDateFrom: clampDateValue(
                    e.target.value,
                    orderDateBounds.min,
                    afterSaleFromMax,
                  ),
                }))
              }
              className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-white px-2 text-xs text-[var(--text-primary)] outline-none focus:border-stone-900"
            />
            <span className="text-stone-400">-</span>
            <input
              type="date"
              aria-label="售后结束日期"
              value={draftFilters.afterSaleDateTo}
              min={afterSaleToMin}
              max={usPacificToday || undefined}
              onChange={(e) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  afterSaleDateTo: clampDateValue(e.target.value, afterSaleToMin, usPacificToday),
                }))
              }
              className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-white px-2 text-xs text-[var(--text-primary)] outline-none focus:border-stone-900"
            />
          </div>
        </div>

        <div className="flex items-end gap-2">
          <button
            type="submit"
            className="h-9 flex-1 rounded-lg bg-stone-900 px-3 text-sm font-medium text-white shadow-xs transition hover:bg-stone-800"
          >
            查询
          </button>
          <button
            type="button"
            onClick={onReset}
            className="h-9 rounded-lg border border-[var(--border-default)] bg-white px-3 text-sm font-medium text-[var(--text-secondary)] transition hover:bg-stone-50"
          >
            重置
          </button>
        </div>
      </div>
    </form>
  );
}
