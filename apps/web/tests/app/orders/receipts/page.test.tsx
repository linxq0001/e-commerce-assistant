import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { report } from "../report-fixture.js";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/orders/receipts" }));

const loadOrderProfitReport = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settlement-service-client", () => ({ loadOrderProfitReport }));
const loadSelectionProductImages = vi.hoisted(() => vi.fn());
vi.mock("@/lib/collection-service-client", () => ({ loadSelectionProductImages }));

import ForwarderReceiptsPage from "../../../../src/app/orders/receipts/page.js";

describe("forwarder receipts page", () => {
  test("shows the receipt view with the receiving date as its own column", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);

    const html = renderToStaticMarkup(await ForwarderReceiptsPage());

    expect(html).toContain("货代收货");
    expect(html).toContain("20 个包裹");
    expect(html).toContain("1 件");
    const headers = [...html.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)]
      .map((match) => match[1]!.replace(/<[^>]+>/g, "").trim());
    expect(headers.slice(0, 5)).toEqual(["商品图", "订单号", "店铺", "收货日", "商品"]);
    expect(headers).toContain("货代");
    expect(html).toContain("弘联");
    expect(headers).toContain("结算收入");
    expect(headers).not.toContain("货代签收");
    expect(headers).not.toContain("订单时间");
  });

  test("keeps only received orders and keeps the receipt-date sort", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadSelectionProductImages.mockResolvedValue([]);

    const html = renderToStaticMarkup(await ForwarderReceiptsPage());

    expect(html).toContain("GSU1SN44T0006S0");
    expect(html).not.toContain("GSU1ST53M001EXE");
    expect(html).not.toContain("GSU1S833X000J21");
    expect(html).toContain("收货日期");
    expect(html).not.toContain("下单时间排序");
  });
});
