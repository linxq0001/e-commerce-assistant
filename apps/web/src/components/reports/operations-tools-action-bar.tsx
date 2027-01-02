"use client";

import type {
  BulkOperationType,
  InventoryEditConfig,
  InventoryEditMode,
  InventorySizeScope,
  PriceEditConfig,
  PriceEditMode,
  StoreWarehousesResult,
  TitleEditConfig,
  TitleEditMode,
} from "./operations-tools-helpers";

const OPERATION_TABS: Array<{ key: BulkOperationType; label: string }> = [
  { key: "shelf_change", label: "下架 / 上架商品" },
  { key: "update_inventory", label: "修改库存" },
  { key: "update_title", label: "修改标题" },
  { key: "update_price", label: "修改价格" },
];

export interface OperationsToolsActionBarProps {
  operationType: BulkOperationType;
  onOperationTypeChange: (next: BulkOperationType) => void;
  selectedCount: number;
  onClearSelection: () => void;
  shelfState: 1 | 2;
  onShelfStateChange: (next: 1 | 2) => void;
  inventoryConfig: InventoryEditConfig;
  onInventoryConfigChange: (next: InventoryEditConfig) => void;
  storeNameById: Map<string, string>;
  warehousesByStore: StoreWarehousesResult[];
  loadingWarehouses: boolean;
  titleConfig: TitleEditConfig;
  onTitleConfigChange: (next: TitleEditConfig) => void;
  priceConfig: PriceEditConfig;
  onPriceConfigChange: (next: PriceEditConfig) => void;
  onOpenPreview: () => void;
}

export function OperationsToolsActionBar(props: OperationsToolsActionBarProps) {
  const {
    operationType,
    onOperationTypeChange,
    selectedCount,
    onClearSelection,
    shelfState,
    onShelfStateChange,
    inventoryConfig,
    onInventoryConfigChange,
    storeNameById,
    warehousesByStore,
    loadingWarehouses,
    titleConfig,
    onTitleConfigChange,
    priceConfig,
    onPriceConfigChange,
    onOpenPreview,
  } = props;

  const isDelist = operationType === "shelf_change" && shelfState === 2;

  return (
    <section className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {OPERATION_TABS.map((tab) => {
            const active = tab.key === operationType;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onOperationTypeChange(tab.key)}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                  active
                    ? "bg-[var(--accent-primary)] text-white shadow-xs"
                    : "bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2.5">
          <span className="text-sm text-[var(--text-secondary)]">
            已勾选 <strong className="text-[var(--text-primary)]">{selectedCount}</strong> 个 SKC
          </span>
          {selectedCount > 0 ? (
            <button
              type="button"
              onClick={onClearSelection}
              className="rounded-md px-2 py-1 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              清空勾选
            </button>
          ) : null}
          <button
            type="button"
            disabled={selectedCount === 0}
            onClick={onOpenPreview}
            className={`rounded-lg px-4 py-1.5 text-sm font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-45 ${
              isDelist
                ? "bg-rose-600 hover:bg-rose-700"
                : "bg-[var(--accent-primary)] hover:opacity-90"
            }`}
          >
            预览并执行 ({selectedCount})
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-end gap-3 text-sm">
        {operationType === "shelf_change" ? (
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 rounded-lg border border-[var(--border-default)] px-3 py-1.5">
              <input
                type="radio"
                name="shelf-action"
                checked={shelfState === 2}
                onChange={() => onShelfStateChange(2)}
              />
              <span className="font-medium text-rose-700">批量下架（默认）</span>
            </label>
            <label className="flex items-center gap-2 rounded-lg border border-[var(--border-default)] px-3 py-1.5">
              <input
                type="radio"
                name="shelf-action"
                checked={shelfState === 1}
                onChange={() => onShelfStateChange(1)}
              />
              <span className="font-medium text-emerald-700">批量上架</span>
            </label>
            <span className="text-xs text-[var(--text-muted)]">
              调用 SHEIN `modify-skc-shelf`（站点 `shein-us`），单店每批最多 100 个 SKC。
            </span>
          </div>
        ) : null}

        {operationType === "update_inventory" ? (
          <div className="flex w-full flex-col gap-2.5">
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-xs text-[var(--text-muted)]">调整方式</span>
                <select
                  value={inventoryConfig.mode}
                  onChange={(e) =>
                    onInventoryConfigChange({
                      ...inventoryConfig,
                      mode: e.target.value as InventoryEditMode,
                    })
                  }
                  className="h-9 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-sm"
                >
                  <option value="OVERWRITE">设为固定库存</option>
                  <option value="ADD">在原库存上增加 (+)</option>
                  <option value="SUB">在原库存上减少 (-)</option>
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs text-[var(--text-muted)]">数量</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={inventoryConfig.quantity}
                  onChange={(e) =>
                    onInventoryConfigChange({
                      ...inventoryConfig,
                      quantity: Math.max(0, Math.round(Number(e.target.value) || 0)),
                    })
                  }
                  className="h-9 w-28 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-sm"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs text-[var(--text-muted)]">作用尺码范围</span>
                <select
                  value={inventoryConfig.scope}
                  onChange={(e) =>
                    onInventoryConfigChange({
                      ...inventoryConfig,
                      scope: e.target.value as InventorySizeScope,
                    })
                  }
                  className="h-9 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-sm"
                >
                  <option value="all">整款 SKC 下全部 SKU</option>
                  <option value="regular">仅常规尺码</option>
                  <option value="specific_sizes">仅指定尺码（如 CN37, CN38）</option>
                  <option value="out_of_stock">仅断码 SKU（库存为 0）</option>
                </select>
              </label>

              {inventoryConfig.scope === "specific_sizes" ? (
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-[var(--text-muted)]">指定尺码（逗号或空格分隔）</span>
                  <input
                    type="text"
                    placeholder="CN37, CN38, CN39"
                    value={inventoryConfig.specificSizesText}
                    onChange={(e) =>
                      onInventoryConfigChange({
                        ...inventoryConfig,
                        specificSizesText: e.target.value,
                      })
                    }
                    className="h-9 w-56 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-sm"
                  />
                </label>
              ) : null}
            </div>

            {warehousesByStore.length > 0 || loadingWarehouses ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
                <span>目标仓库：</span>
                {loadingWarehouses ? (
                  <span className="text-[var(--text-muted)]">正在读取店铺仓库…</span>
                ) : (
                  warehousesByStore.map((entry) => {
                    const label = storeNameById.get(entry.storeId) ?? entry.storeId;
                    if (entry.error) {
                      return (
                        <span key={entry.storeId} className="rounded bg-rose-50 px-2 py-1 text-rose-700">
                          {label}：{entry.error}
                        </span>
                      );
                    }
                    if (entry.warehouses.length <= 1) {
                      const wh = entry.warehouses[0];
                      return (
                        <span
                          key={entry.storeId}
                          className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1"
                        >
                          {label}：{wh ? wh.warehouseName : "无仓库"}
                        </span>
                      );
                    }
                    return (
                      <label key={entry.storeId} className="flex items-center gap-1.5">
                        <span>{label}</span>
                        <select
                          value={inventoryConfig.warehouseByStore[entry.storeId] ?? ""}
                          onChange={(e) =>
                            onInventoryConfigChange({
                              ...inventoryConfig,
                              warehouseByStore: {
                                ...inventoryConfig.warehouseByStore,
                                [entry.storeId]: e.target.value,
                              },
                            })
                          }
                          className="h-7 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-xs"
                        >
                          <option value="">自动匹配主仓</option>
                          {entry.warehouses.map((wh) => (
                            <option key={wh.warehouseCode} value={wh.warehouseCode}>
                              {wh.warehouseName}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  })
                )}
              </div>
            ) : null}
          </div>
        ) : null}

        {operationType === "update_title" ? (
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-[var(--text-muted)]">编辑模式</span>
              <select
                value={titleConfig.mode}
                onChange={(e) =>
                  onTitleConfigChange({ ...titleConfig, mode: e.target.value as TitleEditMode })
                }
                className="h-9 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-sm"
              >
                <option value="find_replace">查找并替换</option>
                <option value="affix">添加前缀 / 后缀</option>
                <option value="replace_all">统一替换为新标题</option>
              </select>
            </label>

            {titleConfig.mode === "find_replace" ? (
              <>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-[var(--text-muted)]">查找内容</span>
                  <input
                    type="text"
                    value={titleConfig.findText}
                    onChange={(e) => onTitleConfigChange({ ...titleConfig, findText: e.target.value })}
                    placeholder="要替换的关键词或正则"
                    className="h-9 w-48 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-sm"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-[var(--text-muted)]">替换为</span>
                  <input
                    type="text"
                    value={titleConfig.replaceText}
                    onChange={(e) => onTitleConfigChange({ ...titleConfig, replaceText: e.target.value })}
                    placeholder="留空表示删除"
                    className="h-9 w-48 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-sm"
                  />
                </label>
                <label className="flex h-9 items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={titleConfig.useRegex}
                    onChange={(e) => onTitleConfigChange({ ...titleConfig, useRegex: e.target.checked })}
                  />
                  正则
                </label>
                <label className="flex h-9 items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={titleConfig.caseSensitive}
                    onChange={(e) =>
                      onTitleConfigChange({ ...titleConfig, caseSensitive: e.target.checked })
                    }
                  />
                  区分大小写
                </label>
              </>
            ) : null}

            {titleConfig.mode === "affix" ? (
              <>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-[var(--text-muted)]">前缀</span>
                  <input
                    type="text"
                    value={titleConfig.prefix}
                    onChange={(e) => onTitleConfigChange({ ...titleConfig, prefix: e.target.value })}
                    placeholder="例如 Women's "
                    className="h-9 w-48 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-sm"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-[var(--text-muted)]">后缀</span>
                  <input
                    type="text"
                    value={titleConfig.suffix}
                    onChange={(e) => onTitleConfigChange({ ...titleConfig, suffix: e.target.value })}
                    placeholder="例如 Casual Shoes"
                    className="h-9 w-48 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-sm"
                  />
                </label>
              </>
            ) : null}

            {titleConfig.mode === "replace_all" ? (
              <label className="flex flex-col gap-1">
                <span className="text-xs text-[var(--text-muted)]">新标题（可在预览弹窗逐行微调）</span>
                <input
                  type="text"
                  value={titleConfig.newTitle}
                  onChange={(e) => onTitleConfigChange({ ...titleConfig, newTitle: e.target.value })}
                  placeholder="输入新的英文标题"
                  className="h-9 w-96 max-w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-sm"
                />
              </label>
            ) : null}
          </div>
        ) : null}

        {operationType === "update_price" ? (
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-[var(--text-muted)]">供货价调整方式 (USD)</span>
              <select
                value={priceConfig.mode}
                onChange={(e) =>
                  onPriceConfigChange({ ...priceConfig, mode: e.target.value as PriceEditMode })
                }
                className="h-9 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-sm"
              >
                <option value="fixed">统一设为固定价 (USD)</option>
                <option value="delta_amount">按固定金额增减 (+/- USD)</option>
                <option value="delta_percent">按百分比调整 (+/- %)</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-[var(--text-muted)]">
                {priceConfig.mode === "fixed"
                  ? "目标供货价 ($)"
                  : priceConfig.mode === "delta_amount"
                    ? "增减金额 (USD，可负数)"
                    : "增减百分比 (%，可负数)"}
              </span>
              <input
                type="number"
                step="0.01"
                value={priceConfig.value}
                onChange={(e) =>
                  onPriceConfigChange({
                    ...priceConfig,
                    value: Number(e.target.value),
                  })
                }
                className="h-9 w-36 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-sm"
              />
            </label>
            <span className="pb-2 text-xs text-[var(--text-muted)]">
              调用 SHEIN `update-cost`，预览弹窗支持逐行微调单条目标价格。
            </span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
