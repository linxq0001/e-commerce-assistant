import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { SourcePlatform } from "../src/browser-session.js";
import { parseCapturedProductDocument } from "../src/source-adapters.js";

describe("source adapters", () => {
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
  });
});

function readFixture(platform: SourcePlatform) {
  return readFile(join(import.meta.dirname, "fixtures", `${platform}-product.html`), "utf8");
}

const fixtureImage = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x05, 0x78, 0x00, 0x00, 0x05, 0x78,
]);
