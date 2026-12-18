import { describe, expect, test, vi } from "vitest";
import {
  parseSheinCommercePage,
  sheinCommerceTableScript,
} from "../src/shein-commerce.js";
import type { StoreOrderLine, StoreReturnCase } from "../src/store-browser.js";

const query = {
  from: "2026-08-22T00:00:00.000Z",
  to: "2026-11-22T23:59:59.000Z",
};

describe("SHEIN commerce API parsing", () => {
  test("reads an order page through listOrder and listOrderItem", async () => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      void init;
      return response(url.endsWith("/gsp/orderPlus/listOrder")
        ? {
          code: "0",
          info: {
            data: [{ orderId: 101, orderGoodsList: [] }],
            meta: { count: 51 },
          },
        }
        : {
          code: "0",
          info: [{
            id: 101,
            orderNo: "GSHM8A101",
            orderStatusDesc: "待处理",
            allocateTime: "2026-11-20 09:10:11",
            signedTime: "2026-11-20 12:00:00",
            groupList: [{
              groupNo: "P101",
              packagePerformanceStatusDesc: "待发货",
              statusTimeline: {
                logisticsTimes: [{
                  timeCode: "ORDER_TIME",
                  time: "2026-11-20 08:30:00",
                }],
                effectiveTimes: [{
                  timeCode: "REQUEST_COLLECT_TIME",
                  time: "2026-11-23 18:00:00",
                }],
              },
              logistics: {
                expressCode: "9400100000000000000001",
                sellerNo: "SELLER-P101",
              },
              goodsList: [{
                id: 201,
                entityId: 301,
                goodsTitle: "Women's Ankle Boots",
                goodsSn: "BOOT-01",
                suffix: "Black-CN38",
                skuSn: "",
                skuCode: "SKU-01-38",
                skcName: "SKC-01",
                currencyCode: "USD",
                currencyPrice: "27.77",
                goodsPerformanceStatusDesc: "待发货",
              }],
            }],
          }],
        });
    });

    const page = parseSheinCommercePage<StoreOrderLine>(
      await runScript(sheinCommerceTableScript("orders", query), fetch),
    );

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toMatchObject({
      tabIndex: 1,
      page: 1,
      perPage: 50,
    });
    expect(page).toEqual({
      items: [expect.objectContaining({
        lineId: "GSHM8A101|201|SKU-01-38|Black-CN38",
        orderNumber: "GSHM8A101",
        orderStatus: "待发货",
        productName: "Women's Ankle Boots",
        productCode: "BOOT-01",
        spec: "Black-CN38",
        sheinSku: "SKU-01-38",
        skc: "SKC-01",
        productId: "301",
        trackingNumber: "9400100000000000000001",
        packageCode: "P101",
        currency: "USD",
        expectedIncome: 27.77,
      })],
      nextCursor: "2",
    });
  });

  test("reads and filters a return page through aftersalesOrder/list", async () => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      void url;
      void init;
      return response({
        code: "0",
        info: {
        data: [{
          id: 501,
          aftersalesOrderNo: "AS501",
          returnOrderNo: "RET501",
          orderNo: "GSHM8A101",
          orderSubStatusName: "退款成功",
          returnPackageStatusName: "已妥投",
          afterSalesReasonList: [{ reasonName: "尺码不合适" }],
          afterSalesStatusGuide: {
            etaTime: "2026-11-22 10:00:00",
          },
          returnPackageStatusUpdateTime: "2026-11-21 11:00:00",
          returnExpressInfoList: [{
            expressNo: "RETURN-TRACK-501",
            expressCompanyName: "USPS",
          }],
          priceAmountTotal: "27.77",
          priceAmountCurrencyCode: "USD",
          requestTime: "2026-11-20 10:00:00",
          afterSalesOrderGoodsInfos: [{
            goodsId: 201,
            entityId: 301,
            goodsTitle: "Women's Ankle Boots",
            goodsSn: "BOOT-01",
            suffix: "Black-CN38",
            skuSn: "SKU-01-38",
            quantity: 1,
          }],
        }, {
          id: 502,
          aftersalesOrderNo: "AS502",
          returnOrderNo: "RET502",
          orderNo: "OLD-ORDER",
          requestTime: "2026-01-01 10:00:00",
          afterSalesOrderGoodsInfos: [],
        }],
          meta: { count: 2 },
        },
      });
    });

    const page = parseSheinCommercePage<StoreReturnCase>(
      await runScript(sheinCommerceTableScript("returns", query), fetch),
    );

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toEqual({
      quickType: 0,
      page: 1,
      perPage: 50,
    });
    expect(page).toEqual({
      items: [{
        returnId: "AS501",
        returnNumber: "RET501",
        orderNumber: "GSHM8A101",
        status: "退款成功",
        returnPackageStatus: "已妥投",
        reason: "尺码不合适",
        createdAt: "2026-11-20T10:00:00.000Z",
        updatedAt: "2026-11-21T11:00:00.000Z",
        completedAt: "2026-11-22T10:00:00.000Z",
        currency: "USD",
        refundAmount: 27.77,
        carrier: "USPS",
        trackingNumber: "RETURN-TRACK-501",
        items: [{
          itemId: "AS501|201",
          orderLineId: "",
          productId: "301",
          productCode: "BOOT-01",
          productName: "Women's Ankle Boots",
          sku: "SKU-01-38",
          spec: "Black-CN38",
          quantity: 1,
        }],
      }],
    });
  });
});

async function runScript(script: string, fetch: unknown): Promise<unknown> {
  return new Function("fetch", `return ${script}`)(fetch) as Promise<unknown>;
}

function response(body: unknown) {
  return {
    ok: true,
    json: async () => body,
  };
}
