import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type { Page } from "playwright-core";
import { createShopmellProductWriter, fillShopmellProductForm, prepareShopmellCreationData } from "../src/shopmell-product-creation.js";
import { parseOrderItemSpec } from "../src/shopmell-product-matcher.js";

const spu = "895361350712";
const offer = {
  sourceProductId: "source",
  archived: false,
  source: { platform: "1688", productId: spu, canonicalUrl: `https://detail.1688.com/offer/${spu}.html` },
  title: { text: "女鞋" },
  purchasePrice: { money: { currency: "CNY", amount: "34.00" } },
  package: { weightGrams: 290, dimensionsCm: { length: 23, width: 16, height: 10 } },
  resources: [
    { resourceId: "main", resourceRef: "main", kind: "image", role: "main", mimeType: "image/jpeg" },
    { resourceId: "red", resourceRef: "red", kind: "image", role: "sku", mimeType: "image/jpeg" },
  ],
  variants: {
    axes: [
      { code: "p1", name: "颜色", values: [{ valueId: "black", label: "黑色" }, { valueId: "red", label: "酒红色" }] },
      { code: "p2", name: "尺码", values: [{ valueId: "36", label: "36码" }, { valueId: "38", label: "38" }] },
    ],
    skus: [
      { enabled: true, selections: [{ axisCode: "p1", valueId: "black" }, { axisCode: "p2", valueId: "36" }], imageResourceIds: [] },
      { enabled: true, selections: [{ axisCode: "p1", valueId: "red" }, { axisCode: "p2", valueId: "38" }], imageResourceIds: ["red"], package: { weightGrams: 310 } },
      { enabled: false, selections: [{ axisCode: "p1", valueId: "red" }, { axisCode: "p2", valueId: "36" }], imageResourceIds: ["red"] },
    ],
  },
};
const readImage = vi.fn(async ({ resourceRef }: { resourceRef: string }) => ({
  name: `${resourceRef}.jpg`, mimeType: "image/jpeg", buffer: Buffer.from("image"),
}));
const translate = vi.fn(async () => "Women's shoes");

test("keeps only actual enabled combinations, uses real prices and maps image and package data", async () => {
  const order = parseOrderItemSpec(`${spu} - Black-CN36`)!;
  const product = await prepareShopmellCreationData(offer, order, readImage, translate);
  expect(product).toMatchObject({
    spu,
    costPrice: 34,
    englishTitle: "Women's shoes",
    mainImage: { name: "main.jpg" },
    skus: [
      { color: "黑色", size: "36", weight: 0.29, length: 23, width: 16, height: 10 },
      { color: "酒红色", size: "38", imageRef: "red", weight: 0.31, length: 23, width: 16, height: 10 },
    ],
  });
  expect([...product.skuImages.keys()]).toEqual(["red"]);
});

test("does not prepare a product when the ordered size is absent", async () => {
  const order = parseOrderItemSpec(`${spu} - Black-CN41`)!;
  await expect(prepareShopmellCreationData(offer, order, readImage, translate)).rejects.toThrow("未唯一包含");
});

test.each(["collected", "fallback", "ambiguous", "inexact"] as const)("resolves the %s purchase price", async (scenario) => {
  const selectionRecord = (productCode: string, supplierProductUrl: string, supplierPriceCny: number, decision = "selected") => ({
    decision, input: { productCode, supplierProductUrl, supplierPriceCny },
  });
  const canon = offer.source.canonicalUrl;
  const exact = selectionRecord(spu, `${canon}?spm=tracking`, 61);
  const selectionMatches = [
    selectionRecord(`${spu}5`, canon, 10),
    selectionRecord(spu, canon.replace(spu, "123456"), 20),
    selectionRecord(spu, canon.replace("detail.1688.com", "example.com"), 30),
    selectionRecord(spu, canon, 40, "rejected"),
    ...(scenario === "inexact" ? [] : [exact]),
    ...(scenario === "ambiguous" ? [selectionRecord(spu, canon, 65)] : []),
  ];
  const read = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.hostname === "selection.test") {
      expect(url.searchParams.get("productCode")).toBe(spu);
      return Response.json({ items: selectionMatches, page: { total: selectionMatches.length } });
    }
    if (url.pathname.endsWith("/assets")) return new Response("image");
    if (url.pathname.endsWith("/shared-products")) return Response.json({ items: [{ sourceProductId: "source" }] });
    return Response.json({ ...offer, title: { text: "Women's shoes" }, purchasePrice: scenario === "collected" ? offer.purchasePrice : null });
  });
  vi.stubGlobal("fetch", read);
  try {
    const writer = createShopmellProductWriter(tmpdir(), {
      COLLECTION_SERVICE_URL: "https://collection.test", COLLECTION_SERVICE_TOKEN: "collection-test",
      SELECTION_SERVICE_URL: "https://selection.test", SELECTION_SERVICE_TOKEN: "selection-test",
    });
    const result = writer.prepare(parseOrderItemSpec(`${spu} - Black-CN36`)!);
    if (scenario === "ambiguous" || scenario === "inexact") {
      await expect(result).rejects.toThrow("唯一已入选商品供货价");
    } else {
      await expect(result).resolves.toMatchObject({ costPrice: scenario === "collected" ? 34 : 61 });
    }
    expect(read.mock.calls.filter(([url]) => String(url).startsWith("https://selection.test"))).toHaveLength(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each(["wrongpage", "403"] as const)("checks the saved backup only if the primary is confirmed unavailable (%s)", async (status) => {
  const canon = offer.source.canonicalUrl;
  const unavailable = "https://detail.1688.com/offer/123456.html";
  const backup = "https://detail.1688.com/offer/654321.html";
  const probes: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.hostname === "detail.1688.com") {
      probes.push(input);
      if (input === canon) return status === "wrongpage"
        ? new Response(null, { status: 302, headers: { location: "http://page.1688.com/shtml/static/wrongpage.html" } })
        : new Response(null, { status: 403 });
      return new Response(null, { status: input === unavailable ? 410 : 200 });
    }
    if (url.hostname === "selection.test") return Response.json({ items: [{
      decision: "selected", input: { productCode: spu, supplierProductUrl: canon, supplierPriceCny: 61 },
      backupSupplierProductUrls: ["https://example.com/offer/654321.html", unavailable, backup],
    }], page: { total: 1 } });
    if (url.pathname.endsWith("/assets")) {
      const ref = url.searchParams.get("ref");
      return new Response(ref, { status: ref === "main" || ref === "red" ? 404 : 200 });
    }
    if (url.pathname.endsWith("/shared-products")) return Response.json({ items: [{ sourceProductId: "source" }] });
    return Response.json({ ...offer, title: { text: "Collected boots" }, resources: [...offer.resources,
      { resourceId: "gallery", resourceRef: "gallery", kind: "image", role: "gallery", mimeType: "image/jpeg" },
    ] });
  }));
  try {
    const writer = createShopmellProductWriter(tmpdir(), {
      COLLECTION_SERVICE_URL: "https://collection.test", COLLECTION_SERVICE_TOKEN: "collection-test",
      SELECTION_SERVICE_URL: "https://selection.test", SELECTION_SERVICE_TOKEN: "selection-test",
    });
    const data = await writer.prepare(parseOrderItemSpec(`${spu} - Black-CN36`)!);
    expect(data).toMatchObject({ spu, title: "Collected boots", costPrice: 34,
      url: status === "wrongpage" ? backup : canon, mainImage: { name: "gallery.jpg" }, skuImages: new Map(),
    });
    expect(probes).toEqual(status === "wrongpage" ? [canon, unavailable, backup] : [canon]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("persists the no-duplicate guard across product writer instances", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shopmell-product-creation-"));
  try {
    const writer = createShopmellProductWriter(dir);
    const restarted = createShopmellProductWriter(dir);
    await writer.reserve(spu);
    await expect(restarted.reserve(spu)).rejects.toThrow("上次创建结果尚未确认");
    await restarted.confirm(spu);
    await expect(writer.reserve(spu)).resolves.toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("recognizes the selected image counter together with thumbnail controls", async () => {
  const product = await prepareShopmellCreationData(offer, parseOrderItemSpec(`${spu} - Black-CN36`)!, readImage, translate);
  product.mainImage.buffer = Buffer.from("different main image");
  let imageUri = "";
  let selected = "";
  const added = vi.fn();
  const remove = vi.fn(async () => { selected = ""; });
  const matchSelection = (pattern: RegExp) => ({ waitFor: async () => {
    expect(pattern.test("已选择: 1 / 1 SHOPMELL 移除")).toBe(true);
    expect(pattern.test("已选择: 0 / 1")).toBe(false);
  } });
  const click = async () => undefined;
  const dialog = {
    locator: (selector: string) => selector === ".tip" ? {
      filter: ({ hasText }: { hasText: RegExp }) => matchSelection(hasText),
    } : { setInputFiles: async (image: { name: string }) => {
      expect(selected).toBe("");
      selected = image.name;
      added(image.name);
    } },
    getByText: matchSelection,
    getByRole: (_role: string, options: { name: string }) => ({
      click: options.name === "移除" ? remove : async () => { imageUri = selected; },
    }),
    waitFor: async () => undefined,
  };
  const form = {
    waitFor: async () => undefined,
    evaluate: async (_callback: unknown, input?: unknown) => input ? "" : imageUri,
    locator: () => ({ filter: () => ({ getByRole: () => ({ click: async () => { selected = imageUri; } }) }) }),
  };
  const page = {
    goto: async () => undefined,
    getByRole: () => dialog,
    locator: (selector: string) => selector.startsWith("form") ? form : { filter: () => ({ click }) },
  } as unknown as Page;
  await expect(fillShopmellProductForm(page, product)).resolves.toBeUndefined();
  expect(added.mock.calls).toEqual([["red.jpg"], ["main.jpg"]]);
  expect(remove).toHaveBeenCalledTimes(1);
});

test.each(["32", "48"])("accepts size %s before creation using the same binding rules", async (size) => {
  const order = parseOrderItemSpec(`${spu} - Black-CN${size}`)!;
  const product = await prepareShopmellCreationData(offer, order, readImage, translate);
  expect(product.skus.map(({ size }) => size)).toEqual(["36", "38"]);
});

test("fails fast in fillShopmellProductForm when spec options are missing without uploading images", async () => {
  const product = await prepareShopmellCreationData(offer, parseOrderItemSpec(`${spu} - Black-CN36`)!, readImage, translate);
  const setInputFiles = vi.fn(async () => undefined);
  const dialog = {
    locator: () => ({ setInputFiles }),
  };
  const form = {
    waitFor: async () => undefined,
    evaluate: async (callback: (node: unknown, arg: unknown) => Promise<string>, input: unknown) => {
      const fakeComponent = {
        formData: { isPod: 0, inventories: [] },
        specList: [
          { value: "颜色", listLeaf: [{ id: 1, name: "黑色" }] }, // missing 酒红色
          { value: "尺寸", listLeaf: [{ id: 10, name: "36" }, { id: 11, name: "38" }] },
        ],
        goodsVariantList: async () => true,
        handler: () => undefined,
      };
      const fakeNode = { closest: () => ({ __vue__: fakeComponent }) };
      return callback(fakeNode, input);
    },
  };
  const page = {
    goto: async () => undefined,
    getByRole: () => dialog,
    locator: (selector: string) => selector.startsWith("form") ? form : { filter: () => ({ click: async () => undefined }) },
  } as unknown as Page;

  await expect(fillShopmellProductForm(page, product)).rejects.toThrow("ShopMell 缺少唯一的规格选项 酒红色 / 38。");
  expect(setInputFiles).not.toHaveBeenCalled();
});

test("runs title translation and sku image reads concurrently in prepareShopmellCreationData", async () => {
  const events: string[] = [];
  let releaseTranslate!: () => void;
  let releaseSkuImage!: () => void;
  let translateDone!: () => void;
  const waitTranslateStart = new Promise<void>((r) => { translateDone = r; });
  let skuDone!: () => void;
  const waitSkuStart = new Promise<void>((r) => { skuDone = r; });

  const concurrentTranslate = vi.fn(async () => {
    events.push("translate:start");
    translateDone();
    await new Promise<void>((done) => { releaseTranslate = done; });
    events.push("translate:end");
    return "Women's shoes";
  });
  const concurrentReadImage = vi.fn(async ({ resourceRef }: { resourceRef: string }) => {
    if (resourceRef === "main") {
      return { name: "main.jpg", mimeType: "image/jpeg", buffer: Buffer.from("image") };
    }
    events.push(`image:start:${resourceRef}`);
    skuDone();
    await new Promise<void>((done) => { releaseSkuImage = done; });
    events.push(`image:end:${resourceRef}`);
    return { name: `${resourceRef}.jpg`, mimeType: "image/jpeg", buffer: Buffer.from("image") };
  });

  const order = parseOrderItemSpec(`${spu} - Black-CN36`)!;
  const promise = prepareShopmellCreationData(offer, order, concurrentReadImage, concurrentTranslate);
  await Promise.all([waitTranslateStart, waitSkuStart]);
  expect(events).toEqual(["translate:start", "image:start:red"]);
  releaseTranslate();
  releaseSkuImage();
  const product = await promise;
  expect(product.englishTitle).toBe("Women's shoes");
  expect([...product.skuImages.keys()]).toEqual(["red"]);
});

test("auto-creates missing color spec options via variantValChange before filling form", async () => {
  const product = await prepareShopmellCreationData(offer, parseOrderItemSpec(`${spu} - Black-CN36`)!, readImage, translate);
  product.mainImage.buffer = Buffer.from("main image for auto-create");
  let imageUri = "";
  let selected = "";
  const variantCalls: Array<{ index: number; values: string[] }> = [];
  const specList = [
    { value: "颜色", listLeaf: [{ id: 1, name: "黑色" }] },
    { value: "尺寸", listLeaf: [{ id: 10, name: "36" }, { id: 11, name: "38" }] },
  ];
  const fakeComponent = {
    formData: {
      isPod: 0,
      mainImageUri: "",
      inventories: [] as Array<{
        spec: string;
        sku: string;
        goodsVariantValueIds: string;
        costPrice?: number;
        imageUri?: string;
      }>,
    },
    specifications: [{ parent: "", son: [] as string[] }],
    specList,
    selectOptions: [] as Array<Array<{ id: number; name: string }>>,
    goodsVariantList: async () => true,
    variantValChange(index: number, values: string[]) {
      variantCalls.push({ index, values: [...values] });
      const val = values[values.length - 1]!;
      setTimeout(() => {
        specList[index]!.listLeaf.push({ id: 99, name: val });
      }, 20);
    },
    handler() {
      const colors = fakeComponent.specifications[0]!.son;
      const sizes = fakeComponent.specifications[1]!.son;
      const rows: typeof fakeComponent.formData.inventories = [];
      for (const colorName of colors) {
        for (const sizeName of sizes) {
          const colorLeaf = specList[0]!.listLeaf.find((item) => item.name === colorName)!;
          const sizeLeaf = specList[1]!.listLeaf.find((item) => item.name === sizeName)!;
          rows.push({
            spec: `${colorName}-${sizeName}`,
            sku: `${spu}_${colorName}_${sizeName}`,
            goodsVariantValueIds: `${colorLeaf.id},${sizeLeaf.id}`,
          });
        }
      }
      fakeComponent.formData.inventories = rows;
    },
    $nextTick: async () => undefined,
    $refs: { productForm: { validate: async () => true } },
  };
  const dialog = {
    locator: (selector: string) => selector === ".tip" ? {
      filter: () => ({ waitFor: async () => undefined }),
    } : { setInputFiles: async (image: { name: string }) => { selected = image.name; } },
    getByRole: (_role: string, options: { name: string }) => ({
      click: options.name === "移除" ? (async () => { selected = ""; }) : (async () => {
        imageUri = selected;
        fakeComponent.formData.mainImageUri = imageUri;
      }),
    }),
    waitFor: async () => undefined,
  };
  const form = {
    waitFor: async () => undefined,
    evaluate: async (callback: (node: unknown, arg?: unknown) => Promise<unknown>, input?: unknown) => {
      const fakeNode = { closest: () => ({ __vue__: fakeComponent }) };
      return callback(fakeNode, input);
    },
    locator: () => ({ filter: () => ({ getByRole: () => ({ click: async () => { selected = imageUri; } }) }) }),
  };
  const page = {
    goto: async () => undefined,
    getByRole: () => dialog,
    locator: (selector: string) => selector.startsWith("form") ? form : { filter: () => ({ click: async () => undefined }) },
  } as unknown as Page;

  await expect(fillShopmellProductForm(page, product)).resolves.toBeUndefined();
  expect(variantCalls).toEqual([{ index: 0, values: ["酒红色"] }]);
  expect(fakeComponent.formData.inventories.map((row) => row.goodsVariantValueIds)).toEqual(["1,10", "99,11"]);
});
