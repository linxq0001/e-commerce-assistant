import { beforeEach, describe, expect, test, vi } from "vitest";

const selectionServiceFetch = vi.hoisted(() => vi.fn());
const loadSelectionProductImages = vi.hoisted(() => vi.fn());
vi.mock("@/lib/selection-service-client", () => ({ selectionServiceFetch }));
vi.mock("@/lib/collection-service-client", () => ({ loadSelectionProductImages }));

import { POST as previewSelection } from "../../src/app/api/collection/product-selection-previews/route.js";
import { POST as saveSelection } from "../../src/app/api/collection/product-selections/route.js";
import { POST as collectSelection, GET as collectionStatus } from "../../src/app/api/collection/product-selections/[selectionId]/collect/route.js";
import { POST as publishSelection } from "../../src/app/api/collection/product-selections/[selectionId]/publish/route.js";
import { POST as deleteSelections } from "../../src/app/api/collection/product-selections/delete/route.js";
import { PATCH as updateSelection } from "../../src/app/api/collection/product-selections/[selectionId]/route.js";
import { PUT as updateBackupLinks } from "../../src/app/api/collection/product-selections/[selectionId]/backup-links/route.js";

beforeEach(() => {
  selectionServiceFetch.mockReset();
  loadSelectionProductImages.mockReset();
});

describe("product selection web route handlers", () => {
  test("returns each concurrent collection's own image without a redirect", async () => {
    selectionServiceFetch.mockImplementation(async (path: string) => Response.json({ collection: { sourceProductId: path.split('/').at(-1), itemStatus: "succeeded" } }));
    loadSelectionProductImages.mockImplementation(async ([id]: string[]) => [{ sourceProductId: id, resourceRef: `${id}.jpg`, alt: id }]);
    const results = await Promise.all(["first", "second"].map(async (id) => {
      const result = await collectionStatus(new Request("http://web.local/collect"), { params: Promise.resolve({ selectionId: id }) });
      expect(result.headers.get("location")).toBeNull();
      return result.json();
    }));
    expect(results[0].image.sourceProductId).toBe("first");
    expect(results[1].image.sourceProductId).toBe("second");
  });

  test("proxies a preview as JSON without saving", async () => {
    selectionServiceFetch.mockResolvedValue(new Response(
      JSON.stringify({ recommendation: { recommended: true } }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));

    const response = await previewSelection(new Request(
      "http://web.local/api/collection/product-selection-previews",
      { method: "POST", body: JSON.stringify({ category: "women_apparel" }) },
    ));

    expect(response.status).toBe(200);
    expect(selectionServiceFetch).toHaveBeenCalledWith(
      "/v1/product-selection-previews",
      expect.objectContaining({ method: "POST" }),
    );
  });

  test("maps the confirmed form to a persisted merchant selection", async () => {
    selectionServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));
    const form = selectionForm();

    const response = await saveSelection(new Request(
      "http://web.local/api/collection/product-selections",
      { method: "POST", body: form },
    ));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("notice=");
    expect(selectionServiceFetch).toHaveBeenCalledWith(
      "/v1/product-selections",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "selection-key-1",
        },
        body: JSON.stringify({
          category: "women_apparel",
          productCode: "STYLE-001",
          supplierProductUrl: "https://detail.1688.com/offer/1001.html",
          supplierPriceCny: 40,
          weightKg: 0.3,
          competitorProductUrl: "https://us.shein.com/example-p-2002.html",
          competitorPriceUsd: 28,
        }),
      },
    );
  });

  test("keeps form redirects on the browser's current origin", async () => {
    selectionServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));

    const response = await saveSelection(new Request(
      "http://localhost:3000/api/collection/product-selections",
      { method: "POST", body: selectionForm() },
    ));

    expect(response.headers.get("location")).toMatch(/^\/selection\?notice=/);
  });

  test("queues collection for the selected supplier product", async () => {
    selectionServiceFetch.mockResolvedValue(new Response("{}", { status: 202 }));

    const response = await collectSelection(
      new Request("http://web.local/api/collection/product-selections/selection-1/collect", { method: "POST" }),
      { params: Promise.resolve({ selectionId: "selection-1" }) },
    );

    expect(response.status).toBe(303);
    expect(selectionServiceFetch).toHaveBeenCalledWith(
      "/v1/product-selections/selection-1/collection",
      { method: "POST" },
    );
  });

  test("forwards JSON force options when triggering collection from the product image", async () => {
    selectionServiceFetch.mockResolvedValue(new Response("{}", { status: 202 }));

    const response = await collectSelection(
      new Request("http://web.local/api/collection/product-selections/selection-1/collect", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ force: true }),
      }),
      { params: Promise.resolve({ selectionId: "selection-1" }) },
    );

    expect(response.status).toBe(202);
    expect(selectionServiceFetch).toHaveBeenCalledWith(
      "/v1/product-selections/selection-1/collection",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ force: true }),
      },
    );
  });

  test("answers the in-place dialog with JSON instead of a redirect", async () => {
    selectionServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));
    const request = new Request(
      "http://web.local/api/collection/product-selections",
      { method: "POST", headers: { accept: "application/json" }, body: selectionForm() },
    );

    const response = await saveSelection(request);

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    await expect(response.json()).resolves.toEqual({ notice: "已确认入选，商品已提交采集并将进入共享商品池。" });
  });

  test("forwards shippingCostCny when submitted in the selection form", async () => {
    selectionServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));
    const form = selectionForm();
    form.set("shippingCostCny", "8.5");

    const response = await saveSelection(new Request(
      "http://web.local/api/collection/product-selections",
      { method: "POST", body: form },
    ));

    expect(response.status).toBe(303);
    expect(selectionServiceFetch).toHaveBeenCalledWith(
      "/v1/product-selections",
      expect.objectContaining({
        body: expect.stringContaining('"shippingCostCny":8.5'),
      }),
    );
  });

  test("surfaces selection service failures to the in-place dialog as JSON", async () => {
    selectionServiceFetch.mockResolvedValue(new Response(
      JSON.stringify({ detail: "Provide a supported 1688 product detail URL for the supplier." }),
      { status: 400, headers: { "content-type": "application/problem+json" } },
    ));
    const request = new Request(
      "http://web.local/api/collection/product-selections",
      { method: "POST", headers: { accept: "application/json" }, body: selectionForm() },
    );

    const response = await saveSelection(request);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Provide a supported 1688 product detail URL for the supplier." });
  });

  test("passes only the selected target platform into the draft creation flow", async () => {
    selectionServiceFetch.mockResolvedValue(new Response("{}", { status: 202 }));
    const form = new FormData();
    form.set("platform", "shein-us-marketplace");
    const response = await publishSelection(
      new Request("http://web.local/api/collection/product-selections/selection-1/publish", { method: "POST", body: form }),
      { params: Promise.resolve({ selectionId: "selection-1" }) },
    );

    expect(response.status).toBe(303);
    expect(selectionServiceFetch).toHaveBeenCalledWith(
      "/v1/product-selections/selection-1/publish",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ platform: "shein-us-marketplace" }),
      }),
    );
  });

  test("deletes selected products through the selection service", async () => {
    selectionServiceFetch.mockResolvedValue(new Response("{}", { status: 200 }));
    const form = new FormData();
    form.append("selectionId", "selection-1");
    form.append("selectionId", "selection-2");
    const response = await deleteSelections(new Request(
      "http://web.local/api/collection/product-selections/delete",
      { method: "POST", body: form },
    ));
    expect(response.status).toBe(303);
    expect(selectionServiceFetch).toHaveBeenCalledWith(
      "/v1/product-selections/bulk-delete",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ selectionIds: ["selection-1", "selection-2"] }) }),
    );
  });

  test("proxies selected product cost and pricing edits to the selection service", async () => {
    selectionServiceFetch.mockResolvedValue(new Response("{}", { status: 200 }));
    const changes = {
      supplierPriceCny: 55,
      weightKg: 0.5,
      competitorProductUrl: "https://us.shein.com/updated-example-p-3003.html",
      suggestedSalePriceUsd: 50,
      marketingDiscountRate: 0.9,
    };

    const response = await updateSelection(
      new Request("http://web.local/api/collection/product-selections/selection-1", {
        method: "PATCH",
        body: JSON.stringify(changes),
      }),
      { params: Promise.resolve({ selectionId: "selection-1" }) },
    );

    expect(response.status).toBe(200);
    expect(selectionServiceFetch).toHaveBeenCalledWith(
      "/v1/product-selections/selection-1",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(changes),
      },
    );
  });

  test("proxies backup 1688 supplier links to the selection service", async () => {
    selectionServiceFetch.mockResolvedValue(Response.json({
      backupSupplierProductUrls: ["https://detail.1688.com/offer/2002.html"],
    }));

    const response = await updateBackupLinks(
      new Request("http://web.local/api/collection/product-selections/selection-1/backup-links", {
        method: "PUT",
        body: JSON.stringify({ backupSupplierProductUrls: ["https://m.1688.com/offer/2002.html"] }),
      }),
      { params: Promise.resolve({ selectionId: "selection-1" }) },
    );

    expect(response.status).toBe(200);
    expect(selectionServiceFetch).toHaveBeenCalledWith(
      "/v1/product-selections/selection-1/backup-links",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ backupSupplierProductUrls: ["https://m.1688.com/offer/2002.html"] }),
      },
    );
  });

  test("rejects backup links that are not a string list", async () => {
    const response = await updateBackupLinks(
      new Request("http://web.local/api/collection/product-selections/selection-1/backup-links", {
        method: "PUT",
        body: JSON.stringify({ backupSupplierProductUrls: "https://m.1688.com/offer/2002.html" }),
      }),
      { params: Promise.resolve({ selectionId: "selection-1" }) },
    );

    expect(response.status).toBe(400);
    expect(selectionServiceFetch).not.toHaveBeenCalled();
  });
});

function selectionForm() {
  const form = new FormData();
  form.set("selectionKey", "selection-key-1");
  form.set("category", "women_apparel");
  form.set("productCode", "STYLE-001");
  form.set("supplierProductUrl", "https://detail.1688.com/offer/1001.html");
  form.set("supplierPriceCny", "40");
  form.set("weightKg", "0.3");
  form.set("competitorProductUrl", "https://us.shein.com/example-p-2002.html");
  form.set("competitorPriceUsd", "28");
  return form;
}
