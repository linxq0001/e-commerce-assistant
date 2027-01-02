import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

const loadPublishingDraftList = vi.hoisted(() => vi.fn());
vi.mock("@/lib/publishing-service-client", () => ({ loadPublishingDraftList }));
// 草稿列表里的文案状态组件会调用路由刷新。
vi.mock("next/navigation", () => ({ usePathname: () => "/publishing/drafts", useRouter: () => ({ refresh: () => undefined }) }));
import PlatformProductsPage from "../../../src/app/publishing/drafts/page.js";

describe("claimed product row data", () => {
  test("renders enriched source details and shared publishing-draft values", async () => {
    loadPublishingDraftList.mockResolvedValue({
      available: true, platforms: ["shein-us-marketplace"], selectedPlatform: "shein-us-marketplace",
      claimableProducts: [],
      platformProducts: [{
        platformProductId: "pool-1", sourceProductId: "older-source", platform: "shein-us-marketplace",
        version: 1, createdAt: "2026-09-05T01:59:52Z",
        status: "needs_input", validationIssues: ["description:required", "skus:incomplete"],
        sourceSummary: {
          source: { platform: "1688", productId: "751455613338" },
          purchasePrice: { money: { amount: "60", currency: "CNY" } },
        },
        content: {
          title: { value: "Women Boots" }, categoryId: "women-shoes",
          defaults: { currency: "USD" },
          skus: [{ enabled: true, inventory: 5, price: { amount: "99", confirmed: true } }],
        },
      }],
      stores: [
        { storeId: "shein", name: "女鞋002", platform: "shein-us-marketplace" },
        { storeId: "ali", name: "Other platform store", platform: "aliexpress-global" },
      ],
    });
    const html = renderToStaticMarkup(
      await PlatformProductsPage({ searchParams: Promise.resolve({ filter: "all" }) }),
    );
    expect(loadPublishingDraftList).toHaveBeenCalledWith(undefined);
    expect(html).toContain("751455613338");
    expect(html).toContain("CNY 60.00");
    expect(html).toContain("USD 99.00");
    expect(html).toContain("发布草稿");
    expect(html).toContain("待完善");
    expect(html).toContain(">描述</li>");
    expect(html).toContain(">售价/库存</li>");
    expect(html).toContain('href="/publishing/drafts/pool-1"');
    expect(html).not.toContain("女鞋002");
    expect(html).not.toContain("EUR 999");
    expect(html).not.toContain("other-category");
    expect(html).not.toContain("garden-page");
    expect(html).not.toContain("garden-caption");
    expect(html).toContain('data-slot="status-badge"');
    expect(html).toContain("领取新商品");
    expect(html).toContain("批量发布");
  });
});
