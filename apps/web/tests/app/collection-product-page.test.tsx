import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

const loadCollectionProduct = vi.hoisted(() => vi.fn());
const loadPlatformProduct = vi.hoisted(() => vi.fn());

vi.mock("@/lib/collection-service-client", () => ({ loadCollectionProduct }));
vi.mock("@/lib/publishing-service-client", () => ({ loadPlatformProduct }));

import CollectionProductPage from "../../src/app/collection/products/[sourceProductId]/page.js";

describe("collection product page", () => {
  test("groups SKU images by SKC and keeps all images in the matching group", async () => {
    loadCollectionProduct.mockResolvedValue({
      product: {
        sourceProductId: "source-1",
        title: { text: "测试商品" },
        source: { platform: "1688", productId: "1688-1" },
        purchasePrice: null,
        collectedAt: "2026-09-08T00:00:00.000Z",
        attributes: [],
        variants: {
          axes: [{ code: "color", name: "颜色", values: [{ valueId: "red", label: "红色" }] }],
          skus: [],
        },
        resources: [
          { resourceId: "main-1", resourceRef: "main.jpg", kind: "image", role: "main", skcId: null },
          { resourceId: "red-1", resourceRef: "red-1.jpg", kind: "image", role: "sku", skcId: "red" },
          { resourceId: "red-2", resourceRef: "red-2.jpg", kind: "image", role: "sku", skcId: "red" },
        ],
      },
    });

    const html = renderToStaticMarkup(await CollectionProductPage({
      params: Promise.resolve({ sourceProductId: "source-1" }),
      searchParams: Promise.resolve({}),
    }));

    expect(html).toContain("按 SKC 分类的图片");
    expect(html).toContain("红色");
    expect(html).toContain("SKC：red");
    expect(html).toContain("red-1.jpg");
    expect(html).toContain("red-2.jpg");
  });
});
