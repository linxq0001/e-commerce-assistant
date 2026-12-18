import { createHmac } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import {
  cleanCarrierName,
  createMiaoshouOpenApiClient,
  createMiaoshouOpenApiConfigFromEnv,
  createProcurementLogisticsClient,
  MiaoshouOpenApiError,
  signMiaoshouOpenApiRequest,
} from "../src/miaoshou-openapi.js";
import type { LogisticsAutomation } from "../src/logistics-types.js";

describe("Miaoshou OpenAPI procurement logistics client", () => {
  test("signs requests with verified formula and combines package list + purchase record search", async () => {
    const requests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const bodyText = String(init?.body ?? "");
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const parsedBody = JSON.parse(bodyText) as Record<string, unknown>;
      requests.push({ url, headers, body: parsedBody });

      if (url.endsWith("/open/v1/order/package/fetch/search_package_list")) {
        return new Response(JSON.stringify({
          result: "success",
          code: "success",
          data: {
            total: 3,
            orderPackageList: [
              {
                orderInfo: { platformOrderSn: "GSU1ALREADY_HAS_NO" },
                logisticsNo: "GFUS01087679305857",
                items: [{ quantity: 1 }],
              },
              {
                orderInfo: { platformOrderSn: "GSU1ORDER001" },
                logisticsNo: null,
                items: [{ quantity: 2 }],
              },
              {
                orderInfo: { platformOrderSn: "GSU1ORDER002" },
                logisticsNo: "",
                items: [{ quantity: 1 }, { quantity: 2 }],
              },
            ],
          },
        }), { status: 200 });
      }

      const snValue = String(parsedBody.snValue ?? "");
      if (snValue === "GSU1ORDER001") {
        return new Response(JSON.stringify({
          result: "success",
          code: "success",
          data: {
            total: "1",
            list: [
              {
                purchaseOrderSn: "3316617194199056286",
                waybillCode: "YT7657350523152",
                purchaseOrderPackages: [
                  { logisticsName: "圆通速递(YTO)", waybillCode: "YT7657350523152" },
                ],
                opOrderPackageList: [
                  { platformOrderSn: "GSU1ORDER001", relateStatus: "normal" },
                ],
              },
            ],
          },
        }), { status: 200 });
      }

      return new Response(JSON.stringify({
        result: "success",
        code: "success",
        data: {
          total: "1",
          list: [
            {
              purchaseOrderSn: "3317046241219065468",
              waybillCode: "",
              purchaseOrderPackages: [],
              opOrderPackageList: [
                { platformOrderSn: "GSU1ORDER002", relateStatus: "normal" },
              ],
            },
          ],
        },
      }), { status: 200 });
    });

    const client = createMiaoshouOpenApiClient(
      {
        baseUrl: "https://openapi-erp.91miaoshou.com",
        appKey: "ak_123",
        appSecret: "as_456",
        requestPacingMs: 0,
        rateLimitRetryMs: 1,
      },
      {
        fetchImpl,
        now: () => new Date("2026-12-07T12:00:00.000Z"),
        sleep: async () => undefined,
      },
    );

    const rows = await client.collectPendingInbound();

    expect(rows).toEqual([
      {
        orderNo: "GSU1ORDER001",
        purchaseNos: ["3316617194199056286"],
        quantity: 2,
        carrier: "圆通速递",
        tracking: "YT7657350523152",
      },
      {
        orderNo: "GSU1ORDER002",
        purchaseNos: ["3317046241219065468"],
        quantity: 3,
        carrier: "xxx",
        tracking: "3317046241219065468",
      },
    ]);

    const first = requests[0]!;
    const expectedPath = "/open/v1/order/package/fetch/search_package_list";
    expect(first.url).toBe(`https://openapi-erp.91miaoshou.com${expectedPath}`);
    expect(first.headers["x-app-key"]).toBe("ak_123");
    expect(first.headers["x-timestamp"]).toBe("1796644800");
    const expectedSign = createHmac("sha256", "as_456")
      .update(`as_456${expectedPath}1796644800ak_123${JSON.stringify(first.body)}as_456`, "utf8")
      .digest("hex");
    expect(first.headers["x-sign"]).toBe(expectedSign);
    expect(signMiaoshouOpenApiRequest({
      appKey: "ak_123",
      appSecret: "as_456",
      path: expectedPath,
      timestampSec: 1796644800,
      bodyText: JSON.stringify(first.body),
    })).toBe(expectedSign);
  });

  test("batches >3 orders via pageSize=500 scan, ignores canceled links, and retries accountApiQpsRateLimit", async () => {
    let callCount = 0;
    const fetchImpl: typeof fetch = vi.fn(async (_input, init) => {
      callCount += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as { pageSize?: number; snValue?: string };
      if (callCount === 1) {
        return new Response(JSON.stringify({
          result: "fail",
          code: "accountApiQpsRateLimit",
          message: "账户接口每秒请求频率超限",
        }), { status: 200 });
      }
      if (body.pageSize === 500) {
        return new Response(JSON.stringify({
          result: "success",
          code: "success",
          data: {
            total: "2",
            list: [
              {
                purchaseOrderSn: "3316598330070001095",
                waybillCode: "435451692240374",
                purchaseOrderPackages: [{ logisticsName: "韵达快递(YD)", waybillCode: "435451692240374" }],
                opOrderPackageList: [
                  { platformOrderSn: "GSU1", relateStatus: "normal", purchaseItems: [{ quantity: 1 }] },
                  { platformOrderSn: "GSU2", relateStatus: "cancel", purchaseItems: [{ quantity: 1 }] },
                  { platformOrderSn: "GSU3", relateStatus: "normal", purchaseItems: [{ quantity: 2 }] },
                ],
              },
            ],
          },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        result: "success",
        code: "success",
        data: {
          total: body.snValue === "GSU4" ? "1" : "0",
          list: body.snValue === "GSU4"
            ? [{
                purchaseOrderSn: "3316000000004",
                waybillCode: "ZT999",
                purchaseOrderPackages: [{ logisticsName: "中通快递", waybillCode: "ZT999" }],
                opOrderPackageList: [{ platformOrderSn: "GSU4", relateStatus: "normal" }],
              }]
            : [],
        },
      }), { status: 200 });
    });

    const client = createMiaoshouOpenApiClient(
      {
        baseUrl: "https://openapi-erp.91miaoshou.com",
        appKey: "k",
        appSecret: "s",
        requestPacingMs: 0,
        rateLimitRetryMs: 1,
      },
      {
        fetchImpl,
        now: () => new Date("2026-12-07T12:00:00.000Z"),
        sleep: async () => undefined,
      },
    );

    const matched = await client.queryByOrders([
      { orderNo: "GSU1" },
      { orderNo: "GSU2" },
      { orderNo: "GSU3" },
      { orderNo: "GSU4" },
    ]);

    expect(matched.get("GSU1")).toMatchObject({
      carrier: "韵达快递",
      tracking: "435451692240374",
      purchaseNos: ["3316598330070001095"],
    });
    expect(matched.has("GSU2")).toBe(false);
    expect(matched.get("GSU3")).toMatchObject({
      carrier: "韵达快递",
      tracking: "435451692240374",
      quantity: 2,
    });
    expect(matched.get("GSU4")).toMatchObject({
      carrier: "中通快递",
      tracking: "ZT999",
    });

    const failingClient = createMiaoshouOpenApiClient(
      { baseUrl: "https://openapi-erp.91miaoshou.com", appKey: "k", appSecret: "s", requestPacingMs: 0 },
      {
        fetchImpl: vi.fn(async () => new Response(JSON.stringify({ result: "fail", code: "signInvalid", message: "签名无效" }), { status: 200 })),
        sleep: async () => undefined,
      },
    );
    await expect(failingClient.queryByOrders([{ orderNo: "GSU111" }])).rejects.toBeInstanceOf(MiaoshouOpenApiError);
  });

  test("normalizes carrier suffixes and selects openapi vs browser mode cleanly", () => {
    expect(cleanCarrierName("圆通速递(YTO)")).toBe("圆通速递");
    expect(cleanCarrierName("暂无")).toBe("");

    const automation: LogisticsAutomation = {
      connect: vi.fn(async () => "connected" as const),
      collectMiaoshou: vi.fn(async () => []),
    };
    const envConfig = createMiaoshouOpenApiConfigFromEnv({
      MIAOSHOU_OPENAPI_APP_KEY: "app-k",
      MIAOSHOU_OPENAPI_APP_SECRET: "app-s",
    });
    expect(envConfig).toMatchObject({
      baseUrl: "https://openapi-erp.91miaoshou.com",
      appKey: "app-k",
      appSecret: "app-s",
      packageListPath: "/open/v1/order/package/fetch/search_package_list",
      orderQueryPath: "/open/v1/order/purchase_order/purchase_record/search_list",
    });
    expect(createProcurementLogisticsClient({ mode: "auto", openApiConfig: envConfig, automation }).mode).toBe("openapi");
    expect(createProcurementLogisticsClient({ mode: "auto", openApiConfig: undefined, automation }).mode).toBe("browser");
    expect(() => createProcurementLogisticsClient({ mode: "openapi", openApiConfig: undefined, automation })).toThrow(MiaoshouOpenApiError);
  });
});
