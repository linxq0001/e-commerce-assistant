import { createCipheriv, createHmac } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import {
  buildSheinAuthorizeUrl,
  createSheinOpenApiClient,
  createSheinOpenApiConfigFromEnv,
  decryptSheinSecretKey,
  flattenSheinCategoryTree,
  mapAfterSalesDetailToReturnCase,
  mapOrderDetailToLines,
  mapSheinAttributeTemplateToRuleSet,
  mapSheinSearchProductRows,
  mapSheinSpuInfoToSnapshot,
  parseSheinCategorySuggestionRows,
  sanitizeSheinProductInfo,
  SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL,
  SHEIN_OPENAPI_PROD_BASE_URL,
  signSheinOpenApiRequest,
  splitSheinOrderWindows,
} from "../src/shein-openapi.js";

describe("SHEIN OpenAPI helpers", () => {
  test("signs requests with SHEIN HMAC-SHA256 + Base64 and strips query strings", () => {
    const signed = signSheinOpenApiRequest({
      id: "open-id-1",
      secret: "store-val-1",
      apiPath: "/open-api/order/order-list?foo=bar",
      timestamp: "1734000000000",
      randomKey: "a1b2c",
    });
    const expectedHex = createHmac("sha256", "store-val-1a1b2c")
      .update("open-id-1&1734000000000&/open-api/order/order-list", "utf8")
      .digest("hex");
    expect(signed).toEqual({
      timestamp: "1734000000000",
      randomKey: "a1b2c",
      signature: `a1b2c${Buffer.from(expectedHex, "utf8").toString("base64")}`,
    });
  });

  test("decrypts AES-128-CBC encrypted store key", () => {
    const appVal = "unit-test-aes-key-16bytes";
    const plainVal = "sample-store-key-123456";
    const key = Buffer.alloc(16, 0);
    Buffer.from(appVal, "utf8").copy(key, 0, 0, 16);
    const iv = Buffer.from("space-station-default-iv", "utf8").subarray(0, 16);
    const cipher = createCipheriv("aes-128-cbc", key, iv);
    const encrypted = Buffer.concat([cipher.update(plainVal, "utf8"), cipher.final()]).toString("base64");

    expect(decryptSheinSecretKey(encrypted, appVal)).toBe(plainVal);
  });

  test("builds production empower URL with Base64 redirectUrl", () => {
    const redirectUrl = "https://seller.local/shein/callback";
    const url = buildSheinAuthorizeUrl({
      appId: "app-123",
      redirectUrl,
      state: "store:st-1",
    });
    expect(url).toBe(
      `${SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL}/#/empower?appid=app-123&redirectUrl=${encodeURIComponent(Buffer.from(redirectUrl, "utf8").toString("base64"))}&state=store%3Ast-1`,
    );
  });

  test("splits multi-day windows into <=48h UTC+8 slices with startTime strictly before endTime", () => {
    expect(splitSheinOrderWindows(
      "2026-12-01T00:00:00.000Z",
      "2026-12-05T00:00:00.000Z",
    )).toEqual([
      { startTime: "2026-12-01 08:00:00", endTime: "2026-12-03 07:59:59" },
      { startTime: "2026-12-03 08:00:00", endTime: "2026-12-05 07:59:59" },
      { startTime: "2026-12-05 07:59:59", endTime: "2026-12-05 08:00:00" },
    ]);

    // 90-day initial sync window (exact multiple of 48h) must never emit startTime === endTime
    const ninetyDaySlices = splitSheinOrderWindows(
      "2026-09-14T15:35:02.755Z",
      "2026-12-13T15:35:02.755Z",
    );
    expect(ninetyDaySlices.length).toBe(46);
    for (const slice of ninetyDaySlices) {
      expect(slice.startTime < slice.endTime).toBe(true);
    }
  });

  test("loads production config from env map", () => {
    const envMap: Record<string, string> = {};
    envMap["SHEIN_OPENAPI_APP_ID"] = "app-prod";
    envMap["SHEIN_OPENAPI_APP_SECRET"] = "val-prod";
    expect(createSheinOpenApiConfigFromEnv({})).toBeUndefined();
    expect(createSheinOpenApiConfigFromEnv(envMap)).toEqual({
      env: "prod",
      baseUrl: SHEIN_OPENAPI_PROD_BASE_URL,
      authorizeBaseUrl: SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL,
      appId: "app-prod",
      appSecret: "val-prod",
    });
  });

  test("maps SHEIN order-detail payload to StoreOrderLine", () => {
    const lines = mapOrderDetailToLines({
      orderNo: "GSHM-100",
      orderStatus: 2,
      orderTime: "2026-12-01 10:00:00",
      orderMsgUpdateTime: "2026-12-01 12:00:00",
      requestHandoverTime: "2026-12-03 18:00:00",
      orderCurrency: "USD",
      receiveMsg: { country: "US", province: "CA", city: "Los Angeles" },
      packageWaybillList: [{
        packageNo: "PKG-100",
        waybillNo: "TRACK-100",
        performanceServiceCharge: "1.25",
        productInventoryList: [{ productId: "G-100" }],
      }],
      orderGoodsInfoList: [{
        goodsId: "G-100",
        skuCode: "SKU-100",
        skc: "SKC-100",
        goodsSn: "BOOT-01",
        goodsTitle: "Women Ankle Boots",
        newGoodsStatus: 2,
        skuAttribute: [
          { attrName: "黑色", language: "zh-cn" },
          { attrName: "CN38", language: "zh-cn" },
        ],
        estimatedIncome: "29.99",
        saleTax: "2.10",
        storageTag: "1",
      }],
    }, "2026-12-01T00:00:00.000Z", "2026-12-04T00:00:00.000Z");

    expect(lines).toEqual([expect.objectContaining({
      lineId: "GSHM-100|G-100|SKU-100|黑色-CN38",
      orderNumber: "GSHM-100",
      orderStatus: "待发货",
      orderCreatedAt: "2026-12-01T02:00:00.000Z",
      trackingNumber: "TRACK-100",
      packageCode: "PKG-100",
      currency: "USD",
      expectedIncome: 29.99,
      consumptionTaxCny: 2.1,
      fulfillmentServiceFeeCny: 1.25,
      state: "CA",
      city: "Los Angeles",
    })]);
  });

  test("paginates order-list across 48h slices and calls order-detail", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (url.endsWith("/open-api/order/order-list")) {
        if (body.startTime === "2026-12-01 08:00:00" && body.page === 1) {
          return okJson({ code: "0", msg: "OK", info: { count: 31, orderList: [{ orderNo: "ORD-1" }] } });
        }
        if (body.startTime === "2026-12-01 08:00:00" && body.page === 2) {
          return okJson({ code: "0", msg: "OK", info: { count: 31, orderList: [{ orderNo: "ORD-2" }] } });
        }
        return okJson({ code: "0", msg: "OK", info: { count: 0, orderList: [] } });
      }
      if (url.endsWith("/open-api/order/order-detail")) {
        const nos = body.orderNoList as string[];
        return okJson({
          code: "0",
          msg: "OK",
          info: nos.map((orderNo) => ({
            orderNo,
            orderStatus: 4,
            orderTime: "2026-12-01 10:00:00",
            orderCurrency: "USD",
            orderGoodsInfoList: [{ goodsId: `G-${orderNo}`, skuCode: `S-${orderNo}`, goodsTitle: "Boots" }],
          })),
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const client = createSheinOpenApiClient({
      env: "prod",
      baseUrl: SHEIN_OPENAPI_PROD_BASE_URL,
      authorizeBaseUrl: SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL,
      appId: "app-1",
      appSecret: "app-key-1",
      fetchImpl: fetchMock,
      now: () => 1_734_000_000_000,
      randomKey: () => "12345",
    });

    const creds = { openKeyId: "ok-1", secretKey: "sk-1" };
    const p1 = await client.readOrders(creds, { from: "2026-12-01T00:00:00.000Z", to: "2026-12-04T00:00:00.000Z" });
    expect(p1.items[0]?.orderNumber).toBe("ORD-1");
    expect(p1.nextCursor).toBe("shein-openapi-v1:0:2");

    const p2 = await client.readOrders(creds, {
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-04T00:00:00.000Z",
      ...(p1.nextCursor ? { cursor: p1.nextCursor } : {}),
    });
    expect(p2.items[0]?.orderNumber).toBe("ORD-2");
    expect(p2.nextCursor).toBe("shein-openapi-v1:1:1");

    const p3 = await client.readOrders(creds, {
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-04T00:00:00.000Z",
      ...(p2.nextCursor ? { cursor: p2.nextCursor } : {}),
    });
    expect(p3).toEqual({ items: [] });
  });

  test("maps SHEIN after-sales-order/details payload to StoreReturnCase", () => {
    const mapped = mapAfterSalesDetailToReturnCase({
      aftersalesOrderNo: "AU2612122100197377",
      orderNo: "GSU19E60W00NWYL",
      returnOrderNo: "1BN3M050Y9",
      aftersalesOrderSubStatus: 6,
      requestTime: "2026-12-12 08:54:05",
      currency: "USD",
      costSummary: { totalGoodsSettlePrice: 20.93 },
      returnLogisticsInfo: [{
        returnPackageStatus: 4,
        expressNo: "9200190413418252390470",
        expressCompanyName: "CBS",
      }],
      goodsList: [{
        orderGoodsId: 19855316033,
        entityId: 3395826458161153,
        skuCode: "I4mu84m1kmkfjl",
        goodsSn: "1040812095351",
        goodsTitle: "Women's Side Zip Knee-High Boots",
        goodsAttributes: [
          { attrValueNames: "白色-CN36", language: "CN" },
          { attrValueNames: "White-CN36", language: "US" },
          { attrValueNames: "-", language: "JP" },
        ],
        aftersalesReasonList: [{ language: "EN", reason: "Undelivered and returned" }],
      }],
    }, { listUpdateTime: "2026-12-13 14:33:39" });

    expect(mapped).toEqual({
      returnId: "AU2612122100197377",
      returnNumber: "1BN3M050Y9",
      orderNumber: "GSU19E60W00NWYL",
      status: "已妥投",
      returnPackageStatus: "已妥投",
      reason: "Undelivered and returned",
      createdAt: "2026-12-12T00:54:05.000Z",
      updatedAt: "2026-12-13T06:33:39.000Z",
      completedAt: "",
      currency: "USD",
      refundAmount: 20.93,
      carrier: "CBS",
      trackingNumber: "9200190413418252390470",
      items: [{
        itemId: "AU2612122100197377|19855316033",
        orderLineId: "",
        productId: "3395826458161153",
        productCode: "1040812095351",
        productName: "Women's Side Zip Knee-High Boots",
        sku: "I4mu84m1kmkfjl",
        spec: "白色-CN36",
        quantity: 1,
      }],
    });
  });

  test("flattens SHEIN category tree and preserves product_type_id & path", () => {
    const { catalog, byId } = flattenSheinCategoryTree([{
      category_id: 2851,
      category_name: "女鞋",
      last_category: false,
      children: [{
        category_id: 8735,
        product_type_id: 5572,
        category_name: "女士及膝靴",
        last_category: true,
        children: [],
      }],
    }]);
    expect(catalog.source).toBe("openapi");
    expect(catalog.truncated).toBe(false);
    expect(catalog.categories).toHaveLength(2);
    expect(byId.get("8735")).toEqual({
      id: "8735",
      label: "女士及膝靴",
      leaf: true,
      productTypeId: 5572,
      path: [{ id: "2851", label: "女鞋" }, { id: "8735", label: "女士及膝靴" }],
    });
  });

  test("maps SHEIN attribute template to StorePlatformRuleSet", () => {
    const rules = mapSheinAttributeTemplateToRuleSet([{
      attribute_infos: [
        {
          attribute_id: 31,
          attribute_name: "细节",
          attribute_name_en: "Details",
          attribute_mode: 0,
          attribute_type: 4,
          attribute_status: 3,
          attribute_value_info_list: [
            { attribute_value_id: 142, attribute_value: "搭扣", attribute_value_en: "Buckle" },
          ],
        },
        {
          attribute_id: 87,
          attribute_name: "尺寸",
          attribute_name_en: "Size",
          attribute_mode: 2,
          attribute_type: 1,
          attribute_status: 2,
          attribute_value_info_list: [
            { attribute_value_id: 1004640, attribute_value: "CN37", attribute_value_en: "CN37" },
          ],
        },
        {
          attribute_id: 27,
          attribute_name: "颜色",
          attribute_name_en: "Color",
          attribute_mode: 2,
          attribute_type: 1,
          attribute_status: 3,
          attribute_value_info_list: [
            { attribute_value_id: 112, attribute_value: "黑色", attribute_value_en: "Black" },
          ],
        },
      ],
    }], { categoryId: "8735", categoryLabel: "女鞋 > 女士及膝靴", scope: "publication" });

    expect(rules.fields).toEqual([expect.objectContaining({
      id: "31",
      label: "细节",
      required: true,
      control: "select",
      options: ["142"],
      optionLabels: { "142": "搭扣 / Buckle" },
    })]);
    expect(rules.variantAxes?.map((a) => ({ id: a.id, role: a.role, supportsImages: a.supportsImages }))).toEqual([
      { id: "27", role: "main", supportsImages: true },
      { id: "87", role: "other", supportsImages: false },
    ]);
  });

  test("maps searchProduct rows and spu-info + stock to OnlineProductSnapshot", () => {
    const rows = mapSheinSearchProductRows([{
      spuName: "x2612042141829757",
      skcList: [{
        supplierCode: "1080025016138",
        skcTitle: [{ language: "en", title: "Retro Penny Loafers" }],
      }],
    }]);
    expect(rows).toEqual([{
      spu: "x2612042141829757",
      itemCode: "1080025016138",
      title: "Retro Penny Loafers",
    }]);

    const snapshot = mapSheinSpuInfoToSnapshot({
      spuName: "x2612042141829757",
      supplierCode: "1080025016138",
      skcInfoList: [{
        skcName: "sx261204214182975713248",
        attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "棕色" }],
        shelfStatusInfoList: [{ siteAbbr: "shein-us", shelfStatus: 1 }],
        skuInfoList: [{
          skuCode: "SKU-CN32",
          length: "20.00",
          width: "16.00",
          height: "10.00",
          weight: 500,
          mallState: 1,
          saleAttributeList: [{ attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "CN32" }] }],
          costInfoList: [{ currency: "CNY", costPrice: 210.24 }, { currency: "USD", costPrice: 33.91 }],
        }],
      }],
    }, {
      spu: "x2612042141829757",
      itemCode: "1080025016138",
      warehouses: [{ warehouseCode: "PS352632384763", warehouseName: "零界限-美东JFK", saleCountryList: ["US"] }],
      stockBySku: new Map([["SKU-CN32", [{ warehouseCode: "PS352632384763", inventory: 100 }]]]),
    });

    expect(snapshot).toEqual({
      spu: "x2612042141829757",
      itemCode: "1080025016138",
      productStatus: "online",
      sizes: ["CN32"],
      colors: [{
        color: "棕色",
        skc: "sx261204214182975713248",
        status: "online",
        sizePackages: [{
          size: "CN32",
          package: { weightGrams: 500, dimensionsCm: { length: 20, width: 16, height: 10 }, unit: "cm" },
        }],
        cn32: {
          price: "210.24",
          package: { weightGrams: 500, dimensionsCm: { length: 20, width: 16, height: 10 }, unit: "cm" },
          warehouses: [{ name: "零界限-美东JFK", inventory: 100 }],
        },
      }],
    });
  });
  test("chunks after-sales-order/details requests to at most 10 order numbers per call", async () => {
    const detailBatches: string[][] = [];
    const orderNos = Array.from({ length: 12 }, (_, idx) => `AU-RET-${String(idx + 1).padStart(2, "0")}`);
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (url.endsWith("/open-api/after-sales-order/list")) {
        return okJson({
          code: "0",
          msg: "OK",
          info: {
            count: orderNos.length,
            list: orderNos.map((no) => ({
              aftersalesOrderNo: no,
              updateTime: "2026-12-12 10:00:00",
            })),
          },
        });
      }
      if (url.endsWith("/open-api/after-sales-order/details")) {
        const nos = body.aftersalesOrderNos as string[];
        detailBatches.push(nos);
        if (nos.length > 10) {
          return okJson({ code: "1001", msg: "The number of after-sales orders cannot exceed 10" });
        }
        return okJson({
          code: "0",
          msg: "OK",
          info: nos.map((no) => ({
            aftersalesOrderNo: no,
            orderNo: `ORD-${no}`,
            returnOrderNo: `RT-${no}`,
            aftersalesOrderSubStatus: 6,
            requestTime: "2026-12-12 09:00:00",
            currency: "USD",
            costSummary: { totalGoodsSettlePrice: 15.5 },
            goodsList: [{
              orderGoodsId: `G-${no}`,
              skuCode: `SKU-${no}`,
              goodsSn: "ITEM-01",
              goodsTitle: "Women Boots",
            }],
          })),
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const client = createSheinOpenApiClient({
      env: "prod",
      baseUrl: SHEIN_OPENAPI_PROD_BASE_URL,
      authorizeBaseUrl: SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL,
      appId: "app-1",
      appSecret: "app-key-1",
      fetchImpl: fetchMock,
      now: () => 1_734_000_000_000,
      randomKey: () => "12345",
    });

    const page = await client.readReturns(
      { openKeyId: "ok-1", secretKey: "sk-1" },
      { from: "2026-12-12T00:00:00.000Z", to: "2026-12-13T00:00:00.000Z" },
    );

    expect(detailBatches.map((batch) => batch.length)).toEqual([10, 2]);
    expect(page.items).toHaveLength(12);
    expect(page.items[0]?.returnId).toBe("AU-RET-01");
    expect(page.items[11]?.returnId).toBe("AU-RET-12");
  });

  test("maps aftersalesOrderSubStatus 4 to 待买家退货 and 5 to 待交接", () => {
    const awaitingReturn = mapAfterSalesDetailToReturnCase({
      aftersalesOrderNo: "AU-WAIT-1",
      orderNo: "GSU-WAIT-1",
      returnOrderNo: "RT-WAIT-1",
      aftersalesOrderSubStatus: 4,
      requestTime: "2026-12-12 09:00:00",
      returnLogisticsInfo: [{ returnPackageStatus: 0, expressNo: "93340001", expressCompanyName: "USPS" }],
      goodsList: [],
    });
    const inTransit = mapAfterSalesDetailToReturnCase({
      aftersalesOrderNo: "AU-SHIP-1",
      orderNo: "GSU-SHIP-1",
      returnOrderNo: "RT-SHIP-1",
      aftersalesOrderSubStatus: 5,
      requestTime: "2026-12-12 09:00:00",
      returnLogisticsInfo: [{ returnPackageStatus: 8, expressNo: "93340002", expressCompanyName: "USPS" }],
      goodsList: [],
    });
    expect(awaitingReturn?.status).toBe("待买家退货");
    expect(awaitingReturn?.returnPackageStatus).toBe("未寄出");
    expect(inTransit?.status).toBe("待交接");
    expect(inTransit?.returnPackageStatus).toBe("运输中");
  });

  test("sanitizes productInfo by stripping emojis and capping at 1000 chars", () => {
    expect(sanitizeSheinProductInfo("  Women's Boots 👢🔥  Ankle  ")).toBe("Women's Boots Ankle");
    const longText = "a".repeat(1200);
    expect(sanitizeSheinProductInfo(longText)).toHaveLength(1000);
    expect(sanitizeSheinProductInfo("   ")).toBe("");
  });

  test("parses and sorts SHEIN image-category-suggestion rows by order asc then vote desc", () => {
    const rows = parseSheinCategorySuggestionRows([
      { categoryId: "200", order: 2, vote: 50 },
      { categoryId: "100", order: 1, vote: 40 },
      { categoryId: "100", order: 3, vote: 99 },
      { categoryId: "300", vote: 80 },
      { categoryId: "400", vote: 95 },
      { categoryId: "" },
    ]);
    expect(rows).toEqual([
      { categoryId: "100", order: 1, vote: 40 },
      { categoryId: "200", order: 2, vote: 50 },
      { categoryId: "400", vote: 95 },
      { categoryId: "300", vote: 80 },
    ]);
  });
});

function okJson(body: unknown) {
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
}
