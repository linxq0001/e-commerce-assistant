import { describe, expect, test, vi } from "vitest";
import type { FirstListingTarget } from "@commerce/contracts";
import {
  buildFirstListingObservationFromOpenApi,
  buildSheinAuthorizeUrl,
  buildSheinPublishPayload,
  collectPublicationMediaTasks,
  createSheinOpenApiClient,
  decryptSheinSecretKey,
  flattenSheinCategoryTree,
  formatSheinUtc8DateTime,
  isRegularFootwearSize,
  mapAfterSalesDetailToReturnCase,
  mapOrderDetailToLines,
  mapSheinAttributeTemplateToRuleSet,
  mapSheinDiscussToNegotiationTickets,
  mapSheinSpuInfoToCatalogSkcs,
  normalizeSheinFirstShelfTime,
  parseSheinDiscussRows,
  signSheinOpenApiRequest,
  splitSheinOrderWindows,
} from "../../../src/modules/store/openapi/index.js";
import { createCipheriv, createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  computeTaskImageHash,
  resolveLocalMediaPath,
} from "../../../src/modules/store/image-cache.js";
import {
  extractShelfFailureReason,
  isListingQuotaExhaustedMessage,
} from "../../../src/modules/store/openapi/pricing-stock.js";
import {
  listingSchedule,
  nextFirstListingCheckAt,
  QUOTA_EXHAUSTED_CHECK_INTERVAL_MS,
} from "../../../src/modules/publishing/first-listing-schedule.js";

describe("shein-openapi pure functions", () => {
  test("signs requests, decrypts AES-128 secret keys, and builds authorize URLs", () => {
    const sig = signSheinOpenApiRequest({
      id: "open-key-1",
      secret: "secret-1",
      apiPath: "/open-api/goods/searchProduct?foo=bar",
      timestamp: "1700000000000",
      randomKey: "abc12",
    });
    expect(sig.timestamp).toBe("1700000000000");
    expect(sig.randomKey).toBe("abc12");
    expect(sig.signature.startsWith("abc12")).toBe(true);

    const appSecret = "1234567890abcdef";
    const iv = Buffer.from("space-station-default-iv", "utf8").subarray(0, 16);
    const cipher = createCipheriv("aes-128-cbc", Buffer.from(appSecret, "utf8"), iv);
    const encrypted = Buffer.concat([cipher.update("store-secret-xyz", "utf8"), cipher.final()]).toString("base64");
    expect(decryptSheinSecretKey(encrypted, appSecret)).toBe("store-secret-xyz");

    const authUrl = buildSheinAuthorizeUrl({
      appId: "app-123",
      redirectUrl: "https://example.com/callback",
      state: "store:st-1",
    });
    expect(authUrl).toContain("appid=app-123");
    expect(authUrl).toContain("state=store%3Ast-1");
  });

  test("formats UTC+8 timestamps and splits windows strictly <= 48h", () => {
    const formatted = formatSheinUtc8DateTime(Date.UTC(2026, 9, 1, 0, 0, 0));
    expect(formatted).toBe("2026-10-01 08:00:00");

    const slices = splitSheinOrderWindows("2026-10-01T00:00:00Z", "2026-10-05T12:00:00Z");
    expect(slices.length).toBeGreaterThanOrEqual(3);
    expect(slices[0]!.startTime).toBe("2026-10-01 08:00:00");
  });

  test("maps order details and after-sales returns into commerce models", () => {
    const lines = mapOrderDetailToLines({
      orderNo: "GSH001",
      orderStatus: "5",
      deliveryType: "2",
      orderTime: "2026-10-01 10:00:00",
      orderReceiptTime: "2026-11-02 18:30:00",
      orderCurrency: "USD",
      sellerShippingFee: "2.99",
      totalPerformanceServiceCharge: "2.40",
      receiveMsg: { province: "CA", city: "Los Angeles" },
      packageWaybillList: [
        {
          waybillNo: "1Z999AA101",
          packageNo: "PKG-1",
          performanceServiceCharge: "2.40",
          productInventoryList: [{ productId: "G1" }, { productId: "G2" }],
        },
      ],
      orderGoodsInfoList: [
        {
          goodsId: "G1",
          skuCode: "SKU-1",
          goodsTitle: "Women Sandals",
          goodsSn: "ITEM-100",
          skc: "SKC-1",
          spuPicURL: "https://img.example.com/sandals.jpg",
          estimatedIncome: "19.80",
          saleTax: "1.2",
          performanceServiceCharge: 0,
          skuAttribute: [{ language: "zh-cn", attrName: "黑色" }, { language: "zh-cn", attrName: "CN38" }],
        },
        {
          goodsId: "G2",
          skuCode: "SKU-2",
          goodsTitle: "Women Sandals",
          goodsSn: "ITEM-100",
          skc: "SKC-1",
          spuPicURL: "https://img.example.com/sandals.jpg",
          estimatedIncome: "19.80",
          saleTax: "1.2",
          performanceServiceCharge: 0,
          skuAttribute: [{ language: "zh-cn", attrName: "黑色" }, { language: "zh-cn", attrName: "CN39" }],
        },
      ],
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      lineId: "GSH001|G1",
      orderNumber: "GSH001",
      productCode: "ITEM-100",
      spec: "黑色-CN38",
      trackingNumber: "1Z999AA101",
      expectedIncome: 19.8,
      fulfillmentFeeUsd: 2.4,
      shippingSubsidyUsd: 2.99,
      fulfillmentMode: "商家自发货",
      signedAt: "2026-11-02T10:30:00.000Z",
      productImageUrl: "https://img.example.com/sandals.jpg",
      state: "CA",
    });
    // 同订单同包裹第二件商品不重复计入订单运补与同包裹履约费
    expect(lines[1]).toMatchObject({
      lineId: "GSH001|G2",
      spec: "黑色-CN39",
      expectedIncome: 19.8,
      fulfillmentFeeUsd: 0,
      shippingSubsidyUsd: 0,
    });

    // 同一订单商品的规格文案变化时，lineId 应保持稳定；orderCreatedAt 优先取 orderAllocateTime
    const updatedSpecLines = mapOrderDetailToLines({
      orderNo: "GSH001",
      orderStatus: "6",
      orderTime: "2026-10-01 10:00:00",
      orderAllocateTime: "2026-10-01 10:25:00",
      orderGoodsInfoList: [
        {
          goodsId: "G1",
          skuCode: "SKU-1",
          goodsTitle: "Women Sandals",
          goodsSn: "ITEM-100",
          skuAttribute: [{ language: "en", attrName: "Apricot(杏色)" }, { language: "en", attrName: "CN41" }],
        },
      ],
    });
    expect(updatedSpecLines[0]?.lineId).toBe(lines[0]?.lineId);
    expect(updatedSpecLines[0]?.orderCreatedAt).toBe("2026-10-01T02:25:00.000Z");

    const ret = mapAfterSalesDetailToReturnCase({
      aftersalesOrderNo: "RET-1",
      returnOrderNo: "RN-1",
      orderNo: "GSH001",
      aftersalesOrderSubStatus: "12",
      requestTime: "2026-10-02 10:00:00",
      resolutionConfirmTime: "2026-10-03 10:00:00",
      currency: "USD",
      costSummary: { totalGoodsSettlePrice: "15.00" },
      returnLogisticsInfo: [{ returnPackageStatus: "5", expressCompanyName: "UPS", expressNo: "TRK-2" }],
      goodsList: [
        {
          orderGoodsId: "G1",
          goodsSn: "ITEM-100",
          goodsTitle: "Women Sandals",
          skuCode: "SKU-1",
          quantity: 1,
          aftersalesReasonList: [{ language: "zh-cn", reason: "尺码不合适" }],
        },
      ],
    });
    expect(ret).toMatchObject({
      returnId: "RET-1",
      status: "已完成",
      returnPackageStatus: "已签收",
      reason: "尺码不合适",
      refundAmount: 15,
    });
  });

  test("flattens category tree and maps attribute template into rule set", () => {
    const { catalog, byId } = flattenSheinCategoryTree([
      {
        category_id: 100,
        category_name: "Women Shoes",
        last_category: false,
        children: [
          {
            category_id: 101,
            category_name: "Women Sandals",
            last_category: true,
            product_type_id: 9001,
          },
        ],
      },
    ]);
    expect(catalog.categories).toHaveLength(2);
    expect(byId.get("101")?.productTypeId).toBe(9001);

    const rules = mapSheinAttributeTemplateToRuleSet(
      [
        {
          attribute_infos: [
            {
              attribute_id: 50,
              attribute_name: "鞋面材质",
              attribute_name_en: "Upper Material",
              attribute_status: 3,
              attribute_mode: 1,
              attribute_value_info_list: [
                { attribute_value_id: 501, attribute_value: "PU", attribute_value_en: "PU" },
              ],
            },
            {
              attribute_id: 27,
              attribute_name: "颜色",
              attribute_status: 3,
              attribute_mode: 2,
              attribute_value_info_list: [
                { attribute_value_id: 1, attribute_value: "黑色", attribute_value_en: "Black" },
              ],
            },
          ],
        },
      ],
      { categoryId: "101", categoryLabel: "Women Sandals" },
    );
    expect(rules.fields).toHaveLength(1);
    expect(rules.variantAxes?.[0]?.id).toBe("27");
  });

  test("collects publication media tasks, builds publish payload, and observes first-listing state", () => {
    const content = {
      title: { value: "Women Comfort Flat Sandals" },
      description: { value: "Lightweight flat sandals for daily wear." },
      productCode: { value: "SHOE-01" },
      dynamicFields: { brand: "no-brand", "50": { value: "501" } },
      package: { weightGrams: 480, dimensionsCm: { length: 28, width: 16, height: 11 } },
      variantAxes: [
        {
          axisCode: "color",
          platformAttributeId: "27",
          platformAttributeLabel: "颜色",
          sourceName: "颜色",
          values: [{ valueId: "c1", sourceLabel: "Black", platformValueId: "1", platformValueLabel: "Black" }],
        },
        {
          axisCode: "size",
          platformAttributeId: "87",
          platformAttributeLabel: "尺码",
          sourceName: "尺码",
          values: [{ valueId: "s1", sourceLabel: "CN32", platformValueId: "201", platformValueLabel: "CN32" }],
        },
      ],
      media: [
        { colorValueId: "c1", assetRef: "/tmp/img1.jpg", sourceResourceId: "res-1" },
        { colorValueId: "c1", assetRef: "/tmp/img2.jpg", sourceResourceId: "res-2" },
      ],
      generatedSkcMedia: {
        colors: [{ colorValueId: "c1", square: { assetRef: "/tmp/sq.jpg" }, swatch: { assetRef: "/tmp/sw.jpg" } }],
      },
      skus: [
        {
          storeSku: "SHOE-01-BLK-32",
          enabled: true,
          price: { amount: 18.5, currency: "USD" },
          inventory: 1,
          selections: [
            { axisCode: "color", valueId: "c1" },
            { axisCode: "size", valueId: "s1" },
          ],
        },
      ],
    };

    const tasks = collectPublicationMediaTasks(content);
    expect(tasks.map((t) => t.imageType)).toEqual([1, 2, 5, 6]);

    const uploadedUrls = new Map<string, string>([
      ["1:/tmp/img1.jpg", "https://img.ltwebstatic.com/1.jpg"],
      ["2:/tmp/img2.jpg", "https://img.ltwebstatic.com/2.jpg"],
      ["5:/tmp/sq.jpg", "https://img.ltwebstatic.com/sq.jpg"],
      ["6:/tmp/sw.jpg", "https://img.ltwebstatic.com/sw.jpg"],
    ]);

    const built = buildSheinPublishPayload({
      categoryId: "101",
      productTypeId: 9001,
      content,
      uploadedUrls,
      warehouseCode: "WH-JFK",
    });
    expect(built.mismatches).toEqual([]);
    expect(built.payload).toMatchObject({
      category_id: 101,
      product_type_id: 9001,
      supplier_code: "SHOE-01",
    });

    const target: FirstListingTarget = {
      spu: "SPU-1",
      productCode: "SHOE-01",
      submittedAt: "2026-10-01T00:00:00Z",
      warehouse: "零界限-美东JFK",
      requiresQuote: false,
      skus: [{ storeSku: "SHOE-01-BLK-32", priceCents: 1850, inventory: 1, size: 32, color: "Black" }],
      pads: [],
      galleries: [],
    };
    const obs = buildFirstListingObservationFromOpenApi({
      target,
      spuInfo: {
        spuName: "SPU-1",
        supplierCode: "SHOE-01",
        onWayDocument: false,
        skcInfoList: [
          {
            skcName: "SKC-1",
            attributeValueMultiList: [{ language: "en", attributeValueName: "Black" }],
            shelfStatusInfoList: [{ siteAbbr: "shein-us", shelfStatus: 0 }],
            skcImageInfoList: [
              { imageType: 1, sort: 1, groupCode: "G1", imageUrl: "https://img.ltwebstatic.com/1.jpg" },
            ],
            skuInfoList: [
              {
                skuCode: "SSKU-1",
                supplierSku: "SHOE-01-BLK-32",
                costInfoList: [{ currency: "USD", costPrice: "18.50" }],
              },
            ],
          },
        ],
      },
      warehouses: [{ warehouseCode: "WH-JFK", warehouseName: "零界限-美东JFK", saleCountryList: ["US"] }],
      stockBySku: new Map([["SSKU-1", [{ warehouseCode: "WH-JFK", inventory: 1 }]]]),
      discussRecords: [],
    });
    expect(obs).toMatchObject({
      spu: "SPU-1",
      recolorVerified: true,
      pricesVerified: true,
      inventoryVerified: true,
      canList: true,
      listed: false,
    });

    const discuss = parseSheinDiscussRows([
      {
        discussSn: "D-1",
        discussStatus: 1,
        spuName: "SPU-1",
        skcName: "SKC-1",
        supplierCode: "SHOE-01",
        saleAttributeValue: "Black",
        skuCostPrices: [
          {
            skuCode: "SSKU-1",
            saleAttributeValues: ["CN32"],
            suggestCostPrice: 18.5,
            suggestCostCurrency: "USD",
          },
        ],
      },
    ]);
    const tickets = mapSheinDiscussToNegotiationTickets(discuss, "SPU-1");
    expect(tickets[0]).toMatchObject({ id: "D-1", status: "actionable" });
  });

  test("resolves legacy Mac media paths under PRODUCT_MEDIA_DIR", async () => {
    const root = await mkdtemp(join(tmpdir(), "eca-media-fallback-"));
    const previous = process.env.PRODUCT_MEDIA_DIR;
    try {
      const targetDir = join(root, "resources", "foo");
      const targetFile = join(targetDir, "bar.jpg");
      const bytes = Buffer.from("fake-image-bytes");
      await mkdir(targetDir, { recursive: true });
      await writeFile(targetFile, bytes);
      process.env.PRODUCT_MEDIA_DIR = root;

      const legacyPath = "/Users/xiaoqiang/Documents/images/product/1688/resources/foo/bar.jpg";
      expect(resolveLocalMediaPath(legacyPath)).toBe(targetFile);
      expect(await computeTaskImageHash(legacyPath)).toBe(
        createHash("sha256").update(bytes).digest("hex"),
      );
    } finally {
      if (previous === undefined) delete process.env.PRODUCT_MEDIA_DIR;
      else process.env.PRODUCT_MEDIA_DIR = previous;
      await rm(root, { recursive: true, force: true });
    }
  });

  test("extracts shelf failure reasons and schedules awaiting_listing_quota with 6h backoff and no timeout alert", () => {
    const reason = extractShelfFailureReason({
      success_count: 0,
      failure_count: 1,
      fail_reason_list: [{ reason: "当前店铺在售商品数量已达上限，无法上架" }],
    });
    expect(reason).toBe("当前店铺在售商品数量已达上限，无法上架");
    const failureResultsReason = extractShelfFailureReason({
      success_count: 0,
      failure_count: 1,
      failure_results: [{ code: "123", identity: "SKC1", msg: "在售商品数量已达上限" }],
    });
    expect(failureResultsReason).toBe("在售商品数量已达上限");
    expect(isListingQuotaExhaustedMessage(reason)).toBe(true);
    expect(isListingQuotaExhaustedMessage("上下架操作失败")).toBe(true);
    expect(isListingQuotaExhaustedMessage("商品尺码信息异常")).toBe(false);

    const now = new Date("2026-12-26T00:00:00.000Z");
    expect(nextFirstListingCheckAt("awaiting_listing_quota", now.toISOString(), now, 0)).toBe(
      new Date(now.getTime() + QUOTA_EXHAUSTED_CHECK_INTERVAL_MS).toISOString(),
    );

    const schedule = listingSchedule(
      {
        enteredAt: "2026-12-20T00:00:00.000Z",
        listingEnabled: 1,
        manualRequired: 0,
        alertedAt: "2026-12-21T00:00:00.000Z",
        nextCheckAt: "2026-12-26T06:00:00.000Z",
      },
      "awaiting_listing_quota",
      null,
    );
    expect(schedule.timedOut).toBe(false);
    expect(schedule.nextStep).toContain("等待上线额度");
  });

  test("retries transient fetch failed errors in readCategories", async () => {
    let calls = 0;
    const client = createSheinOpenApiClient({
      env: "prod",
      baseUrl: "https://openapi.sheincorp.com",
      authorizeBaseUrl: "https://openapi-sem.sheincorp.com",
      appId: "app-id",
      appSecret: "app-secret",
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          throw new TypeError("fetch failed");
        }
        return new Response(
          JSON.stringify({
            code: "0",
            msg: "ok",
            info: {
              data: [
                {
                  category_id: 1751,
                  category_name: "Women Flats",
                  product_type_id: 99,
                  last_category: true,
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    const catalog = await client.readCategories({
      openKeyId: "ok-retry-test",
      secretKey: "secret-key",
    });
    expect(calls).toBe(2);
    expect(catalog.categories).toHaveLength(1);
    expect(catalog.categories[0]?.id).toBe("1751");
  });

  test("keeps unavailable inventory distinct from reported zero stock", () => {
    const [item] = mapSheinSpuInfoToCatalogSkcs({
      spuName: "spu", skcInfoList: [{
        skcName: "skc", skuInfoList: [
          { skuCode: "unknown", size: "CN36" },
          { skuCode: "empty", size: "CN37", usableInventory: 0 },
        ],
      }],
    });
    expect(item?.skus.map((sku) => sku.inventory)).toEqual([null, 0]);
    expect(item?.outOfStockSizes).toEqual(["CN37"]);
  });

  test("maps full online catalog SKCs with all sizes, firstShelfTime filtering, and regular-size stockouts", () => {
    expect(normalizeSheinFirstShelfTime("")).toBeNull();
    expect(normalizeSheinFirstShelfTime("1970-01-01 08:00:01")).toBeNull();
    expect(normalizeSheinFirstShelfTime("2026-12-10 09:30:00")).toBe("2026-12-10T01:30:00.000Z");

    expect(isRegularFootwearSize("CN32")).toBe(false);
    expect(isRegularFootwearSize("CN48")).toBe(false);
    expect(isRegularFootwearSize("CN36")).toBe(true);
    expect(isRegularFootwearSize("CN42")).toBe(true);

    const stockBySku = new Map<string, Array<{ warehouseCode: string; inventory: number }>>([
      ["SKU-32", [{ warehouseCode: "W1", inventory: 0 }]],
      ["SKU-36", [{ warehouseCode: "W1", inventory: 12 }]],
      ["SKU-37", [{ warehouseCode: "W1", inventory: 0 }]],
      ["SKU-38", [{ warehouseCode: "W1", inventory: 5 }]],
      ["SKU-48", [{ warehouseCode: "W1", inventory: 0 }]],
    ]);

    const skcs = mapSheinSpuInfoToCatalogSkcs(
      {
        spuName: "SPU-100",
        supplierCode: "CODE-100",
        categoryId: "1751",
        skcInfoList: [
          {
            skcName: "SKC-BLK",
            attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "黑色" }],
            skcTitle: [{ language: "en", title: "Black Loafers" }],
            skcImageInfoList: [
              { imageType: 2, imageUrl: "https://img.example.com/detail.jpg" },
              { imageType: 1, imageUrl: "https://img.example.com/main.jpg" },
            ],
            shelfStatusInfoList: [
              { siteAbbr: "shein-eu", shelfStatus: 0, firstShelfTime: "1970-01-01 08:00:01" },
              { siteAbbr: "shein-us", shelfStatus: 1, firstShelfTime: "2026-12-15 10:00:00" },
            ],
            skuInfoList: [
              {
                skuCode: "SKU-32",
                supplierSku: "CODE-100-BLK-32",
                saleAttributeList: [{ attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "CN32" }] }],
                costInfoList: [{ currency: "USD", costPrice: 12.5 }],
              },
              {
                skuCode: "SKU-36",
                supplierSku: "CODE-100-BLK-36",
                saleAttributeList: [{ attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "CN36" }] }],
                costInfoList: [{ currency: "USD", costPrice: 14.0 }],
              },
              {
                skuCode: "SKU-37",
                supplierSku: "CODE-100-BLK-37",
                saleAttributeList: [{ attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "CN37" }] }],
                costInfoList: [{ currency: "USD", costPrice: 14.0 }],
              },
              {
                skuCode: "SKU-38",
                supplierSku: "CODE-100-BLK-38",
                saleAttributeList: [{ attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "CN38" }] }],
                costInfoList: [{ currency: "USD", costPrice: 13.5 }],
              },
              {
                skuCode: "SKU-48",
                supplierSku: "CODE-100-BLK-48",
                saleAttributeList: [{ attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "CN48" }] }],
                costInfoList: [{ currency: "USD", costPrice: 15.0 }],
              },
            ],
          },
        ],
      },
      { stockBySku },
    );

    expect(skcs).toHaveLength(1);
    const item = skcs[0]!;
    expect(item.spu).toBe("SPU-100");
    expect(item.skc).toBe("SKC-BLK");
    expect(item.productCode).toBe("CODE-100");
    expect(item.categoryId).toBe("1751");
    expect(item.title).toBe("Black Loafers");
    expect(item.imageUrl).toBe("https://img.example.com/main.jpg");
    expect(item.shelfStatus).toBe("online");
    expect(item.firstShelfTime).toBe("2026-12-15T02:00:00.000Z");
    expect(item.skus).toHaveLength(5);
    expect(item.minCostUsd).toBe(12.5);
    expect(item.totalInventory).toBe(17);
    expect(item.regularSizeCount).toBe(3); // CN36, CN37, CN38 (excludes CN32 & CN48)
    expect(item.inStockRegularSizeCount).toBe(2);
    expect(item.outOfStockSizes).toEqual(["CN37"]);
  });

  test.each([
    [429, "12001", "Too many requests", "shein_openapi_http_error", "SHEIN OpenAPI rate limit exceeded."],
    [401, "12002", "Unauthorized", "shein_openapi_http_error", "SHEIN OpenAPI authentication or authorization failed."],
    [200, "12003", "Invalid signature", "shein_openapi_rejected", "SHEIN OpenAPI authentication or authorization failed."],
    [null, null, "fetch failed", "shein_openapi_network_error", "Network request failed."],
  ])("logs a safe spu-info failure for HTTP %s and retains the partial sync result", async (
    httpStatus, sheinCode, upstreamMessage, errorCode, message,
  ) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const credentials = { openKeyId: "private-key-id", secretKey: "private-secret-value" };
    const echoedMessage = `${upstreamMessage}: ${credentials.openKeyId} ${credentials.secretKey} Bearer upstream-token`;
    const client = createSheinOpenApiClient({
      env: "test",
      baseUrl: "https://openapi-test.example",
      authorizeBaseUrl: "https://auth.example",
      appId: "app-1",
      appSecret: "1234567890abcdef",
      fetchImpl: async (url) => {
        if (String(url).endsWith("/searchProduct")) {
          return Response.json({ code: "0", info: {
            meta: { count: 1 }, data: [{ spuName: "SPU-1", supplierCode: "P1" }],
          } });
        }
        if (httpStatus === null) throw new Error(echoedMessage);
        return Response.json({ code: sheinCode, msg: echoedMessage }, { status: httpStatus });
      },
    });
    try {
      await expect(client.readOnlineProductCatalog(credentials, "GS123")).resolves.toMatchObject({
        scannedSpuCount: 0, failedSpuCount: 1, items: [],
      });
      expect(warn).toHaveBeenCalledExactlyOnceWith(JSON.stringify({
        event: "shein_catalog_spu_info_failed",
        storeCode: "GS123", spuName: "SPU-1", httpStatus, errorCode, sheinCode, message,
      }));
    } finally {
      warn.mockRestore();
    }
  });

  test("readOnlineProductCatalog paginates searchProduct, reads spu-info, and falls back stock-query from VI to warehouseType=2", async () => {
    const stockPayloads: unknown[] = [];
    const client = createSheinOpenApiClient({
      env: "test",
      baseUrl: "https://openapi-test.example",
      authorizeBaseUrl: "https://auth.example",
      appId: "app-1",
      appSecret: "1234567890abcdef",
      fetchImpl: async (url, init) => {
        const urlText = String(url);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (urlText.includes("/open-api/goods/searchProduct")) {
          return new Response(
            JSON.stringify({
              code: "0",
              info: {
                meta: { count: 1 },
                data: [{ spuName: "SPU-1", supplierCode: "P1", skcList: [] }],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (urlText.includes("/open-api/goods/spu-info")) {
          return new Response(
            JSON.stringify({
              code: "0",
              info: {
                spuName: "SPU-1",
                supplierCode: "P1",
                categoryId: "1751",
                skcInfoList: [
                  {
                    skcName: "SKC-1",
                    shelfStatusInfoList: [{ siteAbbr: "shein-us", shelfStatus: 1, firstShelfTime: "2026-12-01 08:00:00" }],
                    skuInfoList: [
                      {
                        skuCode: "SKU-1",
                        supplierSku: "P1-37",
                        saleAttributeList: [{ attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "CN37" }] }],
                        costInfoList: [{ currency: "USD", costPrice: 11.2 }],
                      },
                    ],
                  },
                ],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (urlText.includes("/open-api/stock/stock-query")) {
          stockPayloads.push(body);
          if (body.invType === "VI") {
            return new Response(JSON.stringify({ code: "0", info: [] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(
            JSON.stringify({
              code: "0",
              info: [
                {
                  goodsInventory: [
                    {
                      skuList: [
                        {
                          skuCode: "SKU-1",
                          warehouseInventoryList: [{ warehouseCode: "W1", usableInventory: 9 }],
                        },
                      ],
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        throw new Error(`Unexpected URL: ${urlText}`);
      },
    });

    const snapshot = await client.readOnlineProductCatalog({
      openKeyId: "ok-1",
      secretKey: "sec-1",
    });
    expect(snapshot.scannedSpuCount).toBe(1);
    expect(snapshot.failedSpuCount).toBe(0);
    expect(snapshot.items).toHaveLength(1);
    expect(snapshot.items[0]?.totalInventory).toBe(9);
    expect(stockPayloads).toHaveLength(2);
    expect(stockPayloads[0]).toMatchObject({ invType: "VI", skuCodeList: ["SKU-1"] });
    expect(stockPayloads[1]).toMatchObject({ warehouseType: 2, skuCodeList: ["SKU-1"] });
  });
});
