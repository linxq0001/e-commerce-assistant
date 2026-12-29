import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const loadSharedProductPool = vi.hoisted(() => vi.fn());
const loadSelectedSupplierProductIds = vi.hoisted(() => vi.fn());
vi.mock("@/lib/collection-service-client", () => ({ loadSharedProductPool }));
vi.mock("@/lib/product-selection-service-client", () => ({ loadSelectedSupplierProductIds }));

const publishingServiceFetch = vi.hoisted(() => vi.fn(async () => Response.json({ items: [] })));
vi.mock("@/lib/publishing-service-client", () => ({ publishingServiceFetch }));

import SharedProductsPage from "../../../src/app/shared-products/page.js";

describe("shared products page", () => {
  test("loads the filtered shared product pool as a standalone page", async () => {
    loadSharedProductPool.mockResolvedValue({ available: true, products: [] });
    loadSelectedSupplierProductIds.mockResolvedValue([]);

    const html = renderToStaticMarkup(await SharedProductsPage({
      searchParams: Promise.resolve({ platform: "1688" }),
    }));

    expect(loadSharedProductPool).toHaveBeenCalledWith({ platform: "1688" });
    expect(loadSelectedSupplierProductIds).toHaveBeenCalled();
    expect(html).toContain("共享商品池");
  });

  test("pages the filtered pool with the page-size control", async () => {
    loadSharedProductPool.mockResolvedValue({ available: true, products: Array.from({ length: 45 }, (_, index) => sharedProduct(`product-${index}`, `${1000 + index}`, `商品-${index}`)) });
    loadSelectedSupplierProductIds.mockResolvedValue([]);

    const html = renderToStaticMarkup(await SharedProductsPage({
      searchParams: Promise.resolve({ platform: "1688", page: "2", limit: "20" }),
    }));

    expect(html).toContain('nav aria-label="商品池分页"');
    expect(html).toContain("商品-20");
    expect(html).not.toContain("商品-0</p>");
    expect(html).toContain("第 2 / 3 页");
    expect(html).toContain('href="/shared-products?platform=1688"');
    expect(html).toContain('href="/shared-products?platform=1688&amp;page=3"');
    expect(html).toContain('id="shared-pool-page-size"');
    expect(html).toContain('<option value="20" selected="">20 条 / 页</option>');
    expect(html).toContain('<input type="hidden" name="platform" value="1688"/>');
  });

  test("keeps the last page when the requested page is past the end", async () => {
    loadSharedProductPool.mockResolvedValue({ available: true, products: [
      sharedProduct("product-1", "1001", "唯一商品"),
    ] });
    loadSelectedSupplierProductIds.mockResolvedValue([]);

    const html = renderToStaticMarkup(await SharedProductsPage({
      searchParams: Promise.resolve({ page: "9" }),
    }));

    expect(html).toContain("唯一商品");
    expect(html).toContain("第 1 / 1 页");
  });

  test("filters and paginates by whether the supplier product is already selected", async () => {
    loadSharedProductPool.mockResolvedValue({ available: true, products: [
      sharedProduct("product-1", "1001", "已入选的商品"),
      sharedProduct("product-2", "1002", "还没入选的商品"),
    ] });
    loadSelectedSupplierProductIds.mockResolvedValue(["1001"]);

    const unselected = renderToStaticMarkup(await SharedProductsPage({
      searchParams: Promise.resolve({ selectionStatus: "unselected" }),
    }));
    expect(unselected).toContain("还没入选的商品");
    expect(unselected).not.toContain("已入选的商品");

    const selected = renderToStaticMarkup(await SharedProductsPage({
      searchParams: Promise.resolve({ selectionStatus: "selected" }),
    }));
    expect(selected).toContain("已入选的商品");
    expect(selected).not.toContain("还没入选的商品");
  });
});

function sharedProduct(sourceProductId: string, productId: string, title: string) {
  return {
    sourceProductId,
    archived: false,
    source: { platform: "1688", productId },
    title: { language: "zh-CN", text: title },
    purchasePrice: { money: { amount: "12.00", currency: "CNY" } },
    skuCount: 1,
    imageCount: 1,
    videoCount: 0,
    media: null,
    resources: [],
    qualityIssues: [],
    collectedAt: "2026-09-13T00:00:00.000Z",
  };
}

test("defaults to unclaimed and finds existing drafts by supplier link", async () => {
  loadSharedProductPool.mockResolvedValue({ available: true, products: [
    sharedProduct("one", "1001", "已认领短靴"), sharedProduct("two", "1002", "待认领凉鞋"),
  ] });
  loadSelectedSupplierProductIds.mockResolvedValue(["1002"]);
  const drafts = { items: [{ sourceProductId: "one", platformProductId: "draft-1" }] };
  publishingServiceFetch.mockResolvedValueOnce(Response.json(drafts));
  const pending = renderToStaticMarkup(await SharedProductsPage({ searchParams: Promise.resolve({}) }));
  expect(pending).not.toContain("已认领短靴");
  expect(pending).toContain("待认领凉鞋");
  expect(pending).toContain(">认领</button>");
  publishingServiceFetch.mockResolvedValueOnce(Response.json(drafts));
  const search = renderToStaticMarkup(await SharedProductsPage({
    searchParams: Promise.resolve({ q: "https://detail.1688.com/offer/1001.html?x=1" }),
  }));
  expect(search).toContain('href="/publishing/drafts/draft-1"');
  expect(search).not.toContain(">认领</button>");
  expect(search).not.toContain("待认领凉鞋");
});
