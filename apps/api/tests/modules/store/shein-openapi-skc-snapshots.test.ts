import { describe, expect, test } from "vitest";
import {
  createSheinOpenApiClient,
  extractSkcMainAndPpPricing,
} from "../../../src/modules/store/openapi/index.js";
import type { OnlineCatalogSku } from "../../../src/modules/store/types.js";

function makeSku(overrides: Partial<OnlineCatalogSku> & Pick<OnlineCatalogSku, "skuCode" | "size" | "costPrice" | "inventory">): OnlineCatalogSku {
  return {
    supplierSku: overrides.skuCode,
    currency: "USD",
    isRegularSize: !/^CN\s*(32|48)$/i.test(overrides.size),
    ...overrides,
  };
}

describe("extractSkcMainAndPpPricing & readOnlineSkcSnapshots", () => {
  test("separates main-size quote from half-price PP SKU (CN32 / smallest regular size) and splits inventory", () => {
    const skus: OnlineCatalogSku[] = [
      makeSku({ skuCode: "s32", size: "CN32", costPrice: 21.27, inventory: 0 }),
      makeSku({ skuCode: "s35", size: "CN35", costPrice: 21.27, inventory: 1 }),
      makeSku({ skuCode: "s36", size: "CN36", costPrice: 42.54, inventory: 100 }),
      makeSku({ skuCode: "s37", size: "CN37", costPrice: 42.54, inventory: 100 }),
      makeSku({ skuCode: "s38", size: "CN38", costPrice: 42.54, inventory: 100 }),
      makeSku({ skuCode: "s39", size: "CN39", costPrice: 42.54, inventory: 100 }),
    ];

    const pricing = extractSkcMainAndPpPricing(skus);
    expect(pricing.mainPriceUsd).toBe(42.54);
    expect(pricing.ppPriceUsd).toBe(21.27);
    expect(pricing.mainInventory).toBe(400);
    expect(pricing.ppInventory).toBe(1);
    expect(pricing.totalInventory).toBe(401);
    expect(pricing.regularSizePricesUsd).toEqual([42.54]);
  });

  test("resolves $0.01 rounding tie deterministically to highest mode price (e.g. [28.74, 28.75] -> 28.75)", () => {
    const skus: OnlineCatalogSku[] = [
      makeSku({ skuCode: "s35", size: "CN35", costPrice: 14.37, inventory: 1 }),
      makeSku({ skuCode: "s36", size: "CN36", costPrice: 28.74, inventory: 100 }),
      makeSku({ skuCode: "s37", size: "CN37", costPrice: 28.74, inventory: 100 }),
      makeSku({ skuCode: "s38", size: "CN38", costPrice: 28.75, inventory: 100 }),
      makeSku({ skuCode: "s39", size: "CN39", costPrice: 28.75, inventory: 100 }),
    ];

    const pricing = extractSkcMainAndPpPricing(skus);
    expect(pricing.mainPriceUsd).toBe(28.75);
    expect(pricing.ppPriceUsd).toBe(14.37);
    expect(pricing.regularSizePricesUsd).toEqual([28.74, 28.75]);
  });

  test("readOnlineSkcSnapshots preserves listOnlineProducts compatibility and returns full pricing snapshots", async () => {
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/open-api/goods/searchProduct")) {
        return new Response(
          JSON.stringify({
            code: "0",
            msg: "OK",
            info: {
              meta: { count: 1 },
              data: [
                {
                  spuName: "x2609170038738763",
                  supplierCode: "1067223815879",
                  skcList: [
                    {
                      skcName: "sx260917003873876334862",
                      skcTitle: [{ language: "en", title: "Brown Boots" }],
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/open-api/goods/spu-info")) {
        return new Response(
          JSON.stringify({
            code: "0",
            msg: "OK",
            info: {
              spuName: "x2609170038738763",
              supplierCode: "1067223815879",
              skcInfoList: [
                {
                  skcName: "sx260917003873876334862",
                  attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "棕色" }],
                  shelfStatusInfoList: [
                    { siteAbbr: "shein-us", shelfStatus: 1, firstShelfTime: "2026-10-30 11:12:30" },
                  ],
                  skuInfoList: [
                    {
                      skuCode: "sku-pp",
                      supplierSku: "1067223815879-32",
                      saleAttributeList: [
                        { attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "CN32" }] },
                      ],
                      costInfoList: [{ currency: "USD", costPrice: 21.27 }],
                    },
                    {
                      skuCode: "sku-main",
                      supplierSku: "1067223815879-37",
                      saleAttributeList: [
                        { attributeValueMultiList: [{ language: "zh-cn", attributeValueName: "CN37" }] },
                      ],
                      costInfoList: [{ currency: "USD", costPrice: 42.54 }],
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/open-api/stock/stock-query")) {
        return new Response(
          JSON.stringify({
            code: "0",
            msg: "OK",
            info: [
              {
                goodsInventory: [
                  {
                    skuList: [
                      {
                        skuCode: "sku-pp",
                        warehouseInventoryList: [{ warehouseCode: "WH1", usableInventory: 1 }],
                      },
                      {
                        skuCode: "sku-main",
                        warehouseInventoryList: [{ warehouseCode: "WH1", usableInventory: 550 }],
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
      return new Response(JSON.stringify({ code: "0", info: {} }), { status: 200 });
    };

    const client = createSheinOpenApiClient({
      env: "prod",
      baseUrl: "https://openapi.sheincorp.com",
      authorizeBaseUrl: "https://openapi-sem.sheincorp.com",
      appId: "app-id",
      appSecret: "app-secret",
      fetchImpl: fetchMock,
      now: () => Date.parse("2026-12-31T00:00:00.000Z"),
    });
    const creds = { openKeyId: "ok", secretKey: "sk" };

    const list = await client.listOnlineProducts(creds);
    expect(list.items).toEqual([
      { spu: "x2609170038738763", itemCode: "1067223815879", title: "Brown Boots" },
    ]);

    const snapshots = await client.readOnlineSkcSnapshots!(creds);
    expect(snapshots.items).toHaveLength(1);
    expect(snapshots.items[0]).toMatchObject({
      spu: "x2609170038738763",
      skc: "sx260917003873876334862",
      color: "棕色",
      shelfStatus: "online",
      mainPriceUsd: 42.54,
      ppPriceUsd: 21.27,
      mainInventory: 550,
      ppInventory: 1,
      totalInventory: 551,
    });
  });
});
