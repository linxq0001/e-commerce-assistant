import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vitest";
import type { JobRecord } from "@commerce/contracts";
import { PausedAuthError } from "../src/errors.js";
import { KeyedMutex } from "../src/locks.js";
import { createDefaultJobRegistry } from "../src/registry.js";
import {
  parseSheinProductAnalyticsPayload,
  sheinProductAnalyticsScript,
} from "../src/scrapers/shein-product-analytics.js";
import type {
  BrowserSessionProvider,
  JobExecutionContext,
  WorkerApiPort,
  ZiniaoBridge,
} from "../src/types.js";

describe("shein-product-analytics scraper", () => {
  test("parses raw *Idx fallback fields, normalizes CTR ratio to %, and deduplicates by skc", () => {
    const parsed = parseSheinProductAnalyticsPayload({
      ok: true,
      siteUsed: "shein-us",
      dateUs: "20261228",
      period7dStart: "20261222",
      period7dEnd: "20261228",
      items: [
        {
          spu: "SPU-1",
          skc: "SKC-1",
          skuSupplierNo: "CODE-1",
          goodsName: "Sandals",
          imgUrl: "https://img.example.com/1.jpg",
          epsUv: null,
          epsUvIdx: 291,
          goodsUv: null,
          goodsUvIdx: 10,
          epsGdsCtr: null,
          epsGdsCtrIdx: 0.0396,
          cartPv: null,
          cartPvIdx: 8,
        },
        {
          spu: "SPU-1",
          skc: "SKC-1",
          impressions7d: 1162,
          clicks7d: 46,
          ctr7dPct: 3.96,
          addToCart7d: 8,
          visitors7d: 46,
        },
      ],
    });

    expect(parsed.dateUs).toBe("2026-12-28");
    expect(parsed.period7dStart).toBe("2026-12-22");
    expect(parsed.totalSkcs).toBe(1);
    expect(parsed.items[0]).toMatchObject({
      spu: "SPU-1",
      skc: "SKC-1",
      productCode: "CODE-1",
      impressions1d: 291,
      clicks1d: 10,
      ctr1dPct: 3.96,
      addToCart1d: 8,
      visitors1d: 10,
      impressions7d: 1162,
      clicks7d: 46,
      ctr7dPct: 3.96,
      addToCart7d: 8,
    });
  });

  test("pins both windows to the requested day and rejects stale, capped or failed pages", async () => {
    const execute = (dt: string, count: number, maxPages: number) => {
      class MockRequest {
        open(...args: string[]) { void args; }
        setRequestHeader(...args: string[]) { void args; }
        send(body: string) { void body; }
      }
      return runInNewContext(sheinProductAnalyticsScript({ seller: "store", dateUs: "2026-12-29", maxPages }), {
        location: { origin: "https://sso.geiwohuo.com", href: "https://sso.geiwohuo.com/#/sbn/merchandise/details" },
        document: { body: { innerText: "半托管店铺\nstore\n商品明细 SKC列表" }, hasFocus: () => false, querySelector: () => null },
        XMLHttpRequest: MockRequest,
        setTimeout(resolve: () => void) {
          const request = new MockRequest();
          request.open("POST", "/sbn/new_goods/get_skc_diagnose_list");
          request.setRequestHeader("x-gw-auth", "mock");
          request.send(JSON.stringify({ dt }));
          resolve();
        },
        fetch: async (_url: string, init: { body: string }) => {
          const payload = JSON.parse(init.body);
          expect(payload.countrySite).toEqual(["shein-us"]);
          expect(payload.endDate).toBe("20261229");
          expect(["20261223", "20261229"]).toContain(payload.startDate);
          return { ok: true, json: async () => payload.pageNum === 1
            ? { code: "0", info: { meta: { count }, data: [{ skc: "A", epsUv: 200, goodsUv: 1, epsGdsCtr: 0.005, cartPv: 0 }] } }
            : { code: "500" } };
        },
      }) as Promise<unknown>;
    };
    expect(await execute("20261228", 1, 1)).toMatchObject({ ok: false, code: "traffic_date_not_ready" });
    await expect(execute("20261229", 2, 1)).rejects.toThrow("traffic_incomplete");
    await expect(execute("20261229", 2, 2)).rejects.toThrow("traffic_page_failed");
    expect(parseSheinProductAnalyticsPayload(await execute("20261230", 1, 1))).toMatchObject({
      dateUs: "2026-12-29", period7dStart: "2026-12-23", pageCounts: { daily: [1], weekly: [1] }, items: [{ ctr7dPct: 0.5, ctr1dPct: 0.5 }],
    });
  });

  test("refreshes only a verified idle dedicated tab on a stale date", async () => {
    for (const active of [true, false]) {
      let reloads = 0;
      const result = await runInNewContext(sheinProductAnalyticsScript({ seller: "shop", refreshOnly: true }), {
        location: {
          origin: "https://sso.geiwohuo.com", href: "https://sso.geiwohuo.com/#/sbn/merchandise/details",
          reload: () => reloads++,
        },
        document: {
          body: { innerText: "半托管店铺\nshop\n商品明细 SKC列表" },
          hasFocus: () => active, querySelector: () => null,
        },
      });
      expect(result.code).toBe(active ? "traffic_tab_busy" : "traffic_refreshing");
      expect(reloads).toBe(active ? 0 : 1);
    }
  });

  test("rejects focused or wrong-seller pages before interacting with the page", async () => {
    for (const [seller, focus] of [["wrong", false], ["shop", true]] as const) {
      const result = await runInNewContext(sheinProductAnalyticsScript({ seller: "shop" }), {
        location: { origin: "https://sso.geiwohuo.com", href: "https://sso.geiwohuo.com/#/sbn/merchandise/details" },
        document: { body: { innerText: `半托管店铺\n${seller}\n商品明细 SKC列表` }, hasFocus: () => focus, querySelector: () => null },
      });
      expect(result.code).toBe("traffic_tab_busy");
    }
  });

  test("rejects duplicate or partial receipts when page totals are supplied", () => {
    for (const items of [[{ skc: "A" }], [{ skc: "A" }, { skc: "A" }]]) {
      expect(() => parseSheinProductAnalyticsPayload({
        items, totalSkcs: 2, pageCounts: { daily: [1, 1], weekly: [2] },
      })).toThrow("traffic_incomplete");
    }
  });

  test("stops at a security challenge before refreshing the analytics tab", async () => {
    const result = await runInNewContext(sheinProductAnalyticsScript({ seller: "shop", refreshOnly: true }), {
      location: { origin: "https://sso.geiwohuo.com", href: "https://sso.geiwohuo.com/#/sbn/merchandise/details" },
      document: { body: { innerText: "半托管店铺\nshop\n商品明细 SKC列表\n请完成安全验证" }, querySelector: () => null },
    });
    expect(result.code).toBe("blocked_captcha");
  });

  test("returns needsLogin cleanly when Seller Center session expired", () => {
    const parsed = parseSheinProductAnalyticsPayload({
      ok: false,
      code: "needs_login",
      href: "https://sso.geiwohuo.com/#/login/SBN/",
    });
    expect(parsed.needsLogin).toBe(true);
    expect(parsed.items).toEqual([]);
  });

  test("builds syntactically valid browser extraction script", () => {
    const script = sheinProductAnalyticsScript({ seller: "store", maxPages: 5, pageSize: 100 });
    expect(script).toContain("/sbn/new_goods/get_skc_diagnose_list");
    expect(script).toContain("x-gw-auth");
    expect(script).toContain("MAX_PAGES = 5");
    expect(script).toContain("PAGE_SIZE = 100");
    expect(script).not.toMatch(/password|密码/i);
  });

  test("store.product_analytics throws PausedAuthError on login expiry and returns payload on success", async () => {
    const registry = createDefaultJobRegistry();
    const handler = registry.get("store.product_analytics")!;
    expect(handler).toBeDefined();

    const makeCtx = (ziniao: ZiniaoBridge): JobExecutionContext => {
      const now = new Date().toISOString();
      const job: JobRecord = {
        id: "00000000-0000-4000-8000-000000000010",
        type: "store.product_analytics",
        capability: "ziniao",
        status: "running",
        payload: {
          storeId: "store-a",
          dateUs: "2026-12-28",
          storeName: "鞋05",
          externalStoreId: "27901406274756",
        },
        result: null,
        checkpoint: null,
        workerId: "w1",
        leaseExpiresAt: now,
        attempts: 1,
        maxAttempts: 3,
        errorCode: null,
        errorDetail: null,
        createdAt: now,
        updatedAt: now,
      };
      return {
        job,
        config: {
          apiBaseUrl: "https://api.example.test",
          internalApiToken: "token",
          workerId: "w1",
          capabilities: ["ziniao"],
          profileDir: "/tmp",
          ziniaoBin: "ziniao",
          pollIntervalMs: 500,
          heartbeatIntervalMs: 5000,
          leaseSeconds: 60,
          leaseRenewIntervalMs: 20000,
          maxConcurrency: 2,
          headless: true,
        },
        workerApi: {} as WorkerApiPort,
        locks: new KeyedMutex(),
        browsers: { acquireSession: async () => { throw new Error("unused"); }, closeAll: async () => undefined } as BrowserSessionProvider,
        ziniao,
        signal: new AbortController().signal,
        reportProgress: async () => undefined,
      };
    };

    const expiredBridge: ZiniaoBridge = {
      openStore: async ({ externalStoreId }) => ({ externalStoreId, connected: true }),
      verifyStoreConnection: async ({ externalStoreId }) => ({ externalStoreId, connected: true }),
      openPublishingPage: async () => ({ opened: true }),
      confirmAuthorization: async () => ({ confirmed: true }),
      runMarketAnalysis: async () => ({}),
      runProductAnalytics: async () => ({
        needsLogin: true,
        dateUs: "",
        period7dStart: "",
        period7dEnd: "",
        siteUsed: "",
        totalSkcs: 0,
        items: [],
      }),
    };
    await expect(handler.execute(makeCtx(expiredBridge))).rejects.toBeInstanceOf(PausedAuthError);

    const okBridge: ZiniaoBridge = {
      ...expiredBridge,
      runProductAnalytics: async () => ({
        dateUs: "2026-12-28",
        period7dStart: "2026-12-22",
        period7dEnd: "2026-12-28",
        siteUsed: "shein-us",
        totalSkcs: 1,
        items: [
          {
            spu: "SPU-1",
            skc: "SKC-1",
            productCode: "P1",
            title: "Shoes",
            imageUrl: "",
            onsaleFlag: "1",
            saleFlag: "1",
            impressions1d: 100,
            clicks1d: 5,
            ctr1dPct: 5,
            addToCart1d: 1,
            visitors1d: 5,
            impressions7d: 500,
            clicks7d: 20,
            ctr7dPct: 4,
            addToCart7d: 4,
            visitors7d: 20,
          },
        ],
      }),
    };
    const res = await handler.execute(makeCtx(okBridge));
    expect(res).toMatchObject({
      storeId: "store-a",
      dateUs: "2026-12-28",
      totalSkcs: 1,
    });
  });
});
