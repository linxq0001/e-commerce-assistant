"use client";

import { useMemo, useState } from "react";
import {
  computeTargetPriceUsd,
  computeTargetSkuInventory,
  computeTargetTitle,
  filterTargetSkusForInventory,
  formatPriceUsd,
  groupProductsBySpuForTitle,
  selectionKey,
  type BulkOperationJobView,
  type BulkOperationType,
  type InventoryEditConfig,
  type OperationProductRecord,
  type PriceEditConfig,
  type TitleEditConfig,
} from "./operations-tools-helpers";

export interface OperationsToolsConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  operationType: BulkOperationType;
  selectedProducts: OperationProductRecord[];
  shelfState: 1 | 2;
  inventoryConfig: InventoryEditConfig;
  titleConfig: TitleEditConfig;
  priceConfig: PriceEditConfig;
  onJobCreated: (job: BulkOperationJobView) => void;
}

export function OperationsToolsConfirmDialog(props: OperationsToolsConfirmDialogProps) {
  const {
    open,
    onClose,
    operationType,
    selectedProducts,
    shelfState,
    inventoryConfig,
    titleConfig,
    priceConfig,
    onJobCreated,
  } = props;

  const [priceOverrides, setPriceOverrides] = useState<Record<string, string>>({});
  const [titleOverrides, setTitleOverrides] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const spuGroups = useMemo(
    () => groupProductsBySpuForTitle(selectedProducts),
    [selectedProducts],
  );

  const storeCount = useMemo(
    () => new Set(selectedProducts.map((item) => item.storeId)).size,
    [selectedProducts],
  );

  const previewRows = useMemo(() => {
    if (operationType === "shelf_change") {
      return selectedProducts.map((product) => ({
        key: selectionKey(product),
        product,
        skcCount: 1,
        beforeLabel: product.shelfStatus === "online" ? "在架" : "已下架",
        afterLabel: shelfState === 1 ? "上架" : "下架",
        error: null as string | null,
      }));
    }
    if (operationType === "update_inventory") {
      return selectedProducts.map((product) => {
        const targetSkus = filterTargetSkusForInventory(
          product.skus,
          inventoryConfig.scope,
          inventoryConfig.specificSizesText,
        );
        const targetTotal = product.skus.reduce((sum, sku) => {
          const hit = targetSkus.some((t) => t.skuCode === sku.skuCode);
          if (!hit) return sum + (sku.inventory ?? 0);
          return sum + computeTargetSkuInventory(sku.inventory, inventoryConfig.mode, inventoryConfig.quantity);
        }, 0);
        return {
          key: selectionKey(product),
          product,
          skcCount: 1,
          beforeLabel: `总库存 ${product.totalInventory}`,
          afterLabel: `${targetSkus.length} 个 SKU → 预计 ${targetTotal}`,
          error: targetSkus.length === 0 ? "无匹配尺码 SKU" : null,
          targetSkus,
        };
      });
    }
    if (operationType === "update_title") {
      return spuGroups.map((group) => {
        const override = titleOverrides[group.key];
        const computed = computeTargetTitle(group.primary.title, titleConfig);
        const finalTitle = (override !== undefined ? override : computed.title).trim();
        const error = !finalTitle ? (computed.error ?? "标题不能为空") : null;
        return {
          key: group.key,
          product: group.primary,
          skcCount: group.skcCount,
          beforeLabel: group.primary.title || "（空）",
          afterLabel: finalTitle,
          error,
        };
      });
    }
    return selectedProducts.map((product) => {
      const key = selectionKey(product);
      const overrideRaw = priceOverrides[key];
      const computed = computeTargetPriceUsd(product.minCostUsd, priceConfig.mode, priceConfig.value);
      const finalPrice =
        overrideRaw !== undefined
          ? (Number.isFinite(Number(overrideRaw)) && Number(overrideRaw) > 0
              ? Math.round(Number(overrideRaw) * 100) / 100
              : null)
          : computed;
      return {
        key,
        product,
        skcCount: 1,
        beforeLabel: formatPriceUsd(product.minCostUsd),
        afterLabel: finalPrice !== null ? formatPriceUsd(finalPrice) : "",
        finalPrice,
        error: finalPrice === null ? "目标价格必须 > 0" : null,
      };
    });
  }, [
    inventoryConfig,
    operationType,
    priceConfig,
    priceOverrides,
    selectedProducts,
    shelfState,
    spuGroups,
    titleConfig,
    titleOverrides,
  ]);

  const invalidCount = previewRows.filter((row) => Boolean(row.error)).length;

  if (!open) return null;

  const handleConfirm = async () => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      let summary = "";
      let params: Record<string, unknown> = {};
      let items: Array<Record<string, unknown>> = [];

      if (operationType === "shelf_change") {
        summary = `${shelfState === 2 ? "批量下架" : "批量上架"} ${selectedProducts.length} 个 SKC（${storeCount} 店）`;
        params = { shelfState };
        items = selectedProducts.map((product) => ({
          storeId: product.storeId,
          storeName: product.storeName,
          spu: product.spu,
          skc: product.skc,
          productCode: product.productCode,
          title: product.title,
          before: { shelfStatus: product.shelfStatus },
          after: { shelfStatus: shelfState === 1 ? "online" : "offline" },
          payload: { shelfState },
        }));
      } else if (operationType === "update_inventory") {
        summary = `批量修改库存 ${selectedProducts.length} 个 SKC（${storeCount} 店）`;
        params = {
          mode: inventoryConfig.mode,
          quantity: inventoryConfig.quantity,
          scope: inventoryConfig.scope,
          specificSizesText: inventoryConfig.specificSizesText,
        };
        items = selectedProducts.map((product) => {
          const targetSkus = filterTargetSkusForInventory(
            product.skus,
            inventoryConfig.scope,
            inventoryConfig.specificSizesText,
          );
          const warehouseCode = inventoryConfig.warehouseByStore[product.storeId] || undefined;
          return {
            storeId: product.storeId,
            storeName: product.storeName,
            spu: product.spu,
            skc: product.skc,
            productCode: product.productCode,
            title: product.title,
            before: { totalInventory: product.totalInventory },
            after: { targetSkuCount: targetSkus.length, mode: inventoryConfig.mode, quantity: inventoryConfig.quantity },
            payload: {
              ...(warehouseCode ? { warehouseCode } : {}),
              skus: targetSkus.map((sku) => ({
                skuCode: sku.skuCode,
                changeType: inventoryConfig.mode,
                changeQuantity: inventoryConfig.quantity,
                targetInventory: computeTargetSkuInventory(
                  sku.inventory,
                  inventoryConfig.mode,
                  inventoryConfig.quantity,
                ),
              })),
            },
          };
        });
      } else if (operationType === "update_title") {
        summary = `批量修改标题 ${spuGroups.length} 个 SPU（${storeCount} 店）`;
        params = { mode: titleConfig.mode };
        items = previewRows.map((row) => ({
          storeId: row.product.storeId,
          storeName: row.product.storeName,
          spu: row.product.spu,
          skc: row.product.skc,
          productCode: row.product.productCode,
          title: row.product.title,
          before: { title: row.beforeLabel },
          after: { title: row.afterLabel },
          payload: { title: row.afterLabel, language: "en" },
        }));
      } else {
        summary = `批量修改供货价 ${selectedProducts.length} 个 SKC（${storeCount} 店）`;
        params = { mode: priceConfig.mode, value: priceConfig.value };
        items = previewRows.map((row) => {
          const targetPrice = "finalPrice" in row ? row.finalPrice : null;
          return {
            storeId: row.product.storeId,
            storeName: row.product.storeName,
            spu: row.product.spu,
            skc: row.product.skc,
            productCode: row.product.productCode,
            title: row.product.title,
            before: { minCostUsd: row.product.minCostUsd },
            after: { minCostUsd: targetPrice },
            payload: {
              skuInfoList: row.product.skus
                .filter((sku) => Boolean(sku.skuCode))
                .map((sku) => ({
                  skcName: row.product.skc,
                  skuCode: sku.skuCode,
                  cost: targetPrice ?? 0,
                  currency: "USD",
                })),
            },
          };
        });
      }

      const response = await fetch("/api/maintenance/operations/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          operationType,
          summary,
          params,
          items,
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        job?: BulkOperationJobView;
        detail?: string;
      } | null;
      if (!response.ok || !body?.job) {
        throw new Error(body?.detail ?? `提交批量任务失败 (${response.status})`);
      }
      onJobCreated(body.job);
      onClose();
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "提交批量任务失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="flex max-h-[85vh] w-full max-w-4xl flex-col rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              确认批量变更预览
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              涉及 {storeCount} 个店铺 ·{" "}
              {operationType === "update_title"
                ? `${spuGroups.length} 个 SPU（由 ${selectedProducts.length} 个 SKC 自动去重合并）`
                : `${selectedProducts.length} 个 SKC`}
              {invalidCount > 0 ? (
                <span className="ml-2 font-medium text-rose-600">
                  · 存在 {invalidCount} 条异常项，修正后方可提交
                </span>
              ) : null}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-sm text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
          >
            关闭
          </button>
        </div>

        {operationType === "shelf_change" && shelfState === 2 ? (
          <div className="mx-5 mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800">
            警告：批量下架将立即停止这些商品在 SHEIN US 前台销售，请确认所选货号与店铺无误。
          </div>
        ) : null}

        {operationType === "update_title" ? (
          <div className="mx-5 mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-800">
            提示：SHEIN 标题位于 SPU 层级，修改后同 SPU 下的所有颜色 SKC 会同步生效，并可能触发平台审核。
          </div>
        ) : null}

        <div className="mt-3 flex-1 overflow-auto px-5 pb-3">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 bg-[var(--bg-canvas)] text-[var(--text-muted)]">
              <tr>
                <th className="border-b border-[var(--border-subtle)] px-2.5 py-2 font-medium">店铺</th>
                <th className="border-b border-[var(--border-subtle)] px-2.5 py-2 font-medium">货号 / SKC</th>
                <th className="border-b border-[var(--border-subtle)] px-2.5 py-2 font-medium">修改前</th>
                <th className="border-b border-[var(--border-subtle)] px-2.5 py-2 font-medium">修改后（支持逐行微调）</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {previewRows.map((row) => (
                <tr key={row.key} className={row.error ? "bg-rose-50/50" : undefined}>
                  <td className="px-2.5 py-2 align-top whitespace-nowrap text-[var(--text-secondary)]">
                    {row.product.storeName}
                  </td>
                  <td className="px-2.5 py-2 align-top whitespace-nowrap">
                    <div className="font-medium text-[var(--text-primary)]">
                      {row.product.productCode || "—"}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {operationType === "update_title"
                        ? `SPU: ${row.product.spu}（${row.skcCount} 色）`
                        : row.product.skc}
                    </div>
                  </td>
                  <td className="max-w-[240px] px-2.5 py-2 align-top break-words text-[var(--text-secondary)]">
                    {row.beforeLabel}
                  </td>
                  <td className="px-2.5 py-2 align-top">
                    {operationType === "update_price" ? (
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          step="0.01"
                          value={
                            priceOverrides[row.key]
                            ?? ("finalPrice" in row && row.finalPrice !== null ? String(row.finalPrice) : "")
                          }
                          onChange={(e) =>
                            setPriceOverrides((prev) => ({ ...prev, [row.key]: e.target.value }))
                          }
                          className="h-7 w-24 rounded border border-[var(--border-default)] px-2 text-xs"
                        />
                        <span className="text-[11px] text-[var(--text-muted)]">USD</span>
                      </div>
                    ) : operationType === "update_title" ? (
                      <div className="flex flex-col gap-1">
                        <input
                          type="text"
                          value={titleOverrides[row.key] ?? row.afterLabel}
                          onChange={(e) =>
                            setTitleOverrides((prev) => ({ ...prev, [row.key]: e.target.value }))
                          }
                          className="h-7 w-full min-w-[260px] rounded border border-[var(--border-default)] px-2 text-xs"
                        />
                        <span className="text-[11px] text-[var(--text-muted)]">
                          长度 {(titleOverrides[row.key] ?? row.afterLabel).length} 字符
                        </span>
                      </div>
                    ) : (
                      <span className="font-medium text-[var(--text-primary)]">{row.afterLabel}</span>
                    )}
                    {row.error ? (
                      <div className="mt-1 text-[11px] font-medium text-rose-600">{row.error}</div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {submitError ? (
          <div className="mx-5 mb-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {submitError}
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border-subtle)] px-5 py-3">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg border border-[var(--border-default)] px-4 py-1.5 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={submitting || invalidCount > 0 || previewRows.length === 0}
            onClick={handleConfirm}
            className={`rounded-lg px-4 py-1.5 text-sm font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-45 ${
              operationType === "shelf_change" && shelfState === 2
                ? "bg-rose-600 hover:bg-rose-700"
                : "bg-[var(--accent-primary)] hover:opacity-90"
            }`}
          >
            {submitting ? "正在提交…" : `确认提交任务 (${previewRows.length})`}
          </button>
        </div>
      </div>
    </div>
  );
}
