import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

const { loadPublishingWorkspace, loadCollectionProduct } = vi.hoisted(() => ({
  loadPublishingWorkspace: vi.fn(), loadCollectionProduct: vi.fn(),
}));
vi.mock("@/lib/publishing-service-client", () => ({ loadPublishingWorkspace }));
vi.mock("@/lib/collection-service-client", () => ({ loadCollectionProduct }));
// 草稿列表里的文案状态组件会调用路由刷新。
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
import PlatformProductsPage from "../../../src/app/publishing/drafts/page.js";

describe("claimed product row data", () => {
  test("loads older source details and renders shared publishing-draft values", async () => {
    loadPublishingWorkspace.mockResolvedValue({
      available: true, products: [],
      platformProducts: [{
        platformProductId: "pool-1", sourceProductId: "older-source", platform: "shein-us-marketplace",
        version: 1, createdAt: "2026-09-05T01:59:52Z",
        status: "needs_input", validationIssues: ["description:required", "skus:incomplete"],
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
      placementTasks: [
        { sourceProductId: "older-source", storeId: "shein", draftId: "draft-shein", categoryId: "women-shoes" },
        { sourceProductId: "older-source", storeId: "ali", draftId: "draft-ali", categoryId: "other-category" },
      ],
      drafts: [
        { draftId: "draft-shein", content: { defaults: { currency: "USD" }, skus: [{ enabled: true, inventory: 5, price: { amount: "99", confirmed: true } }] } },
        { draftId: "draft-ali", content: { defaults: { currency: "EUR" }, skus: [{ enabled: true, inventory: 999, price: { amount: "999", confirmed: true } }] } },
      ],
    });
    loadCollectionProduct.mockResolvedValue({ product: {
      sourceProductId: "older-source", source: { platform: "1688", productId: "751455613338" },
      purchasePrice: { money: { amount: "60", currency: "CNY" } },
      localPath: "/private/path/not-for-browser", resources: [],
    } });
    const html = renderToStaticMarkup(await PlatformProductsPage());
    expect(loadCollectionProduct).toHaveBeenCalledWith("older-source");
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
    expect(html).not.toContain("/private/path");
    expect(html).toContain("garden-page");
    expect(html).not.toContain("!font-sans");
    expect(html).toContain("garden-caption");
  });
});
