import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { describe, expect, test, vi } from "vitest";
import type { SourcePlatform } from "../src/browser-session.js";
import { createSourceAdapters, parseCapturedProductDocument } from "../src/source-adapters.js";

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
});

function readFixture(platform: SourcePlatform) {
  return readFile(join(import.meta.dirname, "fixtures", `${platform}-product.html`), "utf8");
}

const fixtureImage = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x05, 0x78, 0x00, 0x00, 0x05, 0x78,
]);
