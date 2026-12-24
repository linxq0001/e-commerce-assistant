import { describe, expect, test } from "vitest";
import { inferStandardCategory } from "../../../src/modules/collection/standard-categories.js";

describe("standard category inference (women shoes & apparel, jewelry removed)", () => {
  test("infers women shoes subcategories from title and category path", () => {
    expect(
      inferStandardCategory({
        title: "2026新款尖头细跟高跟鞋女鞋",
        categoryPath: ["女鞋", "高跟鞋"],
      }),
    ).toBe("women-shoes.pumps");

    expect(
      inferStandardCategory({
        title: "Women Chunky Chelsea Boots",
        categoryName: "Boots",
      }),
    ).toBe("women-shoes.boots");
  });

  test("infers women apparel subcategories and falls back to family root", () => {
    expect(
      inferStandardCategory({
        title: "法式碎花连衣裙女夏",
        categoryPath: ["女装", "连衣裙"],
      }),
    ).toBe("women-apparel.dresses");

    expect(
      inferStandardCategory({
        title: "2026秋季女装新款设计感单品",
        categoryName: "女装",
      }),
    ).toBe("women-apparel");
  });

  test("excludes men, kids, and shoe accessories", () => {
    expect(inferStandardCategory({ title: "男鞋真皮休闲皮鞋" })).toBeUndefined();
    expect(
      inferStandardCategory({ title: "童鞋 儿童运动鞋", categoryPath: ["童鞋", "运动鞋"] }),
    ).toBeUndefined();
    expect(inferStandardCategory({ title: "童装女童连衣裙", categoryPath: ["童装", "连衣裙"] })).toBeUndefined();
    expect(inferStandardCategory({ title: "女鞋防磨脚硅胶鞋垫" })).toBeUndefined();
  });

  test("does NOT infer any adult-fashion-jewelry category after ADR-0025 removal", () => {
    expect(
      inferStandardCategory({
        title: "925纯银锁骨项链女轻奢吊坠",
        categoryPath: ["饰品", "项链"],
      }),
    ).toBeUndefined();
    expect(
      inferStandardCategory({
        title: "Fashion Gold Plated Hoop Earrings",
        categoryName: "Earrings",
      }),
    ).toBeUndefined();
    expect(
      inferStandardCategory({
        title: "珍珠手链戒指套装",
        categoryPath: ["时尚饰品", "手链"],
      }),
    ).toBeUndefined();
  });
});
