import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { report } from "../report-fixture.js";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/orders/invalid" }));

const loadOrderProfitReport = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settlement-service-client", () => ({ loadOrderProfitReport }));

import InvalidOrdersPage from "../../../../src/app/orders/invalid/page.js";

describe("invalid orders page", () => {
  test("lists refunded orders outside the profit statistics", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });

    const html = renderToStaticMarkup(await InvalidOrdersPage());

    expect(loadOrderProfitReport).toHaveBeenCalledWith({ allowMissingPricing: true, view: "invalid" });
    expect(html).toContain("无效订单（不进入收益统计）");
    expect(html).toContain("GSU1SX082000M2Y");
    expect(html).toContain("用户已退款");
    expect(html).toContain("$0.00");
    expect(html).not.toContain("¥0.00");
    expect(html).not.toContain("GSU1SN44T0006S0");
  });
});
