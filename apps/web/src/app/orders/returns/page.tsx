import Link from "next/link";
import { OrderProfitSection, OrderProfitTableShell, OrderProfitUnavailable } from "@/components/order-profit-states";
import { PaginationNav } from "@/components/ui/pagination-nav";
import { loadReturns, type ReturnCase } from "@/lib/settlement-service-client";

export const dynamic = "force-dynamic";

const defaultPageSize = 20;
const allowedPageSizes = [10, 20, 50, 100, 200] as const;

function parsePageSize(raw?: string): number {
  const parsed = Number(raw);
  return (allowedPageSizes as readonly number[]).includes(parsed) ? parsed : defaultPageSize;
}

function parsePage(raw?: string): number {
  const parsed = Math.floor(Number(raw));
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}

const returnCategories = [
  ["pending", "退货未寄出"],
  ["shipped", "退货已寄出"],
  ["refund-only", "仅退款"],
] as const;
type ReturnCategory = (typeof returnCategories)[number][0];

function returnsPageHref(status: ReturnCategory, page: number, pageSize: number): string {
  const params = new URLSearchParams({ status });
  if (page > 1) params.set("page", String(page));
  if (pageSize !== defaultPageSize) params.set("limit", String(pageSize));
  return `/orders/returns?${params.toString()}`;
}

const pendingReturnPattern = /^(待买家退货|等待买家退货|待买家寄回|待寄回|未寄出|待卖家上传面单|待揽收)$/;

function returnCategory(item: ReturnCase): ReturnCategory | undefined {
  const status = item.status.trim();
  if (status === "已取消" || status === "已关闭") return;
  const hasTracking = Boolean(item.trackingNumber.trim());
  const packageStatus = item.returnPackageStatus?.trim() ?? "";
  if (status === "同意退款" && !hasTracking) return "refund-only";
  if (status === "待买家退货" || pendingReturnPattern.test(status) || pendingReturnPattern.test(packageStatus)) {
    return "pending";
  }
  const returnNumber = item.returnNumber.trim();
  // 采集端在没有退货单号时用售后单号填充展示字段。
  const aftersalesNumber = item.returnId.slice(item.returnId.lastIndexOf("|") + 1);
  if (hasTracking && returnNumber && returnNumber !== aftersalesNumber) return "shipped";
}

const beijingTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  dateStyle: "short",
  timeStyle: "short",
});

function formatReturnTime(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? beijingTime.format(new Date(parsed)) : "—";
}

function MultilineCell({ lines, secondary = false }: { lines: Array<string | null | undefined>; secondary?: boolean }) {
  const visible = lines.map((line) => (line ?? "").trim()).filter(Boolean);
  if (visible.length === 0) return "—";
  return (
    <div className="flex flex-col gap-0.5 whitespace-normal">
      {visible.map((line, index) => (
        <span key={`${index}-${line}`} className={secondary && index > 0 ? "text-stone-500" : undefined}>
          {line}
        </span>
      ))}
    </div>
  );
}

export default async function ReturnsPage({
  searchParams,
}: {
  searchParams?: Promise<{ status?: string; page?: string; limit?: string }>;
}) {
  const params = (await searchParams) ?? {};
  const requested = params.status;
  const [selected, label] = returnCategories.find(([key]) => requested === key) ?? returnCategories[0];
  const result = await loadReturns();
  if (!result.available) return <OrderProfitUnavailable message={result.error} />;
  const cases = result.items.map((item) => ({ item, category: returnCategory(item) }));
  const rows = cases.filter(({ category }) => category === selected);
  const pageSize = parsePageSize(params.limit);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(parsePage(params.page), pageCount);
  const visibleRows = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const unclassified = cases.filter(({ category }) => category === undefined).length;
  return (
    <div className="flex flex-col gap-3">
      <nav aria-label="售后状态筛选" className="flex flex-wrap gap-2">
        {returnCategories.map(([key, name]) => (
          <Link key={key} href={returnsPageHref(key, 1, pageSize)} aria-current={selected === key ? "page" : undefined}
            className={`inline-flex min-h-9 items-center gap-2 rounded-md border border-stone-300 px-3 text-sm font-medium ${selected === key ? "bg-stone-900 text-white" : "bg-white/70"}`}>
            {name}<span className="tabular-nums">{cases.filter(({ category }) => category === key).length}</span>
          </Link>
        ))}
      </nav>
      <OrderProfitSection title="售后退货" hint={`${label} · ${rows.length} 单`}>
        <OrderProfitTableShell
          headers={["店铺", "退货单 / 订单", "商品", "平台状态 / 原因", "退款金额", "退货物流", "更新时间"]}
          emptyText={cases.length ? "这个状态下暂无售后单。" : "还没有同步到售后退货单。"}
          rows={visibleRows.map(({ item }) => [
            item.storeName,
            <MultilineCell key="ids" lines={[item.returnNumber, item.orderNumber]} secondary />,
            <MultilineCell key="items" lines={item.items.map((line) => `${line.productCode || line.sku} × ${line.quantity}`)} />,
            <MultilineCell key="status" lines={[item.status, item.reason]} secondary />,
            <span key="refund" className="block text-right tabular-nums">
              {item.currency && Number.isFinite(item.refundAmount) ? `${item.currency} ${item.refundAmount.toFixed(2)}` : "—"}
            </span>,
            <MultilineCell key="logistics" lines={[item.carrier, item.trackingNumber]} secondary />,
            formatReturnTime(item.updatedAt),
          ])}
        />
      </OrderProfitSection>
      {rows.length > 0 ? (
        <PaginationNav
          variant="standalone"
          ariaLabel="售后退货分页"
          page={currentPage}
          pageCount={pageCount}
          pageSize={pageSize}
          totalCount={rows.length}
          itemUnit="单"
          formAction="/orders/returns"
          sizeSelectId="returns-page-size"
          hiddenFields={[{ name: "status", value: selected }]}
        />
      ) : null}
      {unclassified > 0 ? <p className="text-xs text-stone-600">{unclassified} 单未计入上方统计。</p> : null}
    </div>
  );
}
