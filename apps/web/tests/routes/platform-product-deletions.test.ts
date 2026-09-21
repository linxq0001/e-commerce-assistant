import { beforeEach, describe, expect, test, vi } from "vitest";

const publishingServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/publishing-service-client", () => ({ publishingServiceFetch }));

import { POST as deletePlatformProduct } from "../../src/app/api/publishing/platform-products/[platformProductId]/delete/route.js";
import { POST as deletePlacement } from "../../src/app/api/publishing/platform-products/[platformProductId]/placements/delete/route.js";

beforeEach(() => { publishingServiceFetch.mockReset(); });

describe("platform product deletion routes", () => {
  test("deletes a claimed platform product", async () => {
    publishingServiceFetch.mockResolvedValue(Response.json({ deleted: true }));
    const form = new FormData();
    form.set("platform", "shein-us-marketplace");
    const response = await deletePlatformProduct(new Request(
      "http://web.local/api/publishing/platform-products/product-1/delete",
      { method: "POST", body: form },
    ), { params: Promise.resolve({ platformProductId: "product-1" }) });

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("/publishing/drafts?platform=shein-us-marketplace");
    expect(publishingServiceFetch).toHaveBeenCalledWith("/v1/platform-products/product-1", { method: "DELETE" });
  });

  test("removes one pre-publish store from a platform product", async () => {
    publishingServiceFetch.mockResolvedValue(Response.json({ deleted: true }));
    const form = new FormData();
    form.set("platform", "shein-us-marketplace");
    form.set("storeId", "store-1");
    const response = await deletePlacement(new Request(
      "http://web.local/api/publishing/platform-products/product-1/placements/delete",
      { method: "POST", body: form },
    ), { params: Promise.resolve({ platformProductId: "product-1" }) });

    expect(response.status).toBe(303);
    expect(publishingServiceFetch).toHaveBeenCalledWith(
      "/v1/platform-products/product-1/placements/store-1",
      { method: "DELETE" },
    );
  });

  test("returns JSON without redirecting for an in-page product deletion", async () => {
    publishingServiceFetch.mockResolvedValue(Response.json({ deleted: true, platformProductId: "product-1" }));
    const response = await deletePlatformProduct(new Request(
      "http://web.local/api/publishing/platform-products/product-1/delete",
      { method: "POST", headers: { accept: "application/json" }, body: new FormData() },
    ), { params: Promise.resolve({ platformProductId: "product-1" }) });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ deleted: true, platformProductId: "product-1" });
    expect(response.headers.get("location")).toBeNull();
  });

  test("returns service errors as JSON for an in-page placement deletion", async () => {
    publishingServiceFetch.mockResolvedValue(Response.json({ detail: "该草稿已有发布记录。" }, { status: 409 }));
    const form = new FormData();
    form.set("storeId", "store-1");
    const response = await deletePlacement(new Request(
      "http://web.local/api/publishing/platform-products/product-1/placements/delete",
      { method: "POST", headers: { accept: "application/json" }, body: form },
    ), { params: Promise.resolve({ platformProductId: "product-1" }) });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ detail: "该草稿已有发布记录。" });
    expect(response.headers.get("location")).toBeNull();
  });
});
