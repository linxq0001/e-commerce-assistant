import { describe, expect, test } from "vitest";
import {
  computeTargetPriceUsd,
  computeTargetSkuInventory,
  computeTargetTitle,
  filterTargetSkusForInventory,
  groupProductsBySpuForTitle,
  parseBatchCodeTokens,
  type OperationProductRecord,
  type OperationProductSku,
} from "../../src/components/reports/operations-tools-helpers.js";

const sampleSkus: OperationProductSku[] = [
  { skuCode: "SKU-36", supplierSku: "S-36", size: "CN36", costPrice: 10, currency: "USD", inventory: 5, isRegularSize: true },
  { skuCode: "SKU-37", supplierSku: "S-37", size: "CN37", costPrice: 10, currency: "USD", inventory: 0, isRegularSize: true },
  { skuCode: "SKU-46", supplierSku: "S-46", size: "CN46", costPrice: 10, currency: "USD", inventory: 1, isRegularSize: false },
];

describe("operations-tools-helpers", () => {
  test("parseBatchCodeTokens splits delimiters and deduplicates", () => {
    expect(parseBatchCodeTokens("SH001, SH002\nSH001; SH003\tSH004  SH002")).toEqual([
      "SH001",
      "SH002",
      "SH003",
      "SH004",
    ]);
  });

  test("computeTargetPriceUsd handles fixed, delta_amount, delta_percent, and rejects <= 0", () => {
    expect(computeTargetPriceUsd(10, "fixed", 12.345)).toBe(12.35);
    expect(computeTargetPriceUsd(10, "delta_amount", -2.5)).toBe(7.5);
    expect(computeTargetPriceUsd(10, "delta_percent", 15)).toBe(11.5);
    expect(computeTargetPriceUsd(10, "delta_amount", -10)).toBeNull();
    expect(computeTargetPriceUsd(null, "delta_percent", 10)).toBeNull();
  });

  test("computeTargetTitle supports find/replace, regex, affix, and replace_all", () => {
    expect(
      computeTargetTitle("Women Black Casual Shoes", {
        mode: "find_replace",
        findText: "black",
        replaceText: "White",
        useRegex: false,
        caseSensitive: false,
        prefix: "",
        suffix: "",
        newTitle: "",
      }),
    ).toEqual({ title: "Women White Casual Shoes" });

    expect(
      computeTargetTitle("Flat Sandals 2025", {
        mode: "find_replace",
        findText: "\\d{4}",
        replaceText: "2026",
        useRegex: true,
        caseSensitive: false,
        prefix: "",
        suffix: "",
        newTitle: "",
      }),
    ).toEqual({ title: "Flat Sandals 2026" });

    expect(
      computeTargetTitle("Loafers", {
        mode: "affix",
        findText: "",
        replaceText: "",
        useRegex: false,
        caseSensitive: false,
        prefix: "Women's ",
        suffix: " Slip-On",
        newTitle: "",
      }),
    ).toEqual({ title: "Women's Loafers Slip-On" });

    expect(
      computeTargetTitle("Old", {
        mode: "replace_all",
        findText: "",
        replaceText: "",
        useRegex: false,
        caseSensitive: false,
        prefix: "",
        suffix: "",
        newTitle: "   ",
      }).error,
    ).toBeTruthy();
  });

  test("inventory scope filtering and target calculation", () => {
    expect(filterTargetSkusForInventory(sampleSkus, "all", "").map((s) => s.skuCode)).toEqual([
      "SKU-36",
      "SKU-37",
      "SKU-46",
    ]);
    expect(filterTargetSkusForInventory(sampleSkus, "regular", "").map((s) => s.skuCode)).toEqual([
      "SKU-36",
      "SKU-37",
    ]);
    expect(filterTargetSkusForInventory(sampleSkus, "out_of_stock", "").map((s) => s.skuCode)).toEqual([
      "SKU-37",
    ]);
    expect(
      filterTargetSkusForInventory(sampleSkus, "specific_sizes", "cn36, CN46").map((s) => s.skuCode),
    ).toEqual(["SKU-36", "SKU-46"]);

    expect(computeTargetSkuInventory(5, "OVERWRITE", 20)).toBe(20);
    expect(computeTargetSkuInventory(5, "ADD", 3)).toBe(8);
    expect(computeTargetSkuInventory(2, "SUB", 10)).toBe(0);
  });

  test("groupProductsBySpuForTitle deduplicates SKCs sharing the same store and SPU", () => {
    const base: OperationProductRecord = {
      storeId: "s1",
      skc: "skc-1",
      storeName: "鞋01",
      spu: "spu-A",
      productCode: "P1",
      title: "Title",
      imageUrl: "",
      categoryId: "",
      color: "Black",
      shelfStatus: "online",
      firstShelfTime: null,
      minCostUsd: 10,
      totalInventory: 5,
      regularSizeCount: 2,
      inStockRegularSizeCount: 1,
      outOfStockSizes: ["CN37"],
      skus: sampleSkus,
      syncedAt: "",
      updatedAt: "",
    };
    const grouped = groupProductsBySpuForTitle([
      base,
      { ...base, skc: "skc-2", color: "White" },
      { ...base, storeId: "s2", skc: "skc-3", spu: "spu-A" },
    ]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]?.skcCount).toBe(2);
    expect(grouped[1]?.skcCount).toBe(1);
  });
});
