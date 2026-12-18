import { describe, expect, test, vi } from "vitest";
import {
  buildFirstListingObservationFromOpenApi,
  collectPublicationMediaTasks,
  createSheinOpenApiClient,
  signSheinOpenApiRequest,
  SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL,
  SHEIN_OPENAPI_PROD_BASE_URL,
} from "../src/shein-openapi.js";

function okJson(body: unknown) {
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
}

function makeTestClient(fetchMock: typeof fetch) {
  return createSheinOpenApiClient({
    env: "prod",
    baseUrl: SHEIN_OPENAPI_PROD_BASE_URL,
    authorizeBaseUrl: SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL,
    appId: "test-app",
    appSecret: "test-val",
    fetchImpl: fetchMock,
    now: () => 1_734_000_000_000,
    randomKey: () => "12345",
  });
}

const testCreds = { openKeyId: "test-open-id", secretKey: "test-store-val" };

describe("SHEIN OpenAPI Stage 2", () => {
  test("改价按实际 SKC 分组，超过 20 个尺码拆分，缺编码不提交", async () => {
    const writes: unknown[] = [];
    const client = makeTestClient(async (_, init) => {
      writes.push(JSON.parse(String(init?.body)));
      return okJson({ code: "0", info: null }) as Response;
    });
    const skuInfoList = Array.from({ length: 22 }, (_, i) => ({
      skcName: i === 1 ? "BLACK" : "RED", skuCode: String(i), currency: "USD", cost: i ? 39.14 : 39.13,
    }));
    await expect(client.updateCost(testCreds, { spuName: "P", skuInfoList: [...skuInfoList, { ...skuInfoList[0]!, skcName: "" }] })).rejects.toThrow(/SKC/);
    expect(writes).toHaveLength(0);
    await client.updateCost(testCreds, { spuName: "P", skuInfoList });
    expect(writes).toHaveLength(3);
    for (const [i, ids] of [[0, [0, ...Array.from({ length: 19 }, (_, j) => j + 2)]], [1, [21]], [2, [1]]] as const) {
      expect(writes[i]).toEqual({ spu_name: "P", skc_info_list: [{
        skc_name: i === 2 ? "BLACK" : "RED",
        sku_info_list: ids.map(id => ({ sku_code: String(id), cost: id ? 39.14 : 39.13, currency: "USD" })),
      }] });
    }
  });

  test("跨页核对部分已确认的多色议价，店内共享读取，写前重新查询", async () => {
    const pages: number[] = [];
    const client = makeTestClient(async (input, init) => {
      const { pageNum } = JSON.parse(String(init?.body));
      if (String(input).endsWith("/process-discuss")) return okJson({ code: "0", info: { successCount: 1 } }) as Response;
      pages.push(pageNum);
      const color = pageNum === 1 ? "红" : "黑";
      const ticket = { discussSn: color, discussStatus: pageNum === 1 ? 3 : 1, spuName: "SPU", skcName: color,
        supplierCode: "BOOT", saleAttributeValue: color,
        skuCostPrices: [{ skuCode: color, saleAttributeValues: ["CN35"], suggestCostPrice: 88.11, suggestCostCurrency: "USD" }] };
      const others = Array.from({ length: 199 }, (_, id) => ({ discussSn: "D" + id, spuName: "OTHER" }));
      return okJson({ code: "0", info: { count: 201, data: pageNum === 1 ? [...others, ticket] : [ticket] } }) as Response;
    });
    const target = { spu: "SPU", productCode: "BOOT", warehouse: "JFK", submittedAt: "2026-12-01T00:00:00Z",
      requiresQuote: true, scanId: "round", pads: [], galleries: [],
      skus: ["红", "黑"].map(color => ({ color, storeSku: color, priceCents: 3900, size: 35, inventory: 1 })) };
    for (let i = 0; i < 2; i++) expect(await client.observeFirstListing(testCreds, target)).toMatchObject({
      quoteStatus: "actionable", quoteCents: 8811, quoteTickets: [{ status: "accepted" }, { status: "actionable" }],
    });
    expect(pages).toEqual([1, 2]);
    expect(await client.applyFirstListing(testCreds, { ...target, quoteTicketId: "黑" }, "accept_quote", 8811)).toBe("submitted");
    expect(pages).toEqual([1, 2, 1, 2]);
  });

  test("议价单分页有交叠时补查边界，找回遗漏商品", async () => {
    const all = Array.from({ length: 202 }, (_, i) => ({
      discussSn: "D" + i, discussStatus: 1, spuName: "SPU" + i, skcName: "SKC", supplierCode: "BOOT",
      saleAttributeValue: "红", skuCostPrices: [{ skuCode: "S", saleAttributeValues: ["CN35"], suggestCostPrice: 30 }],
    }));
    const client = makeTestClient(async (_, init) => {
      const { pageNum, pageSize } = JSON.parse(String(init?.body));
      const data = pageNum === 2 && pageSize === 200 ? [all[199], all[201]] : all.slice((pageNum - 1) * pageSize, pageNum * pageSize);
      return okJson({ code: "0", info: { count: all.length, data } }) as Response;
    });
    expect(await client.observeFirstListing(testCreds, {
      requiresQuote: true, spu: "SPU200", productCode: "BOOT", submittedAt: "2026-12-01T00:00:00Z", warehouse: "JFK",
      pads: [], galleries: [], skus: [{ storeSku: "S", color: "红", size: 35, inventory: 1, priceCents: 2500 }],
    })).toMatchObject({ quoteCents: 3000, quoteTickets: [{ id: "D200" }] });
  });

  test("同轮审核每批最多十款，按 SPU 分配审核结果", async () => {
    const requests: number[] = [];
    const client = makeTestClient(async (_, init) => {
      const { spuList } = JSON.parse(String(init?.body)) as { spuList: Array<{ spuName: string }> };
      requests.push(spuList.length);
      return okJson({ code: "0", info: { data: spuList.reverse().map(({ spuName }) => ({
        spuName, skcList: [{ skcName: "SKC", documentState: spuName === "SPU0" ? 1 : 2, failedReason: [] }],
      })) } }) as Response;
    });
    const reviewBatch = { id: "batch-1", spus: Array.from({ length: 11 }, (_, i) => "SPU" + i) };
    for (const spu of reviewBatch.spus) {
      const result = await client.runPublicationStep(testCreds, {
        step: "status_sync", storeId: "store", platformStoreId: "shop", platformProductId: spu, reviewBatch,
        attemptId: spu, productCode: "BOOT", revisionId: "revision", categoryId: "cat", submissionMode: "automatic", content: {},
      });
      expect(result.state).toBe(spu === "SPU0" ? "platform_processing" : "published");
    }
    expect(requests).toEqual([10, 1]);
  });

  test("syncPublicationStatus maps query-document-state and resolves SPU via searchProduct", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (url.endsWith("/open-api/goods/searchProduct")) {
        return okJson({
          code: "0",
          msg: "OK",
          info: {
            meta: { count: 1 },
            data: [{
              spuName: "SPU-RESOLVED",
              supplierCode: "ITEM-900",
              skcList: [{
                supplierCode: "ITEM-900",
                skcTitle: [{ language: "en", title: "Platform Boots" }],
              }],
            }],
          },
        });
      }
      if (url.endsWith("/open-api/goods/query-document-state")) {
        const list = body.spuList as Array<{ spuName: string }>;
        const spuName = list[0]?.spuName;
        if (spuName === "SPU-REJECTED") {
          return okJson({
            code: "0",
            msg: "OK",
            info: {
              data: [{
                spuName,
                skcList: [{
                  skcName: "SKC-1",
                  documentState: 3,
                  failedReason: [{ language: "zh-cn", content: "主图含水印" }],
                }],
              }],
            },
          });
        }
        return okJson({
          code: "0",
          msg: "OK",
          info: {
            data: [{
              spuName,
              skcList: [{ skcName: "SKC-2", documentState: spuName === "SPU-PENDING" ? 1 : 2, failedReason: [] }],
            }],
          },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const client = makeTestClient(fetchMock);

    expect(await client.syncPublicationStatus(testCreds, {
      platformProductId: "SPU-REJECTED",
      storeSkus: ["ITEM-1-BLK-38"],
      title: "Boots",
    })).toEqual({ state: "rejected", platformProductId: "SPU-REJECTED", reason: "主图含水印" });

    expect(await client.syncPublicationStatus(testCreds, {
      platformProductId: "SPU-PENDING",
      storeSkus: ["ITEM-1-BLK-38"],
      title: "Boots",
    })).toEqual({ state: "platform_processing", platformProductId: "SPU-PENDING" });

    expect(await client.syncPublicationStatus(testCreds, {
      storeSkus: ["ITEM-900-BLK-38"],
      title: "Platform Boots",
    })).toEqual({ state: "published", platformProductId: "SPU-RESOLVED" });
  });

  test("CN46 按平台尺码编码和原仓新增 SKU，已有目标码时禁止再次写入", async () => {
    const writes: unknown[] = [];
    let size = "CN32";
    const client = makeTestClient(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const ok = (info: unknown) => okJson({ code: "0", info }) as Response;
      if (path.endsWith("/spu-info")) return ok({
        spuName: "P", supplierCode: "ITEM", productTypeId: 123, onWayDocument: false,
        skcInfoList: [{ skcName: "B", attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "黑" }],
          shelfStatusInfoList: [{ siteAbbr: "shein-us", shelfStatus: 1 }],
          skuInfoList: [{ skuCode: "S", weight: 400, length: 30, width: 15, height: 10,
            saleAttributeList: [{ attributeId: 87, attributeValueMultiList: [{ language: "zh-cn", attributeValueName: size }] }],
          }],
        }],
      });
      if (path.endsWith("/warehouse/list")) return ok({ list: [{ warehouseCode: "W", warehouseName: "美东" }] });
      if (path.endsWith("/stock-query")) return ok([{ goodsInventory: [{ skuList: [{
        skuCode: "S", warehouseInventoryList: [{ warehouseCode: "W", usableInventory: 10 }],
      }] }] }]);
      if (path.endsWith("/query-document-state")) return ok({ data: [{ spuName: "P", skcList: [{ skcName: "B", documentState: 2 }] }] });
      if (path.endsWith("/query-publish-fill-in-standard")) return ok({ currency: "USD" });
      if (path.endsWith("/query-attribute-template")) return ok({ data: [{ attribute_infos: [{
        attribute_id: 87, attribute_type: 1, attribute_value_info_list: [{ attribute_value: "CN46", attribute_value_id: 456 }],
      }] }] });
      if (path.endsWith("/partialEdit")) {
        writes.push(JSON.parse(String(init?.body)));
        return ok({ spu_name: "P" });
      }
      throw new Error(path);
    });
    const submit = () => client.submitCn46Backfill(testCreds, {
      spu: "P", itemCode: "ITEM", sourceSize: "CN32", targetSize: "CN46", colors: [{
        skc: "B", color: "黑", price: "99", warehouse: { name: "美东", inventory: 1 },
        package: { unit: "cm", weightGrams: 400, dimensionsCm: { length: 30, width: 15, height: 10 } },
      }],
    });
    expect(await submit()).toMatchObject({ state: "reviewing" });
    expect(writes).toEqual([{ spu_name: "P", skc_list: [{ skc_name: "B", sku_list: [{
      sale_attribute_list: [{ attribute_id: 87, attribute_value_id: 456 }],
      cost_info: { cost_price: "99", currency: "USD" }, mall_state: 1,
      stock_info_list: [{ supplier_warehouse_id: "W", inventory_num: 1 }],
      length: "30", width: "15", height: "10", weight: 400,
    }] }] }]);
    size = "CN46";
    expect(await submit()).toMatchObject({ state: "failed" });
    expect(writes).toHaveLength(1);
  });

  test("复色只提交原 SKC 的完整图片组，审核中、凭证不符或回执丢失不重复提交", async () => {
    let state = 2;
    let editable: boolean | undefined = false;
    let shelfStatus = 0;
    let firstShelfTime = "1970-01-01 08:00:01";
    const images = ["pad1", "pad2", "pad3", "real", "detail", "square", "swatch"].map((id, i) => ({
      groupCode: "GROUP", sort: i + 1, imageType: ["MAIN", "DETAIL", "DETAIL", "DETAIL", "DETAIL", "SQUARE", "PIECE"][i], imageUrl: "https://img.test/" + id,
    }));
    const writes: unknown[] = [];
    let lost = false;
    const client = makeTestClient(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/spu-info")) return okJson({ code: "0", info: {
        spuName: "SPU", supplierCode: "BOOT", onWayDocument: false,
        skcInfoList: [{
          skcName: "BLACK", skcImageInfoList: images,
          attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "黑色" }],
          shelfStatusInfoList: [{ siteAbbr: "shein-us", shelfStatus, firstShelfTime }],
          skuInfoList: [{ supplierSku: "shoe-38", skuCode: "SKU" }],
        }],
      } }) as Response;
      if (path.endsWith("/product/check-edit-permission")) {
        expect(JSON.parse(String(init?.body))).toEqual({ spuName: "SPU" });
        if (editable === undefined) throw new Error("unavailable");
        return okJson({ code: "0", info: { editable, reason: editable ? "" : "存在审核中的 SKC" } }) as Response;
      }
      if (path.endsWith("/query-document-state")) return okJson({ code: "0", info: { data: [{
        spuName: "SPU", skcList: [{ skcName: "BLACK", documentState: state }],
      }] } }) as Response;
      if (path.endsWith("/product/partialEdit")) {
        writes.push(JSON.parse(String(init?.body)));
        if (lost) throw new Error("lost");
        return okJson({ code: "0", info: { spu_name: "SPU" } }) as Response;
      }
      throw new Error(path);
    });
    const target = {
      spu: "SPU", productCode: "BOOT", warehouse: "JFK", submittedAt: "2026-12-01T00:00:00Z",
      skus: [{ storeSku: "shoe-38", priceCents: 1200, inventory: 10, size: 38, color: "黑色" }],
      pads: ["pad1", "pad2", "pad3"].map((id) => ({ color: "黑色", resourceId: id, platformImageId: "/" + id })),
      galleries: [{ color: "黑色", platformImageIds: ["/pad1", "/pad2", "/pad3", "/real", "/detail"] }],
    };
    const apply = () => client.applyFirstListing(testCreds, target, "recolor");
    const observe = () => client.observeFirstListing(testCreds, { ...target, requiresQuote: false });
    expect(await observe()).toMatchObject({ canRecolor: false, recolorBlockedReason: "存在审核中的 SKC" });
    expect(await apply()).toBe("not_applied");
    editable = undefined;
    expect(await observe()).toMatchObject({ canRecolor: false });
    expect(await apply()).toBe("not_applied");
    editable = true;
    shelfStatus = 1;
    expect(await observe()).toMatchObject({ canRecolor: false });
    expect(await apply()).toBe("not_applied");
    shelfStatus = 0;
    firstShelfTime = "2026-12-14 17:22:00";
    expect(await observe()).toMatchObject({ canRecolor: false });
    expect(await apply()).toBe("not_applied");
    firstShelfTime = "1970-01-01 08:00:01";
    expect(await observe()).toMatchObject({ canRecolor: true });
    editable = false;
    expect(await apply()).toBe("not_applied");
    expect(writes).toHaveLength(0);
    editable = true;
    expect(await apply()).toBe("submitted");
    expect(writes).toEqual([{ spu_name: "SPU", skc_list: [{ skc_name: "BLACK", image_info: {
      image_group_code: "GROUP", image_info_list: images.slice(3).map((img, index) => ({
        image_type: [1, 2, 5, 6][index], image_sort: index + 1, image_url: img.imageUrl,
      })),
    } }] }]);
    state = 1;
    expect(await apply()).toBe("not_applied");
    state = 2;
    lost = true;
    expect(await apply()).toBe("unknown");
    images[0]!.imageUrl = "https://img.test/other";
    expect(await observe()).toMatchObject({ canRecolor: false });
    expect(await apply()).toBe("not_applied");
    expect(writes).toHaveLength(2);
    lost = false;
    for (const image of images.slice(0, 3)) image.imageUrl = "https://img.test/pad";
    const automatic = {
      ...target,
      pads: [0, 1, 2].map(i => ({ resourceId: `library:0:${i}`, color: "黑色", platformImageId: "/pad" })),
      galleries: [{ color: "黑色", platformImageIds: ["/pad", "/pad", "/pad", "/real", "/detail"],
        restoreUrls: ["https://img.test/tail"] }],
    };
    expect(await client.applyFirstListing(testCreds, automatic, "recolor")).toBe("submitted");
    expect(writes.at(-1)).toMatchObject({ skc_list: [{ image_info: { image_info_list:
      ["real", "detail", "tail", "square", "swatch"].map(id => ({ image_url: "https://img.test/" + id })),
    } }] });
  });

  test("observeFirstListing and applyFirstListing cover quote, price (with hike guard), stock, and list", async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
    let rejectSignature = false;
    let stockMissing = false;
    let stockRows = 1;
    let shelfStatus = 2;
    let detailAvailable = false;
    let currentUsdCost = 29.99;
    let currentStock = 0;

    const spuInfoPayload = () => ({
      spuName: "SPU-FL-1",
      supplierCode: "BOOT-FL-1",
      onWayDocument: false,
      skcInfoList: [{
        skcName: "SKC-FL-1",
        supplierCode: "BOOT-FL-1",
        attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "黑色" }],
        shelfStatusInfoList: [{ siteAbbr: "shein-us", shelfStatus }],
        imageInfoList: [
          { imageType: 1, imageSort: 1, imageUrl: "https://img.example.test/real-1.jpg" },
          { imageType: 2, imageSort: 2, imageUrl: "https://img.example.test/real-2.jpg" },
        ],
        skuInfoList: [{
          skuCode: "SKU-SHEIN-38",
          supplierSku: "BOOT-FL-1-BLK-38",
          costInfoList: [{ currency: "USD", costPrice: currentUsdCost }],
        }],
      }],
    });

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      calls.push({ path: url.pathname, body });

      if (url.pathname === "/open-api/goods/spu-info") {
        if (!detailAvailable) return okJson({ code: "0003", msg: "unable to obtain skc information according to spu" });
        return okJson({ code: "0", msg: "OK", info: spuInfoPayload() });
      }
      if (url.pathname === "/open-api/msc/warehouse/list") {
        return okJson({
          code: "0",
          msg: "OK",
          info: {
            list: [{ warehouseCode: "WH-JFK-1", warehouseName: "零界限-美东JFK", saleCountryList: ["US"] }],
          },
        });
      }
      if (url.pathname === "/open-api/stock/stock-query") {
        if (stockRows < 0) return okJson({ code: "500", msg: "库存查询失败" });
        if (stockMissing) return okJson({ code: "0", info: [] });
        return okJson({
          code: "0",
          msg: "OK",
          info: [{
            goodsInventory: [{
              skuList: [{
                skuCode: "SKU-SHEIN-38",
                warehouseInventoryList: Array(stockRows).fill({ warehouseCode: "WH-JFK-1", usableInventory: currentStock }),
              }],
            }],
          }],
        });
      }
      if (url.pathname === "/open-api/goods/discuss/query-discuss-list") {
        return okJson({
          code: "0",
          msg: "OK",
          info: {
            count: 1,
            data: [{
              discussSn: "DISC-100",
              discussStatus: 1,
              spuName: "SPU-FL-1",
              skcName: "SKC-FL-1",
              supplierCode: "BOOT-FL-1",
              saleAttributeValue: "黑色",
              skuCostPrices: [{
                skuCode: "SKU-SHEIN-38",
                saleAttributeValues: ["黑色", "CN38"],
                suggestCostPrice: 25.5,
                suggestCostCurrency: "USD",
              }],
            }],
          },
        });
      }
      if (url.pathname === "/open-api/goods/discuss/process-discuss") {
        return okJson({ code: "0", msg: "OK", info: { successCount: 1, failCount: 0 } });
      }
      if (url.pathname === "/open-api/goods/update-cost") {
        if (!Array.isArray(body.skc_info_list)) return okJson({ code: "spmb0003", msg: "skc_info can not empty" });
        currentUsdCost = 25.5;
        return okJson({ code: "0", msg: "OK", info: {} });
      }
      if (url.pathname === "/open-api/stock/change-inventory/v2") {
        const signed = signSheinOpenApiRequest({
          id: testCreds.openKeyId, secret: testCreds.secretKey, apiPath: "/open-api/stock/change-inventory/v2",
          timestamp: "1734000000000", randomKey: "12345",
        });
        expect(new Headers(init?.headers).get("x-lt-signature")).toBe(signed.signature);
        if (rejectSignature) return okJson({ code: "error", msg: "签名错误:请求头参数异常，未通过验签策略，请检查" });
        currentStock = Number((body.updateSkuInventoryQuantityRequests as Array<{ changeQuantity: number }>)[0]!.changeQuantity);
        return okJson({ code: "0", msg: "OK", info: {} });
      }
      if (url.pathname === "/open-api/goods/modify-skc-shelf") {
        return okJson({ code: "0", msg: "OK", info: { success_count: 1, failure_count: 0, total_count: 1 } });
      }
      throw new Error(`Unexpected URL: ${url.pathname}`);
    }) as unknown as typeof fetch;

    const client = makeTestClient(fetchMock);
    const target = {
      spu: "SPU-FL-1",
      productCode: "BOOT-FL-1",
      submittedAt: "2026-12-10T00:00:00.000Z",
      warehouse: "零界限-美东JFK",
      quoteTicketId: "DISC-100",
      skus: [{ storeSku: "BOOT-FL-1-BLK-38", priceCents: 2550, inventory: 100, size: 38, color: "黑色" }],
      pads: [
        { resourceId: "p1", platformImageId: "/pad-1.jpg", color: "黑色" },
        { resourceId: "p2", platformImageId: "/pad-2.jpg", color: "黑色" },
        { resourceId: "p3", platformImageId: "/pad-3.jpg", color: "黑色" },
      ],
      galleries: [{
        color: "黑色",
        platformImageIds: ["/real-1.jpg", "/real-2.jpg", "/pad-1.jpg", "/pad-2.jpg", "/pad-3.jpg"],
      }],
    };

    const pending = { ...target, requiresQuote: true };
    expect(await client.observeFirstListing(testCreds, pending)).toMatchObject({
      quoteStatus: "actionable", quoteCents: 2550, pendingListing: false, canRecolor: false, canList: false,
    });
    expect(calls.map(({ path }) => path)).toEqual(["/open-api/goods/discuss/query-discuss-list"]);
    expect(await client.observeFirstListing(testCreds, { ...pending, productCode: "OTHER" })).toBeNull();
    expect(await client.observeFirstListing(testCreds, { ...pending, requiresQuote: false })).toBeNull();
    detailAvailable = true;
    const obs1 = await client.observeFirstListing(testCreds, target);
    expect(obs1).toEqual(expect.objectContaining({
      spu: "SPU-FL-1",
      automaticShelf: true,
      quoteCents: 2550,
      quoteStatus: "actionable",
      quoteTickets: [{ id: "DISC-100", status: "actionable" }],
      recolorVerified: true,
      pricesVerified: false,
      inventoryVerified: false,
      canList: false,
      listed: false,
    }));

    expect(await client.observeFirstListing(testCreds, {
      ...target,
      galleries: target.galleries.map((gallery) => ({ ...gallery, color: "白色", platformImageIds: ["/real-1.jpg", "/real-2.jpg"] })),
      skus: target.skus.map((sku) => ({ ...sku, color: "白色" })),
    })).toMatchObject({ recolorVerified: false, listed: false });

    // Mismatched quoteCents is refused
    expect(await client.applyFirstListing(testCreds, target, "accept_quote", 2600)).toBe("not_applied");
    // Matching quoteCents calls process-discuss with discussAuditType="1"
    expect(await client.applyFirstListing(testCreds, target, "accept_quote", 2550)).toBe("submitted");
    expect(calls.find((c) => c.path === "/open-api/goods/discuss/process-discuss")?.body).toEqual({
      confirmInfos: [{ discussSn: "DISC-100", discussAuditType: "1" }],
    });

    expect(await client.applyFirstListing(testCreds, target, "reject_quote", 2550)).toBe("submitted");
    expect(calls.filter((c) => c.path === "/open-api/goods/discuss/process-discuss").at(-1)?.body).toEqual({
      confirmInfos: [{ discussSn: "DISC-100", discussAuditType: "2" }],
    });

    // Price increase is blocked (not_applied)
    expect(await client.applyFirstListing(testCreds, {
      ...target,
      skus: [{ ...target.skus[0]!, priceCents: 3500 }],
    }, "price")).toBe("not_applied");

    // Downward price change calls update-cost
    expect(await client.applyFirstListing(testCreds, target, "price")).toBe("submitted");
    expect(calls.find((c) => c.path === "/open-api/goods/update-cost")?.body).toEqual({
      spu_name: "SPU-FL-1",
      skc_info_list: [{ skc_name: "SKC-FL-1",
        sku_info_list: [{ sku_code: "SKU-SHEIN-38", cost: 25.5, currency: "USD" }],
      }],
    });

    stockMissing = true;
    expect(await client.observeFirstListing(testCreds, { ...target, requiresQuote: false, verifyStock: true }))
      .toMatchObject({ conflict: expect.stringContaining("整款未返回库存记录"), inventoryVerified: false });
    expect(await client.applyFirstListing(testCreds, target, "stock")).toBe("not_applied");
    const initial = { ...target, requiresQuote: false, verifyStock: true, stockMode: "initialize" as const };
    expect(await client.applyFirstListing(testCreds, initial, "stock")).toBe("not_applied");
    shelfStatus = 0;
    stockMissing = false;
    stockRows = -1;
    await expect(client.applyFirstListing(testCreds, initial, "stock")).rejects.toThrow("库存查询失败");
    stockRows = 0;
    expect(await client.observeFirstListing(testCreds, { ...target, requiresQuote: false, verifyStock: true }))
      .toMatchObject({ conflict: expect.stringContaining("缺失 1 个，重复 0 个"), inventoryVerified: false });
    expect(await client.applyFirstListing(testCreds, initial, "stock")).toBe("not_applied");
    stockRows = 2;
    expect(await client.observeFirstListing(testCreds, { ...target, requiresQuote: false, verifyStock: true }))
      .toMatchObject({ conflict: expect.stringContaining("重复 1 个"), inventoryVerified: false });
    expect(await client.applyFirstListing(testCreds, target, "stock")).toBe("not_applied");
    expect(calls.some(c => c.path.endsWith("/change-inventory/v2"))).toBe(false);
    stockRows = 1;
    stockMissing = true;
    const before = await client.observeFirstListing(testCreds, initial);
    expect(before?.conflict).toBeUndefined();
    expect(before).toMatchObject({ inventoryVerified: false, canList: false });
    expect(await client.applyFirstListing(testCreds, initial, "stock")).toBe("submitted");
    const confirm = { ...initial, stockMode: "confirm" as const };
    const waiting = await client.observeFirstListing(testCreds, confirm);
    expect(waiting?.conflict).toBeUndefined();
    expect(waiting).toMatchObject({ inventoryVerified: false, canList: false });
    expect(await client.applyFirstListing(testCreds, confirm, "stock")).toBe("not_applied");
    stockMissing = false;
    expect(await client.observeFirstListing(testCreds, confirm)).toMatchObject({ inventoryVerified: true, canList: true });
    expect(calls.filter(c => c.path.endsWith("/change-inventory/v2"))).toHaveLength(1);
    currentStock = 0;
    rejectSignature = true;
    await expect(client.applyFirstListing(testCreds, initial, "stock")).rejects.toMatchObject({ code: "first_listing_stock_rejected" });
    rejectSignature = false;
    // Stock update calls change-inventory/v2 with OVERWRITE + VI
    expect(await client.applyFirstListing(testCreds, target, "stock")).toBe("submitted");
    const stockCall = calls.find((c) => c.path === "/open-api/stock/change-inventory/v2");
    expect(stockCall?.body).toEqual({ updateSkuInventoryQuantityRequests: [expect.objectContaining({
      skuCode: "SKU-SHEIN-38",
      invType: "VI",
      warehouseCode: "WH-JFK-1",
      changeType: "OVERWRITE",
      changeQuantity: 100,
    })] });
    expect(String(stockCall?.body.idempotencyKey ?? "").length).toBeLessThanOrEqual(32);

    expect(await client.applyFirstListing(testCreds, {
      ...target, skus: target.skus.map((sku) => ({ ...sku, color: "白色" })),
    }, "list")).toBe("not_applied");
    expect(calls.some((c) => c.path === "/open-api/goods/modify-skc-shelf")).toBe(false);
    // List calls modify-skc-shelf with shelf_state=1
    expect(await client.applyFirstListing(testCreds, target, "list")).toBe("submitted");
    expect(calls.find((c) => c.path === "/open-api/goods/modify-skc-shelf")?.body).toEqual({
      skc_site_info_list: [{ skc_name: "SKC-FL-1", shelf_state: 1, site_list: ["shein-us"] }],
    });

    // 无垫图目标（pads=[] 且 galleries=[]）在审核通过且有主图时直接视为 recolorVerified=true
    expect(await client.observeFirstListing(testCreds, {
      ...target,
      requiresQuote: false,
      pads: [],
      galleries: [],
    })).toMatchObject({
      spu: "SPU-FL-1",
      recolorVerified: true,
    });
  });

  test("collectPublicationMediaTasks 按 64 位 SHA-256 去重同图且保留 3 张共享垫图", () => {
    const dupHash = "609091699e4773d22b00a4fb88a1dc64b0d1e857b1fe5204ae42ccae780a3e91.jpg";
    const tasks = collectPublicationMediaTasks({
      variantAxes: [{ axisCode: "color", platformAttributeId: "27", values: [{ valueId: "c1", platformValueLabel: "紫色" }] }],
      skus: [{ enabled: true, selections: [{ axisCode: "color", valueId: "c1" }] }],
      firstListingPadResourceIds: ["library:0:0", "library:0:1", "library:0:2"],
      media: [
        { colorValueId: "c1", assetRef: "/tmp/pad.png", sourceRole: "detail", sourceResourceId: "library:0:0" },
        { colorValueId: "c1", assetRef: "/tmp/pad.png", sourceRole: "detail", sourceResourceId: "library:0:1" },
        { colorValueId: "c1", assetRef: "/tmp/pad.png", sourceRole: "detail", sourceResourceId: "library:0:2" },
        { colorValueId: "c1", assetRef: `/root/skc/c1/images/${dupHash}`, colorValue: "紫色", sourceRole: "sku", sourceResourceId: "sku-1" },
        { colorValueId: "c1", assetRef: `/root/skc/unassigned/images/${dupHash}`, colorValue: "紫色", sourceRole: "gallery", sourceResourceId: "gallery-dup" },
      ],
    });
    expect(tasks).toHaveLength(4);
    expect(tasks.map((t) => t.sourceResourceId)).toEqual(["library:0:0", "library:0:1", "library:0:2", "sku-1"]);
  });

  test("buildFirstListingObservationFromOpenApi 返回具体的图库张数与顺序差异原因", () => {
    const baseTarget = {
      spu: "SPU-1",
      productCode: "CODE-1",
      warehouse: "零界限-美东JFK",
      submittedAt: "2026-12-16T00:00:00Z",
      skus: [{ storeSku: "SKU-1", priceCents: 2875, inventory: 10, size: 38, color: "紫色" }],
      pads: [0, 1, 2].map((i) => ({ resourceId: `library:0:${i}`, color: "紫色", platformImageId: `/pad-${i}.png` })),
      galleries: [{ color: "紫色", platformImageIds: ["/pad-0.png", "/pad-1.png", "/pad-2.png", "/real-1.jpg", "/real-2.jpg"] }],
      requiresQuote: false,
    };
    const makeSpuInfo = (urls: string[]) => ({
      spuName: "SPU-1",
      supplierCode: "CODE-1",
      onWayDocument: false,
      skcInfoList: [{
        skcName: "SKC-1",
        attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "紫色" }],
        shelfStatusInfoList: [{ siteAbbr: "shein-us", shelfStatus: 0, firstShelfTime: "1970-01-01 08:00:01" }],
        imageInfoList: urls.map((url, idx) => ({
          imageType: idx === 0 ? 1 : 2,
          imageSort: idx + 1,
          imageGroupCode: "GRP-1",
          imageUrl: `https://img.test${url}`,
        })),
        skuInfoList: [{ supplierSku: "SKU-1", skuCode: "SHEIN-1" }],
      }],
    });

    const countMismatch = buildFirstListingObservationFromOpenApi({
      target: baseTarget,
      spuInfo: makeSpuInfo(["/pad-0.png", "/pad-1.png", "/pad-2.png", "/real-1.jpg"]),
      warehouses: [],
      stockBySku: new Map(),
      discussRecords: [],
    });
    expect(countMismatch?.recolorBlockedReason).toBe("平台图库与首次上传凭证不符（紫色：平台 4 张，凭证 5 张），暂不复色。");
    expect(countMismatch?.conflict).toBe(countMismatch?.recolorBlockedReason);

    const orderMismatch = buildFirstListingObservationFromOpenApi({
      target: baseTarget,
      spuInfo: makeSpuInfo(["/other.png", "/pad-1.png", "/pad-2.png", "/real-1.jpg", "/real-2.jpg"]),
      warehouses: [],
      stockBySku: new Map(),
      discussRecords: [],
    });
    expect(orderMismatch?.recolorBlockedReason).toBe("平台图库与首次上传凭证不符（紫色：第 1 张图与凭证不一致），暂不复色。");
    expect(orderMismatch?.conflict).toBe(orderMismatch?.recolorBlockedReason);
  });
});
