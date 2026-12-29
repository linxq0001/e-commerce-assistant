import { afterEach, describe, expect, test, vi } from "vitest";

const { collectionServiceFetch, loadCollectionProduct } = vi.hoisted(() => ({
  collectionServiceFetch: vi.fn(),
  loadCollectionProduct: vi.fn(),
}));
vi.mock("@/lib/collection-service-client", () => ({ collectionServiceFetch, loadCollectionProduct }));

import { loadPublishingDraftList } from "../../src/lib/publishing-service-client.js";

afterEach(() => {
  vi.unstubAllGlobals();
  collectionServiceFetch.mockReset();
  loadCollectionProduct.mockReset();
});

describe("publishing draft list", () => {
  test("loads only list data and enriches older drafts through the collection seam", async () => {
    collectionServiceFetch.mockResolvedValue(new Response("service unavailable", { status: 503 }));
    loadCollectionProduct.mockResolvedValue({ product: {
      sourceProductId: "older-source",
      source: { platform: "1688", productId: "751455613338" },
      purchasePrice: { money: { amount: "60", currency: "CNY" } },
    } });
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith("/api/publishing/target-stores")) return Response.json({ items: [
        { storeId: "store-a", name: "SHEIN", platform: "shein-us-marketplace" },
        { storeId: "store-b", name: "Other", platform: "aliexpress-global" },
      ] });
      if (url.endsWith("/api/publishing/platform-drafts?view=list")) return Response.json({ items: [
        { platformProductId: "draft-a", sourceProductId: "older-source", platform: "shein-us-marketplace" },
        { platformProductId: "draft-b", sourceProductId: "other-source", platform: "aliexpress-global" },
      ] });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetch);

    const data = await loadPublishingDraftList("shein-us-marketplace");

    expect(data.available).toBe(true);
    expect(data.stores.map((store) => store.storeId)).toEqual(["store-a"]);
    expect(data.platformProducts).toEqual([expect.objectContaining({
      platformProductId: "draft-a",
      sourceSummary: {
        source: { platform: "1688", productId: "751455613338" },
        purchasePrice: { money: { amount: "60", currency: "CNY" } },
      },
    })]);
    expect(data.claimableProducts).toEqual([]);
    expect(loadCollectionProduct).toHaveBeenCalledExactlyOnceWith("older-source");
    expect(fetch.mock.calls.map(([url]) => String(url).split("/").at(-1))).toEqual([
      "target-stores", "platform-drafts?view=list",
    ]);
  });

  test("keeps the draft list available when source details cannot be read", async () => {
    collectionServiceFetch.mockRejectedValue(new Error("collection offline"));
    loadCollectionProduct.mockRejectedValue(new Error("collection offline"));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json({
      items: url.endsWith("/api/publishing/platform-drafts?view=list")
        ? [{ platformProductId: "draft-a", sourceProductId: "older-source", platform: "shein-us-marketplace" }]
        : [],
    })));

    const data = await loadPublishingDraftList();

    expect(data.available).toBe(true);
    expect(data.platformProducts).toEqual([expect.objectContaining({ platformProductId: "draft-a" })]);
    expect(data.platformProducts[0]).not.toHaveProperty("sourceSummary");
  });
});
