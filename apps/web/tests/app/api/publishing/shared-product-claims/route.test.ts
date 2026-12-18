import { beforeEach, describe, expect, test, vi } from "vitest";

const publishingServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/publishing-service-client", () => ({ publishingServiceFetch }));

import { POST } from "../../../../../src/app/api/publishing/shared-product-claims/route.js";

beforeEach(() => publishingServiceFetch.mockReset());

describe("shared product claim route", () => {
  test("creates publishing drafts for selected products and returns to the filtered shared pool", async () => {
    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({ items: [
      { platformProductId: "platform-product-1", existing: false },
      { platformProductId: "platform-product-2", existing: true },
    ] }), { status: 201, headers: { "content-type": "application/json" } }));
    const form = new FormData();
    form.append("sourceProductId", "product-1");
    form.append("sourceProductId", "product-1");
    form.append("sourceProductId", "product-2");
    form.set("platform", "shein-us-marketplace");
    form.set("returnSearch", "platform=1688&selectionStatus=unselected&page=2&limit=50");

    const response = await POST(new Request("http://web.local/api/publishing/shared-product-claims", {
      method: "POST",
      body: form,
    }));

    expect(publishingServiceFetch).toHaveBeenCalledWith(
      "/v1/platform-drafts/claims",
      expect.objectContaining({ body: JSON.stringify({
        sourceProductIds: ["product-1", "product-2"],
        platform: "shein-us-marketplace",
      }) }),
    );
    expect(response.status).toBe(303);
    expect(decodeURIComponent(response.headers.get("location")!.replaceAll("+", " "))).toContain("/shared-products?platform=1688&selectionStatus=unselected&page=2&limit=50&notice=认领完成：1 个新增，1 个已存在");
  });
});

test("returns one draft ID to the interactive pool and preserves readable failures", async () => {
  const send = () => POST(new Request("http://web.local/api/publishing/shared-product-claims", {
    method: "POST", headers: { accept: "application/json" },
    body: new URLSearchParams({ sourceProductId: "source-1", platform: "shein-us-marketplace" }),
  }));
  publishingServiceFetch.mockResolvedValueOnce(Response.json({items: [{platformProductId: "draft-1", existing: true}]}));
  expect(await (await send()).json()).toEqual({ draftId: "draft-1", existing: true });
  publishingServiceFetch.mockResolvedValueOnce(Response.json({detail: "缺少主图"}, {status: 422}));
  expect(await (await send()).json()).toEqual({detail: "缺少主图"});
});
