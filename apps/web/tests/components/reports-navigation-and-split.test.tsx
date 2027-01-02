import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

const navMocks = vi.hoisted(() => ({
  push: vi.fn(),
  redirect: vi.fn((url: string): never => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navMocks.push }),
  usePathname: () => "/reports/order-summary",
  redirect: navMocks.redirect,
}));

vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({
      children,
      href,
      prefetch: _prefetch,
      ...props
    }: {
      children: ReactNode;
      href: string;
      prefetch?: boolean;
    }) => {
      void _prefetch;
      return createElement("a", { href, ...props }, children);
    },
  };
});

import ReportsIndexPage from "@/app/reports/page";
import OrderSummaryReportPage from "@/app/reports/order-summary/page";
import { OrderSummaryAnalyticsWorkspace } from "@/components/reports/order-summary-analytics-workspace";
import { OrderSummaryReportWorkspace } from "@/components/reports/order-summary-report-workspace";
import {
  buildOrderSummaryFilterParams,
  buildReportsRedirectUrl,
  parseOrderSummaryFilterParams,
} from "@/components/reports/order-summary-shared";
import { resolveReportsHeaderMeta } from "@/components/reports/reports-header";

describe("reports navigation and split pages", () => {
  beforeEach(() => {
    navMocks.push.mockClear();
    navMocks.redirect.mockClear();
  });

  test("resolves reports header metadata for 订单汇总, 运营分析, and 商品每日监控 routes", () => {
    expect(resolveReportsHeaderMeta("/reports").title).toBe("订单汇总");
    expect(resolveReportsHeaderMeta("/reports/order-summary").title).toBe("订单汇总");
    expect(resolveReportsHeaderMeta("/reports/analytics").title).toBe("运营分析");
    expect(resolveReportsHeaderMeta("/reports/analytics").eyebrow).toBe("运营报表");
    expect(resolveReportsHeaderMeta("/reports/product-daily").title).toBe("商品每日监控");
    expect(resolveReportsHeaderMeta("/reports/product-daily").eyebrow).toBe("运营报表");
    expect(resolveReportsHeaderMeta("/reports/operations-tools").title).toBe("运营工具");
    expect(resolveReportsHeaderMeta("/reports/operations-tools").eyebrow).toBe("运营报表");
  });

  test("parses, serializes, and preserves query parameters across report redirects", () => {
    const parsed = parseOrderSummaryFilterParams({
      month: "2026-11",
      storeId: ["s1", "s2"],
      productCode: "SHOE-001",
      orderNumber: "ORD-1",
      tab: "analytics",
    });
    expect(parsed).toEqual({
      month: "2026-11",
      storeId: "s1",
      productCode: "SHOE-001",
      orderNumber: "ORD-1",
      orderDateFrom: "",
      orderDateTo: "",
      afterSaleDateFrom: "",
      afterSaleDateTo: "",
    });

    const serialized = buildOrderSummaryFilterParams(parsed);
    expect(serialized.toString()).toBe(
      "month=2026-11&productCode=SHOE-001&orderNumber=ORD-1&storeId=s1",
    );

    expect(
      buildReportsRedirectUrl("/reports/analytics", {
        tab: "analytics",
        month: "2026-11",
        storeId: "s1",
      }),
    ).toBe("/reports/analytics?month=2026-11&storeId=s1");

    expect(
      buildReportsRedirectUrl("/reports/order-summary", {
        tab: "details",
      }),
    ).toBe("/reports/order-summary");
  });

  test("renders 订单明细 workspace without the legacy segmented analytics tab bar", () => {
    const html = renderToStaticMarkup(
      <OrderSummaryReportWorkspace initialFilters={{ month: "2026-11" }} />,
    );

    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain("订单汇总视图切换");
    expect(html).toContain("统计月份");
    expect(html).toContain("立即同步");
    expect(html).toContain("导出 CSV");
    expect(html).toContain("正在加载月度订单明细...");
  });

  test("renders standalone 运营分析 workspace with filter bar, sync controls, and loading state", () => {
    const html = renderToStaticMarkup(
      <OrderSummaryAnalyticsWorkspace initialFilters={{ month: "2026-11", storeId: "s1" }} />,
    );

    expect(html).toContain("统计月份");
    expect(html).toContain("立即同步");
    expect(html).toContain("查看订单明细");
    expect(html).toContain("/reports/order-summary?month=2026-11&amp;storeId=s1");
    expect(html).toContain("输入货号模糊搜索");
    expect(html).toContain("售后率 / 售后损失");
    expect(html).toContain("正在汇总运营分析数据...");
  });

  test("redirects legacy ?tab=analytics queries to /reports/analytics and /reports to /reports/order-summary", async () => {
    await expect(
      OrderSummaryReportPage({
        searchParams: Promise.resolve({ tab: "analytics", month: "2026-11", storeId: "s1" }),
      }),
    ).rejects.toThrow("NEXT_REDIRECT:/reports/analytics?month=2026-11&storeId=s1");

    await expect(
      ReportsIndexPage({
        searchParams: Promise.resolve({ month: "2026-11" }),
      }),
    ).rejects.toThrow("NEXT_REDIRECT:/reports/order-summary?month=2026-11");

    await expect(
      ReportsIndexPage({
        searchParams: Promise.resolve({ tab: "analytics", month: "2026-11" }),
      }),
    ).rejects.toThrow("NEXT_REDIRECT:/reports/analytics?month=2026-11");
  });
});
