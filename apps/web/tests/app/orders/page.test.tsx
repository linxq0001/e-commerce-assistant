import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { report } from "./report-fixture.js";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/orders" }));

const loadOrderProfitReport = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settlement-service-client", () => ({ loadOrderProfitReport }));

import OrderProfitOverviewPage from "../../../src/app/orders/page.js";

describe("order profit overview page", () => {
  test("shows the totals with the receiving-day and product breakdowns", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });

    const html = renderToStaticMarkup(await OrderProfitOverviewPage());

    expect(html).toContain("20 单");
    expect(html).toContain("¥812.07");
    expect(html).toContain("¥1564.16");
    expect(html).toContain("¥964.10");
    expect(html).toContain("结算汇率");
    expect(html).toContain("尾程运费");
    expect(html).toContain("按收货日");
    expect(html).toContain("弘联");
    expect(html).toContain("按货号");
    expect(html).toContain("976133698596");
  });

  test("keeps the order list, pending list and imports off the overview page", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });

    const html = renderToStaticMarkup(await OrderProfitOverviewPage());

    expect(html).not.toContain("官方订单导出");
    expect(html).not.toContain("货代收货台账（可多选）");
    expect(html).not.toContain("导入记录");
    expect(html).not.toContain("GSU1SN44T0006S0");
    expect(html).not.toContain("无效订单（不进入收益统计）");
  });

  test("reports an unavailable settlement service instead of an empty report", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: false, error: "结算服务当前不可用，暂时无法读取订单收益。" });

    const html = renderToStaticMarkup(await OrderProfitOverviewPage());

    expect(html).toContain("结算服务当前不可用");
    expect(html).not.toContain("还没有导入文件");
  });

  test("points at the import page when nothing has been imported yet", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report({ empty: true }) });

    const html = renderToStaticMarkup(await OrderProfitOverviewPage());

    expect(html).toContain("还没有导入文件");
    expect(html).toContain('href="/orders/imports"');
  });
});
