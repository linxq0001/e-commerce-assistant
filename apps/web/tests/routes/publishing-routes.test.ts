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
import { POST as loadPlatformDraftFieldSchema } from "../../src/app/api/publishing/platform-drafts/[draftId]/field-schema/route.js";
import { GET as getPlatformDraft } from "../../src/app/api/publishing/platform-drafts/[draftId]/route.js";
import { POST as uploadPlatformDraftMedia } from "../../src/app/api/publishing/platform-drafts/[draftId]/media/route.js";
import { GET as readPlatformDraftMedia } from "../../src/app/api/publishing/platform-drafts/[draftId]/media/[resourceId]/route.js";
import { GET as readGeneratedDraftMedia } from "../../src/app/api/publishing/platform-drafts/[draftId]/generated-media/route.js";
import { POST as syncAttempt } from "../../src/app/api/publishing/publication-attempts/[attemptId]/sync/route.js";
import { POST as recordManual } from "../../src/app/api/publishing/publication-attempts/[attemptId]/manual-result/route.js";
import { POST as setMode } from "../../src/app/api/publishing/stores/[storeId]/submission-mode/route.js";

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
      proxyUrl: "http://127.0.0.1:7901",
    }));
    expect(publishingServiceFetch).toHaveBeenNthCalledWith(
      1,
      "/v1/target-stores",
      expect.objectContaining({ body: JSON.stringify({
        name: "SHEIN US", platform: "shein-us-marketplace", platformStoreId: "GS10001",
        proxyUrl: "http://127.0.0.1:7901",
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

  test("tells the operator the login wait continues instead of asking for another click", async () => {
    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({
      code: "store_connection_needs_login", detail: "Complete login in the visible browser.",
    }), { status: 409, headers: { "content-type": "application/json" } }));

    const response = await connectStore(
      new Request("http://web.local/api/publishing/stores/store-1/connect", { method: "POST" }),
      { params: Promise.resolve({ storeId: "store-1" }) },
    );

    expect(response.status).toBe(303);
    const location = decodeURIComponent(response.headers.get("location")!);
    // 恢复流程还在跑：文案只说系统在等待登录，不再让运营人员登录后再点一次。
    expect(location).toContain("等待");
    expect(location).toContain("当前步骤继续");
    expect(location).not.toContain("再点一次");
    expect(location).not.toContain("Complete login in the visible browser.");
  });

  test("reports a started recovery as an accepted wait instead of a failed connection", async () => {
    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({
      storeId: "store-1",
      status: "waiting_login",
      recovery: { recoveryId: "recovery-1", status: "waiting_login" },
    }), { status: 202, headers: { "content-type": "application/json" } }));

    const response = await connectStore(
      new Request("http://web.local/api/publishing/stores/store-1/connect", { method: "POST" }),
      { params: Promise.resolve({ storeId: "store-1" }) },
    );

    expect(response.status).toBe(303);
    const location = decodeURIComponent(response.headers.get("location")!);
    expect(location).toContain("success=");
    expect(location).toContain("等待店铺登录");
    expect(location).not.toContain("error=");
  });

  test("reports a store identity mismatch as another store, not as a login problem", async () => {
    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({
      code: "store_identity_mismatch",
      detail: "The logged-in SHEIN store does not match the configured store ID.",
    }), { status: 409, headers: { "content-type": "application/json" } }));

    const response = await connectStore(
      new Request("http://web.local/api/publishing/stores/store-1/connect", { method: "POST" }),
      { params: Promise.resolve({ storeId: "store-1" }) },
    );

    const location = decodeURIComponent(response.headers.get("location")!.replaceAll("+", " "));
    expect(location).toContain("另一家 SHEIN 店铺");
    expect(location).not.toContain("The logged-in SHEIN store does not match the configured store ID.");
  });

  test("keeps a reused recovery idempotent and explains a proxy problem in Chinese", async () => {
    // 重复点击重新登录：店铺服务复用同一条恢复，页面仍显示「等待店铺登录」。
    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({
      storeId: "store-1",
      status: "waiting_login",
      recovery: { recoveryId: "recovery-1", status: "waiting_login", reused: true },
    }), { status: 202, headers: { "content-type": "application/json" } }));
    const reused = await connectStore(
      new Request("http://web.local/api/publishing/stores/store-1/connect", { method: "POST" }),
      { params: Promise.resolve({ storeId: "store-1" }) },
    );
    expect(decodeURIComponent(reused.headers.get("location")!)).toContain("等待店铺登录");

    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({
      code: "store_proxy_unavailable",
      detail: "The store proxy is unavailable.",
    }), { status: 409, headers: { "content-type": "application/problem+json" } }));
    const proxied = await connectStore(
      new Request("http://web.local/api/publishing/stores/store-1/connect", { method: "POST" }),
      { params: Promise.resolve({ storeId: "store-1" }) },
    );
    const location = decodeURIComponent(proxied.headers.get("location")!.replaceAll("+", " "));
    expect(location).toContain("代理");
    expect(location).not.toContain("The store proxy is unavailable.");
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

  test("serializes rule-driven select, multi-select and ratio fields without creating empty optional values", async () => {
    publishingServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));
    const form = new FormData();
    form.set("baseContent", JSON.stringify({
      title: { value: "Women shoes", source: "manual" },
      description: { value: "Description", source: "manual" },
      dynamicFields: {
        "112": {
          value: [{ optionId: "pu", ratio: 100 }],
          source: "collected_product",
          evidenceRef: "collected-product:source-1#attribute:material",
        },
      },
      skus: [],
    }));
    form.set("title", "Women shoes");
    form.set("description", "Description");
    for (const [fieldId, control] of [["112", "ratio-list"], ["106", "select"], ["31", "multi-select"]]) {
      form.append("dynamicFieldId", fieldId);
      form.set(`dynamicFieldControl-${fieldId}`, control);
    }
    form.append("dynamic-112", "pu");
    form.set("dynamicRatio-112-pu", "70");
    form.append("dynamic-112", "canvas");
    form.set("dynamicRatio-112-canvas", "30");
    form.append("dynamic-31", "bow");
    form.append("dynamic-31", "buckle");

    await saveDraft(
      new Request("http://web.local/api/publishing/drafts/draft-1/revisions", { method: "POST", body: form }),
      { params: Promise.resolve({ draftId: "draft-1" }) },
    );

    const [, init] = publishingServiceFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { dynamicFields: Record<string, unknown> };
    expect(body.dynamicFields).toEqual({
      "112": { value: [{ optionId: "pu", ratio: 70 }, { optionId: "canvas", ratio: 30 }], source: "manual" },
      "31": { value: ["bow", "buckle"], source: "manual" },
    });
    expect(body.dynamicFields).not.toHaveProperty("106");
  });

  test("forwards platform product content and SKU edits", async () => {
    publishingServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));
    const form = new FormData();
    form.set("productCode", "M59-82");
    form.set("productCodeSource", "collected_product");
    form.set("title", "Pearl Bow Necklace");
    form.set("description", "A delicate necklace.");
    form.set("categoryId", "women-shoes");
    form.set("shipFrom", "US");
    form.set("warehouse", "warehouse-1");
    form.set("currency", "USD");
    form.set("logisticsTemplate", "logistics-1");
    form.set("serviceTemplate", "service-1");
    form.set("dynamicFieldsJson", JSON.stringify({ brand: { value: "no-brand", source: "manual" } }));
    form.set("mediaSelectionJson", JSON.stringify([
      { sourceResourceId: "black-detail" },
      { sourceResourceId: "black-sku" },
    ]));
    form.append("skuSourceId", "sku-white");
    form.append("skuName", "White");
    form.append("skuSourceId", "sku-gold");
    form.append("skuName", "Gold");
    form.set("unifiedPrice", "19.99");
    form.set("unifiedInventory", "120");
    form.append("enabledSkuId", "sku-white");
    form.set("returnPlatform", "shein-us-marketplace");
    form.set("returnPath", "/publishing/drafts/platform-product-1");

    const response = await savePlatformProduct(
      new Request("http://web.local/api/publishing/platform-products/platform-product-1/revisions", {
        method: "POST",
        body: form,
      }),
      { params: Promise.resolve({ platformProductId: "platform-product-1" }) },
    );

    expect(publishingServiceFetch).toHaveBeenCalledWith(
      "/v1/platform-drafts/platform-product-1/revisions",
      expect.objectContaining({ body: JSON.stringify({
        productCode: { value: "M59-82", source: "collected_product" },
        title: { value: "Pearl Bow Necklace" },
        description: { value: "A delicate necklace." },
        categoryId: "women-shoes",
        dynamicFields: { brand: { value: "no-brand", source: "manual" } },
        media: [
          { sourceResourceId: "black-detail" },
          { sourceResourceId: "black-sku" },
        ],
        defaults: {
          shipFrom: "US", warehouse: "warehouse-1", currency: "USD",
          logisticsTemplate: "logistics-1", serviceTemplate: "service-1",
        },
        skus: [
          { sourceSkuId: "sku-white", name: "White", enabled: true, inventory: 120, price: { amount: "19.99", confirmed: true } },
          { sourceSkuId: "sku-gold", name: "Gold", enabled: false, inventory: 120, price: { amount: "19.99", confirmed: true } },
        ],
      }) }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("/publishing/drafts/platform-product-1?");
    expect(response.headers.get("location")).toContain("platform=shein-us-marketplace");
  });

  test("forwards the packaging weight together with the sizes it was shown", async () => {
    publishingServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));
    const form = new FormData();
    form.set("title", "Women sandals");
    form.set("description", "Sandals.");
    form.set("categoryId", "women-shoes");
    form.set("packageWeight", "600");
    form.set("packageLength", "28");
    form.set("packageWidth", "18");
    form.set("packageHeight", "11");
    form.set("packageDimensionsSource", "collected_product");

    const response = await savePlatformProduct(
      new Request("http://web.local/api/publishing/platform-products/platform-product-1/revisions", {
        method: "POST",
        body: form,
      }),
      { params: Promise.resolve({ platformProductId: "platform-product-1" }) },
    );

    const [, init] = publishingServiceFetch.mock.calls[0] as [string, RequestInit];
    // 长宽高必须一起提交：只发重量会让服务端把采集尺寸覆盖成系统默认值。
    expect(JSON.parse(String(init.body)).package).toEqual({
      weightGrams: 600,
      dimensionsCm: { length: 28, width: 18, height: 11 },
      dimensionsSource: "collected_product",
    });
    expect(response.status).toBe(303);
  });

  test("loads a category field schema without a store choice", async () => {
    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({
      categoryId: "women-shoes", fields: [], dynamicFields: {},
    }), { status: 200, headers: { "content-type": "application/json" } }));

    const response = await loadPlatformDraftFieldSchema(new Request(
      "http://web.local/api/publishing/platform-drafts/draft-1/field-schema",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ categoryId: "women-shoes", localOnly: true }),
      },
    ), { params: Promise.resolve({ draftId: "draft-1" }) });

    expect(publishingServiceFetch).toHaveBeenCalledWith(
      "/v1/platform-drafts/draft-1/field-schema",
      expect.objectContaining({ body: JSON.stringify({ categoryId: "women-shoes", localOnly: true }) }),
    );
    expect(response.status).toBe(200);
  });

  test("字段缓存缺失时仅允许通过 API 读取", async () => {
    publishingServiceFetch.mockResolvedValue(new Response("{}"));
    await loadPlatformDraftFieldSchema(new Request("http://web.local/field-schema", {
      method: "POST", body: JSON.stringify({ categoryId: "4458", localOnly: false }),
    }), { params: Promise.resolve({ draftId: "draft-1" }) });
    expect(publishingServiceFetch).toHaveBeenCalledWith("/v1/platform-drafts/draft-1/field-schema",
      expect.objectContaining({ body: JSON.stringify({ categoryId: "4458", localOnly: false, apiOnly: true }) }));
  });

  test("preserves source evidence when a mapped platform-draft field is saved unchanged", async () => {
    publishingServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));
    const mapped = {
      value: [{ optionId: "pu", ratio: 100 }],
      source: "collected_product",
      evidenceRef: "collected-product:source-1#attribute:material",
    };
    const form = new FormData();
    form.set("title", "Women shoes");
    form.set("description", "Description");
    form.set("categoryId", "women-shoes");
    form.set("dynamicFieldsJson", JSON.stringify({ "112": mapped }));
    form.append("dynamicFieldId", "112");
    form.set("dynamicFieldControl-112", "ratio-list");
    form.append("dynamic-112", "pu");
    form.set("dynamicRatio-112-pu", "100");

    await savePlatformProduct(new Request(
      "http://web.local/api/publishing/platform-products/draft-1/revisions",
      { method: "POST", body: form },
    ), { params: Promise.resolve({ platformProductId: "draft-1" }) });

    const [, init] = publishingServiceFetch.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ dynamicFields: { "112": mapped } });
  });

  test("writes the manually edited package weight back to the SHEIN package weight field", async () => {
    publishingServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));
    const form = new FormData();
    form.set("title", "Women shoes");
    form.set("description", "Description");
    form.set("categoryId", "women-shoes");
    form.set("dynamicFieldsJson", JSON.stringify({
      packageWeight: { value: 500, source: "generated" },
    }));
    form.append("dynamicFieldId", "packageWeight");
    form.set("dynamicFieldControl-packageWeight", "number");
    form.append("dynamic-packageWeight", "500");
    form.append("packageWeightFieldId", "packageWeight");
    form.set("packageWeight", "620");

    await savePlatformProduct(new Request(
      "http://web.local/api/publishing/platform-products/draft-1/revisions",
      { method: "POST", body: form },
    ), { params: Promise.resolve({ platformProductId: "draft-1" }) });

    const [, init] = publishingServiceFetch.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({
      dynamicFields: { packageWeight: { value: 620, source: "manual" } },
    });
  });

  test("keeps each SKU price and inventory when the pool editor submits no unified values", async () => {
    publishingServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));
    const form = new FormData();
    form.set("title", "Women shoes");
    form.set("description", "Description");
    form.set("categoryId", "women-shoes");
    form.append("skuSourceId", "sku-white");
    form.append("skuName", "White");

    await savePlatformProduct(new Request(
      "http://web.local/api/publishing/platform-products/draft-1/revisions",
      { method: "POST", body: form },
    ), { params: Promise.resolve({ platformProductId: "draft-1" }) });

    const [, init] = publishingServiceFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { skus: Array<Record<string, unknown>> };
    expect(body.skus[0]).toMatchObject({ sourceSkuId: "sku-white", name: "White" });
    expect(body.skus[0]).not.toHaveProperty("price");
    expect(body.skus[0]).not.toHaveProperty("inventory");
  });

  test("forwards attempt sync, manual result, submission mode, and store defaults returnTo=/stores", async () => {
    publishingServiceFetch.mockResolvedValueOnce(Response.json({ status: "published" }));
    const synced = await syncAttempt(
      new Request("http://web.local/api/publishing/publication-attempts/att-1/sync", { method: "POST" }),
      { params: Promise.resolve({ attemptId: "att-1" }) },
    );
    expect(synced.status).toBe(200);
    expect(publishingServiceFetch).toHaveBeenLastCalledWith("/v1/publication-attempts/att-1/sync", { method: "POST" });

    publishingServiceFetch.mockResolvedValueOnce(Response.json({ status: "platform_processing" }));
    const manual = await recordManual(
      new Request("http://web.local/api/publishing/publication-attempts/att-1/manual-result", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state: "platform_processing", platformProductId: "p-1" }),
      }),
      { params: Promise.resolve({ attemptId: "att-1" }) },
    );
    expect(manual.status).toBe(200);
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/publication-attempts/att-1/manual-result",
      expect.objectContaining({ method: "POST" }),
    );

    publishingServiceFetch.mockResolvedValueOnce(Response.json({ submissionMode: "automatic" }));
    const modeForm = new FormData();
    modeForm.set("mode", "automatic");
    modeForm.set("confirmed", "on");
    const modeResponse = await setMode(
      new Request("http://web.local/api/publishing/stores/store-1/submission-mode", { method: "POST", body: modeForm }),
      { params: Promise.resolve({ storeId: "store-1" }) },
    );
    expect(modeResponse.status).toBe(303);
    expect(new URL(modeResponse.headers.get("location")!, "http://web.local").pathname).toBe("/stores");

    publishingServiceFetch.mockResolvedValueOnce(Response.json({ storeId: "store-1" }));
    const defaultsResponse = await saveDefaults(
      formRequest("http://web.local/api/publishing/stores/store-1/defaults?returnTo=/stores", {
        warehouse: "west", currency: "USD",
      }),
      { params: Promise.resolve({ storeId: "store-1" }) },
    );
    expect(defaultsResponse.status).toBe(303);
    expect(new URL(defaultsResponse.headers.get("location")!, "http://web.local").pathname).toBe("/stores");

    publishingServiceFetch.mockResolvedValueOnce(Response.json({ draftId: "draft-1", copyGeneration: { status: "pending_confirmation" } }));
    const polled = await getPlatformDraft(
      new Request("http://web.local/api/publishing/platform-drafts/draft-1"),
      { params: Promise.resolve({ draftId: "draft-1" }) },
    );
    expect(polled.status).toBe(200);
    expect(publishingServiceFetch).toHaveBeenLastCalledWith("/v1/platform-drafts/draft-1");

    publishingServiceFetch.mockResolvedValueOnce(new Response(JSON.stringify({
      draft: { draftId: "draft-1", version: 2 },
      media: { sourceResourceId: "manual-detail:m1", sourceRole: "detail", colorValueId: "white" },
    }), { status: 201, headers: { "content-type": "application/json" } }));
    const mediaForm = new FormData();
    mediaForm.set("file", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "detail.png", { type: "image/png" }));
    mediaForm.set("colorValueId", "white");
    const uploaded = await uploadPlatformDraftMedia(
      new Request("http://web.local/api/publishing/platform-drafts/draft-1/media", { method: "POST", body: mediaForm }),
      { params: Promise.resolve({ draftId: "draft-1" }) },
    );
    expect(uploaded.status).toBe(201);
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/platform-drafts/draft-1/media?colorValueId=white",
      expect.objectContaining({ method: "POST", body: expect.any(Uint8Array) }),
    );
    const uploadedJson = await uploaded.json() as { media: { src: string } };
    expect(uploadedJson.media.src).toBe("/api/publishing/platform-drafts/draft-1/media/manual-detail%3Am1");

    publishingServiceFetch.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { "content-type": "image/png" },
    }));
    const fetchedMedia = await readPlatformDraftMedia(
      new Request("http://web.local/api/publishing/platform-drafts/draft-1/media/manual-detail%3Am1"),
      { params: Promise.resolve({ draftId: "draft-1", resourceId: "manual-detail:m1" }) },
    );
    expect(fetchedMedia.status).toBe(200);
    expect(fetchedMedia.headers.get("content-type")).toBe("image/png");
    expect(publishingServiceFetch).toHaveBeenLastCalledWith("/v1/platform-drafts/draft-1/media/manual-detail%3Am1");

    publishingServiceFetch.mockResolvedValueOnce(new Response(new Uint8Array([4, 5, 6]), {
      status: 200,
      headers: { "content-type": "image/png" },
    }));
    const fetchedGenerated = await readGeneratedDraftMedia(
      new Request("http://web.local/api/publishing/platform-drafts/draft-1/generated-media?colorValueId=white&slot=square"),
      { params: Promise.resolve({ draftId: "draft-1" }) },
    );
    expect(fetchedGenerated.status).toBe(200);
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/platform-drafts/draft-1/generated-media?colorValueId=white&slot=square",
    );
  });
});

function formRequest(url: string, values: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  return new Request(url, { method: "POST", body: form });
}
