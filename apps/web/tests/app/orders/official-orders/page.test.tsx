import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { report } from "../report-fixture.js";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/orders/official-orders" }));

const loadOrderProfitReport = vi.hoisted(() => vi.fn());
const loadOrderSyncData = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settlement-service-client", () => ({ loadOrderProfitReport, loadOrderSyncData }));
const loadSelectionProductImages = vi.hoisted(() => vi.fn());
vi.mock("@/lib/collection-service-client", () => ({ loadSelectionProductImages }));

import { QueryProvider } from "../../../../src/components/providers/query-provider.js";
import OfficialOrdersPage from "../../../../src/app/orders/official-orders/page.js";

const renderWithQuery = (node: ReactNode) =>
  renderToStaticMarkup(<QueryProvider>{node}</QueryProvider>);

describe("official orders page", () => {
  beforeEach(() => {
    loadOrderSyncData.mockResolvedValue({ available: true, statuses: [], runs: [] });
  });
  test("collapses store details by default and displays the Beijing schedule", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);
    loadOrderSyncData.mockResolvedValue({
      available: true,
      statuses: [{ storeId: "2", storeName: "女鞋-002", status: "failed", lastSuccessAt: null,
        nextSyncAt: "2026-11-27T19:00:00.000Z", lastError: "同步失败" }],
      runs: [],
    });
    const html = renderWithQuery(await OfficialOrdersPage({}));
    expect(html).toMatch(/<details(?![^>]*\bopen\b)[^>]*><summary/);
    expect(html).toContain("每天 03:00（北京时间）");
    expect(html).toContain("1 家待处理");
    expect(html).toContain("2026-11-28 03:00");
    expect(html).toContain("立即同步");
  });

  test("opens the sync panel and displays redirect notices or errors", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);
    loadOrderSyncData.mockResolvedValue({ available: true, statuses: [], runs: [] });

    const html = renderWithQuery(await OfficialOrdersPage({
      searchParams: Promise.resolve({ notice: "订单与售后退货同步已开始。" }),
    }));

    expect(html).toMatch(/<details[^>]*\bopen(?:=""| )/);
    expect(html).toContain("订单与售后退货同步已开始。");
  });
  test("keeps synced orders and the sync panel visible when pricing is unavailable", async () => {
    loadOrderProfitReport.mockResolvedValue({
      available: true,
      report: { ...report({ supplierPriceCny: null, profitCny: null, missingPriceLineCount: 1 }), pricingUnavailable: true },
    });

    const html = renderWithQuery(await OfficialOrdersPage({}));

    expect(loadOrderProfitReport).toHaveBeenCalledWith({
      allowMissingPricing: true,
      view: "official-orders",
      page: 1,
      pageSize: 20,
    });
    expect(html).toContain("店铺自动同步");
    expect(html).toContain("GSU1SN44T0006S0");
    expect(html).toContain("采购成本和收益暂未计算");
    expect(html).not.toContain("缺选品记录");
  });

  test("keeps the sync panel visible when the order report fails", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: false, error: "订单暂时无法读取。" });
    const html = renderWithQuery(await OfficialOrdersPage({}));
    expect(html).toContain("店铺自动同步");
    expect(html).toContain("订单暂时无法读取。");
  });
  test("lists every official order with its receipt mark, cost and profit", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);

    const html = renderWithQuery(await OfficialOrdersPage({}));

    expect(html).toContain("官方订单");
    expect(html).toContain("货代已签收 20 单");
    expect(html).toContain("女鞋-001");
    expect(html).toContain("弘联 · 已签收 9月6号");
    expect(html).toContain("GSU1SN44T0006S0");
    expect(html).toContain("已签收 9月6号");
    expect(html).toContain("已出单未收");
    expect(html).toContain("未下单");
    expect(html).toContain("¥96.60");
    expect(html).toContain("¥177.31");
    expect(html).toContain("¥46.90");
    expect(html).toContain("¥12.81");
    expect(html).toContain("搜索店铺、货代、订单号、货号、商品或运单号");
  });

  test("keeps the order number first and gives the order time its own column", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);

    const html = renderWithQuery(await OfficialOrdersPage({}));

    const headers = [...html.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)]
      .map((match) => match[1]!.replace(/<[^>]+>/g, "").trim());
    expect(headers[0]).toBe("商品图");
    expect(headers[1]).toBe("订单号");
    expect(headers[2]).toBe("店铺");
    expect(headers[3]).toBe("订单时间");
    expect(headers[4]).toBe("商品");
    expect(headers.indexOf("结算收入")).toBeGreaterThan(-1);
    expect(headers.indexOf("结算收入")).toBeLessThan(headers.indexOf("货代支出"));
    expect(headers.indexOf("货代支出")).toBeLessThan(headers.indexOf("收益"));
    expect(html).toContain("2026-09-04 11:58:05");
  });

  test("keeps full order, product, and tracking numbers readable with copy actions", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);

    const html = renderWithQuery(await OfficialOrdersPage({}));

    expect(html).toContain("overflow-x-auto");
    expect(html).toContain("<colgroup>");
    expect(html).toContain('aria-label="复制订单号 ');
    expect(html).toContain('aria-label="复制货号 ');
    expect(html).toContain('aria-label="复制运单号 ');
  });

  test("lets the user choose how many orders to show on each page", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);

    const html = renderWithQuery(await OfficialOrdersPage({}));

    expect(html).toContain('aria-label="每页显示"');
    expect(html).toContain('<option value="20" selected="">20 条 / 页</option>');
    expect(html).toContain('<option value="50">50 条 / 页</option>');
    expect(html).toContain('<option value="100">100 条 / 页</option>');
  });

  test("renders rows in the order the service returned, newest official order first", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);

    const html = renderWithQuery(await OfficialOrdersPage({}));

    // 服务按下单时间倒序返回；页面不再按收货日期重排。
    expect(html.indexOf("GSU1SN44T0006S0")).toBeGreaterThan(-1);
    expect(html).toContain("2026-09-04 11:58:05");
    expect(html).toContain("2026-09-16 10:00:00");
  });

  test("shows the collected product thumbnail for the order line", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([{
      sourceProductId: "collected-976133698596",
      resourceRef: "collected-976133698596/SKC-1/images/main.jpg",
      alt: "Women's Platform Ankle Boots",
    }]);

    const html = renderWithQuery(await OfficialOrdersPage({}));

    expect(loadSelectionProductImages).toHaveBeenCalledWith(["collected-976133698596", "", ""]);
    expect(html).toContain("/api/collection/shared-products/collected-976133698596/assets?ref=");
  });

  test("offers a collection button for lines whose product has no image yet", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);

    const html = renderWithQuery(await OfficialOrdersPage({}));

    expect(html).toContain("点击采集");
    expect(html).toContain('aria-label="采集商品图"');
    // 没有入选记录的行没法采集，只能显示占位。
    expect(html).toContain("无图");
  });

  test("flags lines whose product has no selection record", async () => {
    loadOrderProfitReport.mockResolvedValue({
      available: true,
      report: report({ supplierPriceCny: null, profitCny: null, missingPriceLineCount: 1 }),
    });
    loadSelectionProductImages.mockResolvedValue([]);

    const html = renderWithQuery(await OfficialOrdersPage({}));

    expect(html).toContain("缺选品记录");
  });
});
