import { describe, expect, test } from "vitest";
import { extractPackageParameters } from "../src/package-parameters.js";

describe("package parameters", () => {
  test.each([
    ["0.5", 500],
    ["1", 1_000],
    ["0.356", 356],
    ["380", 380],
    ["600", 600],
    ["0.6KG", 600],
    ["1.06kg", 1_060],
    ["220g", 220],
    ["600克", 600],
    ["含包装 500 克", 500],
  ])("reads %s as %i grams", (value, expected) => {
    expect(extractPackageParameters([{ name: "毛重", value }]))
      .toEqual({ weightGrams: expected });
  });

  test.each(["联系客服", "其他", "/", "，", "", "袋装"])(
    "leaves the unparsable weight %s unknown",
    (value) => expect(extractPackageParameters([{ name: "毛重", value }])).toBeUndefined(),
  );

  test.each([
    ["30*21*12", { length: 30, width: 21, height: 12 }],
    ["30+20+10", { length: 30, width: 20, height: 10 }],
    ["30*10*11cm", { length: 30, width: 11, height: 10 }],
    ["30cm × 20cm × 10cm", { length: 30, width: 20, height: 10 }],
  ])("reads %s as centimetre dimensions ordered by the longest side", (value, expected) => {
    expect(extractPackageParameters([{ name: "包装体积", value }]))
      .toEqual({ dimensionsCm: expected });
  });

  test.each(["0.45", "12", "袋装", "其他", "/"])(
    "leaves the unparsable volume %s unknown",
    (value) => expect(extractPackageParameters([{ name: "包装体积", value }])).toBeUndefined(),
  );

  test("prefers the packaging weight over the product weight", () => {
    expect(extractPackageParameters([
      { name: "商品重量", value: "0.2" },
      { name: "毛重", value: "0.6KG" },
    ])).toEqual({ weightGrams: 600 });
  });

  test("returns weight and dimensions together", () => {
    expect(extractPackageParameters([
      { name: "包装重量", value: "500克" },
      { name: "包装尺寸", value: "27*20*11" },
    ])).toEqual({ weightGrams: 500, dimensionsCm: { length: 27, width: 20, height: 11 } });
  });

  test("ignores unrelated attributes", () => {
    expect(extractPackageParameters([
      { name: "鞋跟高", value: "8cm" },
      { name: "尺码", value: "36" },
    ])).toBeUndefined();
  });
});
