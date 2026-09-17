import { describe, expect, test } from "vitest";
import type { CollectedProduct } from "../src/collection-service-import.js";
import {
  isCompletePackage,
  packageFieldDefault,
  parsePackageDimensions,
  normalizePackageSnapshot,
  resolvePackage,
  resolveSnapshotPackage,
} from "../src/package-field-defaults.js";

describe("package field defaults", () => {
  test.each([
    ["30*21*12", [30, 21, 12]],
    ["30+20+10", [30, 20, 10]],
    ["30*10*11cm", [30, 10, 11]],
    ["30cm × 20cm × 10cm", [30, 20, 10]],
  ])("parses %s as L × W × H", (value, expected) => {
    expect(parsePackageDimensions(value)).toEqual(expected);
  });

  test.each(["袋装", "其他", "0.05", "0.45", "30*20"])(
    "rejects dirty or incomplete value %s",
    (value) => expect(parsePackageDimensions(value)).toBeUndefined(),
  );

  test("uses parsed dimensions and the 500 g fallback", () => {
    const product = collectedProduct([{ name: "包装体积", value: "30+20+10" }]);

    expect(packageFieldDefault(product, { id: "packageLength", label: "含包装尺寸-长(cm)", control: "number" }))
      .toEqual({ value: 30, source: "collected_product" });
    expect(packageFieldDefault(product, { id: "packageWidth", label: "含包装尺寸-宽(cm)", control: "number" }))
      .toEqual({ value: 20, source: "collected_product" });
    expect(packageFieldDefault(product, { id: "packageHeight", label: "含包装尺寸-高(cm)", control: "number" }))
      .toEqual({ value: 10, source: "collected_product" });
    expect(packageFieldDefault(product, { id: "packageWeight", label: "包装重量(g)", control: "number" }))
      .toEqual({ value: 500, source: "generated" });
  });

  test("falls back to 25 × 15 × 10 and converts a collected weight to kg", () => {
    const product = collectedProduct([{ name: "包装体积", value: "0.45" }]);
    product.package = { weightGrams: 650 };

    expect(packageFieldDefault(product, { id: "packageDimensions", label: "含包装尺寸", control: "text" }))
      .toEqual({ value: "25×15×10", source: "generated" });
    expect(packageFieldDefault(product, { id: "packageWeight", label: "包装重量(kg)", control: "number" }))
      .toEqual({ value: 0.65, source: "collected_product" });
  });

  test("defaults the package volume to the default dimensions", () => {
    const product = collectedProduct([]);
    product.package = { dimensionsCm: { length: 30, width: 20, height: 12 } };

    expect(packageFieldDefault(product, { id: "packageVolume", label: "包装体积(cm³)", control: "number" }))
      .toEqual({ value: 7200, source: "collected_product" });

    product.package = {};
    expect(packageFieldDefault(product, { id: "packageVolume", label: "包装体积(cm³)", control: "number" }))
      .toEqual({ value: 3750, source: "generated" });
  });

  test("prefers collected package parameters over unparsable source attribute text", () => {
    const product = collectedProduct([
      { name: "毛重", value: "联系客服" },
      { name: "包装体积", value: "袋装" },
    ]);
    product.package = { weightGrams: 380, dimensionsCm: { length: 30, width: 21, height: 12 } };

    expect(packageFieldDefault(product, { id: "packageWeight", label: "包装重量(g)", control: "number" }))
      .toEqual({ value: 380, source: "collected_product" });
    expect(packageFieldDefault(product, { id: "packageLength", label: "含包装尺寸-长(cm)", control: "number" }))
      .toEqual({ value: 30, source: "collected_product" });
    expect(packageFieldDefault(product, { id: "packageWidth", label: "含包装尺寸-宽(cm)", control: "number" }))
      .toEqual({ value: 21, source: "collected_product" });
    expect(packageFieldDefault(product, { id: "packageHeight", label: "含包装尺寸-高(cm)", control: "number" }))
      .toEqual({ value: 12, source: "collected_product" });
    expect(packageFieldDefault(product, { id: "packageDimensions", label: "含包装尺寸", control: "text" }))
      .toEqual({ value: "30×21×12", source: "collected_product" });
  });

  test("takes the per-SKU maximum when the collected SKUs differ", () => {
    const product = collectedProduct([]);
    product.variants.skus = [
      skuPackage("1001-36", { weightGrams: 750, dimensionsCm: { length: 38, width: 28, height: 15 } }),
      skuPackage("1001-43", { weightGrams: 890, dimensionsCm: { length: 40, width: 30, height: 16 } }),
      skuPackage("1001-39", { dimensionsCm: { length: 28, width: 15, height: 38 } }),
    ];

    expect(packageFieldDefault(product, { id: "packageWeight", label: "含包装重量(g)", control: "number" }))
      .toEqual({ value: 890, source: "collected_product" });
    expect(packageFieldDefault(product, { id: "packageLength", label: "包装长度(cm)", control: "number" }))
      .toEqual({ value: 40, source: "collected_product" });
    expect(packageFieldDefault(product, { id: "packageWidth", label: "包装宽度(cm)", control: "number" }))
      .toEqual({ value: 38, source: "collected_product" });
    expect(packageFieldDefault(product, { id: "packageHeight", label: "包装高度(cm)", control: "number" }))
      .toEqual({ value: 30, source: "collected_product" });
  });

  test("still uses the generated default when no SKU carries package parameters", () => {
    const product = collectedProduct([]);
    product.variants.skus = [skuPackage("1001-36", {})];

    expect(packageFieldDefault(product, { id: "packageWeight", label: "含包装重量(g)", control: "number" }))
      .toEqual({ value: 500, source: "generated" });
    expect(packageFieldDefault(product, { id: "packageLength", label: "包装长度(cm)", control: "number" }))
      .toEqual({ value: 25, source: "generated" });
  });

  test("resolves the商品级 packaging values from collected per-SKU parameters", () => {
    const product = collectedProduct([]);
    product.variants.skus = [
      skuPackage("1001-36", { weightGrams: 600, dimensionsCm: { length: 28, width: 18, height: 11 } }),
      skuPackage("1001-37", { weightGrams: 620, dimensionsCm: { length: 28, width: 18, height: 11 } }),
    ];

    expect(resolvePackage(product)).toEqual({
      weightGrams: 620,
      dimensionsCm: { length: 28, width: 18, height: 11 },
      volumeCubicCm: 5544,
      weightSource: "collected_product",
      dimensionsSource: "collected_product",
    });
  });

  test("falls back to 500 g and 25 × 15 × 10 when the collection misses packaging data", () => {
    const product = collectedProduct([]);
    product.variants.skus = [skuPackage("1001-36", {})];

    expect(resolvePackage(product)).toEqual({
      weightGrams: 500,
      dimensionsCm: { length: 25, width: 15, height: 10 },
      volumeCubicCm: 3750,
      weightSource: "generated",
      dimensionsSource: "generated",
    });
  });

  test("keeps collected values for the side the collection does provide", () => {
    const product = collectedProduct([{ name: "包装体积", value: "30+20+10" }]);

    expect(resolvePackage(product)).toEqual({
      weightGrams: 500,
      dimensionsCm: { length: 30, width: 20, height: 10 },
      volumeCubicCm: 6000,
      weightSource: "generated",
      dimensionsSource: "collected_product",
    });
  });

  describe("draft package normalization", () => {
    const collected = {
      weightGrams: 890,
      dimensionsCm: { length: 40, width: 30, height: 16 },
      volumeCubicCm: 19_200,
      weightSource: "collected_product" as const,
      dimensionsSource: "collected_product" as const,
    };

    test("keeps the field source when the form resubmits the same values", () => {
      expect(normalizePackageSnapshot(collected, collected)).toEqual(collected);
      // 平台可能把 890 回传成 890.0：数值相等就不算改动。
      expect(normalizePackageSnapshot(
        { ...collected, weightGrams: "890.0" },
        collected,
      )).toEqual(collected);
    });

    test("marks only the value the operator really changed as manual", () => {
      expect(normalizePackageSnapshot({ weightGrams: 620 }, collected)).toEqual({
        weightGrams: 620,
        dimensionsCm: collected.dimensionsCm,
        volumeCubicCm: 19_200,
        weightSource: "manual",
        dimensionsSource: "collected_product",
      });
      expect(normalizePackageSnapshot(
        { weightGrams: 620, dimensionsCm: { length: 28, width: 18, height: 11 } },
        collected,
      )).toEqual({
        weightGrams: 620,
        dimensionsCm: { length: 28, width: 18, height: 11 },
        volumeCubicCm: 5_544,
        weightSource: "manual",
        dimensionsSource: "manual",
      });
    });

    test("completes an old draft that has no packaging data yet", () => {
      // 旧草稿没有权威结构、这次只填了重量：缺的长宽高按系统默认补齐并标成系统默认。
      expect(normalizePackageSnapshot({ weightGrams: 620 }, undefined)).toEqual({
        weightGrams: 620,
        dimensionsCm: { length: 25, width: 15, height: 10 },
        volumeCubicCm: 3_750,
        weightSource: "manual",
        dimensionsSource: "generated",
      });
      // 只填了长宽高时，重量同样按系统默认补齐，不会整组丢失。
      expect(normalizePackageSnapshot(
        { dimensionsCm: { length: 28, width: 18, height: 11 } },
        undefined,
      )).toEqual({
        weightGrams: 500,
        dimensionsCm: { length: 28, width: 18, height: 11 },
        volumeCubicCm: 5_544,
        weightSource: "generated",
        dimensionsSource: "manual",
      });
    });

    test("keeps the existing structure when the submission carries nothing usable", () => {
      expect(normalizePackageSnapshot({}, collected)).toEqual(collected);
      expect(normalizePackageSnapshot(
        { weightGrams: 0, dimensionsCm: { length: 0, width: 0, height: 0 } },
        collected,
      )).toEqual(collected);
      expect(normalizePackageSnapshot(undefined, undefined)).toBeUndefined();
    });
  });

  describe("store snapshot package", () => {
    // 旧草稿内容里没有 package：草稿页显示的是显示期兜底，发布时必须补齐成持久值。
    const product = collectedProduct([]);
    product.variants.skus = [skuPackage("1001-36", {
      weightGrams: 620, dimensionsCm: { length: 28, width: 18, height: 11 },
    })];

    test("keeps a complete snapshot package untouched", () => {
      const complete = {
        weightGrams: 890,
        dimensionsCm: { length: 40, width: 30, height: 16 },
        volumeCubicCm: 19_200,
        weightSource: "collected_product" as const,
        dimensionsSource: "collected_product" as const,
      };
      expect(isCompletePackage(complete)).toBe(true);
      // 只有重量没有长宽高不算完整：回读无从逐边比对。
      expect(isCompletePackage({ weightGrams: 650 })).toBe(false);
      expect(resolveSnapshotPackage(complete, product)).toEqual(complete);
    });

    test("completes a missing snapshot package from the collected product", () => {
      // 只有重量、没有长宽高也算缺项：单边不全会让回读无从比对。
      expect(resolveSnapshotPackage({ weightGrams: 650 }, product)).toEqual({
        weightGrams: 620,
        dimensionsCm: { length: 28, width: 18, height: 11 },
        volumeCubicCm: 5_544,
        weightSource: "collected_product",
        dimensionsSource: "collected_product",
      });
    });

    test("falls back to the system default when the collection has none either", () => {
      expect(resolveSnapshotPackage(undefined, collectedProduct([]))).toEqual({
        weightGrams: 500,
        dimensionsCm: { length: 25, width: 15, height: 10 },
        volumeCubicCm: 3_750,
        weightSource: "generated",
        dimensionsSource: "generated",
      });
    });
  });
});

function collectedProduct(attributes: Array<{ name: string; value: string }>): CollectedProduct {
  return {
    sourceProductId: "collected-1",
    archived: false,
    source: { platform: "1688", productId: "source-1", canonicalUrl: "https://example.test/1" },
    title: { language: "zh-CN", text: "鞋" },
    attributes,
    variants: { axes: [], skus: [] },
    resources: [],
  };
}

function skuPackage(
  sourceSkuId: string,
  packageParameters: NonNullable<CollectedProduct["variants"]["skus"][number]["package"]>,
): CollectedProduct["variants"]["skus"][number] {
  return { sourceSkuId, enabled: true, selections: [], package: packageParameters };
}
