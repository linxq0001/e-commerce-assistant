import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { listJobs } from "../../../src/jobs/queue.js";
import {
  buildCapturedProductFromMiaoshouDetail,
  createMiaoshou1688Client,
  enrich1688CandidateWithMiaoshouDetail,
  type Miaoshou1688Client,
  type MiaoshouCommonCollectBoxDetail,
} from "../../../src/modules/collection/miaoshou-1688-openapi.js";
import { enrich1688SuppliersViaMiaoshou } from "../../../src/modules/collection/miaoshou-1688-runner.js";
import type { AlibabaSupplierMatch } from "../../../src/modules/selection/ports.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

function makePngBytes(): Uint8Array {
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
}

function makeSampleMiaoshouDetail(offerId = "861122031921"): MiaoshouCommonCollectBoxDetail {
  return {
    commonCollectBoxDetailId: 4242575480,
    title: "后拉链方头铆钉长靴骑士靴中高筒粗跟瘦瘦靴女",
    itemNum: "8033-1",
    cid: "1034353",
    cateList: ["鞋", "女鞋", "女式皮靴"],
    price: 98,
    stock: 47043,
    weight: 1.1,
    packageLength: 12,
    packageWidth: 30,
    packageHeight: 30,
    colorPropName: "颜色",
    sizePropName: "尺码",
    imgUrls: [
      "https://cbu01.alicdn.com/img/ibank/main-1.png",
      "https://cbu01.alicdn.com/img/ibank/gallery-2.png",
    ],
    colorMap: {
      "黑色长筒": {
        name: "黑色长筒",
        imgUrl: "https://cbu01.alicdn.com/img/ibank/color-black.png",
      },
      "米白色长筒": {
        name: "米白色长筒",
        imgUrl: "https://cbu01.alicdn.com/img/ibank/color-beige.png",
      },
    },
    sizeMap: {
      "35": { name: "35" },
      "36": { name: "36" },
      "37": { name: "37" },
      "38": { name: "38" },
      "39": { name: "39" },
      "40": { name: "40" },
    },
    skuMap: {
      ";黑色长筒;36;": {
        itemNum: "8033-BLK-36",
        price: 98,
        oriPrice: 98,
        stock: 500,
        weight: 1.1,
        packageLength: 30,
        packageWidth: 30,
        packageHeight: 12,
      },
      ";米白色长筒;37;": {
        itemNum: "8033-BGE-37",
        price: 108,
        oriPrice: 108,
        stock: 0,
        weight: 1.25,
        packageLength: 31,
        packageWidth: 30,
        packageHeight: 12,
      },
    },
    sourceAttrs: [
      { name: "产品类别", value: "瘦瘦靴" },
      { name: "鞋面材质", value: "漆皮" },
      { name: "鞋底材质", value: "橡胶" },
    ],
    notes: '<div><img src="https://cbu01.alicdn.com/img/ibank/detail-1.png" /></div>',
    sourceList: [
      {
        sourceItemId: offerId,
        source: "1688",
        sourceItemUrl: `http://detail.1688.com/offer/${offerId}.html`,
      },
    ],
  };
}

function makeFakeImageFetch(): typeof fetch {
  const png = makePngBytes();
  return (async () =>
    new Response(Buffer.from(png), {
      status: 200,
      headers: { "content-type": "image/png" },
    })) as unknown as typeof fetch;
}

describe("Miaoshou 1688 OpenAPI client & mappers", () => {
  test("executes fetch_item -> poll until ready -> batch_delete cleanup with rate-limit retry", async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
    let detailCalls = 0;

    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push({ path: url.pathname, body });

      if (url.pathname.endsWith("/fetch_item")) {
        return new Response(
          JSON.stringify({
            result: "success",
            code: "success",
            data: { sourceItemIdAndDetailIdMap: { "861122031921": 4242575480 } },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.pathname.endsWith("/get_common_collect_box_detail")) {
        detailCalls += 1;
        if (detailCalls === 1) {
          return new Response(
            JSON.stringify({
              result: "fail",
              code: "accountApiQpsRateLimit",
              message: "账户接口每秒请求频率超限",
              data: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (detailCalls === 2) {
          return new Response(
            JSON.stringify({
              result: "fail",
              code: "fail",
              message: "产品采集中",
              data: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            result: "success",
            code: "success",
            data: { editCommonCollectBoxDetail: makeSampleMiaoshouDetail() },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.pathname.endsWith("/batch_delete_common_collect_box_detail")) {
        return new Response(
          JSON.stringify({ result: "success", code: "success", data: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const client = createMiaoshou1688Client(
      {
        baseUrl: "https://openapi-erp.91miaoshou.com",
        appKey: "test-key",
        appSecret: "test-secret",
      },
      {
        fetchImpl,
        sleep: async () => undefined,
        requestPacingMs: 0,
        rateLimitRetryMs: 0,
        pollIntervalMs: 0,
        maxPollAttempts: 5,
      },
    );

    const res = await client.fetch1688Detail("861122031921");
    expect(res.offerId).toBe("861122031921");
    expect(res.detailId).toBe(4242575480);
    expect(res.canonicalUrl).toBe("https://detail.1688.com/offer/861122031921.html");
    expect(res.cleanedUp).toBe(true);
    expect(res.detail.title).toContain("方头铆钉长靴");

    const deleteCalls = calls.filter((c) =>
      c.path.endsWith("/batch_delete_common_collect_box_detail"),
    );
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0]?.body).toEqual({ commonCollectBoxDetailIds: [4242575480] });
  });

  test("still runs batch_delete cleanup in finally when polling times out", async () => {
    const deletedIds: unknown[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (url.pathname.endsWith("/fetch_item")) {
        return new Response(
          JSON.stringify({
            result: "success",
            code: "success",
            data: { sourceItemIdAndDetailIdMap: { "861122031921": 999001 } },
          }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith("/get_common_collect_box_detail")) {
        return new Response(
          JSON.stringify({ result: "fail", code: "fail", message: "产品采集中", data: [] }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith("/batch_delete_common_collect_box_detail")) {
        deletedIds.push(body.commonCollectBoxDetailIds);
        return new Response(
          JSON.stringify({ result: "success", code: "success", data: [] }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const client = createMiaoshou1688Client(
      { baseUrl: "https://openapi-erp.91miaoshou.com", appKey: "k", appSecret: "s" },
      {
        fetchImpl,
        sleep: async () => undefined,
        requestPacingMs: 0,
        pollIntervalMs: 0,
        maxPollAttempts: 2,
      },
    );

    await expect(client.fetch1688Detail("https://detail.1688.com/offer/861122031921.html")).rejects.toThrow(
      /超时/,
    );
    expect(deletedIds).toEqual([[999001]]);
  });

  test("fetch1688DetailsBatch submits all links in one fetch_item, settles items as ready, and deletes all IDs in one batch_delete", async () => {
    const fetchItemBodies: unknown[] = [];
    const deletedBatches: unknown[] = [];
    const pollCounts = new Map<number, number>();
    const settledOrder: string[] = [];

    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;

      if (url.pathname.endsWith("/fetch_item")) {
        fetchItemBodies.push(body);
        return new Response(
          JSON.stringify({
            result: "success",
            code: "success",
            data: {
              sourceItemIdAndDetailIdMap: {
                "100000000001": 5001,
                "100000000002": 5002,
              },
            },
          }),
          { status: 200 },
        );
      }

      if (url.pathname.endsWith("/get_common_collect_box_detail")) {
        const detailId = Number(body.commonCollectBoxDetailId);
        const count = (pollCounts.get(detailId) ?? 0) + 1;
        pollCounts.set(detailId, count);

        // Item 5002 finishes on poll 1; item 5001 finishes on poll 2
        if (detailId === 5001 && count === 1) {
          return new Response(
            JSON.stringify({ result: "fail", code: "fail", message: "产品采集中", data: [] }),
            { status: 200 },
          );
        }
        const offerId = detailId === 5001 ? "100000000001" : "100000000002";
        return new Response(
          JSON.stringify({
            result: "success",
            code: "success",
            data: { editCommonCollectBoxDetail: makeSampleMiaoshouDetail(offerId) },
          }),
          { status: 200 },
        );
      }

      if (url.pathname.endsWith("/batch_delete_common_collect_box_detail")) {
        deletedBatches.push(body.commonCollectBoxDetailIds);
        return new Response(
          JSON.stringify({ result: "success", code: "success", data: [] }),
          { status: 200 },
        );
      }

      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const client = createMiaoshou1688Client(
      { baseUrl: "https://openapi-erp.91miaoshou.com", appKey: "k", appSecret: "s" },
      {
        fetchImpl,
        sleep: async () => undefined,
        requestPacingMs: 0,
        pollIntervalMs: 0,
        maxPollAttempts: 4,
      },
    );

    const outcomes = await client.fetch1688DetailsBatch!(
      [
        "https://detail.1688.com/offer/100000000001.html",
        "https://detail.1688.com/offer/100000000002.html",
      ],
      {
        onItemSettled: (outcome) => {
          settledOrder.push(outcome.offerId ?? "unknown");
        },
      },
    );

    expect(fetchItemBodies).toEqual([
      {
        collectLinks: [
          "https://detail.1688.com/offer/100000000001.html",
          "https://detail.1688.com/offer/100000000002.html",
        ],
      },
    ]);
    expect(settledOrder).toEqual(["100000000002", "100000000001"]);
    expect(outcomes).toHaveLength(2);
    expect(outcomes[0]?.result?.cleanedUp).toBe(true);
    expect(outcomes[1]?.result?.cleanedUp).toBe(true);
    expect(deletedBatches).toEqual([[5001, 5002]]);
  });

  test("maps Miaoshou detail into CapturedProduct with images, variants, package, and standardCategoryId", async () => {
    const captured = await buildCapturedProductFromMiaoshouDetail({
      submittedUrl: "https://detail.1688.com/offer/861122031921.html",
      offerId: "861122031921",
      canonicalUrl: "https://detail.1688.com/offer/861122031921.html",
      detail: makeSampleMiaoshouDetail(),
      fetchImpl: makeFakeImageFetch(),
    });

    expect(captured.productId).toBe("861122031921");
    expect(captured.standardCategoryId).toMatch(/^women-shoes\./);
    expect(captured.sourceCategory?.path).toEqual(["鞋", "女鞋", "女式皮靴"]);
    expect(captured.attributes.some((a) => a.name === "货号" && a.value === "8033-1")).toBe(true);
    expect(captured.mediaCandidates.length).toBe(5); // 2 main/gallery + 2 color + 1 detail
    expect(captured.mediaCandidates[0]?.role).toBe("main");
    expect(captured.variants.axes.map((a) => a.code)).toEqual(["color", "size"]);
    expect(captured.variants.skus).toHaveLength(2);
    expect(captured.variants.skus[0]?.enabled).toBe(true);
    expect(captured.variants.skus[1]?.enabled).toBe(false);
    expect(captured.variants.skus[0]?.mediaCandidateIndexes).toEqual([2]);
    expect(captured.package).toEqual({
      weightGrams: 1100,
      dimensionsCm: { length: 30, width: 30, height: 12 },
    });
    expect(captured.priceCandidates.map((p) => p.amount).sort()).toEqual(["108.00", "98.00"]);
  });

  test("enriches selection AlibabaSupplierMatch while preserving shippingCostCny and moq", () => {
    const baseCandidate: AlibabaSupplierMatch = {
      productId: "861122031921",
      canonicalUrl: "https://detail.1688.com/offer/861122031921.html",
      title: "铆钉长靴",
      mainImageUrl: "https://cbu01.alicdn.com/img/ibank/main-1.png",
      supplierPriceCny: 98,
      shippingCostCny: 6,
      weightKg: null,
      moq: 2,
      salesHint: "500+",
      availableSizes: [],
      coreSizeCoverage: { covered: 0, total: 8, missingSizes: ["35", "36", "37", "38", "39", "40", "41", "42"] },
      detailAuthBlocked: true,
      warnings: ["1688 详情页触发登录或滑块验证码风控"],
    };

    const enriched = enrich1688CandidateWithMiaoshouDetail(
      baseCandidate,
      makeSampleMiaoshouDetail(),
    );

    expect(enriched.shippingCostCny).toBe(6);
    expect(enriched.moq).toBe(2);
    expect(enriched.weightKg).toBe(1.1);
    expect(enriched.packageDimensionsCm).toEqual({ length: 30, width: 30, height: 12 });
    expect(enriched.availableSizes).toEqual(["35", "36", "37", "38", "39", "40"]);
    expect(enriched.coreSizeCoverage).toEqual({
      covered: 6,
      total: 8,
      missingSizes: ["41", "42"],
    });
    expect(enriched.detailAuthBlocked).toBe(false);
    expect(enriched.warnings).toBeUndefined();
  });

  test("enrich1688SuppliersViaMiaoshou falls back only failed candidates in auto mode", async () => {
    const c1: AlibabaSupplierMatch = {
      productId: "111111111111",
      canonicalUrl: "https://detail.1688.com/offer/111111111111.html",
      title: "款A",
      mainImageUrl: "https://example.com/a.jpg",
      supplierPriceCny: 50,
      shippingCostCny: 5,
      weightKg: null,
      moq: 1,
      salesHint: null,
      availableSizes: [],
      coreSizeCoverage: { covered: 0, total: 8, missingSizes: [] },
    };
    const c2: AlibabaSupplierMatch = {
      ...c1,
      productId: "222222222222",
      canonicalUrl: "https://detail.1688.com/offer/222222222222.html",
      title: "款B",
    };

    const fakeClient: Miaoshou1688Client = {
      async fetch1688Detail(target) {
        if (target.includes("111111111111")) {
          return {
            detailId: 101,
            offerId: "111111111111",
            canonicalUrl: "https://detail.1688.com/offer/111111111111.html",
            detail: makeSampleMiaoshouDetail("111111111111"),
            cleanedUp: true,
          };
        }
        throw new Error("simulated miaoshou timeout");
      },
    };

    const fallbackReceived: string[] = [];
    const res = await enrich1688SuppliersViaMiaoshou({
      candidates: [c1, c2],
      runtime: {
        miaoshou1688SourceMode: "auto",
        miaoshou1688Client: fakeClient,
      },
      fallbackToBrowser: async (failed) => {
        fallbackReceived.push(...failed.map((f) => f.productId));
        return {
          items: failed.map((f) => ({ ...f, weightKg: 0.85 })),
          warnings: [],
        };
      },
    });

    expect(fallbackReceived).toEqual(["222222222222"]);
    expect(res.items[0]?.weightKg).toBe(1.1);
    expect(res.items[1]?.weightKg).toBe(0.85);
  });
});

describe("Miaoshou 1688 OpenAPI integration with API routes", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-miaoshou-1688-media-"));
    dbHandle = await createIsolatedTestDatabase("eca_miaoshou_1688_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  test("POST /api/collection/batches collects 1688 item in-cloud via Miaoshou OpenAPI without enqueuing browser job", async () => {
    const fakeClient: Miaoshou1688Client = {
      async fetch1688Detail() {
        return {
          detailId: 4242575480,
          offerId: "861122031921",
          canonicalUrl: "https://detail.1688.com/offer/861122031921.html",
          detail: makeSampleMiaoshouDetail("861122031921"),
          cleanedUp: true,
        };
      },
    };

    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      miaoshou1688: {
        miaoshou1688SourceMode: "openapi",
        miaoshou1688Client: fakeClient,
        miaoshou1688ExecuteInline: true,
        fetchImpl: makeFakeImageFetch(),
      },
    });

    const batchRes = await app.request("/api/collection/batches", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "miaoshou-1688-batch-1",
      },
      body: JSON.stringify({
        urls: ["https://detail.1688.com/offer/861122031921.html"],
      }),
    });

    expect(batchRes.status).toBe(201);
    const created = (await batchRes.json()) as {
      batchId: string;
      jobs: unknown[];
      cloudHandledPlatforms?: string[];
    };
    expect(created.jobs).toHaveLength(0);
    expect(created.cloudHandledPlatforms).toEqual(["1688"]);

    const detailRes = await app.request(`/api/collection/batches/${created.batchId}`);
    expect(detailRes.status).toBe(200);
    const batch = (await detailRes.json()) as {
      status: string;
      items: Array<{ status: string; sourceProductId?: string | null }>;
    };
    expect(batch.status).toBe("succeeded");
    expect(batch.items[0]?.status).toBe("succeeded");
    expect(batch.items[0]?.sourceProductId).toBeTruthy();

    const sharedRes = await app.request(
      "/api/collection/shared-products?platform=1688&platformProductId=861122031921",
    );
    expect(sharedRes.status).toBe(200);
    const sharedBody = (await sharedRes.json()) as {
      items: Array<{ title: { text: string }; standardCategoryId?: string }>;
    };
    expect(sharedBody.items).toHaveLength(1);
    expect(sharedBody.items[0]?.title.text).toContain("方头铆钉长靴");
    expect(sharedBody.items[0]?.standardCategoryId).toMatch(/^women-shoes\./);
  });

  test("POST /api/collection/batches falls back to local-agent job in auto mode when Miaoshou fails", async () => {
    const failingClient: Miaoshou1688Client = {
      async fetch1688Detail() {
        throw new Error("miaoshou temporary outage");
      },
    };

    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      miaoshou1688: {
        miaoshou1688SourceMode: "auto",
        miaoshou1688Client: failingClient,
        miaoshou1688ExecuteInline: true,
      },
    });

    const batchRes = await app.request("/api/collection/batches", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "miaoshou-1688-fallback-1",
      },
      body: JSON.stringify({
        urls: ["https://detail.1688.com/offer/777666555444.html"],
      }),
    });

    expect(batchRes.status).toBe(201);
    const created = (await batchRes.json()) as { batchId: string };

    const batchDetailRes = await app.request(`/api/collection/batches/${created.batchId}`);
    const batchDetail = (await batchDetailRes.json()) as {
      status: string;
      items: Array<{ status: string }>;
    };
    expect(batchDetail.items[0]?.status).toBe("queued");

    const queuedJobs = await listJobs(dbHandle.ctx.db, {
      status: "queued",
    });
    expect(
      queuedJobs.some(
        (j) =>
          j.type === "collection.batch.run"
          && j.capability === "1688"
          && (j.payload as Record<string, unknown>).batchId === created.batchId,
      ),
    ).toBe(true);
  });

  test("POST /api/collection/discovery/1688/enrich-details executes inline via Miaoshou OpenAPI", async () => {
    const fakeClient: Miaoshou1688Client = {
      async fetch1688Detail() {
        return {
          detailId: 4242575480,
          offerId: "861122031921",
          canonicalUrl: "https://detail.1688.com/offer/861122031921.html",
          detail: makeSampleMiaoshouDetail("861122031921"),
          cleanedUp: true,
        };
      },
    };

    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      miaoshou1688: {
        miaoshou1688SourceMode: "openapi",
        miaoshou1688Client: fakeClient,
      },
    });

    const res = await app.request("/api/collection/discovery/1688/enrich-details", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        candidates: [
          {
            productId: "861122031921",
            canonicalUrl: "https://detail.1688.com/offer/861122031921.html",
            title: "铆钉长靴",
            mainImageUrl: "https://cbu01.alicdn.com/img/ibank/main-1.png",
            supplierPriceCny: 98,
            shippingCostCny: 6,
            weightKg: null,
            moq: 2,
            salesHint: null,
            availableSizes: [],
            coreSizeCoverage: { covered: 0, total: 8, missingSizes: [] },
          },
        ],
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      queued: boolean;
      source: string;
      items: AlibabaSupplierMatch[];
    };
    expect(body.queued).toBe(false);
    expect(body.source).toBe("miaoshou_openapi");
    expect(body.items[0]?.weightKg).toBe(1.1);
    expect(body.items[0]?.availableSizes).toEqual(["35", "36", "37", "38", "39", "40"]);
  });
});
