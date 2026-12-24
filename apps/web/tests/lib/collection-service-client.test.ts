import { afterEach, describe, expect, test, vi } from "vitest";
import { loadSelectionProductImages } from "../../src/lib/collection-service-client.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("collection service client batch summaries", () => {
  test("loads selection product images in a single batch request", async () => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toContain("/api/collection/shared-products/summaries");
      expect(init?.method).toBe("POST");
      const body = JSON.parse(String(init?.body)) as { sourceProductIds: string[] };
      expect(body.sourceProductIds).toEqual(["sp-1", "sp-2"]);
      return Response.json({
        items: [
          {
            sourceProductId: "sp-1",
            source: { platform: "1688", productId: "1001" },
            title: { text: "商品一" },
            purchasePrice: null,
            mainImageResourceRef: "main-1.jpg",
          },
          {
            sourceProductId: "sp-2",
            source: { platform: "1688", productId: "1002" },
            title: { text: "商品二" },
            purchasePrice: null,
            mainImageResourceRef: null,
          },
        ],
      });
    });
    vi.stubGlobal("fetch", fetch);

    const images = await loadSelectionProductImages(["sp-1", null, "sp-2", "sp-1"]);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(images).toEqual([
      { sourceProductId: "sp-1", resourceRef: "main-1.jpg", alt: "商品一" },
    ]);
  });

  test("falls back to single-product fetches when batch summaries return non-ok", async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith("/api/collection/shared-products/summaries")) {
        return new Response("not found", { status: 404 });
      }
      if (url.endsWith("/api/collection/shared-products/sp-1")) {
        return Response.json({
          sourceProductId: "sp-1",
          title: { language: "zh-CN", text: "兜底商品" },
          resources: [
            { kind: "image", role: "gallery", resourceRef: "gallery.jpg" },
            { kind: "image", role: "main", resourceRef: "main.jpg" },
          ],
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetch);

    const images = await loadSelectionProductImages(["sp-1"]);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(images).toEqual([
      { sourceProductId: "sp-1", resourceRef: "main.jpg", alt: "兜底商品" },
    ]);
  });
});
