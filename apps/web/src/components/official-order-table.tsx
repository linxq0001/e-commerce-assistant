"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import { money, profitNode, shortProductName, specSummary, usd } from "@/components/order-profit-format";
import { OrderProductThumbnail, type OrderProfitImage } from "@/components/order-product-thumbnail";
import { PaginationNav } from "@/components/ui/pagination-nav";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { OfficialOrderRow, OrderProfitPagination } from "@/lib/order-profit-types";

const defaultPageSize = 20;
const pageSizeOptions = [20, 50, 100];
type ReceiptFilter = "all" | "received" | "pending";
type SortOrder = "newest" | "oldest";
/**
 * 同一批官方订单行的两种视角：`official` 按下单时间看（默认全部订单），
 * `forwarder` 按货代收货日看（只含已签收的行）。
 */
export type OrderTableVariant = "official" | "forwarder";

export interface OfficialOrderServerPagination extends OrderProfitPagination {
  query: string;
  receipt: ReceiptFilter;
  sort: SortOrder;
}

export function OfficialOrderTable({
  rows,
  images = [],
  variant = "official",
  pricingUnavailable = false,
  serverPagination,
}: {
  rows: OfficialOrderRow[];
  images?: OrderProfitImage[];
  variant?: OrderTableVariant;
  pricingUnavailable?: boolean;
  serverPagination?: OfficialOrderServerPagination;
}) {
  const forwarder = variant === "forwarder";
  const router = useRouter();
  const pathname = usePathname();
  const [localQuery, setLocalQuery] = useState(serverPagination?.query ?? "");
  const [localReceipt, setLocalReceipt] = useState<ReceiptFilter>(forwarder ? "received" : "all");
  const [localOrder, setLocalOrder] = useState<SortOrder>(forwarder ? "oldest" : "newest");
  const [localPageSize, setLocalPageSize] = useState(defaultPageSize);
  const [localPage, setLocalPage] = useState(1);
  const [openKey, setOpenKey] = useState("");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const query = localQuery;
  const receipt = serverPagination ? serverPagination.receipt : localReceipt;
  const order = serverPagination ? serverPagination.sort : localOrder;
  const pageSize = serverPagination ? serverPagination.pageSize : localPageSize;
  const page = serverPagination ? serverPagination.page : localPage;

  useEffect(() => () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
  }, []);

  const navigateServer = (updates: {
    page?: number;
    pageSize?: number;
    q?: string;
    receipt?: ReceiptFilter;
    sort?: SortOrder;
  }) => {
    const next = new URLSearchParams();
    const nextPage = updates.page ?? (serverPagination?.page ?? 1);
    const nextPageSize = updates.pageSize ?? (serverPagination?.pageSize ?? defaultPageSize);
    const nextQ = (updates.q ?? query).trim();
    const nextReceipt = updates.receipt ?? receipt;
    const nextSort = updates.sort ?? order;
    if (nextPage > 1) next.set("page", String(nextPage));
    if (nextPageSize !== defaultPageSize) next.set("pageSize", String(nextPageSize));
    if (nextQ) next.set("q", nextQ);
    if (!forwarder && nextReceipt !== "all") next.set("receipt", nextReceipt);
    const defaultSort: SortOrder = forwarder ? "oldest" : "newest";
    if (nextSort !== defaultSort) next.set("sort", nextSort);
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const imageBySourceId = useMemo(() => new Map(images.map((image) => [image.sourceProductId, image])), [images]);

  const filtered = useMemo(() => {
    if (serverPagination) return rows;
    const keyword = query.trim().toLowerCase();
    const list = rows.filter((row) => {
      if (receipt === "received" && !row.received) return false;
      if (receipt === "pending" && row.received) return false;
      if (!keyword) return true;
      return [row.storeName, row.forwarderName, row.orderNumber, row.productCode, row.productName, row.spec, row.trackingNumber]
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
  }, [rows, query, receipt, order, forwarder, serverPagination]);

  const totalCount = serverPagination ? serverPagination.totalCount : filtered.length;
  const pageCount = serverPagination ? serverPagination.pageCount : Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = serverPagination ? serverPagination.page : Math.min(page, pageCount);
  const visible = serverPagination ? rows : filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const receivedCount = serverPagination ? serverPagination.receivedCount : filtered.filter((row) => row.received).length;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          value={query}
          onChange={(event) => {
            const value = event.target.value;
            setLocalQuery(value);
            setLocalPage(1);
            if (serverPagination) {
              if (debounceRef.current) clearTimeout(debounceRef.current);
              debounceRef.current = setTimeout(() => {
                navigateServer({ q: value, page: 1 });
              }, 250);
            }
          }}
          placeholder="搜索店铺、货代、订单号、货号、商品或运单号"
          aria-label="搜索官方订单"
          className="min-h-10 w-full max-w-sm rounded-md border border-stone-300 bg-white px-3 text-sm"
        />
        {forwarder ? null : (
          <Segmented
            label="货代签收"
            value={receipt}
            onChange={(value) => {
              setLocalReceipt(value);
              setLocalPage(1);
              if (serverPagination) navigateServer({ receipt: value, page: 1 });
            }}
            options={[["all", "全部"], ["received", "已签收"], ["pending", "未签收"]]}
          />
        )}
        <Segmented
          label={forwarder ? "收货日期" : "下单时间排序"}
          value={order}
          onChange={(value) => {
            setLocalOrder(value);
            if (serverPagination) navigateServer({ sort: value, page: 1 });
          }}
          options={[["newest", "新→旧"], ["oldest", "旧→新"]]}
        />
        <p className="ml-auto text-xs text-stone-600">
          {forwarder ? (
            <>共 <span className="font-medium tabular-nums">{totalCount}</span> 件</>
          ) : (
            <>
              共 <span className="font-medium tabular-nums">{totalCount}</span> 行，已签收
              <span className="mx-1 font-medium tabular-nums text-emerald-800">{receivedCount}</span>行
            </>
          )}
        </p>
      </div>

      <div className="overflow-x-auto rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)]">
        <table className="w-full min-w-[1520px] table-fixed border-collapse text-sm">
          <colgroup>
            <col style={{ width: "56px" }} />
            <col style={{ width: "184px" }} />
            <col style={{ width: "84px" }} />
            <col style={{ width: "136px" }} />
            <col style={{ width: "220px" }} />
            <col style={{ width: "148px" }} />
            <col style={{ width: "224px" }} />
            <col style={{ width: "144px" }} />
            <col style={{ width: "82px" }} />
            <col style={{ width: "82px" }} />
            <col style={{ width: "82px" }} />
            <col style={{ width: "82px" }} />
            <col style={{ width: "44px" }} />
          </colgroup>
          <thead className="bg-[var(--bg-table-head)] text-left text-[var(--text-primary)]">
            <tr>
              <th className="border-b border-stone-300 px-1.5 py-2">
                <span className="sr-only">商品图</span>
              </th>
              <th className="truncate border-b border-stone-300 px-2 py-2 font-medium">订单号</th>
              <th className="truncate border-b border-stone-300 px-2 py-2 font-medium">店铺</th>
              <th className="truncate border-b border-stone-300 px-2 py-2 font-medium">{forwarder ? "收货日" : "订单时间"}</th>
              <th className="truncate border-b border-stone-300 px-2 py-2 font-medium">商品</th>
              <th className="truncate border-b border-stone-300 px-2 py-2 font-medium">货号</th>
              <th className="truncate border-b border-stone-300 px-2 py-2 font-medium">运单号</th>
              <th className="truncate border-b border-stone-300 px-2 py-2 font-medium">
                {forwarder ? "货代" : "货代签收"}
              </th>
              <th className="truncate border-b border-stone-300 px-1.5 py-2 text-right font-medium">结算收入</th>
              <th className="truncate border-b border-stone-300 px-1.5 py-2 text-right font-medium">货代支出</th>
              <th className="truncate border-b border-stone-300 px-1.5 py-2 text-right font-medium">商品成本</th>
              <th className="truncate border-b border-stone-300 px-1.5 py-2 text-right font-medium">收益</th>
              <th className="border-b border-stone-300 px-1 py-2" />
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const key = `${row.storeId}|${row.orderNumber}|${row.spec}|${row.officialRow}`;
              return (
                <RowGroup
                  key={key}
                  row={row}
                  image={row.sourceProductId ? imageBySourceId.get(row.sourceProductId) : undefined}
                  forwarder={forwarder}
                  pricingUnavailable={pricingUnavailable}
                  open={openKey === key}
                  onToggle={() => setOpenKey(openKey === key ? "" : key)}
                />
              );
            })}
          </tbody>
        </table>
        {visible.length === 0 ? (
          <p className="px-4 py-6 text-sm text-stone-500">
            {rows.length === 0 ? "还没有官方订单，可等待店铺自动同步或前往导入文件。" : "没有匹配的订单。"}
          </p>
        ) : null}
      </div>

      {totalCount > 0 ? (
        <PaginationNav
          variant="standalone"
          ariaLabel="官方订单分页"
          page={currentPage}
          pageCount={pageCount}
          pageSize={pageSize}
          pageSizes={pageSizeOptions}
          totalCount={totalCount}
          onPageChange={(target) => {
            setLocalPage(target);
            if (serverPagination) navigateServer({ page: target });
          }}
          onPageSizeChange={(size) => {
            setLocalPageSize(size);
            setLocalPage(1);
            if (serverPagination) navigateServer({ pageSize: size, page: 1 });
          }}
        />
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
      <span className="text-[13px] font-medium text-[var(--text-secondary)]">{label}</span>
      <SegmentedControl ariaLabel={label} value={value} onChange={onChange} options={options} />
    </div>
  );
}

function RowGroup({ row, image, forwarder, pricingUnavailable, open, onToggle }: {
  row: OfficialOrderRow;
  image?: OrderProfitImage | undefined;
  forwarder: boolean;
  pricingUnavailable: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const missingPrice = pricingUnavailable ? "暂不可用" : "缺选品记录";
  return (
    <>
      <tr className="border-b border-stone-200 align-top hover:bg-stone-50">
        <td className="overflow-hidden px-1.5 py-2">
          <OrderProductThumbnail image={image} selectionId={row.selectionId} />
        </td>
        <td className="px-2 py-2 font-medium">
          <CopyableText value={row.orderNumber} label="订单号" strong />
        </td>
        <td className="truncate px-2 py-2 text-stone-600" title={row.storeName}>{row.storeName}</td>
        <td className="whitespace-nowrap px-2 py-2 font-mono text-xs tabular-nums text-stone-600" title={forwarder ? row.receivedLabel || row.receivedOn : row.orderCreatedAt || "—"}>
          {forwarder ? row.receivedLabel || row.receivedOn : formatOrderDateTime(row.orderCreatedAt)}
        </td>
        <td className="overflow-hidden px-2 py-2">
          <div className="min-w-0">
            <span className="block truncate" title={row.productName}>
              {shortProductName(row.productName, row.productCode)}
            </span>
            <span className="mt-0.5 block truncate text-xs text-[var(--text-muted)]" title={specSummary(row.spec, row.size)}>{specSummary(row.spec, row.size)}</span>
          </div>
        </td>
        <td className="px-2 py-2 text-stone-600">
          <CopyableText value={row.productCode} label="货号" />
        </td>
        <td className="px-2 py-2 text-stone-600">
          <CopyableText value={row.trackingNumber} label="运单号" />
        </td>
        {forwarder ? (
          <td className="truncate px-2 py-2" title={row.forwarderName || "—"}>{row.forwarderName || "—"}</td>
        ) : (
          <td className="overflow-hidden px-2 py-2">
            {row.received ? (
              <span className="block truncate rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800" title={`${row.forwarderName} · 已签收 ${row.receivedLabel}`}>
                {row.forwarderName} · 已签收 {row.receivedLabel}
              </span>
            ) : (
              <span className="block truncate rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                {row.pendingReason === "not_shipped" ? "未下单" : "已出单未收"}
              </span>
            )}
          </td>
        )}
        <td className="truncate px-1.5 py-2 text-right tabular-nums">{row.received && row.incomeCny !== null ? money(row.incomeCny) : "—"}</td>
        <td className="truncate px-1.5 py-2 text-right tabular-nums">{row.received && row.forwarderCostCny !== null ? money(row.forwarderCostCny) : "—"}</td>
        <td className="truncate px-1.5 py-2 text-right tabular-nums">
          {!row.received ? "—" : row.totalCostCny === null ? <span className="text-amber-700">{missingPrice}</span> : money(row.totalCostCny)}
        </td>
        <td className="truncate px-1.5 py-2 text-right font-medium tabular-nums">{row.received ? profitNode(row.profitCny) : "—"}</td>
        <td className="px-1 py-2 text-center">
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
          <td colSpan={13} className="px-4 py-3.5">
            <div className="grid gap-3.5 lg:grid-cols-12">
              <DetailGroup title="货代支出" className="lg:col-span-3">
                {row.received ? (
                  <>
                    <Detail label="货代" value={row.forwarderName} />
                    <Detail label="国际物流费" value={money(row.intlFreightCny ?? 0)} />
                    {(row.lastMileCny ?? 0) > 0 ? <Detail label="尾程面单" value={money(row.lastMileCny ?? 0)} /> : null}
                    {(row.operationFeeCny ?? 0) > 0 ? <Detail label="操作费" value={money(row.operationFeeCny ?? 0)} /> : null}
                    <Detail label="打包费" value={money(row.packingCny ?? 0)} />
                    <Detail label="小计" value={money(row.forwarderCostCny ?? 0)} strong />
                  </>
                ) : (
                  <Detail label="状态" value={row.pendingReason === "not_shipped" ? "还没下单，货代未收货" : "平台已出运单，货代台账未见收货"} />
                )}
              </DetailGroup>
              <DetailGroup title={row.received ? "其他成本" : "履约状态"} className="lg:col-span-3">
                {row.received ? (
                  <>
                    <Detail label="采购价" value={row.supplierPriceCny === null ? missingPrice : money(row.supplierPriceCny)} />
                    <Detail label="国内运费" value={row.shippingCostCny === null ? "—" : money(row.shippingCostCny)} />
                    <Detail
                      label={`尾程运费${lastMileFreightSuffix(row.lastMileFreightSource)}`}
                      value={money(row.lastMileFreightCny ?? 0)}
                    />
                    <Detail label="小计" value={row.totalCostCny === null ? "—" : money(row.totalCostCny + (row.lastMileFreightCny ?? 0))} strong />
                  </>
                ) : (
                  <>
                    <Detail label="要求时间" value={formatOrderDateTime(row.requiredAt)} />
                    <Detail label="官方状态" value={row.orderStatus || "—"} />
                  </>
                )}
              </DetailGroup>
              <div className="rounded-lg border border-stone-200 bg-white px-4 py-3 lg:col-span-6">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-2">
                  <div className="flex items-center gap-2">
                    <p className="text-xs font-semibold text-stone-700">订单信息</p>
                    <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[11px] font-medium text-stone-600">
                      {row.storeName}
                    </span>
                  </div>
                  {row.orderStatus ? (
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200/70">
                      {row.orderStatus}
                    </span>
                  ) : null}
                </div>
                <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
                  <OrderMetaField label="官方订单号" value={row.orderNumber} mono copyable />
                  {row.received ? (
                    <>
                      <OrderMetaField
                        label="结算收入"
                        value={money(row.incomeCny ?? 0)}
                        subValue={usd(row.expectedIncomeUsd)}
                        mono
                        emphasis
                      />
                      <OrderMetaField label="下单时间" value={formatOrderDateTime(row.orderCreatedAt)} title={row.orderCreatedAt || undefined} mono />
                      <OrderMetaField label="货代内部订单号" value={row.internalOrderId || "—"} mono copyable />
                      <OrderMetaField label="卖家包裹" value={row.packageCode || "—"} mono copyable />
                      <OrderMetaField label="要求时间" value={formatOrderDateTime(row.requiredAt)} title={row.requiredAt || undefined} mono />
                      <OrderMetaField label="商品 ID" value={row.productId || "—"} mono copyable />
                      <OrderMetaField label="商品重量" value={row.weightKg > 0 ? `${row.weightKg} kg` : "—"} mono />
                    </>
                  ) : (
                    <>
                      <OrderMetaField label="下单时间" value={formatOrderDateTime(row.orderCreatedAt)} title={row.orderCreatedAt || undefined} mono />
                      <OrderMetaField label="运单号" value={row.trackingNumber || "—"} mono copyable />
                      <OrderMetaField label="商品 ID" value={row.productId || "—"} mono copyable />
                    </>
                  )}
                </dl>
              </div>
            </div>
            {row.received ? (
              <p className="mt-3 border-t border-stone-200 pt-2 text-[11px] text-stone-500">
                收益 = 结算收入 {money(row.incomeCny ?? 0)} − 货代支出 {money(row.forwarderCostCny ?? 0)}
                {row.totalCostCny === null ? " − 商品成本" : ` − 商品成本 ${money(row.totalCostCny)}`}
                {" − "}尾程运费 {money(row.lastMileFreightCny ?? 0)}
                {row.profitCny === null ? `（${missingPrice}，收益留空）` : ` = ${money(row.profitCny)}`}
              </p>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}

const orderDateTimeFormatter = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatOrderDateTime(raw?: string | null): string {
  const text = raw?.trim() ?? "";
  if (!text) return "—";
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text)) return text;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? orderDateTimeFormatter.format(new Date(parsed)) : text;
}

function OrderMetaField({
  label,
  value,
  subValue,
  title,
  mono = false,
  copyable = false,
  emphasis = false,
}: {
  label: string;
  value: string;
  subValue?: string;
  title?: string | undefined;
  mono?: boolean;
  copyable?: boolean;
  emphasis?: boolean;
}) {
  const canCopy = copyable && Boolean(value.trim()) && value.trim() !== "—";
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-stone-500">{label}</dt>
      <dd
        title={title ?? value}
        className={[
          "mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-stone-900",
          mono ? "font-mono tabular-nums" : "",
          emphasis ? "font-semibold" : "font-medium",
        ].filter(Boolean).join(" ")}
      >
        {canCopy ? (
          <CopyableText value={value} label={label} strong={emphasis} />
        ) : (
          <span className="break-all">{value}</span>
        )}
        {subValue ? <span className="text-[11px] font-normal text-stone-500">({subValue})</span> : null}
      </dd>
    </div>
  );
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand below when Clipboard API is blocked.
    }
  }
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(textarea);
  return ok;
}

function CopyableText({
  value,
  label,
  strong = false,
}: {
  value?: string | null;
  label: string;
  strong?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const text = value?.trim() ?? "";

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  if (!text) return <span>—</span>;

  async function onCopy() {
    const ok = await copyTextToClipboard(text);
    if (!ok) {
      toast.error(`复制${label}失败，请手动选中复制`);
      return;
    }
    setCopied(true);
    toast.success(`已复制${label}：${text}`);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1500);
  }

  return (
    <span className="group inline-flex max-w-full items-center gap-1">
      <span
        className={`select-all break-all font-mono text-xs tabular-nums ${strong ? "font-semibold text-stone-900" : ""}`}
        title={text}
      >
        {text}
      </span>
      <button
        type="button"
        onClick={() => void onCopy()}
        aria-label={`复制${label} ${text}`}
        title={`复制${label}`}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded text-stone-400 transition-colors hover:bg-stone-100 hover:text-stone-700 focus-visible:text-stone-700"
      >
        {copied ? (
          <Check className="size-3.5 text-emerald-600" aria-hidden="true" />
        ) : (
          <Copy className="size-3.5" aria-hidden="true" />
        )}
      </button>
    </span>
  );
}

function Detail({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 ${strong ? "border-t border-stone-100 pt-1.5 font-medium text-stone-900" : ""}`}>
      <dt className="shrink-0 text-[11px] text-stone-500">{label}</dt>
      <dd className="truncate text-right text-xs tabular-nums" title={value}>{value}</dd>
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

function DetailGroup({ title, children, className = "" }: { title: string; children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-lg border border-stone-200 bg-white px-4 py-3 ${className}`}>
      <p className="mb-2 border-b border-stone-100 pb-2 text-xs font-semibold text-stone-700">{title}</p>
      <dl className="flex flex-col gap-1.5">{children}</dl>
    </div>
  );
}
