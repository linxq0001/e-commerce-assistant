import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { ProductSelectionDialog, defaultSelectionCategory } from "../../src/components/product-selection-dialog.js";
import type { SharedProduct } from "../../src/lib/collection-service-client.js";

const product: SharedProduct = {
  sourceProductId: "product-9",
  archived: false,
  source: { platform: "1688", productId: "66889900" },
  title: { language: "zh-CN", text: "针织开衫" },
  standardCategoryId: "women-shoes.flats",
  purchasePrice: { money: { amount: "38.00", currency: "CNY" } },
  skuCount: 2,
  imageCount: 3,
  videoCount: 0,
  media: null,
  resources: [],
  qualityIssues: [],
  collectedAt: "2026-09-13T00:00:00.000Z",
};

describe("product selection dialog", () => {
  test("opens in place with the shared product supplier data prefilled", () => {
    const html = renderToStaticMarkup(<ProductSelectionDialog product={product} onClose={() => {}} onSaved={() => {}} />);

    expect(html).toContain("<dialog");
    expect(html).toContain('id="product-selection-dialog-title"');
    expect(html).toContain("针织开衫");
    expect(html).toContain('value="https://detail.1688.com/offer/66889900.html"');
    expect(html).toContain('name="productCode"');
    expect(html).toContain('value="66889900"');
    expect(html).toContain('value="38.00"');
    expect(html).toContain('name="shippingCostCny"');
    expect(html).toMatch(/name="weightKg"[^>]*value="0.5"/);
    expect(html).toContain("生成评估");
    expect(html).toContain("等待计算");
    expect(html).not.toContain("确认入选并采集");
    expect(html).not.toContain("<form action=");
  });

  test("prefills the collected package weight and falls back to 0.5 kg", () => {
    const withWeight = renderToStaticMarkup(<ProductSelectionDialog product={{ ...product, package: { weightGrams: 300 } }} onClose={() => {}} onSaved={() => {}} />);
    expect(withWeight).toMatch(/name="weightKg"[^>]*value="0.3"/);

    const withoutWeight = renderToStaticMarkup(<ProductSelectionDialog product={{ ...product, package: null }} onClose={() => {}} onSaved={() => {}} />);
    expect(withoutWeight).toMatch(/name="weightKg"[^>]*value="0.5"/);
  });

  test("uses the standard category to preselect the evaluation category", () => {
    expect(defaultSelectionCategory("women-shoes.boots")).toBe("women_shoes");
    expect(defaultSelectionCategory("adult-fashion-jewelry.necklace")).toBe("women_apparel");
    expect(defaultSelectionCategory(null)).toBe("women_apparel");
  });
});
