"use client";

import { useMemo, useState, type ReactNode } from "react";
import { money, profitNode, shortProductName, specSummary, usd } from "@/components/order-profit-format";
import { OrderProductThumbnail, type OrderProfitImage } from "@/components/order-product-thumbnail";
import type { OfficialOrderRow } from "@/lib/order-profit-types";

const pageSize = 20;
type ReceiptFilter = "all" | "received" | "pending";
type SortOrder = "newest" | "oldest";
/**
 * 同一批官方订单行的两种视角：`official` 按下单时间看（默认全部订单），
 * `forwarder` 按货代收货日看（只含已签收的行）。
 */
export type OrderTableVariant = "official" | "forwarder";

export function OfficialOrderTable({ rows, images = [], variant = "official" }: {
  rows: OfficialOrderRow[];
  images?: OrderProfitImage[];
  variant?: OrderTableVariant;
}) {
  const forwarder = variant === "forwarder";
  const [query, setQuery] = useState("");
  const [receipt, setReceipt] = useState<ReceiptFilter>(forwarder ? "received" : "all");
  const [order, setOrder] = useState<SortOrder>(forwarder ? "oldest" : "newest");
  const [page, setPage] = useState(1);
  const [openKey, setOpenKey] = useState("");

  const imageBySourceId = useMemo(() => new Map(images.map((image) => [image.sourceProductId, image])), [images]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const list = rows.filter((row) => {
      if (receipt === "received" && !row.received) return false;
      if (receipt === "pending" && row.received) return false;
      if (!keyword) return true;
      return [row.orderNumber, row.productCode, row.productName, row.spec, row.trackingNumber]
        .some((field) => field.toLowerCase().includes(keyword));
    });
    // 官方订单视角的基准序是服务返回的下单时间倒序，货代视角自己按收货日升序排。
    const base = forwarder
      ? [...list].sort((left, right) =>
        left.receivedOn.localeCompare(right.receivedOn)
        || left.internalOrderId.localeCompare(right.internalOrderId)
        || left.orderNumber.localeCompare(right.orderNumber))
      : list;
    const oldestFirst = order === "oldest";
    if (forwarder) return oldestFirst ? base : [...base].reverse();
    return oldestFirst ? [...base].reverse() : base;
  }, [rows, query, receipt, order, forwarder]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const visible = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const receivedCount = rows.filter((row) => row.received).length;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          value={query}
          onChange={(event) => { setQuery(event.target.value); setPage(1); }}
          placeholder="搜索订单号、货号、商品或运单号"
          aria-label="搜索官方订单"
          className="min-h-10 w-full max-w-sm rounded-md border border-stone-300 bg-white px-3 text-sm"
        />
        {forwarder ? null : (
          <Segmented
            label="货代签收"
            value={receipt}
            onChange={(value) => { setReceipt(value); setPage(1); }}
            options={[["all", "全部"], ["received", "已签收"], ["pending", "未签收"]]}
          />
        )}
        <Segmented
          label={forwarder ? "收货日期" : "下单时间排序"}
          value={order}
          onChange={(value) => setOrder(value)}
          options={[["newest", "新→旧"], ["oldest", "旧→新"]]}
        />
        <p className="ml-auto text-xs text-stone-600">
          {forwarder ? (
            <>共 <span className="font-medium tabular-nums">{filtered.length}</span> 件</>
          ) : (
            <>
              共 <span className="font-medium tabular-nums">{filtered.length}</span> 单，已签收
              <span className="mx-1 font-medium tabular-nums text-emerald-800">{receivedCount}</span>单
            </>
          )}
        </p>
      </div>

      <div className="overflow-x-auto rounded-md border border-stone-300 bg-white/70">
        <table className="w-full border-collapse text-xs">
          <thead className="bg-stone-100 text-left text-stone-600">
            <tr>
              <th className="w-14 border-b border-stone-300 px-2 py-2">
                <span className="sr-only">商品图</span>
              </th>
              <th className="whitespace-nowrap border-b border-stone-300 px-3 py-2 font-medium">订单号</th>
              <th className="whitespace-nowrap border-b border-stone-300 px-3 py-2 font-medium">{forwarder ? "收货日" : "订单时间"}</th>
              <th className="whitespace-nowrap border-b border-stone-300 px-3 py-2 font-medium">商品</th>
              <th className="whitespace-nowrap border-b border-stone-300 px-3 py-2 font-medium">货号</th>
              <th className="whitespace-nowrap border-b border-stone-300 px-3 py-2 font-medium">运单号</th>
              {forwarder ? null : (
                <th className="whitespace-nowrap border-b border-stone-300 px-3 py-2 font-medium">货代签收</th>
              )}
              <th className="whitespace-nowrap border-b border-stone-300 px-3 py-2 text-right font-medium">结算收入</th>
              <th className="whitespace-nowrap border-b border-stone-300 px-3 py-2 text-right font-medium">货代支出</th>
              <th className="whitespace-nowrap border-b border-stone-300 px-3 py-2 text-right font-medium">商品成本</th>
              <th className="whitespace-nowrap border-b border-stone-300 px-3 py-2 text-right font-medium">收益</th>
              <th className="border-b border-stone-300 px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const key = `${row.orderNumber}|${row.spec}|${row.officialRow}`;
              return (
                <RowGroup
                  key={key}
                  row={row}
                  image={row.sourceProductId ? imageBySourceId.get(row.sourceProductId) : undefined}
                  forwarder={forwarder}
                  open={openKey === key}
                  onToggle={() => setOpenKey(openKey === key ? "" : key)}
                />
              );
            })}
          </tbody>
        </table>
        {visible.length === 0 ? (
          <p className="px-4 py-6 text-sm text-stone-500">
            {rows.length === 0 ? "还没有导入官方订单。" : "没有匹配的订单。"}
          </p>
        ) : null}
      </div>

      {pageCount > 1 ? (
        <nav aria-label="官方订单分页" className="flex items-center justify-between gap-3 text-xs">
          <button type="button" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)} className="min-h-9 rounded-md border border-stone-300 bg-white px-3 disabled:opacity-40">上一页</button>
          <span className="text-stone-600">第 <span className="tabular-nums">{currentPage}</span> / <span className="tabular-nums">{pageCount}</span> 页</span>
          <button type="button" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)} className="min-h-9 rounded-md border border-stone-300 bg-white px-3 disabled:opacity-40">下一页</button>
        </nav>
      ) : null}
    </div>
  );
}

function Segmented<T extends string>({
  label, value, onChange, options,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<readonly [T, string]>;
}) {
  return (
    <div className="inline-flex items-center gap-2">
      <span className="text-xs text-stone-500">{label}</span>
      <div role="group" aria-label={label} className="inline-flex overflow-hidden rounded-md border border-stone-300">
        {options.map(([key, text]) => (
          <button
            key={key}
            type="button"
            aria-pressed={value === key}
            onClick={() => onChange(key)}
            className={`min-h-10 px-3 text-sm ${value === key ? "bg-stone-900 text-stone-50" : "bg-white text-stone-700 hover:bg-stone-100"}`}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

function RowGroup({ row, image, forwarder, open, onToggle }: {
  row: OfficialOrderRow;
  image?: OrderProfitImage | undefined;
  forwarder: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr className="border-b border-stone-200 align-top hover:bg-stone-50">
        <td className="px-2 py-2">
          <OrderProductThumbnail image={image} selectionId={row.selectionId} />
        </td>
        <td className="whitespace-nowrap px-3 py-2 font-medium">{row.orderNumber}</td>
        <td className="whitespace-nowrap px-3 py-2 tabular-nums text-stone-600">
          {forwarder ? row.receivedLabel || row.receivedOn : row.orderCreatedAt || "—"}
        </td>
        <td className="min-w-[240px] px-3 py-2">
          <div className="min-w-0">
            <span className="block max-w-[320px] truncate" title={row.productName}>
              {shortProductName(row.productName, row.productCode)}
            </span>
            <span className="mt-0.5 block text-[11px] text-stone-500">{specSummary(row.spec, row.size)}</span>
          </div>
        </td>
        <td className="whitespace-nowrap px-3 py-2 tabular-nums text-stone-600">{row.productCode}</td>
        <td className="whitespace-nowrap px-3 py-2 tabular-nums text-stone-600">{row.trackingNumber || "—"}</td>
        {forwarder ? null : (
          <td className="whitespace-nowrap px-3 py-2">
            {row.received ? (
              <span className="inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                已签收 {row.receivedLabel}
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                {row.pendingReason === "not_shipped" ? "未下单" : "已出单未收"}
              </span>
            )}
          </td>
        )}
        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{row.received && row.incomeCny !== null ? money(row.incomeCny) : "—"}</td>
        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{row.received && row.forwarderCostCny !== null ? money(row.forwarderCostCny) : "—"}</td>
        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
          {!row.received ? "—" : row.totalCostCny === null ? <span className="text-amber-700">缺选品记录</span> : money(row.totalCostCny)}
        </td>
        <td className="whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums">{row.received ? profitNode(row.profitCny) : "—"}</td>
        <td className="px-2 py-2 text-center">
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${open ? "收起" : "展开"} ${row.orderNumber} 明细`}
            onClick={onToggle}
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-stone-300 bg-white text-stone-600 hover:bg-stone-100"
          >
            {open ? "−" : "+"}
          </button>
        </td>
      </tr>
      {open ? (
        <tr className="border-b border-stone-200 bg-stone-50/80">
          <td colSpan={12} className="px-3 py-3">
            <div className="grid gap-4 lg:grid-cols-3">
              <DetailGroup title="货代支出">
                {row.received ? (
                  <>
                    <Detail label="国际物流费" value={money(row.intlFreightCny ?? 0)} />
                    {(row.lastMileCny ?? 0) > 0 ? <Detail label="尾程面单" value={money(row.lastMileCny ?? 0)} /> : null}
                    <Detail label="国内代打包" value={money(row.packingCny ?? 0)} />
                    <Detail label="小计" value={money(row.forwarderCostCny ?? 0)} strong />
                  </>
                ) : (
                  <Detail label="状态" value={row.pendingReason === "not_shipped" ? "还没下单，货代未收货" : "平台已出运单，货代台账未见收货"} />
                )}
              </DetailGroup>
              <DetailGroup title={row.received ? "其他成本" : "订单"}>
                {row.received ? (
                  <>
                    <Detail label="采购价" value={row.supplierPriceCny === null ? "缺选品记录" : money(row.supplierPriceCny)} />
                    <Detail label="国内运费" value={row.shippingCostCny === null ? "—" : money(row.shippingCostCny)} />
                    <Detail
                      label={`尾程运费${lastMileFreightSuffix(row.lastMileFreightSource)}`}
                      value={money(row.lastMileFreightCny ?? 0)}
                    />
                    <Detail label="小计" value={row.totalCostCny === null ? "—" : money(row.totalCostCny + (row.lastMileFreightCny ?? 0))} strong />
                  </>
                ) : (
                  <>
                    <Detail label="要求时间" value={row.requiredAt || "—"} />
                    <Detail label="官方状态" value={row.orderStatus} />
                  </>
                )}
              </DetailGroup>
              <DetailGroup title="订单" columns={2}>
                <Detail label="官方订单号" value={row.orderNumber} />
                <Detail label="下单时间" value={row.orderCreatedAt || "—"} />
                {row.received ? (
                  <>
                    <Detail label="结算收入" value={money(row.incomeCny ?? 0)} />
                    <Detail label="订单收入 USD" value={usd(row.expectedIncomeUsd)} />
                    <Detail label="货代内部订单号" value={row.internalOrderId} />
                    <Detail label="卖家包裹" value={row.packageCode || "—"} />
                    <Detail label="商品 ID" value={row.productId || "—"} />
                    <Detail label="商品重量" value={row.weightKg > 0 ? `${row.weightKg} kg` : "—"} />
                    <Detail label="官方状态" value={row.orderStatus} />
                    <Detail label="要求时间" value={row.requiredAt || "—"} />
                  </>
                ) : (
                  <>
                    <Detail label="运单号" value={row.trackingNumber || "—"} />
                    <Detail label="商品 ID" value={row.productId || "—"} />
                  </>
                )}
              </DetailGroup>
            </div>
            {row.received ? (
              <p className="mt-3 border-t border-stone-200 pt-2 text-[11px] text-stone-500">
                收益 = 结算收入 {money(row.incomeCny ?? 0)} − 货代支出 {money(row.forwarderCostCny ?? 0)}
                {row.totalCostCny === null ? " − 商品成本" : ` − 商品成本 ${money(row.totalCostCny)}`}
                {" − "}尾程运费 {money(row.lastMileFreightCny ?? 0)}
                {row.profitCny === null ? "（缺选品记录，收益留空）" : ` = ${money(row.profitCny)}`}
              </p>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}

function Detail({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 ${strong ? "font-medium" : ""}`}>
      <dt className="text-[11px] text-stone-500">{label}</dt>
      <dd className="text-xs tabular-nums">{value}</dd>
    </div>
  );
}

/** 尾程运费的来源说明，直接写在标签上，省得看的人猜这个数字从哪来。 */
function lastMileFreightSuffix(source: OfficialOrderRow["lastMileFreightSource"]): string {
  if (source === "official_fulfillment_fee") return "（官方履约服务费）";
  if (source === "forwarder_ledger") return "（货代台账）";
  if (source === "default") return "（缺省 21 元）";
  return "";
}

function DetailGroup({ title, children, columns = 1 }: { title: string; children: ReactNode; columns?: 1 | 2 }) {
  return (
    <div className="rounded border border-stone-200 bg-white px-3 py-2">
      <p className="mb-1.5 text-[11px] font-medium text-stone-500">{title}</p>
      <dl className={columns === 2 ? "grid gap-x-6 gap-y-1.5 sm:grid-cols-2" : "flex flex-col gap-1"}>{children}</dl>
    </div>
  );
}
