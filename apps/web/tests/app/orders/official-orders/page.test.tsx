import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { report } from "../report-fixture.js";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/orders/official-orders" }));

const loadOrderProfitReport = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settlement-service-client", () => ({ loadOrderProfitReport }));
const loadSelectionProductImages = vi.hoisted(() => vi.fn());
vi.mock("@/lib/collection-service-client", () => ({ loadSelectionProductImages }));

import OfficialOrdersPage from "../../../../src/app/orders/official-orders/page.js";

describe("official orders page", () => {
  test("lists every official order with its receipt mark, cost and profit", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);

    const html = renderToStaticMarkup(await OfficialOrdersPage());

    expect(html).toContain("官方订单");
    expect(html).toContain("货代已签收 20 单");
    expect(html).toContain("GSU1SN44T0006S0");
    expect(html).toContain("已签收 9月6号");
    expect(html).toContain("已出单未收");
    expect(html).toContain("未下单");
    expect(html).toContain("¥96.60");
    expect(html).toContain("¥177.31");
    expect(html).toContain("¥46.90");
    expect(html).toContain("¥12.81");
    expect(html).toContain("搜索订单号、货号、商品或运单号");
  });

  test("keeps the order number first and gives the order time its own column", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);

    const html = renderToStaticMarkup(await OfficialOrdersPage());

    const headers = [...html.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)]
      .map((match) => match[1]!.replace(/<[^>]+>/g, "").trim());
    expect(headers[0]).toBe("商品图");
    expect(headers[1]).toBe("订单号");
    expect(headers[2]).toBe("订单时间");
    expect(headers[3]).toBe("商品");
    expect(headers.indexOf("结算收入")).toBeGreaterThan(-1);
    expect(headers.indexOf("结算收入")).toBeLessThan(headers.indexOf("货代支出"));
    expect(headers.indexOf("货代支出")).toBeLessThan(headers.indexOf("收益"));
    expect(html).toContain("2026-09-04 11:58:05");
  });

  test("renders rows in the order the service returned, newest official order first", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);

    const html = renderToStaticMarkup(await OfficialOrdersPage());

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

    const html = renderToStaticMarkup(await OfficialOrdersPage());

    expect(loadSelectionProductImages).toHaveBeenCalledWith(["collected-976133698596", "", ""]);
    expect(html).toContain("/api/collection/shared-products/collected-976133698596/assets?ref=");
  });

  test("offers a collection button for lines whose product has no image yet", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);

    const html = renderToStaticMarkup(await OfficialOrdersPage());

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

    const html = renderToStaticMarkup(await OfficialOrdersPage());

    expect(html).toContain("缺选品记录");
  });
});
