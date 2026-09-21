import { describe, expect, test } from "vitest";
import { inferStandardCategory } from "../src/standard-categories.js";

describe("standard category inference", () => {
  test("uses the source category path before the title", () => {
    expect(inferStandardCategory({
      title: "2024 夏季新款凉鞋",
      categoryName: "高跟鞋",
      categoryPath: ["女鞋", "高跟鞋"],
    })).toBe("women-shoes.pumps");
  });

  test("recognizes women shoe types from Chinese titles without a source category", () => {
    expect(inferStandardCategory({ title: "新款女鞋 乐福鞋 一脚蹬" })).toBe("women-shoes.loafers");
    expect(inferStandardCategory({ title: "秋冬加绒短靴" })).toBe("women-shoes.boots");
    expect(inferStandardCategory({ title: "女士百搭帆布鞋" })).toBe("women-shoes.sneakers");
  });

  test("recognizes English titles from same-platform and cross-border sources", () => {
    expect(inferStandardCategory({ title: "Women's Chunky High Heels Pumps" }))
      .toBe("women-shoes.pumps");
    expect(inferStandardCategory({ title: "Summer Open Toe Sandals" }))
      .toBe("women-shoes.sandals");
  });

  test("falls back to the women shoes parent when types conflict", () => {
    expect(inferStandardCategory({ title: "女士乐福鞋单鞋两穿" })).toBe("women-shoes");
  });

  test("does not classify children, men or shoe accessories as women shoes", () => {
    expect(inferStandardCategory({ title: "童鞋 儿童运动鞋", categoryPath: ["童鞋", "运动鞋"] }))
      .toBeUndefined();
    expect(inferStandardCategory({ title: "男士商务皮鞋" })).toBeUndefined();
    expect(inferStandardCategory({ title: "居家鞋柜收纳架" })).toBeUndefined();
  });

  test("keeps the existing jewelry vocabulary working", () => {
    expect(inferStandardCategory({ title: "合金项链", categoryPath: ["饰品", "项链"] }))
      .toBe("adult-fashion-jewelry.necklace");
    expect(inferStandardCategory({ title: "S925 Silver Earring" }))
      .toBe("adult-fashion-jewelry.earring");
    expect(inferStandardCategory({ title: "简约手链" }))
      .toBe("adult-fashion-jewelry.bracelet");
    expect(inferStandardCategory({ title: "开口戒指" }))
      .toBe("adult-fashion-jewelry.ring");
    expect(inferStandardCategory({ title: "智能戒指" })).toBeUndefined();
  });

  test("recognizes women apparel types from the source category and title", () => {
    expect(inferStandardCategory({
      title: "2024 春季新款",
      categoryName: "连衣裙",
      categoryPath: ["女装", "连衣裙"],
    })).toBe("women-apparel.dresses");
    expect(inferStandardCategory({ title: "女士百搭雪纺衬衫" })).toBe("women-apparel.blouses");
    expect(inferStandardCategory({ title: "高腰阔腿裤" })).toBe("women-apparel.pants");
    expect(inferStandardCategory({ title: "Women's Knitted Cardigan Sweater" }))
      .toBe("women-apparel.sweaters");
    expect(inferStandardCategory({ title: "夏季短袖 T 恤" })).toBe("women-apparel.tops");
    expect(inferStandardCategory({ title: "家居服睡衣套装" })).toBe("women-apparel.loungewear");
  });

  test("keeps women apparel and women shoes apart", () => {
    expect(inferStandardCategory({
      title: "新品",
      categoryPath: ["女装", "半身裙"],
    })).toBe("women-apparel.skirts");
    expect(inferStandardCategory({
      title: "新品",
      categoryPath: ["女鞋", "凉鞋"],
    })).toBe("women-shoes.sandals");
    expect(inferStandardCategory({ title: "童装女童连衣裙", categoryPath: ["童装", "连衣裙"] }))
      .toBeUndefined();
    expect(inferStandardCategory({ title: "男士衬衫" })).toBeUndefined();
  });
});
