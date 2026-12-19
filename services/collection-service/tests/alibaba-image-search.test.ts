import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import type { BrowserContext } from "playwright-core";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  build1688CandidateFromSearchCard,
  enrich1688CandidateFromDetailPage,
  enrich1688SuppliersDetails,
  extract1688SupplierDetailsFromProduct,
  extractCoreShoeSizeCoverage,
  extractCoreSizeCoverage,
  extractDomesticShippingCny,
  extractShoeSizesFromSkuText,
  extractSizesFromSkuText,
  extractWeightKgFromText,
  parse1688SearchCandidateLinks,
  pickDetailEnrichmentIndices,
} from "../src/alibaba-image-search.js";
import type { CapturedProduct } from "../src/browser-session.js";
import { migrateCollectionStore } from "../src/collection-store.js";
import { collectionServiceDefinition } from "../src/definition.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((r) => r.close()));
});

describe("1688 image search discovery", () => {
  test("computes women's shoes core size coverage (CN36-40)", () => {
    expect(extractCoreShoeSizeCoverage(["35", "36", "37", "38", "39", "40", "41"])).toEqual({
      covered: 5,
      total: 5,
      missingSizes: [],
    });
    expect(extractCoreShoeSizeCoverage(["CN36", "CN38", "CN41"])).toEqual({
      covered: 2,
      total: 5,
      missingSizes: ["CN37", "CN39", "CN40"],
    });
  });

  test("deduplicates and canonicalizes 1688 offer links", () => {
    const links = parse1688SearchCandidateLinks([
      {
        url: "https://detail.1688.com/offer/88112233.html?spm=a261y",
        moq: 2,
        priceCny: 28.5,
        salesHint: "已售500双",
        mainImageUrl: "//cbu01.alicdn.com/shoe-1.jpg",
        freeShipping: true,
      },
      { url: "https://detail.1688.com/offer/88112233.html?trace=2", moq: 2 },
      {
        url: "https://air.1688.com/app/ocms-fusion-components-1688/def_cbu_web_im/index.html?uid=abc&offerId=979537901734",
        moq: 1,
        priceCny: 36.62,
        salesHint: "1900+件",
      },
      { url: "", offerId: "979537901734", moq: 1 },
      { url: "https://detail.1688.com/offer/99001122.html", moq: 1, priceCny: 31 },
      { url: "https://example.com/not-1688" },
    ], 5);
    expect(links).toEqual([
      {
        url: "https://detail.1688.com/offer/88112233.html",
        offerId: "88112233",
        mainImageUrl: "https://cbu01.alicdn.com/shoe-1.jpg",
        freeShipping: true,
        moq: 2,
        priceCny: 28.5,
        salesHint: "已售500双",
      },
      {
        url: "https://detail.1688.com/offer/979537901734.html",
        offerId: "979537901734",
        moq: 1,
        priceCny: 36.62,
        salesHint: "1900+件",
      },
      {
        url: "https://detail.1688.com/offer/99001122.html",
        offerId: "99001122",
        moq: 1,
        priceCny: 31,
        salesHint: null,
      },
    ]);
  });

  test("extracts supplier price, shipping, weight, MOQ, and size coverage from captured product", () => {
    const captured: CapturedProduct = {
      productId: "88112233",
      canonicalUrl: "https://detail.1688.com/offer/88112233.html",
      title: { language: "zh-CN", text: "2026新款女鞋网纱玛丽珍鞋" },
      attributes: [],
      variants: {
        axes: [
          {
            code: "size",
            name: "尺码",
            values: [
              { valueId: "36", label: "36" },
              { valueId: "37", label: "37" },
              { valueId: "38", label: "38" },
              { valueId: "39", label: "39" },
            ],
          },
        ],
        skus: [],
      },
      priceCandidates: [
        { amount: "29.50", currency: "CNY", executable: true },
        { amount: "26.00", currency: "CNY", executable: true },
      ],
      package: {
        weightGrams: 480,
        dimensionsCm: { length: 28, width: 16, height: 10 },
      },
      mediaCandidates: [
        {
          url: "https://cbu01.alicdn.com/shoe-main.jpg",
          role: "main",
          width: 800,
          height: 800,
          mimeType: "image/jpeg",
          body: new Uint8Array([1]),
        },
      ],
      rawEvidence: Buffer.from("<div>1双起批 快递 6元</div>", "utf8"),
    };

    const details = extract1688SupplierDetailsFromProduct(captured, {
      url: "https://detail.1688.com/offer/88112233.html",
      salesHint: "成交300双",
    });
    expect(details).toEqual({
      productId: "88112233",
      canonicalUrl: "https://detail.1688.com/offer/88112233.html",
      title: "2026新款女鞋网纱玛丽珍鞋",
      mainImageUrl: "https://cbu01.alicdn.com/shoe-main.jpg",
      supplierPriceCny: 29.5,
      shippingCostCny: 6,
      weightKg: 0.48,
      moq: 1,
      salesHint: "成交300双",
      availableSizes: ["36", "37", "38", "39"],
      coreSizeCoverage: { covered: 4, total: 5, missingSizes: ["CN40"] },
    });
  });

  test("builds 1688 supplier candidate directly from search card without fetching detail page", () => {
    const candidate = build1688CandidateFromSearchCard({
      url: "https://detail.1688.com/offer/979537901734.html",
      offerId: "979537901734",
      title: "跨境褶皱高跟时装靴",
      mainImageUrl: "https://cbu01.alicdn.com/boot.jpg",
      freeShipping: true,
      moq: 1,
      priceCny: 36.62,
      salesHint: "1900+件",
    });
    expect(candidate).toEqual({
      productId: "979537901734",
      canonicalUrl: "https://detail.1688.com/offer/979537901734.html",
      title: "跨境褶皱高跟时装靴",
      mainImageUrl: "https://cbu01.alicdn.com/boot.jpg",
      supplierPriceCny: 36.62,
      shippingCostCny: 0,
      weightKg: null,
      moq: 1,
      salesHint: "1900+件",
      availableSizes: [],
      coreSizeCoverage: {
        covered: 0,
        total: 5,
        missingSizes: ["CN36", "CN37", "CN38", "CN39", "CN40"],
      },
    });
    expect(
      build1688CandidateFromSearchCard({
        url: "https://detail.1688.com/offer/979537901734.html",
        offerId: "979537901734",
        priceCny: null,
      }),
    ).toBeNull();
  });

  test("extracts real domestic shipping like 运费¥3.8起 without falling back to conditional 包邮", () => {
    expect(
      extractDomesticShippingCny(
        "江西新余 送至 广东广州 | 3双以内 承诺48小时发货·常发中通快递 | 运费¥3.8起 满99元包邮",
      ),
    ).toBe(3.8);
    expect(extractDomesticShippingCny("官方包邮 48小时发货")).toBe(0);
    expect(extractDomesticShippingCny("满99元包邮 满2件包邮")).toBeNull();
    expect(extractDomesticShippingCny('"freight":"4.5"')).toBe(4.5);
    expect(extractWeightKgFromText("单位重量：420g")).toBe(0.42);
    expect(extractWeightKgFromText("毛重: 0.55 kg")).toBe(0.55);
    expect(
      extractShoeSizesFromSkuText(
        "颜色 卡杏色 尺码 35 ¥29 库存9933双 36 ¥29 库存9831双 37 ¥29 库存9802双 38 ¥29 库存9819双 39 ¥29 库存9905双 40 ¥29 库存9963双",
      ),
    ).toEqual(["35", "36", "37", "38", "39", "40"]);

    const links = parse1688SearchCandidateLinks([
      {
        url: "https://detail.1688.com/offer/1092120659376.html",
        priceCny: 29,
        shippingCostCny: 3.8,
      },
    ]);
    expect(build1688CandidateFromSearchCard(links[0]!)).toMatchObject({
      productId: "1092120659376",
      supplierPriceCny: 29,
      shippingCostCny: 3.8,
    });
  });

  test("pickDetailEnrichmentIndices selects up to top 3 MOQ-compliant lowest-price candidates", () => {
    const indices = pickDetailEnrichmentIndices(
      [
        {
          productId: "88112233",
          canonicalUrl: "https://detail.1688.com/offer/88112233.html",
          title: "高起批低价",
          mainImageUrl: "",
          supplierPriceCny: 15,
          shippingCostCny: 0,
          weightKg: null,
          moq: 20,
          salesHint: null,
          availableSizes: [],
          coreSizeCoverage: { covered: 0, total: 5, missingSizes: [] },
        },
        {
          productId: "979537901734",
          canonicalUrl: "https://detail.1688.com/offer/979537901734.html",
          title: "一件代发35元",
          mainImageUrl: "",
          supplierPriceCny: 35,
          shippingCostCny: 0,
          weightKg: null,
          moq: 1,
          salesHint: null,
          availableSizes: [],
          coreSizeCoverage: { covered: 0, total: 5, missingSizes: [] },
        },
        {
          productId: "99001122",
          canonicalUrl: "https://detail.1688.com/offer/99001122.html",
          title: "一件代发25元",
          mainImageUrl: "",
          supplierPriceCny: 25,
          shippingCostCny: 0,
          weightKg: null,
          moq: 1,
          salesHint: null,
          availableSizes: [],
          coreSizeCoverage: { covered: 0, total: 5, missingSizes: [] },
        },
        {
          productId: "1092120659376",
          canonicalUrl: "https://detail.1688.com/offer/1092120659376.html",
          title: "2双起批28元",
          mainImageUrl: "",
          supplierPriceCny: 28,
          shippingCostCny: 0,
          weightKg: null,
          moq: 2,
          salesHint: null,
          availableSizes: [],
          coreSizeCoverage: { covered: 0, total: 5, missingSizes: [] },
        },
      ],
      3,
    );
    expect(indices).toEqual([2, 3, 1]);
  });

  test("supports apparel/non-size coverage, flags 1688 detail captcha warnings, and caches detail enrichment by productId", async () => {
    expect(extractCoreSizeCoverage(["S", "M", "XL"], ["S", "M", "L", "XL"])).toEqual({
      covered: 3,
      total: 4,
      missingSizes: ["L"],
    });
    expect(extractCoreSizeCoverage(["均码"], [])).toEqual({
      covered: 0,
      total: 0,
      missingSizes: [],
    });
    expect(extractSizesFromSkuText("尺码：S M L XL", { coreSizes: ["S", "M", "L", "XL"] })).toEqual([
      "S",
      "M",
      "L",
      "XL",
    ]);

    const baseCandidate = build1688CandidateFromSearchCard(
      {
        url: "https://detail.1688.com/offer/888999000.html",
        offerId: "888999000",
        title: "通勤单肩包",
        priceCny: 32,
      },
      { coreSizes: [] },
    )!;
    expect(baseCandidate.coreSizeCoverage).toEqual({ covered: 0, total: 0, missingSizes: [] });

    // 1) Detail page captcha must NOT silently return un-enriched candidate
    const captchaPage = {
      on: vi.fn(),
      goto: vi.fn(async () => undefined),
      waitForTimeout: vi.fn(async () => undefined),
      url: vi.fn(() => "https://sec.1688.com/baxia/verify"),
      locator: vi.fn(() => ({ innerText: vi.fn(async () => "请拖动滑块完成安全验证") })),
      close: vi.fn(async () => undefined),
    };
    const captchaContext = {
      newPage: vi.fn(async () => captchaPage),
    } as unknown as BrowserContext;
    const blocked = await enrich1688CandidateFromDetailPage(captchaContext, baseCandidate, { coreSizes: [] });
    expect(blocked.detailAuthBlocked).toBe(true);
    expect(blocked.authRecoveryUrl).toBe("https://sec.1688.com/baxia/verify");
    expect(blocked.warnings?.some((w) => w.includes("风控"))).toBe(true);

    // 2) Successful enrichment writes cache and second call skips browser completely
    const dataDir = await mkdtemp(join(tmpdir(), "1688-detail-cache-"));
    const now = new Date("2026-12-19T08:00:00.000Z");
    const database = await openAsyncServiceDatabase(
      collectionServiceDefinition,
      { dataDir },
      (db) => migrateCollectionStore(db),
    );
    resources.push({
      close: async () => {
        await database.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const okPage = {
      on: vi.fn(),
      goto: vi.fn(async () => undefined),
      waitForTimeout: vi.fn(async () => undefined),
      url: vi.fn(() => "https://detail.1688.com/offer/888999000.html"),
      locator: vi.fn(() => ({ innerText: vi.fn(async () => "正品保障 运费¥4.5 重量: 380g") })),
      evaluate: vi.fn(async () => ({
        logisticsText: "运费¥4.5",
        skuDomText: "颜色 黑色",
        bodyText: "重量: 380g 运费¥4.5",
        availableSizes: [],
        freightJsonText: "",
        weightText: "",
      })),
      close: vi.fn(async () => undefined),
    };
    const okContext = {
      newPage: vi.fn(async () => okPage),
    } as unknown as BrowserContext;

    const first = await enrich1688SuppliersDetails(okContext, [baseCandidate], {
      database,
      now,
      sizeConfig: { coreSizes: [] },
    });
    expect(first.warnings).toEqual([]);
    expect(first.items[0]?.shippingCostCny).toBe(4.5);
    expect(first.items[0]?.weightKg).toBe(0.38);
    expect(okContext.newPage).toHaveBeenCalledTimes(1);

    const second = await enrich1688SuppliersDetails(null, [baseCandidate], {
      database,
      now: new Date(now.getTime() + 60_000),
      sizeConfig: { coreSizes: [] },
    });
    expect(second.items[0]?.shippingCostCny).toBe(4.5);
    expect(second.items[0]?.weightKg).toBe(0.38);
  });
});
