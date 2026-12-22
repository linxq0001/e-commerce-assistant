import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import {
  parseMarketAnalysisKeywordRows,
  parseMarketAnalysisTrendingProducts,
  parseSheinMarketKeywordsPayload,
  parseSheinTrendingProductsPayload,
  sheinMarketAnalysisScript,
  sheinTrendingProductsScript,
} from "../src/shein-market-analysis.js";
import type { StoreAdapter } from "../src/store-browser.js";
import { createStoreService } from "../src/service.js";
import { StoreRequestError } from "../src/stores.js";

const resources: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("shein market analysis keywords", () => {
  test("parses JSON API rows and DOM fallback rows with strict rank continuity", () => {
    const popular = parseMarketAnalysisKeywordRows([
      { rank: 2, searchWord: "platform sandals", translateSearchWord: "厚底凉鞋", cateInfo: { skuCate1Nm: "鞋子", skuCate2Nm: "女士鞋子" }, searchIndex: "8420", growthRate: "12%" },
      { rank: 1, searchWord: "chunky loafers", wordCn: "厚底乐福鞋", categoryName: "Women Shoes", searchIndex: "9950", growthRate: "18%" },
    ], "popular", 200);
    expect(popular.map((entry) => entry.rank)).toEqual([1, 2]);
    expect(popular[0]).toEqual({
      rank: 1,
      keyword: "chunky loafers",
      translation: "厚底乐福鞋",
      category: "Women Shoes",
      searchPopularity: "9950",
      searchGrowthRate: "18%",
      rankingType: "popular",
    });
    expect(popular[1]?.translation).toBe("厚底凉鞋");
    expect(popular[1]?.category).toBe("鞋子/女士鞋子");

    const parsedPayload = parseSheinMarketKeywordsPayload({
      ok: true,
      categoryLabel: "Women Shoes",
      statisticsPeriod: "2026-12-09 ~ 2026-12-15",
      popularRows: [{ rank: 1, keyword: "mary jane flats", translation: "玛丽珍单鞋", category: "Women Shoes", searchPopularity: "10000", searchGrowthRate: "15%" }],
      fastGrowingRows: [{ rank: 1, keyword: "mesh ballet flats", translation: "网纱芭蕾鞋", category: "Women Shoes", searchPopularity: "6200", searchGrowthRate: "240%" }],
    }, { limit: 10, now: () => new Date("2026-12-16T00:00:00.000Z") });
    expect(parsedPayload.statisticsPeriod).toBe("2026-12-09 ~ 2026-12-15");
    expect(parsedPayload.fastGrowing[0]?.keyword).toBe("mesh ballet flats");
  });

  test("rejects rank gaps to prevent stale page duplicates", () => {
    expect(() => parseMarketAnalysisKeywordRows([
      { rank: 1, keyword: "loafers" },
      { rank: 3, keyword: "boots" },
    ], "fast_growing")).toThrowError(/sequential starting at 1/);
  });

  test("route calls fetchSheinMarketKeywords through store lane and handles needs_login", async () => {
    const fetchSheinMarketKeywords = vi.fn(async () => ({
      site: "US" as const,
      categoryLabel: "Women Shoes",
      statisticsPeriod: "2026-12-09 ~ 2026-12-15",
      collectedAt: "2026-12-16T01:00:00.000Z",
      popular: [{
        rank: 1, keyword: "kitten heels", translation: "猫跟鞋", category: "Women Shoes",
        searchPopularity: "9100", searchGrowthRate: "30%", rankingType: "popular" as const,
      }],
      fastGrowing: [{
        rank: 1, keyword: "jelly sandals", translation: "果冻凉鞋", category: "Women Shoes",
        searchPopularity: "5400", searchGrowthRate: "180%", rankingType: "fast_growing" as const,
      }],
    }));
    const { baseUrl, storeId } = await startService({
      connect: vi.fn(async () => "connected" as const),
      openPublishingPage: vi.fn(async () => ({ verified: true })),
      listExternalStores: vi.fn(async () => [{ externalStoreId: "zn-1", name: "鞋05" }]),
      fetchSheinMarketKeywords,
    });

    const okRes = await request(baseUrl, `/v1/stores/${storeId}/market-analysis/keywords`, {
      method: "POST",
      body: JSON.stringify({ category: "women_shoes", site: "US", limit: 50 }),
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({
      site: "US",
      categoryLabel: "Women Shoes",
      popular: [{ keyword: "kitten heels" }],
      fastGrowing: [{ keyword: "jelly sandals" }],
    });
    expect(fetchSheinMarketKeywords).toHaveBeenCalledWith(expect.objectContaining({
      storeId,
      category: "women_shoes",
      site: "US",
      limit: 50,
    }));

    fetchSheinMarketKeywords.mockRejectedValueOnce(
      new StoreRequestError("store_connection_required", "The SHEIN store session needs login.", 409),
    );
    const loginRes = await request(baseUrl, `/v1/stores/${storeId}/market-analysis/keywords`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(loginRes.status).toBe(409);
  });

  test("parses trending products and exposes market-analysis/trending-products route", async () => {
    const trending = parseMarketAnalysisTrendingProducts([
      {
        rank: 1,
        goodsId: "55112233",
        goodsName: "Women Rhinestone Ballet Flats",
        goodsImg: "//img.ltwebstatic.com/shoe-1.jpg",
        salePrice: "$24.90",
        commentNum: 18,
        keywords: ["ballet flats", "rhinestone flats"],
        salesTrend: "+120%",
      },
    ], 50);
    expect(trending).toEqual([
      {
        rank: 1,
        productId: "55112233",
        productUrl: "https://us.shein.com/product-p-55112233.html",
        title: "Women Rhinestone Ballet Flats",
        mainImageUrl: "https://img.ltwebstatic.com/shoe-1.jpg",
        priceUsd: 24.9,
        reviewCount: 18,
        keywords: ["ballet flats", "rhinestone flats"],
        category: "",
        salesTrend: "+120%",
      },
    ]);

    const payload = parseSheinTrendingProductsPayload({
      ok: true,
      categoryLabel: "Women Shoes",
      statisticsPeriod: "2026-12-09 ~ 2026-12-15",
      items: trending,
    });
    expect(payload.items).toHaveLength(1);

    const fetchSheinTrendingProducts = vi.fn(async () => payload);
    const { baseUrl, storeId } = await startService({
      connect: vi.fn(async () => "connected" as const),
      openPublishingPage: vi.fn(async () => ({ verified: true })),
      listExternalStores: vi.fn(async () => [{ externalStoreId: "zn-1", name: "鞋05" }]),
      fetchSheinTrendingProducts,
    });
    const res = await request(baseUrl, `/v1/stores/${storeId}/market-analysis/trending-products`, {
      method: "POST",
      body: JSON.stringify({ category: "women_shoes", site: "US", limit: 30 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      site: "US",
      items: [{ productId: "55112233", priceUsd: 24.9 }],
    });

    const bagsResponse = await request(baseUrl, `/v1/stores/${storeId}/market-analysis/trending-products`, {
      method: "POST",
      body: JSON.stringify({ category: "women_bags", site: "US", limit: 30 }),
    });
    expect(bagsResponse.status).toBe(200);
    expect(fetchSheinTrendingProducts).toHaveBeenLastCalledWith(
      expect.objectContaining({ category: "women_bags" }),
    );
    expect(sheinTrendingProductsScript({ category: "women_bags" })).toContain("女士包袋");

    // Parses real Seller Center React Fiber payload (skc, imgUrl, cateInfo, relatedSearchWordList, no price)
    const fiberParsed = parseMarketAnalysisTrendingProducts([
      {
        rank: 1,
        rankIncrease: 1,
        skc: "sx260320021586859377265",
        goodsName: "女士人字拖平底凉鞋",
        imgUrl: "https://img.ltwebstatic.com/v4/j/spmp/shoe.jpg",
        cateInfo: {
          skuCate1Nm: "鞋子",
          skuCate2Nm: "女士鞋子",
          skuCate3Nm: "女士凉鞋",
          skuCate4Nm: "女士平底凉鞋",
        },
        relatedSearchWordList: [{ searchWord: "sandals" }, { searchWord: "sandals for women" }],
      },
    ], 50);
    expect(fiberParsed[0]).toEqual({
      rank: 1,
      productId: "sx260320021586859377265",
      productUrl: "https://us.shein.com/pdsearch/sx260320021586859377265/",
      title: "女士人字拖平底凉鞋",
      mainImageUrl: "https://img.ltwebstatic.com/v4/j/spmp/shoe.jpg",
      priceUsd: null,
      reviewCount: 0,
      keywords: ["sandals", "sandals for women"],
      category: "鞋子/女士鞋子/女士凉鞋/女士平底凉鞋",
      salesTrend: "1",
    });
  });

  test("trending and keyword scripts reset to page 1 when reused tab starts on page 2", async () => {
    const createMockPageEnv = (mode: "trending" | "keywords") => {
      let currentPage = 2;
      let pageSize = 10;
      let sizeDropdownOpen = false;
      const makeEl = (opts: {
        text?: string;
        selectors: string[];
        attrs?: Record<string, string>;
        onClick?: () => void;
        children?: Record<string, unknown[]>;
        visible?: boolean;
        fiberProps?: Record<string, unknown>;
      }) => {
        const el: Record<string, unknown> = {
          textContent: opts.text ?? "",
          _selectors: opts.selectors,
          _visible: opts.visible ?? true,
          getBoundingClientRect: () => ({ width: opts.visible === false ? 0 : 100, height: opts.visible === false ? 0 : 20 }),
          getAttribute: (name: string) => opts.attrs?.[name] ?? null,
          click: () => opts.onClick?.(),
          querySelector: (sel: string) => {
            const list = (opts.children?.[sel] ?? []) as Array<Record<string, unknown>>;
            return list[0] ?? null;
          },
          querySelectorAll: (sel: string) => {
            const parts = sel.split(",").map((s) => s.trim());
            const result: unknown[] = [];
            for (const part of parts) {
              if (opts.children?.[part]) result.push(...opts.children[part]!);
            }
            return result;
          },
          cloneNode: () => ({
            textContent: opts.text ?? "",
            querySelectorAll: () => [],
          }),
        };
        if (opts.fiberProps) {
          el.__reactFiber$test = { memoizedProps: opts.fiberProps, return: null };
        }
        return el;
      };

      const buildRows = () => {
        const start = (currentPage - 1) * pageSize + 1;
        const rows: unknown[] = [];
        for (let r = start; r < start + pageSize && r <= 100; r += 1) {
          if (mode === "trending") {
            const tdRank = makeEl({ text: r <= 3 ? "上升1名" : String(r), selectors: ["td"] });
            const img = makeEl({ selectors: ["img"], attrs: { src: `https://img.ltwebstatic.com/${r}.jpg` } });
            const tdTitle = makeEl({ text: `Shoe ${r}`, selectors: ["td"], children: { img: [img] } });
            rows.push(
              makeEl({
                selectors: ["tbody tr"],
                children: { td: [tdRank, tdTitle], img: [img] },
                fiberProps: {
                  rawData: {
                    rank: r,
                    skc: `skc${r}`,
                    goodsName: `Women Shoe ${r}`,
                    imgUrl: `https://img.ltwebstatic.com/${r}.jpg`,
                  },
                },
              }),
            );
          } else {
            const medalText = r === 1 ? "上升6名" : r === 2 ? "下降2名" : r === 3 ? "" : String(r);
            const cells = [
              makeEl({ text: medalText, selectors: ["td"] }),
              makeEl({ text: `keyword-${r}`, selectors: ["td"] }),
              makeEl({ text: `词-${r}`, selectors: ["td"] }),
              makeEl({ text: "Women Shoes", selectors: ["td"] }),
              makeEl({ text: String(1000 - r), selectors: ["td"] }),
              makeEl({ text: "20%", selectors: ["td"] }),
            ];
            rows.push(makeEl({ selectors: ["tbody tr"], children: { td: cells } }));
          }
        }
        return rows;
      };

      const getElements = (selector: string): unknown[] => {
        const tokens = selector.split(",").map((s) => s.trim());
        const out: unknown[] = [];
        for (const token of tokens) {
          if (token === "table") {
            const ths = mode === "trending"
              ? ["排名", "商品", "类目"].map((t) => makeEl({ text: t, selectors: ["thead th"] }))
              : ["Rank", "Search Term", "Translation", "Category", "Popularity", "Growth"].map((t) =>
                  makeEl({ text: t, selectors: ["thead th"] }));
            out.push(
              makeEl({
                selectors: ["table"],
                children: {
                  "thead th": ths,
                  "tr:first-child th": ths,
                  "tbody tr": buildRows(),
                },
              }),
            );
          } else if (token === ".soui-pagination-size-list .soui-select") {
            out.push(
              makeEl({
                text: `${pageSize} / 页`,
                selectors: [token],
                onClick: () => {
                  sizeDropdownOpen = true;
                },
              }),
            );
          } else if (token === ".soui-select-option" && sizeDropdownOpen) {
            out.push(
              makeEl({
                text: "50 条/页",
                selectors: [token],
                onClick: () => {
                  pageSize = 50;
                  sizeDropdownOpen = false;
                },
              }),
            );
          } else if (token === ".soui-pagination-button-item") {
            out.push(
              makeEl({ text: "1", selectors: [token], onClick: () => { currentPage = 1; } }),
              makeEl({ text: "2", selectors: [token], onClick: () => { currentPage = 2; } }),
            );
          } else if (token === '[role="tab"]' && mode === "keywords") {
            out.push(
              makeEl({ text: "Popular Search Terms", selectors: [token], onClick: () => {} }),
              makeEl({ text: "Fast-Growing Search Terms", selectors: [token], onClick: () => {} }),
            );
          }
        }
        return out;
      };

      const sandbox: Record<string, unknown> = {
        location: { href: "https://sso.geiwohuo.com/#/sbn/market-analysis" },
        document: {
          body: { innerText: "Women Shoes 2026-12-09 ~ 2026-12-15", click: () => { sizeDropdownOpen = false; } },
          querySelector: (sel: string) => getElements(sel)[0] ?? null,
          querySelectorAll: (sel: string) => getElements(sel),
        },
        window: {
          getComputedStyle: () => ({ display: "block", visibility: "visible" }),
          fetch: async () => ({ clone: () => ({ json: async () => ({}) }) }),
        },
        XMLHttpRequest: function MockXhr() {},
        setTimeout: (fn: () => void) => globalThis.setTimeout(fn, 0),
        Promise,
        Array,
        Object,
        Number,
        String,
        Map,
        Date,
        JSON,
        Math,
        encodeURIComponent,
      };
      (sandbox.XMLHttpRequest as { prototype: Record<string, unknown> }).prototype = {
        open: () => {},
        send: () => {},
      };
      return sandbox;
    };

    const trendingSandbox = createMockPageEnv("trending");
    const trendingRaw = await vm.runInNewContext(
      sheinTrendingProductsScript({ category: "women_shoes", limit: 20 }),
      trendingSandbox,
    ) as string;
    const trendingParsed = parseSheinTrendingProductsPayload(JSON.parse(trendingRaw), { limit: 20 });
    expect(trendingParsed.items.map((item) => item.rank)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );

    const kwSandbox = createMockPageEnv("keywords");
    const kwRaw = await vm.runInNewContext(
      sheinMarketAnalysisScript({ category: "women_shoes", limit: 20 }),
      kwSandbox,
    ) as string;
    const kwParsed = parseSheinMarketKeywordsPayload(JSON.parse(kwRaw), { limit: 20 });
    expect(kwParsed.popular.map((entry) => entry.rank)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    expect(kwParsed.popular).toHaveLength(20);
  });

  test("sheinTrendingProductsScript switches to 热销排行 tab, shein-us site, and 女士鞋子 category before reading", async () => {
    let activeTab = "缺失货盘";
    let siteValue = "shein-uk";
    let siteOpen = false;
    let categoryValue = "全部";
    let cascaderOpen = false;
    let shoesExpanded = false;

    const makeEl = (opts: {
      text?: string;
      className?: string;
      parentText?: string;
      attrs?: Record<string, string>;
      onClick?: () => void;
      children?: Record<string, unknown[]>;
      fiberProps?: Record<string, unknown>;
    }) => {
      const el: Record<string, unknown> = {
        textContent: opts.text ?? "",
        className: opts.className ?? "",
        parentElement: opts.parentText ? { textContent: opts.parentText } : null,
        getBoundingClientRect: () => ({ width: 100, height: 20 }),
        getAttribute: (name: string) => opts.attrs?.[name] ?? null,
        click: () => opts.onClick?.(),
        querySelector: (sel: string) => {
          const list = (opts.children?.[sel] ?? []) as Array<Record<string, unknown>>;
          return list[0] ?? null;
        },
        querySelectorAll: (sel: string) => {
          const parts = sel.split(",").map((s) => s.trim());
          const result: unknown[] = [];
          for (const part of parts) {
            if (opts.children?.[part]) result.push(...opts.children[part]!);
          }
          return result;
        },
        cloneNode: () => ({ textContent: opts.text ?? "", querySelectorAll: () => [] }),
      };
      if (opts.fiberProps) {
        el.__reactFiber$test = { memoizedProps: opts.fiberProps, return: null };
      }
      return el;
    };

    const getElements = (selector: string): unknown[] => {
      const tokens = selector.split(",").map((s) => s.trim());
      const out: unknown[] = [];
      for (const token of tokens) {
        if (token === '[role="tab"]') {
          out.push(
            makeEl({ text: "缺失货盘", attrs: { "aria-selected": activeTab === "缺失货盘" ? "true" : "false" } }),
            makeEl({ text: "缺货热搜词", attrs: { "aria-selected": activeTab === "缺货热搜词" ? "true" : "false" } }),
            makeEl({
              text: "热销排行",
              attrs: { "aria-selected": activeTab === "热销排行" ? "true" : "false" },
              onClick: () => { activeTab = "热销排行"; },
            }),
          );
        } else if (token === ".soui-select") {
          out.push(
            makeEl({
              text: siteValue,
              parentText: `站点 ${siteValue}`,
              onClick: () => { siteOpen = true; },
            }),
          );
        } else if (token === ".soui-select-option" && siteOpen) {
          out.push(
            makeEl({
              text: "shein-us",
              onClick: () => {
                siteValue = "shein-us";
                siteOpen = false;
              },
            }),
          );
        } else if (token === ".soui-cascader") {
          out.push(
            makeEl({
              text: categoryValue,
              className: "soui-cascader",
              parentText: `类目 ${categoryValue}`,
              onClick: () => { cascaderOpen = true; },
            }),
          );
        } else if (token === ".soui-cascader-menu-item" && cascaderOpen) {
          out.push(
            makeEl({
              text: "鞋子",
              onClick: () => { shoesExpanded = true; },
            }),
          );
          if (shoesExpanded) {
            out.push(
              makeEl({
                text: "女士鞋子",
                onClick: () => {
                  categoryValue = "女士鞋子";
                  cascaderOpen = false;
                },
              }),
            );
          }
        } else if (token === "table") {
          const ready = activeTab === "热销排行" && siteValue === "shein-us" && categoryValue === "女士鞋子";
          const ths = ["排名", "商品", "类目"].map((t) => makeEl({ text: t }));
          const rows = ready
            ? [
                makeEl({
                  children: { td: [makeEl({ text: "1" }), makeEl({ text: "Luxury Boots" })] },
                  fiberProps: {
                    rawData: {
                      rank: 1,
                      skc: "sx1001",
                      goodsName: "Luxury Fashion Knee High Long Boots",
                      imgUrl: "https://img.ltwebstatic.com/boots-1.jpg",
                      cateInfo: { skuCate1Nm: "鞋子", skuCate2Nm: "女士鞋子" },
                    },
                  },
                }),
              ]
            : [];
          out.push(
            makeEl({
              children: { "thead th": ths, "tr:first-child th": ths, "tbody tr": rows },
            }),
          );
        }
      }
      return out;
    };

    const sandbox: Record<string, unknown> = {
      location: { href: "https://sso.geiwohuo.com/#/sbn/market-analysis?activity=MarketingGoodsRank" },
      document: {
        body: { innerText: "市场分析 站点 类目 女士鞋子 2026-12-10 ~ 2026-12-16", click: () => {} },
        querySelector: (sel: string) => getElements(sel)[0] ?? null,
        querySelectorAll: (sel: string) => getElements(sel),
      },
      window: {
        getComputedStyle: () => ({ display: "block", visibility: "visible" }),
        fetch: async () => ({ clone: () => ({ json: async () => ({}) }) }),
      },
      XMLHttpRequest: function MockXhr() {},
      setTimeout: (fn: () => void) => globalThis.setTimeout(fn, 0),
      Promise,
      Array,
      Object,
      Number,
      String,
      Map,
      Date,
      JSON,
      Math,
      encodeURIComponent,
    };
    (sandbox.XMLHttpRequest as { prototype: Record<string, unknown> }).prototype = {
      open: () => {},
      send: () => {},
    };

    const raw = await vm.runInNewContext(
      sheinTrendingProductsScript({ category: "women_shoes", limit: 10 }),
      sandbox,
    ) as string;
    const parsed = parseSheinTrendingProductsPayload(JSON.parse(raw), { limit: 10 });
    expect(activeTab).toBe("热销排行");
    expect(siteValue).toBe("shein-us");
    expect(categoryValue).toBe("女士鞋子");
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.title).toBe("Luxury Fashion Knee High Long Boots");
  });
});

async function startService(ziniao: StoreAdapter) {
  const dataDir = await mkdtemp(join(tmpdir(), "store-market-analysis-"));
  const fallback: StoreAdapter = {
    connect: vi.fn(async () => "connected" as const),
    openPublishingPage: vi.fn(async () => ({ verified: true })),
    listExternalStores: vi.fn(async () => [{ externalStoreId: "zn-1", name: "鞋05" }]),
  };
  const service = await createStoreService({
    dataDir,
    token: "store-secret",
    adapters: { "shein-us-marketplace": fallback },
    providerAdapters: { ziniao: { "shein-us-marketplace": ziniao } },
    recoveryIntervalMs: 0,
  });
  const baseUrl = await listen(service.server);
  resources.push({
    close: async () => {
      await close(service.server);
      await service.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  });

  const created = await request(baseUrl, "/v1/stores", {
    method: "POST",
    headers: { "idempotency-key": "store-05" },
    body: JSON.stringify({
      name: "鞋05",
      platform: "shein-us-marketplace",
      platformStoreId: "GS10005",
    }),
  });
  const { storeId } = await created.json() as { storeId: string };
  await request(baseUrl, `/v1/stores/${storeId}/browser-bindings/ziniao`, {
    method: "PUT",
    body: JSON.stringify({ externalStoreId: "zn-1" }),
  });
  await request(baseUrl, "/v1/browser-settings", {
    method: "PUT",
    body: JSON.stringify({ activeProvider: "ziniao" }),
  });
  return { baseUrl, storeId };
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: "Bearer store-secret",
      "content-type": "application/json",
      ...init?.headers,
    },
  });
}
