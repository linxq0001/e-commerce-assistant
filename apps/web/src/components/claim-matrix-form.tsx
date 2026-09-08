"use client";

import { useState } from "react";

export function ClaimMatrixForm({
  products,
  stores,
}: {
  products: Array<{ sourceProductId: string; label: string; platform: string }>;
  stores: Array<{ storeId: string; label: string; platform: string }>;
}) {
  const [productIds, setProductIds] = useState<string[]>([]);
  const [storeIds, setStoreIds] = useState<string[]>([]);
  const pairs = productIds.flatMap((productId) =>
    storeIds.map((storeId) => ({ productId, storeId })));
  return (
    <form id="claims" action="/api/publishing/claims" method="post" className="scroll-mt-5 border-t border-[#e2cfd0] bg-[#fff0e7] p-5 sm:p-6 lg:border-l lg:border-t-0">
      <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#c24b61]">03 · Matrix</p>
      <h2 className="mt-1 text-lg font-semibold">批量认领到店铺</h2>
      <label className="mt-4 block text-xs font-medium">商品（可多选）</label>
      <select name="sourceProductId" multiple required onChange={(event) =>
        setProductIds([...event.currentTarget.selectedOptions].map(({ value }) => value))}
        className={`${inputClass} min-h-24`}>
        {products.map((product) => <option key={product.sourceProductId} value={product.sourceProductId}>{product.label}</option>)}
      </select>
      <label className="mt-3 block text-xs font-medium">店铺（可多选）</label>
      <select name="storeId" multiple required onChange={(event) =>
        setStoreIds([...event.currentTarget.selectedOptions].map(({ value }) => value))}
        className={`${inputClass} min-h-24`}>
        {stores.map((store) => <option key={store.storeId} value={store.storeId}>{store.label}</option>)}
      </select>
      <input name="categoryId" placeholder="末级类目 ID（已有映射可留空）" className={inputClass} />
      <div className="mt-3 rounded-xl border border-[#cbaeb5] bg-white/70 p-3 text-xs">
        <p className="font-semibold">确认组合 · {pairs.length}</p>
        {pairs.length ? (
          <ul className="mt-2 max-h-24 space-y-1 overflow-auto text-[#835c71]">
            {pairs.map(({ productId, storeId }) => <li key={`${productId}:${storeId}`}>
              {productLabel(products, productId)} → {storeLabel(stores, storeId)}{isSamePlatform(products, stores, productId, storeId) ? " · 同平台来源" : ""}
            </li>)}
          </ul>
        ) : <p className="mt-1 text-[#835c71]">选择商品和店铺后，这里会列出每个独立目标。</p>}
      </div>
      <button className="mt-4 rounded-full bg-[#c24b61] px-4 py-2.5 text-xs font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2">创建商品 × 店铺组合</button>
    </form>
  );
}

const inputClass = "mt-3 block w-full rounded-xl border border-[#e2cfd0] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#c24b61] focus:ring-2 focus:ring-[#c24b61]/15";

function productLabel(products: Array<{ sourceProductId: string; label: string }>, id: string) {
  return products.find(({ sourceProductId }) => sourceProductId === id)?.label ?? id;
}

function storeLabel(stores: Array<{ storeId: string; label: string }>, id: string) {
  return stores.find(({ storeId }) => storeId === id)?.label ?? id;
}

function isSamePlatform(
  products: Array<{ sourceProductId: string; platform: string }>,
  stores: Array<{ storeId: string; platform: string }>,
  productId: string,
  storeId: string,
) {
  const source = products.find(({ sourceProductId }) => sourceProductId === productId)?.platform;
  const target = stores.find(({ storeId: id }) => id === storeId)?.platform;
  return source === "aliexpress" && target === "aliexpress-global" ||
    source === "shein" && target === "shein-us-marketplace";
}
