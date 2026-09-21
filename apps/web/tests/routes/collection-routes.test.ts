import { beforeEach, describe, expect, test, vi } from "vitest";

const collectionServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/collection-service-client", () => ({ collectionServiceFetch }));

import { GET as downloadBackup } from "../../src/app/api/collection/backups/route.js";
import { GET as listBatches, POST as createBatch } from "../../src/app/api/collection/batches/route.js";
import { POST as cancelItem } from "../../src/app/api/collection/items/[itemId]/cancel/route.js";
import { POST as decideHint } from "../../src/app/api/collection/duplicate-hints/[hintId]/route.js";
import { POST as restoreBackup } from "../../src/app/api/collection/restores/route.js";
import { POST as deleteSharedProducts } from "../../src/app/api/collection/shared-products/delete/route.js";

beforeEach(() => collectionServiceFetch.mockReset());

describe("collection web route handlers", () => {
  test("proxies bounded batch progress requests to the collection service", async () => {
    collectionServiceFetch.mockResolvedValue(new Response(JSON.stringify({ items: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));

    const response = await listBatches(new Request("http://web.local/api/collection/batches?limit=999"));

    expect(collectionServiceFetch).toHaveBeenCalledWith("/v1/collection-batches?limit=100");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ items: [] });
  });

  test("converts the multiline batch form and supplies an idempotency key", async () => {
    collectionServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));
    const form = new FormData();
    form.set("urls", "https://detail.1688.com/offer/1.html\n\n https://detail.1688.com/offer/2.html ");

    const response = await createBatch(new Request("http://web.local/api/collection/batches", {
      method: "POST",
      body: form,
    }));

    expect(response.status).toBe(303);
    expect(collectionServiceFetch).toHaveBeenCalledWith(
      "/v1/collection-batches",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "idempotency-key": expect.any(String) }),
        body: JSON.stringify({
          urls: [
            "https://detail.1688.com/offer/1.html",
            "https://detail.1688.com/offer/2.html",
          ],
        }),
      }),
    );
  });

  test("redirects a failed conditional action with the stable service detail", async () => {
    collectionServiceFetch.mockResolvedValue(new Response(
      JSON.stringify({ detail: "Only a queued collection item can be cancelled." }),
      { status: 409, headers: { "content-type": "application/problem+json" } },
    ));

    const response = await cancelItem(
      new Request("http://web.local/api/collection/items/item-1/cancel", { method: "POST" }),
      { params: Promise.resolve({ itemId: "item-1" }) },
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain(
      "error=Only+a+queued+collection+item+can+be+cancelled.",
    );
  });

  test("streams a binary backup without interpreting its body", async () => {
    const archive = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    collectionServiceFetch.mockResolvedValue(new Response(archive, {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": "attachment; filename=collection.zip",
      },
    }));

    const response = await downloadBackup();

    expect(new Uint8Array(await response.arrayBuffer())).toEqual(archive);
    expect(response.headers.get("content-disposition")).toContain("collection.zip");
  });

  test("uploads a restore ZIP as raw bytes and confirms that login is required", async () => {
    collectionServiceFetch.mockResolvedValue(new Response(
      JSON.stringify({ restored: true, connections: "needs_login" }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    const form = new FormData();
    form.set("backup", new File([new Uint8Array([0x50, 0x4b])], "collection.zip", {
      type: "application/zip",
    }));

    const response = await restoreBackup(new Request("http://web.local/api/collection/restores", {
      method: "POST",
      body: form,
    }));

    const restoreCall = collectionServiceFetch.mock.calls[0] as [string, RequestInit];
    expect(restoreCall[0]).toBe("/v1/restores");
    expect(restoreCall[1]).toMatchObject({
      method: "POST",
      headers: { "content-type": "application/zip" },
    });
    expect(new Uint8Array(restoreCall[1].body as ArrayBuffer)).toEqual(new Uint8Array([0x50, 0x4b]));
    expect(response.headers.get("location")).toContain("notice=");
  });

  test("deletes the selected shared products and returns to the filtered pool", async () => {
    collectionServiceFetch.mockResolvedValue(new Response(
      JSON.stringify({ deleted: ["product-1", "product-2"], missing: [] }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    const form = new FormData();
    form.append("sourceProductId", "product-1");
    form.append("sourceProductId", "product-1");
    form.append("sourceProductId", "product-2");
    form.set("returnSearch", "platform=1688&page=2");

    const response = await deleteSharedProducts(new Request(
      "http://web.local/api/collection/shared-products/delete",
      { method: "POST", body: form },
    ));

    expect(collectionServiceFetch).toHaveBeenCalledWith("/v1/shared-products/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceProductIds: ["product-1", "product-2"] }),
    });
    expect(response.status).toBe(303);
    expect(decodeURIComponent(response.headers.get("location")!.replaceAll("+", " ")))
      .toContain("/shared-products?platform=1688&page=2&notice=已删除 2 件商品");
  });

  test("rejects a shared product deletion without a selection", async () => {
    const response = await deleteSharedProducts(new Request(
      "http://web.local/api/collection/shared-products/delete",
      { method: "POST", body: new FormData() },
    ));

    expect(collectionServiceFetch).not.toHaveBeenCalled();
    expect(response.status).toBe(303);
    expect(decodeURIComponent(response.headers.get("location")!.replaceAll("+", " ")))
      .toContain("error=请选择要删除的商品。");
  });

  test.each([
    {
      name: "duplicate decision",
      handler: decideHint,
      field: "decision",
      value: "reviewed",
      path: "/v1/duplicate-hints/hint-1",
      params: { hintId: "hint-1" },
      body: { decision: "reviewed" },
    },
  ])("maps the $name form to its JSON service command", async ({
    handler,
    field,
    value,
    path,
    params,
    body,
  }) => {
    collectionServiceFetch.mockResolvedValue(new Response("{}", { status: 200 }));
    const form = new FormData();
    form.set(field, value);

    await handler(
      new Request(`http://web.local${path}`, { method: "POST", body: form }),
      { params: Promise.resolve(params as { hintId: string }) },
    );

    expect(collectionServiceFetch).toHaveBeenCalledWith(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  });

});
