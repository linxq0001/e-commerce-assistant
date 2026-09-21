import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { describe, expect, test, vi } from "vitest";
import { createPng } from "../../../tests/support/media-fixtures.js";
import {
  SourceLoginRequiredError,
  type SourcePlatform,
} from "../src/browser-session.js";
import {
  createSourceAdapters,
  original1688ImageUrl,
  parseCapturedProductDocument,
  rebuild1688PackageParameters,
  structured1688OfferList,
  structured1688Product,
} from "../src/source-adapters.js";

describe("source adapters", () => {
  test("bounds image downloads for concurrent product captures", async () => {
    let active = 0;
    let peak = 0;
    const html = `<script type="application/ld+json">${JSON.stringify({ "@type": "Product", name: "Test", image: Array.from({ length: 12 }, (_, i) => `https://img.example/${i}.png`) })}</script>`;
    const capture = () => parseCapturedProductDocument("1688", "https://detail.1688.com/offer/1001.html", html, async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      return { body: createPng(10, 10), mimeType: "image/png" };
    });
    await Promise.all([capture(), capture(), capture()]);
    expect(peak).toBeLessThanOrEqual(12);
    expect(active).toBe(0);
  });

  test("keeps a product when one optional source image returns 404", async () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "Product",
      name: "1688 商品",
      image: ["https://img.example/main.png", "https://img.example/missing.png"],
    })}</script>`;

    const captured = await parseCapturedProductDocument(
      "1688",
      "https://detail.1688.com/offer/1001.html",
      html,
      async (url) => {
        if (url.endsWith("missing.png")) throw new Error("Original media download failed with 404.");
        return { body: createPng(10, 10), mimeType: "image/png" };
      },
    );

    expect(captured.mediaCandidates).toHaveLength(1);
    expect(captured.mediaCandidates[0]).toMatchObject({ url: "https://img.example/main.png", role: "main" });
  });

  test("captures package weight and dimensions from source attributes", async () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "Product",
      name: "包装参数商品",
      image: ["https://img.example/main.png"],
      additionalProperty: [
        { "@type": "PropertyValue", name: "毛重", value: "0.6KG" },
        { "@type": "PropertyValue", name: "包装体积", value: "30*10*11cm" },
      ],
    })}</script>`;

    const captured = await parseCapturedProductDocument(
      "1688",
      "https://detail.1688.com/offer/1001.html",
      html,
      async () => ({ body: createPng(10, 10), mimeType: "image/png" }),
    );

    expect(captured.package).toEqual({
      weightGrams: 600,
      dimensionsCm: { length: 30, width: 11, height: 10 },
    });
  });

  test("captures the 1688 packaging table per SKU", async () => {
    const html = `${productDocument({ skus: ["1001-36", "1001-37"] })}<script>window.context={"result":{"data":{"productPackInfo":{"fields":{"pieceWeightScale":{"pieceWeightScaleInfo":[{"skuId":"1001-36","sku1":"咖啡色","sku2":"36","length":30,"width":25,"height":10,"volume":7500,"weight":770},{"skuId":"1001-37","sku1":"咖啡色","sku2":"37","length":30,"width":25,"height":10,"volume":7500,"weight":770}]}}}}}};</script>`;

    const captured = await parseCapturedProductDocument(
      "1688",
      "https://detail.1688.com/offer/1001.html",
      html,
      async () => ({ body: createPng(10, 10), mimeType: "image/png" }),
    );

    const parameters = {
      weightGrams: 770,
      dimensionsCm: { length: 30, width: 25, height: 10 },
      volumeCubicCm: 7_500,
    };
    expect(captured.package).toEqual(parameters);
    expect(captured.variants.skus.map((sku) => sku.package)).toEqual([parameters, parameters]);
  });

  test("keeps per-SKU packaging parameters apart when they differ", async () => {
    const html = `${productDocument({ skus: ["1001-36", "1001-43"] })}<script>window.context={"result":{"data":{"productPackInfo":{"fields":{"pieceWeightScale":{"pieceWeightScaleInfo":[{"skuId":"1001-36","length":38,"width":28,"height":15,"volume":15960,"weight":750},{"skuId":"1001-43","length":38,"width":28,"height":15,"volume":15960,"weight":890}]}}}}}};</script>`;

    const captured = await parseCapturedProductDocument(
      "1688",
      "https://detail.1688.com/offer/1001.html",
      html,
      async () => ({ body: createPng(10, 10), mimeType: "image/png" }),
    );

    expect(captured.package).toBeUndefined();
    expect(captured.variants.skus.map((sku) => sku.package?.weightGrams)).toEqual([750, 890]);
    expect(captured.variants.skus[0]?.package?.dimensionsCm)
      .toEqual({ length: 38, width: 28, height: 15 });
  });

  test("reads the server-rendered packaging table when the page carries no packaging JSON", async () => {
    const html = `${productDocument({ skus: ["1001-1"] })}<div id="productPackInfo" data-module="od_product_pack_info"><div class="collapse-body"><h3>商品件重尺</h3><div class="offer-pack-info-list"><table><thead><tr><th class="field-value">重量(g)</th></tr></thead><tbody><tr><td class="field-value">590</td></tr></tbody></table></div></div></div>`;

    const captured = await parseCapturedProductDocument(
      "1688",
      "https://detail.1688.com/offer/1001.html",
      html,
      async () => ({ body: createPng(10, 10), mimeType: "image/png" }),
    );

    expect(captured.package).toEqual({ weightGrams: 590 });
  });

  test("rebuilds stored per-SKU packaging parameters from saved evidence", () => {
    const html = `<script>window.context={"result":{"data":{"productPackInfo":{"fields":{"pieceWeightScale":{"pieceWeightScaleInfo":[{"skuId":"1001-36","length":38,"width":28,"height":15,"volume":15960,"weight":750},{"skuId":"1001-43","length":38,"width":28,"height":15,"volume":15960,"weight":890}]}}}}}};</script>`;

    const rebuilt = rebuild1688PackageParameters({
      html,
      axes: [{
        code: "size",
        values: [{ valueId: "size-36", label: "36" }, { valueId: "size-43", label: "43" }],
      }],
      skus: [
        { sourceSkuId: "1001-36", enabled: true, selections: [{ axisCode: "size", valueId: "size-36" }], imageResourceIds: [] },
        { sourceSkuId: "1001-43", enabled: true, selections: [{ axisCode: "size", valueId: "size-43" }], imageResourceIds: [] },
      ],
    });

    // SKU 之间不一致时不生成商品级参数，但仍然逐 SKU 保存，并保留原有字段。
    expect(rebuilt?.package).toBeUndefined();
    expect(rebuilt?.skus.map((sku) => sku.package?.weightGrams)).toEqual([750, 890]);
    expect(rebuilt?.skus[1]).toMatchObject({
      imageResourceIds: [],
      package: { dimensionsCm: { length: 38, width: 28, height: 15 } },
    });
  });

  test("rebuilds a product-level package when every stored SKU agrees", () => {
    const html = `${productDocument({ skus: ["1001-1"] })}<div id="productPackInfo" data-module="od_product_pack_info"><table><thead><tr><th>重量(g)</th></tr></thead><tbody><tr><td>590</td></tr></tbody></table></div>`;

    expect(rebuild1688PackageParameters({
      html,
      axes: [],
      skus: [{ sourceSkuId: "1001-1", enabled: true, selections: [] }],
    })?.package).toEqual({ weightGrams: 590 });
    expect(rebuild1688PackageParameters({ html: "<html></html>", axes: [], skus: [] }))
      .toBeUndefined();
  });

  test("uses the original 1688 image URL instead of a resized derivative", () => {
    expect(original1688ImageUrl("https://cbu01.alicdn.com/img/ibank/item.jpg_100x100.jpg?x-oss-process=image%2Fresize&quality=80&keep=yes"))
      .toBe("https://cbu01.alicdn.com/img/ibank/item.jpg?keep=yes");
    expect(original1688ImageUrl("https://cbu01.alicdn.com/img/ibank/item.jpg_.webp"))
      .toBe("https://cbu01.alicdn.com/img/ibank/item.jpg");
    expect(original1688ImageUrl("https://cbu01.alicdn.com/img/ibank/item.jpg_sum.jpg"))
      .toBe("https://cbu01.alicdn.com/img/ibank/item.jpg");
  });

  test("connects when the protected source landing page has a real account marker", async () => {
    const page = {
      goto: vi.fn(async () => undefined),
      url: vi.fn(() => "https://work.1688.com/"),
      context: vi.fn(() => ({ cookies: vi.fn(async () => [{ name: "cookie2" }]) })),
      locator: vi.fn(() => ({
        innerText: vi.fn(async () => "1688 工作台"),
        count: vi.fn(async () => 0),
      })),
    } as unknown as Page;
    const context = {
      pages: vi.fn(() => [page]),
    } as unknown as BrowserContext;

    await expect(createSourceAdapters()["1688"].connect(context)).resolves.toBe("connected");
    expect(page.goto).toHaveBeenCalledWith("https://work.1688.com/", { waitUntil: "domcontentloaded" });
  });

  test("detects a protected connection in the background without waiting for user login", async () => {
    const page = {
      goto: vi.fn(async () => undefined),
      url: vi.fn(() => "https://login.1688.com/member/signin.htm"),
      bringToFront: vi.fn(async () => undefined),
      context: vi.fn(() => ({ cookies: vi.fn(async () => []) })),
      locator: vi.fn(() => ({ innerText: vi.fn(async () => "请登录"), count: vi.fn(async () => 0) })),
    } as unknown as Page;
    const context = { pages: vi.fn(() => [page]) } as unknown as BrowserContext;

    await expect(createSourceAdapters()["1688"].connect(context)).resolves.toBe("needs_login");
  });

  test("waits for user login only in a visible recovery window", async () => {
    const previousWait = process.env.COLLECTION_LOGIN_WAIT_MS;
    process.env.COLLECTION_LOGIN_WAIT_MS = "0";
    const page = {
      goto: vi.fn(async () => undefined),
      url: vi.fn(() => "https://login.1688.com/member/signin.htm"),
      bringToFront: vi.fn(async () => undefined),
      context: vi.fn(() => ({ cookies: vi.fn(async () => []) })),
      locator: vi.fn(() => ({ innerText: vi.fn(async () => "请登录"), count: vi.fn(async () => 0) })),
    } as unknown as Page;
    const context = { pages: vi.fn(() => [page]) } as unknown as BrowserContext;

    try {
      await expect(createSourceAdapters()["1688"].connect(context, { waitForLogin: true })).resolves.toBe("needs_login");
      expect(page.bringToFront).toHaveBeenCalledOnce();
    } finally {
      if (previousWait === undefined) delete process.env.COLLECTION_LOGIN_WAIT_MS;
      else process.env.COLLECTION_LOGIN_WAIT_MS = previousWait;
    }
  });

  test("keeps a visible recovery window open when a challenge appears after navigation", async () => {
    vi.useFakeTimers();
    const previousWait = process.env.COLLECTION_LOGIN_WAIT_MS;
    process.env.COLLECTION_LOGIN_WAIT_MS = "2000";
    const bodyText = vi.fn()
      .mockResolvedValueOnce("")
      .mockResolvedValue("亲，请拖动下方滑块完成验证\n通过验证以确保正常访问");
    const page = {
      goto: vi.fn(async () => undefined),
      url: vi.fn(() => "https://detail.1688.com/offer/1001.html"),
      title: vi.fn(async () => ""),
      bringToFront: vi.fn(async () => undefined),
      context: vi.fn(() => ({ cookies: vi.fn(async () => [{ name: "cookie2" }]) })),
      locator: vi.fn(() => ({ innerText: bodyText, count: vi.fn(async () => 0) })),
    } as unknown as Page;
    const context = { pages: vi.fn(() => [page]) } as unknown as BrowserContext;

    try {
      const recovery = createSourceAdapters()["1688"].connect(context, {
        waitForLogin: true,
        recoveryUrl: "https://detail.1688.com/offer/1001.html",
      });
      await vi.advanceTimersByTimeAsync(2_000);

      await expect(recovery).resolves.toBe("needs_login");
      expect(page.bringToFront).toHaveBeenCalledOnce();
    } finally {
      if (previousWait === undefined) delete process.env.COLLECTION_LOGIN_WAIT_MS;
      else process.env.COLLECTION_LOGIN_WAIT_MS = previousWait;
      vi.useRealTimers();
    }
  });

  test("maps the real 1688 SKU selector response without requiring a jewelry category", async () => {
    const structured = structured1688Product(
      {
        data: {
          skuSelectorBizModel: {
            skuProps: [
              {
                fid: 3216,
                prop: "颜色",
                value: [
                  { name: "米色", imageUrl: "https://img.example/beige.jpg" },
                  { name: "黑色", imageUrl: "https://img.example/black.jpg" },
                ],
              },
              { fid: 450, prop: "尺码", value: [{ name: "140" }] },
            ],
            originalSkuInfoMap: {
              "米色&gt;140": { skuId: 6088349956953, canBookCount: 66, price: "18.90" },
              "黑色&gt;140": { skuId: 6088349956954, canBookCount: 0, price: "19.90" },
            },
            skuSelectorModel: {
              mainImageList: [{ fullPathImageURI: "https://img.example/main.jpg" }],
            },
          },
        },
      },
      "儿童凉鞋 - 阿里巴巴",
      "参数\n产品类别\n沙滩鞋\n",
      [{ name: "品牌", value: "猪爸爸" }],
    );

    expect(structured).toMatchObject({
      title: "儿童凉鞋",
      category: "沙滩鞋",
      attributes: [
        { name: "产品类别", value: "沙滩鞋" },
        { name: "品牌", value: "猪爸爸" },
      ],
      variants: {
        axes: [
          expect.objectContaining({ code: "source-3216", name: "颜色" }),
          expect.objectContaining({ code: "source-450", name: "尺码" }),
        ],
        skus: [
          expect.objectContaining({
            sourceSkuId: "6088349956953",
            enabled: true,
            mediaCandidateIndexes: [1],
          }),
          expect.objectContaining({
            sourceSkuId: "6088349956954",
            enabled: false,
            mediaCandidateIndexes: [2],
          }),
        ],
      },
      offers: [{ amount: "18.90", currency: "CNY", executable: true }],
      images: expect.arrayContaining([
        expect.objectContaining({ url: "https://img.example/main.jpg", role: "main" }),
        expect.objectContaining({
          url: "https://img.example/beige.jpg",
          role: "sku",
          skcId: "3216-1",
        }),
        expect.objectContaining({
          url: "https://img.example/black.jpg",
          role: "sku",
          skcId: "3216-2",
        }),
      ]),
    });
    expect(structured).not.toHaveProperty("standardCategoryId");
  });

  test("maps the current 1688 detail response when its payload is nested JSON", () => {
    const structured = structured1688Product(
      {
        data: {
          data: JSON.stringify({
            skuSelectorBizModel: {
              skuProps: [{ fid: 1, prop: "颜色", value: [{ name: "黑色" }] }],
              originalSkuInfoMap: {
                黑色: { skuId: 1, canBookCount: 1, price: "10.00" },
              },
              skuSelectorModel: {
                mainImageList: [{ fullPathImageURI: "https://cbu01.alicdn.com/img/ibank/main.jpg" }],
              },
            },
          }),
        },
      },
      "1688 product - 阿里巴巴",
      "",
      [],
    );

    expect(structured).toMatchObject({
      title: "1688 product",
      variants: { skus: [{ sourceSkuId: "1", enabled: true }] },
      offers: [{ amount: "10.00", currency: "CNY", executable: true }],
      images: [{ url: "https://cbu01.alicdn.com/img/ibank/main.jpg", role: "main" }],
    });
  });

  test("maps SKU data embedded by the current 1688 product page", () => {
    const structured = structured1688Product(
      `<script>window.context={"skuModel":{"skuProps":[{"fid":3216,"prop":"颜色","value":[{"name":"黑色"}]}],"skuInfoMap":{"黑色":{"skuId":6064155832907,"canBookCount":998,"price":"25.00"}}}}</script>`,
      "1688 product - 阿里巴巴",
      "",
      [],
    );

    expect(structured).toMatchObject({
      title: "1688 product",
      variants: {
        axes: [expect.objectContaining({ code: "source-3216", name: "颜色" })],
        skus: [{ sourceSkuId: "6064155832907", enabled: true }],
      },
      offers: [{ amount: "25.00", currency: "CNY", executable: true }],
    });
  });

  test("preserves each 1688 attribute table label with its adjacent value", async () => {
    const row = (values: string[]) => ({
      querySelectorAll: () => values.map((textContent) => ({ textContent })),
    });
    const page = {
      goto: vi.fn(async () => undefined),
      waitForResponse: vi.fn(async () => undefined),
      url: vi.fn(() => "https://detail.1688.com/offer/1001.html"),
      title: vi.fn(async () => "1688 product - 阿里巴巴"),
      content: vi.fn(async () => `<script>window.context={"skuModel":{"skuProps":[],"skuInfoMap":{}}}</script>`),
      locator: vi.fn((selector: string) => selector === "table tr"
        ? { evaluateAll: vi.fn(async (callback) => callback([
          row(["鞋面材质", "PU", "鞋底材质", "橡胶"]),
          row(["风格", "复古", "颜色", "米白色"]),
        ])) }
        : { innerText: vi.fn(async () => "") }),
      request: { get: vi.fn() },
      close: vi.fn(async () => undefined),
    } as unknown as Page;
    const context = { newPage: vi.fn(async () => page) } as unknown as BrowserContext;

    const captured = await createSourceAdapters()["1688"].captureProduct(
      context,
      "https://detail.1688.com/offer/1001.html",
    );

    expect(captured.attributes).toEqual([
      { name: "鞋面材质", value: "PU" },
      { name: "鞋底材质", value: "橡胶" },
      { name: "风格", value: "复古" },
      { name: "颜色", value: "米白色" },
    ]);
  });

  test("prefers the official 1688 leaf category over the seller-filled product category", () => {
    const structured = structured1688Product(
      {
        data: {
          skuSelectorBizModel: {
            skuProps: [{ fid: 3216, prop: "颜色", value: [{ name: "黑色" }] }],
            originalSkuInfoMap: { 黑色: { skuId: 1, canBookCount: 1, price: "25.00" } },
            leafCategoryId: 201557412,
            leafCategoryName: "厚底拖鞋",
            skuSelectorModel: { mainImageList: [{ fullPathImageURI: "https://img.example/main.jpg" }] },
          },
        },
      },
      "厚底拖鞋 - 阿里巴巴",
      "",
      [{ name: "产品类别", value: "一字型" }],
    );

    expect(structured).toMatchObject({
      category: "厚底拖鞋",
      attributes: [{ name: "产品类别", value: "一字型" }],
    });

    // 官方类目不能冒充卖家填写的「产品类别」属性。
    const withoutSellerCategory = structured1688Product(
      {
        data: {
          skuSelectorBizModel: {
            skuProps: [{ fid: 3216, prop: "颜色", value: [{ name: "黑色" }] }],
            originalSkuInfoMap: { 黑色: { skuId: 1, canBookCount: 1, price: "25.00" } },
            leafCategoryName: "厚底拖鞋",
            skuSelectorModel: { mainImageList: [{ fullPathImageURI: "https://img.example/main.jpg" }] },
          },
        },
      },
      "厚底拖鞋 - 阿里巴巴",
      "",
      [],
    );
    expect(withoutSellerCategory).toMatchObject({ category: "厚底拖鞋", attributes: [] });
  });

  test("keeps the 1688 source category found in the page when SKU data came from a response", async () => {
    const skuModel = {
      skuProps: [{ fid: 3216, prop: "颜色", value: [{ name: "黑色" }] }],
      originalSkuInfoMap: {
        黑色: { skuId: 1, canBookCount: 1, price: "25.00" },
      },
      skuSelectorModel: {
        mainImageList: [{ fullPathImageURI: "https://img.example/main.jpg" }],
      },
    };
    const html = `
      <div id="productAttributes"><table><tr><td>产品类别</td><td>厚底凉鞋</td></tr></table></div>
      <script>window.context=${JSON.stringify({ skuModel })}</script>
    `;
    const page = {
      goto: vi.fn(async () => undefined),
      waitForResponse: vi.fn(async () => ({
        json: vi.fn(async () => ({ data: { skuSelectorBizModel: skuModel } })),
      })),
      url: vi.fn(() => "https://detail.1688.com/offer/1001.html"),
      title: vi.fn(async () => "厚底凉鞋 - 阿里巴巴"),
      content: vi.fn(async () => html),
      locator: vi.fn((selector: string) => selector === "table tr"
        ? { evaluateAll: vi.fn(async () => []) }
        : { innerText: vi.fn(async () => "") }),
      request: {
        get: vi.fn(async () => ({
          ok: () => true,
          headers: () => ({ "content-type": "image/png" }),
          body: async () => fixtureImage,
        })),
      },
      close: vi.fn(async () => undefined),
    } as unknown as Page;
    const context = { newPage: vi.fn(async () => page) } as unknown as BrowserContext;

    const captured = await createSourceAdapters()["1688"].captureProduct(
      context,
      "https://detail.1688.com/offer/1001.html",
    );

    expect(captured.sourceCategory).toEqual({
      name: "厚底凉鞋",
      path: ["厚底凉鞋"],
    });
  });

  test("loads 1688 detail images after retrying a page navigation timeout", async () => {
    const detailResponse = `var offer_details={"content":"<img src=\\"https://cbu01.alicdn.com/img/ibank/detail.jpg_.webp\\"/>"}`;
    const page = {
      goto: vi.fn(async () => undefined).mockRejectedValueOnce(new Error("page.goto: Timeout 30000ms exceeded.")),
      waitForResponse: vi.fn(async () => undefined),
      url: vi.fn(() => "https://detail.1688.com/offer/1001.html"),
      title: vi.fn(async () => "1688 product - 阿里巴巴"),
      content: vi.fn(async () => `<script>window.context={"skuModel":{"skuProps":[],"skuInfoMap":{}},"description":{"fields":{"detailUrl":"https://itemcdn.tmall.com/detail"}}}</script>`),
      locator: vi.fn(() => ({ innerText: vi.fn(async () => "") })),
      request: {
        get: vi.fn(async (url: string): Promise<{ ok: () => boolean; text?: () => Promise<string>; headers?: () => Record<string, string>; body?: () => Promise<Uint8Array> }> => url.endsWith("/detail")
          ? { ok: () => true, text: async () => detailResponse }
          : { ok: () => true, headers: () => ({ "content-type": "image/png" }), body: async () => fixtureImage }),
      },
      close: vi.fn(async () => undefined),
    } as unknown as Page;
    const context = { newPage: vi.fn(async () => page) } as unknown as BrowserContext;

    const captured = await createSourceAdapters()["1688"].captureProduct(
      context,
      "https://detail.1688.com/offer/1001.html",
    );

    expect(captured.mediaCandidates).toEqual([
      expect.objectContaining({ url: "https://cbu01.alicdn.com/img/ibank/detail.jpg", role: "detail" }),
    ]);
    expect(page.goto).toHaveBeenCalledTimes(2);
  });

  test("keeps SKU image indexes when a 1688 gallery repeats the SKU image URLs", async () => {
    const html = `<script>window.context={"skuModel":{"skuProps":[{"fid":3216,"prop":"颜色","value":[{"name":"黑色","imageUrl":"https://cbu01.alicdn.com/img/ibank/black.jpg"},{"name":"白色","imageUrl":"https://cbu01.alicdn.com/img/ibank/white.jpg"}]}],"skuInfoMap":{"黑色":{"skuId":1,"canBookCount":1,"price":"10.00"},"白色":{"skuId":2,"canBookCount":1,"price":"10.00"}},"imageList":[{"fullPathImageURI":"https://cbu01.alicdn.com/img/ibank/main.jpg"},{"fullPathImageURI":"https://cbu01.alicdn.com/img/ibank/black.jpg"},{"fullPathImageURI":"https://cbu01.alicdn.com/img/ibank/white.jpg"}]}}</script>`;
    const get = vi.fn(async () => ({
      ok: () => true,
      headers: () => ({ "content-type": "image/png" }),
      body: async () => fixtureImage,
    }));
    const page = {
      goto: vi.fn(async () => undefined),
      waitForResponse: vi.fn(async () => undefined),
      url: vi.fn(() => "https://detail.1688.com/offer/1001.html"),
      title: vi.fn(async () => "1688 product - 阿里巴巴"),
      content: vi.fn(async () => html),
      locator: vi.fn(() => ({ innerText: vi.fn(async () => "") })),
      request: { get },
      close: vi.fn(async () => undefined),
    } as unknown as Page;
    const context = { newPage: vi.fn(async () => page) } as unknown as BrowserContext;

    const captured = await createSourceAdapters()["1688"].captureProduct(
      context,
      "https://detail.1688.com/offer/1001.html",
    );

    const urlsBySku = new Map(captured.variants.skus.map((sku) => [
      sku.sourceSkuId,
      (sku.mediaCandidateIndexes ?? []).map((index) => captured.mediaCandidates[index]?.url),
    ]));
    expect(urlsBySku.get("1")).toEqual(["https://cbu01.alicdn.com/img/ibank/black.jpg"]);
    expect(urlsBySku.get("2")).toEqual(["https://cbu01.alicdn.com/img/ibank/white.jpg"]);
    expect(get).toHaveBeenCalledTimes(3);
  });

  test("downloads a product video declared in the real 1688 page context", async () => {
    const html = `
      <script data-collection-product>
        {"title":"1688 video product","variants":{"axes":[],"skus":[{"sourceSkuId":"sku-1","enabled":true,"selections":[]}]},"images":[{"url":"https://img.example/main.jpg","role":"main"}]}
      </script>
      <script>
        window.context={"gallery":{"video":{"videoUrl":"https:\\/\\/cloud.video.taobao.com\\/play\\/product.mp4"}}};
      </script>`;
    const loadedUrls: string[] = [];

    const captured = await parseCapturedProductDocument(
      "1688",
      "https://detail.1688.com/offer/1001.html",
      html,
      async (url) => {
        loadedUrls.push(url);
        return url.endsWith(".mp4")
          ? { body: mp4Fixture, mimeType: "video/mp4" }
          : { body: fixtureImage, mimeType: "image/png" };
      },
    );

    expect(loadedUrls).toEqual([
      "https://img.example/main.jpg",
      "https://cloud.video.taobao.com/play/product.mp4",
    ]);
    expect(captured.videoCandidates).toEqual([
      expect.objectContaining({
        url: "https://cloud.video.taobao.com/play/product.mp4",
        mimeType: "video/mp4",
      }),
    ]);
  });

  test("does not treat 1688 SVG page controls as product media", async () => {
    const html = `
      <h1>1688 product</h1>
      <img src="https://img.alicdn.com/icons/navigation.svg">
      <div id="gallery"><img src="https://cbu01.alicdn.com/img/ibank/product.jpg_.webp"></div>
      <button data-collection-sku data-sku-id="1688-sku-1" data-enabled="true"></button>`;
    const loadedUrls: string[] = [];

    const captured = await parseCapturedProductDocument(
      "1688",
      "https://detail.1688.com/offer/1044263996932.html",
      html,
      async (url) => {
        loadedUrls.push(url);
        if (url.endsWith(".svg")) {
          throw new Error("The original media has an unsupported content type.");
        }
        return { body: fixtureImage, mimeType: "image/png" };
      },
    );

    expect(loadedUrls).toEqual(["https://cbu01.alicdn.com/img/ibank/product.jpg"]);
    expect(captured.mediaCandidates).toEqual([
      expect.objectContaining({
        url: "https://cbu01.alicdn.com/img/ibank/product.jpg",
        role: "main",
      }),
    ]);
  });

  test("downloads 1688 images only from the gallery, SKU model, and product description", async () => {
    const html = `
      <h1>1688 product</h1>
      <div id="gallery"><img src="https://cbu01.alicdn.com/img/ibank/main.jpg_.webp"></div>
      <div id="skuSelection"><img src="https://cbu01.alicdn.com/img/ibank/sku-thumb.jpg_sum.jpg"></div>
      <div id="description"><img src="https://cbu01.alicdn.com/img/ibank/detail.jpg_.webp"></div>
      <img src="https://cbu01.alicdn.com/img/ibank/recommendation.jpg_.webp">
      <button data-collection-sku data-sku-id="1688-sku-1" data-enabled="true"></button>`;
    const loadedUrls: string[] = [];

    const captured = await parseCapturedProductDocument(
      "1688",
      "https://detail.1688.com/offer/1044263996932.html",
      html,
      async (url) => {
        loadedUrls.push(url);
        return { body: fixtureImage, mimeType: "image/png" };
      },
    );

    expect(loadedUrls).toEqual([
      "https://cbu01.alicdn.com/img/ibank/main.jpg",
      "https://cbu01.alicdn.com/img/ibank/detail.jpg",
    ]);
    expect(captured.mediaCandidates.map(({ role }) => role)).toEqual(["main", "detail"]);
  });

  test("discovers direct 1688 product URLs and a next page from the real offer-list response shape", () => {
    expect(structured1688OfferList(`mtopjsonp1(${JSON.stringify({
      data: {
        content: JSON.stringify({
          offerCount: 61,
          offerList: [
            { id: "1036503148946", title: "儿童凉鞋" },
            { id: 1051805874474, title: "儿童沙滩鞋" },
            { id: "not-a-product" },
          ],
        }),
      },
    })});`)).toEqual({
      productUrls: [
        "https://detail.1688.com/offer/1036503148946.html",
        "https://detail.1688.com/offer/1051805874474.html",
      ],
      total: 61,
    });
  });

  test("uses the 1688 pager to resume a persisted offer-list cursor", async () => {
    let currentUrl = "about:blank";
    const response = (id: string, offerCount: number) => ({
      text: vi.fn(async () => JSON.stringify({
        data: { content: { offerCount, offerList: [{ id }] } },
      })),
    });
    const firstPage = response("1001", 61);
    const secondPage = response("1002", 61);
    const next = { waitFor: vi.fn(async () => undefined), click: vi.fn(async () => undefined) };
    const page = {
      goto: vi.fn(async (url: string) => { currentUrl = url; }),
      waitForResponse: vi.fn()
        .mockResolvedValueOnce(firstPage)
        .mockResolvedValueOnce(secondPage),
      url: vi.fn(() => currentUrl),
      locator: vi.fn(() => ({ innerText: vi.fn(async () => "") })),
      getByRole: vi.fn(() => next),
      close: vi.fn(async () => undefined),
    };
    const context = { newPage: vi.fn(async () => page) } as unknown as BrowserContext;

    await expect(createSourceAdapters()["1688"].discoverProducts(
      context,
      "https://shop.example.1688.com/page/offerlist.htm",
      "https://shop.example.1688.com/page/offerlist.htm?collectionPage=2",
    )).resolves.toEqual({
      productUrls: ["https://detail.1688.com/offer/1002.html"],
      nextCursor: "https://shop.example.1688.com/page/offerlist.htm?collectionPage=3",
    });
    expect(page.goto).toHaveBeenCalledWith(
      "https://shop.example.1688.com/page/offerlist.htm",
      { waitUntil: "domcontentloaded" },
    );
    expect(next.click).toHaveBeenCalledOnce();
  });

  test.each([
    ["1688", "https://detail.1688.com/offer/1001.html", "1688-sku-1", "CNY"],
    ["shein", "https://us.shein.com/Alloy-Necklace-p-2002.html", "shein-sku-1", "USD"],
    ["aliexpress", "https://www.aliexpress.com/item/3003.html", "aliexpress-sku-1", "USD"],
  ] as const)(
    "%s fixture produces the source-independent capture contract",
    async (platform, url, sku, currency) => {
      const html = await readFixture(platform);
      const captured = await parseCapturedProductDocument(
        platform,
        url,
        html,
        async () => ({ body: fixtureImage, mimeType: "image/png" }),
      );

      expect(captured).toMatchObject({
        productId: expect.any(String),
        standardCategoryId: "adult-fashion-jewelry.necklace",
        variants: {
          skus: expect.arrayContaining([
            expect.objectContaining({ sourceSkuId: sku }),
          ]),
        },
        priceCandidates: expect.arrayContaining([
          expect.objectContaining({ currency }),
        ]),
        mediaCandidates: expect.arrayContaining([
          expect.objectContaining({ role: "main" }),
        ]),
      });
      expect(captured.rawEvidence).toEqual(new TextEncoder().encode(html));
      expect(captured.rawEvidenceKind).toBe("html");
      expect(captured.mediaCandidates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ width: 1400, height: 1400 }),
        ]),
      );
      expect("targetPlatform" in captured).toBe(false);
    },
  );

  test("does not guess SKU identities from an AggregateOffer", async () => {
    const html = `
      <script type="application/ld+json">
        {"@type":"Product","name":"Alloy Necklace","image":"https://img.example/main.jpg",
         "offers":{"@type":"AggregateOffer","highPrice":"9.00","priceCurrency":"USD"}}
      </script>`;

    const captured = await parseCapturedProductDocument(
      "shein",
      "https://us.shein.com/Alloy-Necklace-p-2002.html",
      html,
      async () => ({ body: fixtureImage, mimeType: "image/png" }),
    );

    expect(captured.variants.skus).toEqual([]);
    expect(captured.priceCandidates).toEqual([]);
  });

  test("downloads every JSON-LD image and video and preserves the product SKC", async () => {
    const html = `
      <script type="application/ld+json">
        {"@type":"Product","name":"SKC necklace","sku":"skc-blue",
         "image":["https://img.example/one.jpg","https://img.example/two.jpg"],
         "video":{"contentUrl":"https://video.example/blue.mp4"}}
      </script>`;
    const loadedUrls: string[] = [];
    const captured = await parseCapturedProductDocument(
      "shein",
      "https://us.shein.com/SKC-Necklace-p-2002.html",
      html,
      async (url) => {
        loadedUrls.push(url);
        return url.includes("video")
          ? { body: mp4Fixture, mimeType: "video/mp4" }
          : { body: fixtureImage, mimeType: "image/png" };
      },
    );

    expect(loadedUrls).toEqual([
      "https://img.example/one.jpg",
      "https://img.example/two.jpg",
      "https://video.example/blue.mp4",
    ]);
    expect(captured.mediaCandidates).toHaveLength(2);
    expect(captured.mediaCandidates.every((media) => media.skcId === "skc-blue")).toBe(true);
    expect(captured.videoCandidates).toEqual([expect.objectContaining({
      url: "https://video.example/blue.mp4",
      skcId: "skc-blue",
      mimeType: "video/mp4",
    })]);
  });

  test("does not invent price, currency, stock, or discount facts missing from JSON-LD", async () => {
    const html = `
      <script type="application/ld+json">
        {"@type":"Product","name":"Alloy Necklace","image":"https://img.example/main.jpg",
         "offers":{"@type":"Offer","sku":"unknown-sku"}}
      </script>`;

    const captured = await parseCapturedProductDocument(
      "shein",
      "https://us.shein.com/Alloy-Necklace-p-2002.html",
      html,
      async () => ({ body: fixtureImage, mimeType: "image/png" }),
    );

    expect(captured.priceCandidates).toEqual([]);
    expect(captured.variants.skus).toEqual([]);
  });

  test("parses the sanitized DOM fallback without guessing unavailable fields", async () => {
    const html = await readFile(
      join(import.meta.dirname, "fixtures", "dom-fallback-product.html"),
      "utf8",
    );
    const captured = await parseCapturedProductDocument(
      "shein",
      "https://us.shein.com/DOM-Necklace-p-2002.html",
      html,
      async () => ({ body: fixtureImage, mimeType: "image/png" }),
    );

    expect(captured).toMatchObject({
      title: { text: "DOM fallback alloy necklace" },
      standardCategoryId: "adult-fashion-jewelry.necklace",
      variants: { skus: [{ sourceSkuId: "dom-sku-1", enabled: true }] },
      priceCandidates: [{ amount: "5.40", currency: "EUR", executable: true }],
      attributes: [{ name: "Material", value: "Alloy" }],
    });
    expect(captured.priceCandidates[0]).not.toHaveProperty("discounted");
  });

  test("creates and closes an independent page for each concurrent product capture", async () => {
    const html = await readFixture("1688");
    const pages: Array<{ close: ReturnType<typeof vi.fn> }> = [];
    const context = {
      newPage: vi.fn(async () => {
        let currentUrl = "about:blank";
        const page = {
          goto: vi.fn(async (url: string) => { currentUrl = url; }),
          waitForResponse: vi.fn(async () => undefined),
          url: vi.fn(() => currentUrl),
          content: vi.fn(async () => html),
          locator: vi.fn(() => ({ innerText: vi.fn(async () => "") })),
          request: {
            get: vi.fn(async () => ({
              ok: () => true,
              status: () => 200,
              headers: () => ({ "content-type": "image/png" }),
              body: async () => fixtureImage,
            })),
          },
          close: vi.fn(async () => undefined),
        };
        pages.push(page);
        return page as unknown as Page;
      }),
    } as unknown as BrowserContext;
    const adapter = createSourceAdapters()["1688"];

    await Promise.all([
      adapter.captureProduct(context, "https://detail.1688.com/offer/1001.html"),
      adapter.captureProduct(context, "https://detail.1688.com/offer/1002.html"),
      adapter.captureProduct(context, "https://detail.1688.com/offer/1003.html"),
    ]);

    expect(context.newPage).toHaveBeenCalledTimes(3);
    expect(pages).toHaveLength(3);
    expect(pages.every((page) => page.close.mock.calls.length === 1)).toBe(true);
  });

  test("rejects mismatched declared media MIME types", async () => {
    const html = await readFixture("shein");
    await expect(parseCapturedProductDocument(
      "shein",
      "https://us.shein.com/Alloy-Necklace-p-2002.html",
      html,
      async () => ({ body: fixtureImage, mimeType: "image/jpeg" }),
    )).rejects.toThrow("does not match its declared MIME type");
  });

  test("does not follow a next link outside the authorized list path", async () => {
    let currentUrl = "about:blank";
    const page = {
      goto: vi.fn(async (url: string) => { currentUrl = url; }),
      url: vi.fn(() => currentUrl),
      locator: vi.fn((selector: string) => {
        if (selector === "body") return { innerText: vi.fn(async () => "") };
        if (selector === "a[href]") {
          return { evaluateAll: vi.fn(async () => ["https://us.shein.com/Necklace-p-2002.html"]) };
        }
        return {
          first: vi.fn(async () => ({
            count: vi.fn(async () => 1),
            getAttribute: vi.fn(async () => "?search=necklace"),
          })),
        };
      }),
      close: vi.fn(async () => undefined),
    };
    const context = { newPage: vi.fn(async () => page) } as unknown as BrowserContext;

    const result = await createSourceAdapters().shein.discoverProducts(
      context,
      "https://us.shein.com/Women-Jewelry-c-3634.html",
    );

    expect(result.productUrls).toEqual(["https://us.shein.com/Necklace-p-2002.html"]);
    expect(result.nextCursor).toBeUndefined();
    expect(page.close).toHaveBeenCalledOnce();
  });

  test("stops list discovery when 1688 redirects an authorized list to login", async () => {
    const page = {
      goto: vi.fn(async () => undefined),
      waitForResponse: vi.fn(async () => undefined),
      url: vi.fn(() => "https://login.taobao.com/havanaone/login/login.htm"),
      locator: vi.fn((selector: string) =>
        selector === "body"
          ? { innerText: vi.fn(async () => "请登录后继续") }
          : { evaluateAll: vi.fn() },
      ),
      close: vi.fn(async () => undefined),
    };
    const context = { newPage: vi.fn(async () => page) } as unknown as BrowserContext;

    await expect(createSourceAdapters()["1688"].discoverProducts(
      context,
      "https://shop1469181840644.1688.com/page/offerlist.htm",
    )).rejects.toBeInstanceOf(SourceLoginRequiredError);
    expect(page.close).toHaveBeenCalledOnce();
  });

  test("treats a 1688 captcha interception as visible recovery work", async () => {
    const sourceUrl = "https://shop1469181840644.1688.com/page/offerlist.htm";
    const bodyText = vi.fn()
      .mockResolvedValueOnce("")
      .mockResolvedValue("亲，请拖动下方滑块完成验证\n通过验证以确保正常访问");
    const page = {
      goto: vi.fn(async () => undefined),
      waitForResponse: vi.fn(async () => undefined),
      url: vi.fn(() => sourceUrl),
      title: vi.fn(async () => ""),
      locator: vi.fn((selector: string) =>
        selector === "body"
          ? { innerText: bodyText }
          : { evaluateAll: vi.fn() },
      ),
      close: vi.fn(async () => undefined),
    };
    const context = { newPage: vi.fn(async () => page) } as unknown as BrowserContext;

    await expect(createSourceAdapters()["1688"].discoverProducts(
      context,
      sourceUrl,
    )).rejects.toMatchObject({
      platform: "1688",
      recoveryUrl: sourceUrl,
    });
    expect(page.close).toHaveBeenCalledOnce();
  });
});

function readFixture(platform: SourcePlatform) {
  return readFile(join(import.meta.dirname, "fixtures", `${platform}-product.html`), "utf8");
}

function productDocument({ skus }: { skus: string[] }): string {
  return `<script type="application/ld+json">${JSON.stringify({
    "@type": "Product",
    name: "包装参数商品",
    image: ["https://img.example/main.png"],
    offers: skus.map((sku) => ({
      "@type": "Offer",
      sku,
      price: "19.00",
      priceCurrency: "CNY",
      availability: "https://schema.org/InStock",
    })),
  })}</script>`;
}

const fixtureImage = createPng(1400, 1400);
const mp4Fixture = new Uint8Array([
  0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
]);
