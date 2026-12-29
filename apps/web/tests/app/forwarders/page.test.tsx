import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import {
  estimateShipmentCostCny,
  fixedFeeTotalCny,
  sortForwardersForComparison,
} from "../../../src/components/forwarders/forwarder-pricing-helpers.js";

const loadForwarderDirectory = vi.hoisted(() => vi.fn());
vi.mock("@/lib/product-selection-service-client", () => ({ loadForwarderDirectory }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

import ForwardersPage from "../../../src/app/forwarders/page.js";

const directory = {
  primaryForwarderId: "forwarder-default",
  items: [
    {
      forwarderId: "forwarder-default",
      name: "默认货代",
      internationalFreightCnyPerKg: 110,
      packingFeeCny: 5,
      operationFeeCny: 0,
      lastMileFeeCny: 42,
      enabled: true,
      isPrimary: true,
    },
    {
      forwarderId: "forwarder-b",
      name: "林小姐",
      internationalFreightCnyPerKg: 118,
      packingFeeCny: 5,
      operationFeeCny: 2,
      lastMileFeeCny: 45,
      enabled: true,
      isPrimary: false,
    },
    {
      forwarderId: "forwarder-c",
      name: "旧渠道",
      internationalFreightCnyPerKg: 98,
      packingFeeCny: 4,
      operationFeeCny: 1,
      lastMileFeeCny: 38,
      enabled: false,
      isPrimary: false,
    },
  ],
};

describe("forwarders page", () => {
  test("renders the redesigned KPI summary, comparison table, and actions", async () => {
    loadForwarderDirectory.mockResolvedValue(directory);

    const html = renderToStaticMarkup(await ForwardersPage({ searchParams: Promise.resolve({}) }));

    expect(html).toContain("货代报价");
    expect(html).toContain("新建货代");
    expect(html).toContain("当前主货代");
    expect(html).toContain("0.5kg 最低预估");
    expect(html).toContain("国际物流费（元/公斤）");
    expect(html).toContain("操作费（元/票）");
    expect(html).toContain("固定费小计");
    expect(html).toContain("预估运费（0.5kg）");
    expect(html).toContain("默认货代");
    expect(html).toContain("林小姐");
    expect(html).toContain("旧渠道");
    expect(html).toContain("主货代");
    expect(html).toContain("设为主货代");
    expect(html).toContain("编辑报价");
    expect(html).toContain("¥102.00");
    expect(html).toContain("¥111.00");
    expect(html).not.toContain('action="/api/selection/forwarders');
  });

  test("surfaces the service notice and the unavailable state", async () => {
    loadForwarderDirectory.mockResolvedValue(null);

    const html = renderToStaticMarkup(await ForwardersPage({
      searchParams: Promise.resolve({ error: "选品服务暂时无法完成这项操作。" }),
    }));

    expect(html).toContain("选品服务暂时无法完成这项操作。");
    expect(html).toContain("暂时读不到货代目录");
    expect(html).not.toContain('action="/api/selection/forwarders/forwarder-b"');
  });

  test("computes fixed fees, estimated shipment cost, and comparison sort order", () => {
    expect(fixedFeeTotalCny(directory.items[0]!)).toBe(47);
    expect(estimateShipmentCostCny(directory.items[0]!, 0.5)).toBe(102);
    expect(estimateShipmentCostCny(directory.items[1]!, 0.5)).toBe(111);

    const sorted = sortForwardersForComparison(
      [directory.items[2]!, directory.items[1]!, directory.items[0]!],
      0.5,
    );
    expect(sorted.map((item) => item.forwarderId)).toEqual([
      "forwarder-default",
      "forwarder-b",
      "forwarder-c",
    ]);
  });
});
