import { beforeEach, describe, expect, test, vi } from "vitest";

const publishingServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/publishing-service-client", () => ({ publishingServiceFetch }));
import { POST } from "../../src/app/api/publishing/platform-products/[platformProductId]/placements/route.js";

beforeEach(() => { publishingServiceFetch.mockReset(); });

function dispatch(accept = "application/json") {
  const form = new FormData();
  form.set("storeId", "store-1");
  form.set("categoryId", "women-shoes");
  return POST(new Request("http://web.local/api/publishing/platform-products/p-1/placements", {
    method: "POST", headers: { accept }, body: form,
  }), { params: Promise.resolve({ platformProductId: "p-1" }) });
}

describe("store dialog placement responses", () => {
  test("returns a minimal JSON confirmation and keeps the single-store service contract", async () => {
    publishingServiceFetch.mockResolvedValue(Response.json({ items: [{ ok: true, taskId: "task-1", draftId: "draft-1" }] }));
    const response = await dispatch();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(publishingServiceFetch).toHaveBeenCalledWith("/v1/platform-products/p-1/placements", expect.objectContaining({
      headers: expect.objectContaining({ "idempotency-key": expect.any(String) }),
      body: JSON.stringify({ storeId: "store-1", categoryId: "women-shoes" }),
    }));
  });

  test("does not report success when a successful HTTP response contains an item failure", async () => {
    publishingServiceFetch.mockResolvedValue(Response.json({ items: [{ ok: false, detail: "类目未匹配" }] }));
    const response = await dispatch();
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ ok: false, detail: "类目未匹配" });
  });

  test("preserves service validation errors for inline display", async () => {
    publishingServiceFetch.mockResolvedValue(Response.json({ detail: "等待图片分类完成" }, { status: 409 }));
    const response = await dispatch();
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ ok: false, detail: "等待图片分类完成", resultUnknown: false });
  });

  test.each(["invalid-json", "missing-item", "offline", "server-error"])("marks %s as uncertain rather than inviting a blind retry", async (failure) => {
    if (failure === "offline") publishingServiceFetch.mockRejectedValue(new Error("private connection details"));
    else if (failure === "invalid-json") publishingServiceFetch.mockResolvedValue(new Response("bad json"));
    else if (failure === "server-error") publishingServiceFetch.mockResolvedValue(Response.json({}, { status: 500 }));
    else publishingServiceFetch.mockResolvedValue(Response.json({}));
    const response = await dispatch();
    expect(response.status).toBeGreaterThanOrEqual(500);
    const result = await response.json();
    expect(result).toMatchObject({ ok: false, resultUnknown: true });
    expect(JSON.stringify(result)).not.toContain("private connection");
  });

  test("preserves redirects for the existing non-dialog form", async () => {
    publishingServiceFetch.mockResolvedValue(Response.json({ items: [{ ok: true }] }));
    const response = await dispatch("text/html");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("/publishing/platform-products?success=");
  });
});
