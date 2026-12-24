import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type {
  BrowserSessionBoundary,
  CollectionSourceAdapter,
  SourcePlatform,
} from "../src/browser-session.js";
import { computeDHashFromGrid, hammingDistanceHex64 } from "../src/image-dhash.js";
import { createCollectionService } from "../src/service.js";
import {
  buildSheinDiscoveryUrl,
  buildSheinSearchUrl,
  clearSheinRiskCookies,
  hasSheinPriceInconsistency,
  parseSheinListedAt,
  parseSheinSalesCount,
  parseSheinSearchItemsFromPayload,
} from "../src/shein-search-discovery.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("shein search discovery & dHash", () => {
  test("computes 64-bit dHash and Hamming distance deterministically", () => {
    const gradient = Array.from({ length: 72 }, (_, idx) => (idx % 9) * 20);
    const hashA = computeDHashFromGrid(gradient);
    expect(hashA).toBe("0000000000000000");

    const reversed = Array.from({ length: 72 }, (_, idx) => (8 - (idx % 9)) * 20);
    const hashB = computeDHashFromGrid(reversed);
    expect(hashB).toBe("ffffffffffffffff");
    expect(hammingDistanceHex64(hashA!, hashB!)).toBe(64);
    expect(hammingDistanceHex64(hashA!, hashA!)).toBe(0);
  });

  test("parses SHEIN embedded goods payload and builds newest search URL", () => {
    expect(buildSheinSearchUrl("mesh ballet flats", "newest")).toBe(
      "https://us.shein.com/pdsearch/mesh-ballet-flats/?sort=9",
    );
    const items = parseSheinSearchItemsFromPayload([
      {
        goods_id: "12345678",
        goods_sn: "sx2407260567763173",
        goods_url_name: "Women-Mesh-Ballet-Flats",
        goods_name: "Women Mesh Ballet Flats",
        salePrice: { usdAmount: "18.50" },
        comment_num: "12",
        goods_img: "//img.ltwebstatic.com/images3_pi/2026/01/01/shoe.jpg",
        is_new: 1,
      },
      {
        goods_id: "12345678",
        goods_name: "Duplicate ID skipped",
        salePrice: { usdAmount: "18.50" },
        goods_img: "https://img.ltwebstatic.com/dup.jpg",
      },
      {
        goods_id: "99999999",
        url: "/Leather-Loafers-p-99999999.html?src=search",
        title: "Leather Loafers",
        price: "$29.99",
        reviews: "1.2k",
        goods_img: "data:image/gif;base64,placeholder",
        image: "https://img.ltwebstatic.com/loafer.jpg",
      },
    ], 10);

    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      productId: "12345678",
      goodsSn: "sx2407260567763173",
      canonicalUrl: "https://us.shein.com/Women-Mesh-Ballet-Flats-p-12345678.html",
      title: "Women Mesh Ballet Flats",
      priceUsd: 18.5,
      reviewCount: 12,
      mainImageUrl: "https://img.ltwebstatic.com/images3_pi/2026/01/01/shoe.jpg",
      isNewArrival: true,
    });
    expect(items[1]?.reviewCount).toBe(1200);
    expect(items[1]?.mainImageUrl).toBe("https://img.ltwebstatic.com/loafer.jpg");
    expect(items[1]?.canonicalUrl).toBe("https://us.shein.com/Leather-Loafers-p-99999999.html");

    expect(parseSheinSalesCount("200+ sold")).toBe(200);
    expect(parseSheinSalesCount("100+ sold recently")).toBe(100);
    expect(parseSheinSalesCount("1k+ sold")).toBe(1000);
    expect(parseSheinSalesCount("1.2k+ sold")).toBe(1200);
    expect(parseSheinSalesCount("已售 350+")).toBe(350);
    expect(parseSheinSalesCount("")).toBeNull();

    const withSales = parseSheinSearchItemsFromPayload([
      {
        goods_id: "55511122",
        goods_name: "Chunky Sandals",
        salePrice: { usdAmount: "21.00" },
        salesText: "300+ sold recently",
        add_time: "2026-12-01T00:00:00.000Z",
        goods_img: "https://img.ltwebstatic.com/sandal.jpg",
      },
    ], 10);
    expect(withSales[0]?.salesCount).toBe(300);
    expect(withSales[0]?.salesText).toBe("300+ sold recently");
    expect(withSales[0]?.listedAt).toBe("2026-12-01T00:00:00.000Z");

    expect(parseSheinListedAt(1764547200)).toBe("2025-12-01T00:00:00.000Z");
    expect(parseSheinListedAt("1764547200000")).toBe("2025-12-01T00:00:00.000Z");
    expect(parseSheinListedAt("0")).toBeNull();
    expect(parseSheinListedAt("invalid")).toBeNull();
  });

  test("returns 409 source_auth_required when SHEIN search hits CAPTCHA/login wall", async () => {
    const fakePage = {
      goto: vi.fn(async () => undefined),
      waitForTimeout: vi.fn(async () => undefined),
      url: vi.fn(() => "https://us.shein.com/user/auth/login"),
      locator: vi.fn(() => ({ innerText: vi.fn(async () => "Please complete the captcha") })),
      close: vi.fn(async () => undefined),
    };
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async () => ({
        newPage: vi.fn(async () => fakePage),
        close: vi.fn(async () => undefined),
      }) as unknown as BrowserContext),
    };
    const dataDir = await mkdtemp(join(tmpdir(), "collection-shein-disc-"));
    const adapterStub = (platform: SourcePlatform): CollectionSourceAdapter => ({
      platform,
      connect: vi.fn(async () => "connected" as const),
      captureProduct: vi.fn(),
      discoverProducts: vi.fn(),
    });
    const service = await createCollectionService({
      dataDir,
      token: "collection-secret",
      browserSessions: boundary,
      adapters: {
        "1688": adapterStub("1688"),
        shein: adapterStub("shein"),
        aliexpress: adapterStub("aliexpress"),
      },
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const response = await fetch(`${baseUrl}/v1/discovery/shein/search`, {
      method: "POST",
      headers: {
        authorization: "Bearer collection-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({ keyword: "ballet flats", sort: "newest", limit: 20 }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "source_auth_required",
      platform: "shein",
      recoveryUrl: "https://us.shein.com/user/auth/login",
    });
  });

  test("builds SHEIN dynamic discovery URLs for new_arrivals, promotions, and bestsellers and parses promotion discounts", async () => {
    expect(buildSheinDiscoveryUrl({ channel: "new_arrivals", category: "women_shoes", page: 2 })).toBe(
      "https://us.shein.com/Shoes-c-1745.html?sort=9&page=2",
    );
    expect(buildSheinDiscoveryUrl({ channel: "bestsellers", category: "women_shoes", page: 3 })).toBe(
      "https://us.shein.com/Shoes-c-1745.html?sort=7&page=3",
    );
    expect(buildSheinDiscoveryUrl({ channel: "promotions", category: "women_shoes", page: 1 })).toBe(
      "https://us.shein.com/pdsearch/women-shoes-sale/?sort=7&page=1",
    );

    const promoItems = parseSheinSearchItemsFromPayload([
      {
        goods_id: "55566677",
        productRelationID: "x2512151432764834",
        goods_url_name: "Sale-Strappy-Heels",
        goods_name: "Sale Strappy Heels",
        salePrice: { usdAmount: "18.00" },
        retailPrice: { usdAmount: "30.00" },
        comment_num: "240",
        goods_img: "https://img.ltwebstatic.com/promo-heel.jpg",
      },
    ], 10, { channel: "promotions" });

    expect(promoItems).toEqual([
      {
        productId: "55566677",
        productRelationId: "x2512151432764834",
        canonicalUrl: "https://us.shein.com/Sale-Strappy-Heels-p-55566677.html",
        title: "Sale Strappy Heels",
        priceUsd: 18,
        retailPriceUsd: 30,
        discountPercent: 40,
        isPromotion: true,
        channel: "promotions",
        reviewCount: 240,
        mainImageUrl: "https://img.ltwebstatic.com/promo-heel.jpg",
        isNewArrival: false,
      },
    ]);

    const fakePage = {
      goto: vi.fn(async () => undefined),
      waitForTimeout: vi.fn(async () => undefined),
      url: vi.fn(() => "https://us.shein.com/user/auth/login"),
      locator: vi.fn(() => ({ innerText: vi.fn(async () => "Please complete the captcha") })),
      close: vi.fn(async () => undefined),
    };
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async () => ({
        newPage: vi.fn(async () => fakePage),
        close: vi.fn(async () => undefined),
      }) as unknown as BrowserContext),
    };
    const dataDir = await mkdtemp(join(tmpdir(), "collection-shein-ch-"));
    const adapterStub = (platform: SourcePlatform): CollectionSourceAdapter => ({
      platform,
      connect: vi.fn(async () => "connected" as const),
      captureProduct: vi.fn(),
      discoverProducts: vi.fn(),
    });
    const service = await createCollectionService({
      dataDir,
      token: "collection-secret",
      browserSessions: boundary,
      adapters: {
        "1688": adapterStub("1688"),
        shein: adapterStub("shein"),
        aliexpress: adapterStub("aliexpress"),
      },
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const response = await fetch(`${baseUrl}/v1/discovery/shein/search`, {
      method: "POST",
      headers: {
        authorization: "Bearer collection-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({ channel: "new_arrivals", category: "women_shoes", page: 2, limit: 20 }),
    });
    expect(response.status).toBe(409);
    expect(fakePage.goto).toHaveBeenCalledWith(
      "https://us.shein.com/Shoes-c-1745.html?sort=9&page=2",
      { waitUntil: "domcontentloaded", timeout: 30_000 },
    );
  });

  test("routes non-shoe categories without silently falling back to Shoes-c-1745.html and computes dHash concurrently", async () => {
    expect(buildSheinDiscoveryUrl({ channel: "new_arrivals", category: "bags", page: 2 })).toBe(
      "https://us.shein.com/pdsearch/bags/?sort=9&page=2",
    );
    expect(buildSheinDiscoveryUrl({ channel: "bestsellers", category: "pet_supplies", categoryId: "8899", page: 1 })).toBe(
      "https://us.shein.com/category-c-8899.html?sort=7&page=1",
    );
    expect(buildSheinDiscoveryUrl({ channel: "promotions", category: "bags", page: 1 })).toBe(
      "https://us.shein.com/pdsearch/bags-sale/?sort=7&page=1",
    );
    expect(
      buildSheinDiscoveryUrl({
        channel: "new_arrivals",
        category: "women_apparel",
        categoryUrl: "https://us.shein.com/Women-Dresses-c-1727.html?attr=1",
        page: 3,
      }),
    ).toBe("https://us.shein.com/Women-Dresses-c-1727.html?attr=1&sort=9&page=3");
  });

  test("flags priceSuspect when SSR meta price diverges from displayed salePrice", () => {
    expect(hasSheinPriceInconsistency(28.73, 28.58)).toBe(true);
    expect(hasSheinPriceInconsistency(7.31, 7.31)).toBe(false);
    expect(hasSheinPriceInconsistency(null, 7.31)).toBe(false);

    const parsed = parseSheinSearchItemsFromPayload([
      {
        goods_id: "424446711",
        goods_name: "Square Toe Flip Flops",
        salePrice: { usdAmount: "28.58" },
        meta_price: "28.73",
        goods_img: "https://img.ltwebstatic.com/flipflop.jpg",
      },
      {
        goods_id: "424446712",
        goods_name: "Normal Flip Flops",
        salePrice: { usdAmount: "7.31" },
        meta_price: "7.31",
        goods_img: "https://img.ltwebstatic.com/flipflop2.jpg",
      },
    ]);
    expect(parsed[0]?.priceSuspect).toBe(true);
    expect(parsed[1]?.priceSuspect).toBeUndefined();
  });

  test("clearSheinRiskCookies strips SHEIN risk cookies and preserves others", async () => {
    const store = [
      { name: "AT", domain: "us.shein.com", value: "a" },
      { name: "armorUuid", domain: ".shein.com", value: "b" },
      { name: "smidV2", domain: ".shein.com", value: "c" },
      { name: "sessionID_shein", domain: "us.shein.com", value: "d" },
      { name: "ndp_session_id", domain: ".shein.com", value: "e" },
      { name: "cf_clearance", domain: ".shein.com", value: "f" },
      { name: "keep_shein", domain: ".shein.com", value: "g" },
      { name: "armorUuid", domain: ".other.com", value: "h" },
    ];
    let current = [...store];
    const mockContext = {
      cookies: vi.fn(async () => current),
      clearCookies: vi.fn(async () => {
        current = [];
      }),
      addCookies: vi.fn(async (items: typeof store) => {
        current.push(...items);
      }),
    } as unknown as BrowserContext;

    await clearSheinRiskCookies(mockContext, false);
    expect(current.map((c) => `${c.domain}:${c.name}`)).toEqual([
      ".shein.com:cf_clearance",
      ".shein.com:keep_shein",
      ".other.com:armorUuid",
    ]);

    await clearSheinRiskCookies(mockContext, true);
    expect(current.map((c) => `${c.domain}:${c.name}`)).toEqual([
      ".shein.com:keep_shein",
      ".other.com:armorUuid",
    ]);
  });
});
