import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ParsedOrderItemSpec } from "../src/logistics/shopmell-product-matcher.js";

vi.mock("../src/logistics/shopmell-bind-ai.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/logistics/shopmell-bind-ai.js")>();
  return {
    ...actual,
    translateShopmellTitle: vi.fn().mockResolvedValue("Test Women Black Shoes"),
  };
});

import { createShopmellProductWriter, sanitizeShopmellSku } from "../src/logistics/shopmell-product-creation.js";
import type { LogisticsProductCreationPayload } from "../src/logistics/types.js";

function makeBasePayload(
  overrides: Partial<LogisticsProductCreationPayload> = {},
): LogisticsProductCreationPayload {
  return {
    offer: {
      sourceProductId: "sp-1",
      archived: false,
      source: {
        platform: "1688",
        productId: "782708604462",
        canonicalUrl: "https://detail.1688.com/offer/782708604462.html",
      },
      title: { text: "测试女鞋黑色单鞋" },
      purchasePrice: null,
      resources: [
        {
          resourceId: "img-main",
          resourceRef: "ref-main",
          kind: "image",
          role: "main",
          mimeType: "image/jpeg",
        },
      ],
      variants: {
        axes: [
          {
            code: "color",
            name: "颜色",
            values: [{ valueId: "c1", label: "黑色" }],
          },
          {
            code: "size",
            name: "尺码",
            values: [{ valueId: "s1", label: "38" }],
          },
        ],
        skus: [
          {
            enabled: true,
            selections: [
              { axisCode: "color", valueId: "c1" },
              { axisCode: "size", valueId: "s1" },
            ],
            imageResourceIds: ["img-main"],
          },
        ],
      },
    },
    selection: null,
    selectionCandidates: [],
    images: [
      {
        resourceId: "img-main",
        name: "img-main.jpg",
        mimeType: "image/jpeg",
        base64: Buffer.from("fake-image").toString("base64"),
      },
    ],
    ...overrides,
  };
}

const sampleOrder: ParsedOrderItemSpec = {
  rawSku: "782708604462 - Black-CN38",
  spu: "782708604462",
  colorRaw: "Black",
  sizeRaw: "CN38",
  normalizedSize: "38",
};

describe("createShopmellProductWriter procurement price fallback", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function createWriter(payload: LogisticsProductCreationPayload) {
    const dir = await mkdtemp(join(tmpdir(), "eca-shopmell-creation-test-"));
    dirs.push(dir);
    return createShopmellProductWriter({
      dataDir: dir,
      fetchProductCreationData: async () => payload,
      env: {},
    });
  }

  it("falls back to the unique matching selected candidate supplierPriceCny when purchasePrice is null", async () => {
    const writer = await createWriter(
      makeBasePayload({
        selectionCandidates: [
          {
            selectionId: "sel-1",
            decision: "selected",
            productCode: "782708604462",
            supplierProductUrl: "https://detail.1688.com/offer/782708604462.html",
            supplierPriceCny: 46.8,
            backupSupplierProductUrls: [],
          },
        ],
      }),
    );

    const data = await writer.prepare(sampleOrder);
    expect(data.spu).toBe("782708604462");
    expect(data.costPrice).toBe(46.8);
    expect(data.url).toBe("https://detail.1688.com/offer/782708604462.html");
  });

  it("throws when there are no matching selected candidates", async () => {
    const writer = await createWriter(makeBasePayload({ selectionCandidates: [] }));
    await expect(writer.prepare(sampleOrder)).rejects.toThrow(
      "SPU 782708604462 缺少有效人民币采购价，未查到货号及 1688 链接均一致的唯一已入选商品供货价。",
    );
  });

  it("throws when multiple selected candidates match the same SPU and 1688 offer", async () => {
    const writer = await createWriter(
      makeBasePayload({
        selectionCandidates: [
          {
            selectionId: "sel-1",
            decision: "selected",
            productCode: "782708604462",
            supplierProductUrl: "https://detail.1688.com/offer/782708604462.html",
            supplierPriceCny: 46.8,
            backupSupplierProductUrls: [],
          },
          {
            selectionId: "sel-2",
            decision: "selected",
            productCode: "782708604462",
            supplierProductUrl: "https://detail.1688.com/offer/782708604462.html?spm=abc",
            supplierPriceCny: 47.5,
            backupSupplierProductUrls: [],
          },
        ],
      }),
    );
    await expect(writer.prepare(sampleOrder)).rejects.toThrow(
      "SPU 782708604462 缺少有效人民币采购价，未查到货号及 1688 链接均一致的唯一已入选商品供货价。",
    );
  });

  it("throws when the selected candidate 1688 offer ID does not match", async () => {
    const writer = await createWriter(
      makeBasePayload({
        selectionCandidates: [
          {
            selectionId: "sel-1",
            decision: "selected",
            productCode: "782708604462",
            supplierProductUrl: "https://detail.1688.com/offer/999999999999.html",
            supplierPriceCny: 46.8,
            backupSupplierProductUrls: [],
          },
        ],
      }),
    );
    await expect(writer.prepare(sampleOrder)).rejects.toThrow(
      "SPU 782708604462 缺少有效人民币采购价，未查到货号及 1688 链接均一致的唯一已入选商品供货价。",
    );
  });
});

describe("sanitizeShopmellSku", () => {
  it("strips full-width punctuation from ShopMell generated SKU middle segments", () => {
    expect(
      sanitizeShopmellSku("782708604462_paoshuibushouhou，jieyiwupai_38", "782708604462", "38"),
    ).toBe("782708604462_paoshuibushouhoujieyiwupai_38");
    expect(
      sanitizeShopmellSku("782708604462_kama、jiaopang、jiaobeigaopaida，_38", "782708604462", "38"),
    ).toBe("782708604462_kamajiaopangjiaobeigaopaida_38");
  });

  it("leaves normal ASCII SKUs unchanged", () => {
    expect(sanitizeShopmellSku("782708604462_heise_38", "782708604462", "38")).toBe(
      "782708604462_heise_38",
    );
  });

  it("falls back to spec when the middle segment contains only punctuation", () => {
    expect(sanitizeShopmellSku("782708604462_，、。_38", "782708604462", "38")).toBe(
      "782708604462_spec_38",
    );
  });
});
