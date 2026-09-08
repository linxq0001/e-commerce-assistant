import { beforeEach, describe, expect, test, vi } from "vitest";

const publishingServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/publishing-service-client", () => ({ publishingServiceFetch }));

import { POST as claimProducts } from "../../src/app/api/publishing/claims/route.js";
import { GET as downloadBackup } from "../../src/app/api/publishing/backups/route.js";
import { POST as restoreBackup } from "../../src/app/api/publishing/restores/route.js";
import { POST as createStore } from "../../src/app/api/publishing/stores/route.js";
import { POST as connectStore } from "../../src/app/api/publishing/stores/[storeId]/connect/route.js";
import { POST as readRules } from "../../src/app/api/publishing/stores/[storeId]/rules/route.js";
import { POST as saveDefaults } from "../../src/app/api/publishing/stores/[storeId]/defaults/route.js";
import { POST as saveDraft } from "../../src/app/api/publishing/drafts/[draftId]/revisions/route.js";
import { POST as createSuggestion } from "../../src/app/api/publishing/drafts/[draftId]/ai-suggestions/route.js";
import { POST as acceptSuggestion } from "../../src/app/api/publishing/drafts/[draftId]/ai-suggestions/[suggestionId]/accept/route.js";
import { POST as rejectSuggestion } from "../../src/app/api/publishing/drafts/[draftId]/ai-suggestions/[suggestionId]/reject/route.js";
import { POST as uploadDraftMedia } from "../../src/app/api/publishing/drafts/[draftId]/media/route.js";
import { POST as savePlatformProduct } from "../../src/app/api/publishing/platform-products/[platformProductId]/revisions/route.js";

beforeEach(() => publishingServiceFetch.mockReset());

describe("publishing web route handlers", () => {
  test("expands selected products and stores into a claim matrix without exposing the token", async () => {
    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({ items: [
      { ok: true }, { ok: true }, { ok: false, code: "platform_rules_required" }, { ok: true },
    ] }), { status: 201, headers: { "content-type": "application/json" } }));
    const form = new FormData();
    form.append("sourceProductId", "product-1");
    form.append("sourceProductId", "product-2");
    form.append("storeId", "store-a");
    form.append("storeId", "store-b");
    form.set("categoryId", "necklaces");

    const response = await claimProducts(new Request("http://web.local/api/publishing/claims", {
      method: "POST",
      body: form,
    }));

    expect(response.status).toBe(303);
    const [, init] = publishingServiceFetch.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ targets: [
      { sourceProductId: "product-1", storeId: "store-a", categoryId: "necklaces" },
      { sourceProductId: "product-1", storeId: "store-b", categoryId: "necklaces" },
      { sourceProductId: "product-2", storeId: "store-a", categoryId: "necklaces" },
      { sourceProductId: "product-2", storeId: "store-b", categoryId: "necklaces" },
    ] });
    expect(JSON.stringify(init)).not.toContain("publishing-secret");
    const location = decodeURIComponent(response.headers.get("location")!.replaceAll("+", " "));
    expect(location).toContain("3 个成功");
    expect(location).toContain("platform_rules_required");
  });

  test("proxies publishing backup download and restore", async () => {
    publishingServiceFetch.mockResolvedValueOnce(new Response(new Uint8Array([0x50, 0x4b]), {
      status: 200,
      headers: { "content-type": "application/zip" },
    }));
    const download = await downloadBackup();
    expect(download.headers.get("content-disposition")).toContain("publishing-service-backup.zip");

    publishingServiceFetch.mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const form = new FormData();
    form.set("backup", new File([new Uint8Array([0x50, 0x4b])], "publishing.zip"));
    const restored = await restoreBackup(new Request("http://web.local/api/publishing/restores", {
      method: "POST", body: form,
    }));
    expect(restored.status).toBe(303);
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/restores",
      expect.objectContaining({ method: "POST", body: expect.any(Uint8Array) }),
    );
  });

  test("rejects a restore request without a backup file", async () => {
    const response = await restoreBackup(new Request("http://web.local/api/publishing/restores", {
      method: "POST", body: new FormData(),
    }));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("error=");
    expect(publishingServiceFetch).not.toHaveBeenCalled();
  });

  test("forwards store management actions", async () => {
    publishingServiceFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ storeId: "store-1" }), { status: 201 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    await createStore(formRequest("http://web.local/api/publishing/stores", {
      name: "SHEIN US", platform: "shein-us-marketplace", platformStoreId: "GS10001",
    }));
    expect(publishingServiceFetch).toHaveBeenNthCalledWith(
      1,
      "/v1/target-stores",
      expect.objectContaining({ body: JSON.stringify({
        name: "SHEIN US", platform: "shein-us-marketplace", platformStoreId: "GS10001",
      }) }),
    );
    expect(publishingServiceFetch).toHaveBeenNthCalledWith(
      2,
      "/v1/target-stores/store-1/connect",
      { method: "POST" },
    );

    publishingServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));
    await connectStore(
      new Request("http://web.local/api/publishing/stores/store-1/connect", { method: "POST" }),
      { params: Promise.resolve({ storeId: "store-1" }) },
    );
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/target-stores/store-1/connect",
      { method: "POST" },
    );

    await readRules(
      formRequest("http://web.local/api/publishing/stores/store-1/rules", { categoryId: "necklaces" }),
      { params: Promise.resolve({ storeId: "store-1" }) },
    );
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/target-stores/store-1/rules",
      expect.objectContaining({ body: JSON.stringify({ categoryId: "necklaces" }) }),
    );

    await saveDefaults(formRequest("http://web.local/api/publishing/stores/store-1/defaults", {
      shipFrom: "US", warehouse: "west", currency: "USD",
      logisticsTemplate: "standard", serviceTemplate: "standard",
    }), { params: Promise.resolve({ storeId: "store-1" }) });
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/target-stores/store-1/defaults",
      expect.objectContaining({ method: "PUT", body: JSON.stringify({
        shipFrom: "US", warehouse: "west", currency: "USD",
        logisticsTemplate: "standard", serviceTemplate: "standard",
      }) }),
    );
  });

  test("accepts only SHEIN stores from the current add-store flow", async () => {
    const response = await createStore(formRequest("http://web.local/api/publishing/stores", {
      name: "Other store", platform: "aliexpress-global",
    }));

    expect(response.status).toBe(303);
    expect(decodeURIComponent(response.headers.get("location")!)).toContain("目前仅支持添加 SHEIN 店铺。");
    expect(publishingServiceFetch).not.toHaveBeenCalled();
  });

  test("forwards draft edits and explicit AI suggestion decisions", async () => {
    publishingServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));
    const context = { params: Promise.resolve({ draftId: "draft-1" }) };
    await saveDraft(formRequest("http://web.local/api/publishing/drafts/draft-1/revisions", {
      content: JSON.stringify({ title: { value: "Manual title", source: "manual" } }),
    }), context);
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/drafts/draft-1/revisions",
      expect.objectContaining({ body: JSON.stringify({ title: { value: "Manual title", source: "manual" } }) }),
    );

    await createSuggestion(formRequest(
      "http://web.local/api/publishing/drafts/draft-1/ai-suggestions",
      { fields: "title,description" },
    ), context);
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/drafts/draft-1/ai-suggestions",
      expect.objectContaining({ body: JSON.stringify({ fields: ["title", "description"] }) }),
    );

    const decisionContext = { params: Promise.resolve({ draftId: "draft-1", suggestionId: "suggestion-1" }) };
    await acceptSuggestion(new Request("http://web.local", { method: "POST" }), decisionContext);
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/drafts/draft-1/ai-suggestions/suggestion-1/accept",
      { method: "POST" },
    );
    await rejectSuggestion(new Request("http://web.local", { method: "POST" }), decisionContext);
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/drafts/draft-1/ai-suggestions/suggestion-1/reject",
      { method: "POST" },
    );

    const media = new FormData();
    media.set("media", new File([new Uint8Array([0x89, 0x50])], "replacement.png", {
      type: "image/png",
    }));
    await uploadDraftMedia(new Request("http://web.local", { method: "POST", body: media }), context);
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/drafts/draft-1/media",
      expect.objectContaining({
        method: "POST", headers: { "content-type": "image/png" }, body: expect.any(Uint8Array),
      }),
    );

    publishingServiceFetch.mockClear();
    const missingMedia = await uploadDraftMedia(
      new Request("http://web.local", { method: "POST", body: new FormData() }),
      context,
    );
    expect(missingMedia.status).toBe(303);
    expect(publishingServiceFetch).not.toHaveBeenCalled();
  });

  test("forwards platform product content and SKU edits", async () => {
    publishingServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));
    const form = new FormData();
    form.set("title", "Pearl Bow Necklace");
    form.set("description", "A delicate necklace.");
    form.append("skuSourceId", "sku-white");
    form.append("skuName", "White");
    form.append("skuSourceId", "sku-gold");
    form.append("skuName", "Gold");
    form.append("enabledSkuId", "sku-white");
    form.set("returnPlatform", "shein-us-marketplace");

    const response = await savePlatformProduct(
      new Request("http://web.local/api/publishing/platform-products/platform-product-1/revisions", {
        method: "POST",
        body: form,
      }),
      { params: Promise.resolve({ platformProductId: "platform-product-1" }) },
    );

    expect(publishingServiceFetch).toHaveBeenCalledWith(
      "/v1/platform-products/platform-product-1/revisions",
      expect.objectContaining({ body: JSON.stringify({
        title: { value: "Pearl Bow Necklace" },
        description: { value: "A delicate necklace." },
        skus: [
          { sourceSkuId: "sku-white", name: "White", enabled: true },
          { sourceSkuId: "sku-gold", name: "Gold", enabled: false },
        ],
      }) }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("platform=shein-us-marketplace");
  });
});

function formRequest(url: string, values: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  return new Request(url, { method: "POST", body: form });
}
