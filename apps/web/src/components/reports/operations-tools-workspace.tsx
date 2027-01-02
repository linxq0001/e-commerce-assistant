"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PaginationNav } from "@/components/ui/pagination-nav";
import { OperationsToolsActionBar } from "./operations-tools-action-bar";
import { OperationsToolsConfirmDialog } from "./operations-tools-confirm-dialog";
import {
  formatPriceUsd,
  parseBatchCodeTokens,
  selectionKey,
  type BulkOperationJobView,
  type BulkOperationType,
  type InventoryEditConfig,
  type OperationProductRecord,
  type OperationStoreOption,
  type PriceEditConfig,
  type StoreWarehousesResult,
  type TitleEditConfig,
} from "./operations-tools-helpers";
import { OperationsToolsJobsPanel } from "./operations-tools-jobs-panel";

interface ProductsApiResponse {
  items: OperationProductRecord[];
  total: number;
  page: number;
  pageSize: number;
  stores: OperationStoreOption[];
}

export function OperationsToolsWorkspace() {
  const [stores, setStores] = useState<OperationStoreOption[]>([]);
  const [selectedStoreIds, setSelectedStoreIds] = useState<string[]>([]);
  const [items, setItems] = useState<OperationProductRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 50;

  const [shelfFilter, setShelfFilter] = useState<"all" | "online" | "offline">("online");
  const [stockFilter, setStockFilter] = useState<"all" | "out_of_stock" | "has_stockout_size">("all");
  const [searchInput, setSearchInput] = useState("");
  const [queryKeyword, setQueryKeyword] = useState("");
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [syncingCatalog, setSyncingCatalog] = useState(false);

  const [selectedMap, setSelectedMap] = useState<Map<string, OperationProductRecord>>(new Map());

  const [operationType, setOperationType] = useState<BulkOperationType>("shelf_change");
  const [shelfState, setShelfState] = useState<1 | 2>(2);
  const [inventoryConfig, setInventoryConfig] = useState<InventoryEditConfig>({
    mode: "OVERWRITE",
    quantity: 10,
    scope: "all",
    specificSizesText: "",
    warehouseByStore: {},
  });
  const [titleConfig, setTitleConfig] = useState<TitleEditConfig>({
    mode: "find_replace",
    findText: "",
    replaceText: "",
    useRegex: false,
    caseSensitive: false,
    prefix: "",
    suffix: "",
    newTitle: "",
  });
  const [priceConfig, setPriceConfig] = useState<PriceEditConfig>({
    mode: "fixed",
    value: 9.99,
  });

  const [warehousesByStore, setWarehousesByStore] = useState<StoreWarehousesResult[]>([]);
  const [loadingWarehouses, setLoadingWarehouses] = useState(false);

  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [pasteRaw, setPasteRaw] = useState("");
  const [matchingPaste, setMatchingPaste] = useState(false);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [showJobsPanel, setShowJobsPanel] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [jobsRefreshSignal, setJobsRefreshSignal] = useState(0);

  const abortRef = useRef<AbortController | null>(null);

  const fetchProducts = useCallback(async (silent = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    if (!silent) setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (selectedStoreIds.length > 0) params.set("storeIds", selectedStoreIds.join(","));
      params.set("shelfStatus", shelfFilter);
      if (stockFilter !== "all") params.set("stockFilter", stockFilter);
      if (queryKeyword) params.set("q", queryKeyword);
      if (minPrice.trim()) params.set("minPrice", minPrice.trim());
      if (maxPrice.trim()) params.set("maxPrice", maxPrice.trim());
      params.set("page", String(page));
      params.set("pageSize", String(pageSize));

      const response = await fetch(`/api/maintenance/operations/products?${params.toString()}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { detail?: string } | null;
        throw new Error(body?.detail ?? `加载商品失败 (${response.status})`);
      }
      const json = (await response.json()) as ProductsApiResponse;
      setItems(json.items);
      setTotal(json.total);
      setStores(json.stores);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "加载商品失败");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [maxPrice, minPrice, page, queryKeyword, selectedStoreIds, shelfFilter, stockFilter]);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    const params = new URLSearchParams();
    if (selectedStoreIds.length > 0) params.set("storeIds", selectedStoreIds.join(","));
    params.set("shelfStatus", shelfFilter);
    if (stockFilter !== "all") params.set("stockFilter", stockFilter);
    if (queryKeyword) params.set("q", queryKeyword);
    if (minPrice.trim()) params.set("minPrice", minPrice.trim());
    if (maxPrice.trim()) params.set("maxPrice", maxPrice.trim());
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));

    void fetch(`/api/maintenance/operations/products?${params.toString()}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { detail?: string } | null;
          throw new Error(body?.detail ?? `加载商品失败 (${response.status})`);
        }
        return (await response.json()) as ProductsApiResponse;
      })
      .then((json) => {
        if (controller.signal.aborted) return;
        setItems(json.items);
        setTotal(json.total);
        setStores(json.stores);
        setError(null);
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "加载商品失败");
        setLoading(false);
      });
    return () => controller.abort();
  }, [maxPrice, minPrice, page, queryKeyword, selectedStoreIds, shelfFilter, stockFilter]);

  const selectedProducts = useMemo(() => [...selectedMap.values()], [selectedMap]);
  const storeNameById = useMemo(
    () => new Map(stores.map((store) => [store.storeId, store.storeName])),
    [stores],
  );

  const inventoryStoreIdsKey = useMemo(() => {
    const ids = [...new Set(selectedProducts.map((item) => item.storeId))].sort();
    return ids.join(",");
  }, [selectedProducts]);

  useEffect(() => {
    if (operationType !== "update_inventory" || !inventoryStoreIdsKey) {
      return;
    }
    let cancelled = false;
    fetch(`/api/maintenance/operations/warehouses?storeIds=${encodeURIComponent(inventoryStoreIdsKey)}`, {
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("warehouse"))))
      .then((body: { stores?: StoreWarehousesResult[] }) => {
        if (!cancelled) {
          setWarehousesByStore(body.stores ?? []);
          setLoadingWarehouses(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWarehousesByStore([]);
          setLoadingWarehouses(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [inventoryStoreIdsKey, operationType]);

  const toggleStore = (storeId: string) => {
    setPage(1);
    setSelectedStoreIds((prev) =>
      prev.includes(storeId) ? prev.filter((id) => id !== storeId) : [...prev, storeId],
    );
  };

  const toggleRow = (product: OperationProductRecord) => {
    const key = selectionKey(product);
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(key)) next.delete(key);
      else next.set(key, product);
      return next;
    });
  };

  const allPageSelected = items.length > 0 && items.every((item) => selectedMap.has(selectionKey(item)));
  const toggleSelectPage = () => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (allPageSelected) {
        for (const item of items) next.delete(selectionKey(item));
      } else {
        for (const item of items) next.set(selectionKey(item), item);
      }
      return next;
    });
  };

  const handleSyncCatalog = async () => {
    setSyncingCatalog(true);
    setNotice(null);
    setError(null);
    try {
      const response = await fetch("/api/settlement/reports/product-daily/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(selectedStoreIds.length === 1 ? { storeId: selectedStoreIds[0] } : {}),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { detail?: string } | null;
        throw new Error(body?.detail ?? "触发店铺商品同步失败");
      }
      setNotice("已触发店铺商品同步，稍后刷新即可看到最新数据。");
    } catch (err) {
      setError(err instanceof Error ? err.message : "触发店铺商品同步失败");
    } finally {
      setSyncingCatalog(false);
    }
  };

  const handlePasteMatch = async () => {
    const tokens = parseBatchCodeTokens(pasteRaw);
    if (tokens.length === 0) return;
    setMatchingPaste(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/maintenance/operations/products/match", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(selectedStoreIds.length > 0 ? { storeIds: selectedStoreIds } : {}),
          tokens,
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        items?: OperationProductRecord[];
        matchedTokens?: string[];
        unmatchedTokens?: string[];
        detail?: string;
      } | null;
      if (!response.ok || !body) {
        throw new Error(body?.detail ?? "批量匹配失败");
      }
      const matched = body.items ?? [];
      setSelectedMap((prev) => {
        const next = new Map(prev);
        for (const item of matched) next.set(selectionKey(item), item);
        return next;
      });
      const unmatched = body.unmatchedTokens ?? [];
      setNotice(
        `已匹配并勾选 ${matched.length} 个 SKC` +
          (unmatched.length > 0
            ? `；未命中 ${unmatched.length} 个：${unmatched.slice(0, 8).join(", ")}`
            : "。"),
      );
      setPasteModalOpen(false);
      setPasteRaw("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "批量匹配失败");
    } finally {
      setMatchingPaste(false);
    }
  };

  const handleJobCreated = (job: BulkOperationJobView) => {
    setActiveJobId(job.jobId);
    setShowJobsPanel(true);
    setJobsRefreshSignal((n) => n + 1);
    setNotice(`任务已提交：${job.summary}（正在后台执行）`);
  };

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-[var(--text-muted)]">选择店铺（可多选）：</span>
            <button
              type="button"
              onClick={() => {
                setPage(1);
                setSelectedStoreIds([]);
              }}
              className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                selectedStoreIds.length === 0
                  ? "bg-[var(--text-primary)] text-white"
                  : "border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
              }`}
            >
              全部店铺
            </button>
            {stores.map((store) => {
              const active = selectedStoreIds.includes(store.storeId);
              return (
                <button
                  key={store.storeId}
                  type="button"
                  onClick={() => toggleStore(store.storeId)}
                  className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition ${
                    active
                      ? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 font-medium text-[var(--accent-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span>{store.storeName}</span>
                  <span className="text-[11px] opacity-75">({store.onlineCount})</span>
                  {!store.openApiReady ? (
                    <span className="rounded bg-amber-100 px-1 text-[10px] text-amber-800">未授权</span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setPasteModalOpen(true)}
              className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              粘贴货号 / SKC / SPU 勾选
            </button>
            <button
              type="button"
              disabled={syncingCatalog}
              onClick={() => void handleSyncCatalog()}
              className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              {syncingCatalog ? "同步中…" : "刷新同步"}
            </button>
            <button
              type="button"
              onClick={() => setShowJobsPanel((prev) => !prev)}
              className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              {showJobsPanel ? "收起任务历史" : "操作任务历史"}
            </button>
          </div>
        </div>

        <form
          className="flex flex-wrap items-center gap-2.5 border-t border-[var(--border-subtle)] pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setQueryKeyword(searchInput.trim());
          }}
        >
          <select
            value={shelfFilter}
            onChange={(e) => {
              setPage(1);
              setShelfFilter(e.target.value as "all" | "online" | "offline");
            }}
            className="h-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-xs"
          >
            <option value="online">仅在架商品</option>
            <option value="offline">仅已下架</option>
            <option value="all">全部状态</option>
          </select>

          <select
            value={stockFilter}
            onChange={(e) => {
              setPage(1);
              setStockFilter(e.target.value as "all" | "out_of_stock" | "has_stockout_size");
            }}
            className="h-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-xs"
          >
            <option value="all">全部库存</option>
            <option value="has_stockout_size">存在断码</option>
            <option value="out_of_stock">总库存为 0</option>
          </select>

          <input
            type="text"
            value={minPrice}
            onChange={(e) => {
              setPage(1);
              setMinPrice(e.target.value);
            }}
            placeholder="最低价 $"
            className="h-8 w-24 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-xs"
          />
          <input
            type="text"
            value={maxPrice}
            onChange={(e) => {
              setPage(1);
              setMaxPrice(e.target.value);
            }}
            placeholder="最高价 $"
            className="h-8 w-24 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-xs"
          />

          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="搜索货号、SKC、SPU、标题或颜色"
            className="h-8 min-w-[220px] flex-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-xs"
          />
          <button
            type="submit"
            className="h-8 rounded-lg bg-[var(--text-primary)] px-3 text-xs font-medium text-white hover:opacity-90"
          >
            查询
          </button>
        </form>
      </section>

      {notice ? (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
          {error}
        </div>
      ) : null}

      <OperationsToolsActionBar
        operationType={operationType}
        onOperationTypeChange={setOperationType}
        selectedCount={selectedProducts.length}
        onClearSelection={() => setSelectedMap(new Map())}
        shelfState={shelfState}
        onShelfStateChange={setShelfState}
        inventoryConfig={inventoryConfig}
        onInventoryConfigChange={setInventoryConfig}
        storeNameById={storeNameById}
        warehousesByStore={warehousesByStore}
        loadingWarehouses={loadingWarehouses}
        titleConfig={titleConfig}
        onTitleConfigChange={setTitleConfig}
        priceConfig={priceConfig}
        onPriceConfigChange={setPriceConfig}
        onOpenPreview={() => setConfirmOpen(true)}
      />

      {showJobsPanel ? (
        <OperationsToolsJobsPanel
          activeJobId={activeJobId}
          onActiveJobChange={setActiveJobId}
          refreshSignal={jobsRefreshSignal}
          onJobFinished={() => void fetchProducts()}
        />
      ) : null}

      <section className="overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)]">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-[var(--bg-canvas)] text-[var(--text-muted)]">
              <tr>
                <th className="w-10 border-b border-[var(--border-subtle)] px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={allPageSelected}
                    onChange={toggleSelectPage}
                    aria-label="全选当前页"
                  />
                </th>
                <th className="border-b border-[var(--border-subtle)] px-3 py-2.5 font-medium">商品</th>
                <th className="border-b border-[var(--border-subtle)] px-3 py-2.5 font-medium">店铺</th>
                <th className="border-b border-[var(--border-subtle)] px-3 py-2.5 font-medium">货号 / SPU / SKC</th>
                <th className="border-b border-[var(--border-subtle)] px-3 py-2.5 font-medium">颜色</th>
                <th className="border-b border-[var(--border-subtle)] px-3 py-2.5 font-medium">供货价</th>
                <th className="border-b border-[var(--border-subtle)] px-3 py-2.5 font-medium">总库存 / 断码</th>
                <th className="border-b border-[var(--border-subtle)] px-3 py-2.5 font-medium">状态</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-[var(--text-muted)]">
                    正在加载商品列表…
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-[var(--text-muted)]">
                    没有符合条件的商品，可尝试切换店铺或点击「刷新同步」。
                  </td>
                </tr>
              ) : (
                items.map((product) => {
                  const key = selectionKey(product);
                  const checked = selectedMap.has(key);
                  return (
                    <tr
                      key={key}
                      className={`transition hover:bg-[var(--bg-canvas)] ${checked ? "bg-[var(--accent-primary)]/5" : ""}`}
                    >
                      <td className="px-3 py-2.5 align-middle">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleRow(product)}
                          aria-label={`选择 ${product.skc}`}
                        />
                      </td>
                      <td className="max-w-[320px] px-3 py-2.5">
                        <div className="flex items-center gap-2.5">
                          {product.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={product.imageUrl}
                              alt=""
                              className="size-10 shrink-0 rounded-md border border-[var(--border-subtle)] object-cover"
                            />
                          ) : (
                            <div className="size-10 shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]" />
                          )}
                          <div className="line-clamp-2 text-[var(--text-primary)]">
                            {product.title || "（无标题）"}
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-[var(--text-secondary)]">
                        {product.storeName}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="font-medium text-[var(--text-primary)]">
                          {product.productCode || "—"}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {product.spu} · {product.skc}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-[var(--text-secondary)]">
                        {product.color || "—"}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap font-medium text-[var(--text-primary)]">
                        {formatPriceUsd(product.minCostUsd)}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span className="font-medium text-[var(--text-primary)]">
                          {product.totalInventory}
                        </span>
                        {product.outOfStockSizes.length > 0 ? (
                          <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">
                            断码 {product.outOfStockSizes.length}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            product.shelfStatus === "online"
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {product.shelfStatus === "online" ? "在架" : "已下架"}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="border-t border-[var(--border-subtle)] px-4 py-2.5">
          <PaginationNav
            ariaLabel="商品列表分页"
            page={page}
            totalCount={total}
            pageSize={pageSize}
            selectedCount={selectedProducts.length}
            itemUnit="个 SKC"
            onPageChange={setPage}
          />
        </div>
      </section>

      {pasteModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              粘贴货号 / SKC / SPU 一键匹配勾选
            </h3>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              支持换行、逗号、分号或空格分隔；将自动在当前选中的店铺范围内精确匹配并加入勾选列表。
            </p>
            <textarea
              rows={8}
              value={pasteRaw}
              onChange={(e) => setPasteRaw(e.target.value)}
              placeholder={"例如：\nSH2401001\nsz240100112345\nSPU123456"}
              className="mt-3 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5 font-mono text-xs"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPasteModalOpen(false)}
                className="rounded-lg border border-[var(--border-default)] px-3.5 py-1.5 text-xs text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={matchingPaste || parseBatchCodeTokens(pasteRaw).length === 0}
                onClick={() => void handlePasteMatch()}
                className="rounded-lg bg-[var(--accent-primary)] px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
              >
                {matchingPaste ? "匹配中…" : "匹配并勾选"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <OperationsToolsConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        operationType={operationType}
        selectedProducts={selectedProducts}
        shelfState={shelfState}
        inventoryConfig={inventoryConfig}
        titleConfig={titleConfig}
        priceConfig={priceConfig}
        onJobCreated={handleJobCreated}
      />
    </div>
  );
}
