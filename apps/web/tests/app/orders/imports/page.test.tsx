import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { report } from "../report-fixture.js";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/orders/imports",
}));

const loadOrderProfitReport = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settlement-service-client", () => ({ loadOrderProfitReport }));
const loadManagedStores = vi.hoisted(() => vi.fn());
vi.mock("@/lib/store-service-client", () => ({ loadManagedStores }));

import SettlementImportsPage from "../../../../src/app/orders/imports/page.js";

describe("settlement imports page", () => {
  test("requires a SHEIN store for official imports and shows import ownership", async () => {
    loadOrderProfitReport.mockResolvedValue({ available: true, report: report() });
    loadManagedStores.mockResolvedValue({
      available: true,
      stores: [
        { storeId: "store-1", name: "女鞋-001", platform: "shein-us-marketplace" },
        { storeId: "store-2", name: "其他平台", platform: "other" },
      ],
    });

    const html = renderToStaticMarkup(await SettlementImportsPage());

    expect(loadOrderProfitReport).toHaveBeenCalledWith({ allowMissingPricing: true });
    expect(html).toContain('aria-label="官方订单所属店铺"');
    expect(html).toContain('accept=".xlsx,.xls"');
    expect(html).toContain("零界限");
    expect(html).toContain("明仕速");
    expect(html).toContain("女鞋-001");
    expect(html).not.toContain("其他平台");
    expect(html).toContain("店铺 / 货代");
    expect(html).toContain("按店铺和订单行合并，不会删除历史记录");
  });
});
