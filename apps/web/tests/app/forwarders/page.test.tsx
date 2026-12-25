import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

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
  ],
};

describe("forwarders page", () => {
  test("renders the create form and per-forwarder edit forms", async () => {
    loadForwarderDirectory.mockResolvedValue(directory);

    const html = renderToStaticMarkup(await ForwardersPage({ searchParams: Promise.resolve({}) }));

    expect(html).toContain("货代报价");
    expect(html).toContain("新建货代");
    expect(html).toContain("国际物流费（元/公斤）");
    expect(html).toContain("操作费（元/票）");
    expect(html).toContain("保存报价");
    expect(html).toContain("设为主货代");
    expect(html).toContain("主货代");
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
});
