import { describe, expect, test } from "vitest";
import {
  isSupportedPublicationCategory,
  normalizeCategoryCatalog,
  normalizeSheinRuleSet,
} from "../src/shein-rules.js";

describe("SHEIN publication scope", () => {
  test("accepts women shoes and women apparel leaves but rejects other departments", () => {
    expect(isSupportedPublicationCategory("1881", "鞋子>女士鞋子>女士乐福鞋")).toBe(true);
    expect(isSupportedPublicationCategory("2001", "服饰>女士服饰>连衣裙")).toBe(true);
    expect(isSupportedPublicationCategory("2002", "Women's Apparel>Skirts")).toBe(true);
    expect(isSupportedPublicationCategory("9001", "男士衬衫")).toBe(false);
    expect(isSupportedPublicationCategory("9002", "Home & Living>Storage")).toBe(false);
  });
});

describe("SHEIN category catalog normalization", () => {
  test("keeps category paths, leaf markers and removes duplicates", () => {
    expect(normalizeCategoryCatalog({
      categories: [{
        id: "1881",
        label: "女士平底单鞋",
        leaf: true,
        path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "1881", label: "女士平底单鞋" }],
      }, {
        id: "1881",
        label: "女士平底单鞋",
        leaf: false,
      }, {
        id: "",
        label: "缺少 ID",
      }],
    }, "catalog-1")).toEqual({
      parserVersion: "catalog-1",
      categories: [{
        id: "1881",
        label: "女士平底单鞋",
        leaf: true,
        path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "1881", label: "女士平底单鞋" }],
      }],
    });
  });

  test("returns an empty catalog when the page exposes no category nodes", () => {
    expect(normalizeCategoryCatalog({}, "catalog-1")).toEqual({
      parserVersion: "catalog-1",
      categories: [],
    });
  });

  test("keeps the truncation marker of a partially expanded category tree", () => {
    expect(normalizeCategoryCatalog({
      truncated: true,
      categories: [{ id: "1881", label: "女士乐福鞋", leaf: true }],
    }, "catalog-1")).toEqual({
      parserVersion: "catalog-1",
      truncated: true,
      categories: [{ id: "1881", label: "女士乐福鞋", leaf: true }],
    });
  });
});


describe("SHEIN rule normalization", () => {
  test("keeps platform IDs, requirement levels, legacy title rules and grouped sizes", () => {
    expect(normalizeSheinRuleSet({
      title: { mode: "legacy", language: "en", maxLength: 150 },
      categories: [{
        id: "1881",
        label: "鞋子>女士鞋子>女士平底单鞋",
        path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "1881", label: "女士平底单鞋" }],
      }],
      fields: [{
        id: "112",
        label: "鞋面材质",
        labelEn: "Upper Material",
        control: "ratio-list",
        required: true,
        requirement: "required",
        options: ["5930411"],
        optionLabels: { "5930411": "帆布 / Canvas" },
        constraints: { ratioTotal: 100 },
      }, {
        id: "1002319",
        label: "系列",
        control: "text",
        required: false,
        requirement: "optional",
      }],
      variantAxes: [{
        id: "87",
        label: "尺寸",
        labelEn: "Size",
        role: "other",
        requirement: "recommended",
        supportsImages: false,
        options: [{
          id: "5718105", label: "210", labelEn: "210",
          groupId: "323", groupLabel: "国际码",
        }],
      }],
      variantAxisLimit: 3,
    }, "shein-women-shoes-ziniao-3")).toEqual({
      parserVersion: "shein-women-shoes-ziniao-3",
      title: { mode: "legacy", language: "en", maxLength: 150 },
      categories: [{
        id: "1881",
        label: "鞋子>女士鞋子>女士平底单鞋",
        path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "1881", label: "女士平底单鞋" }],
      }],
      fields: [{
        id: "112",
        label: "鞋面材质",
        labelEn: "Upper Material",
        control: "ratio-list",
        required: true,
        requirement: "required",
        options: ["5930411"],
        optionLabels: { "5930411": "帆布 / Canvas" },
        constraints: { ratioTotal: 100 },
      }, {
        id: "1002319",
        label: "系列",
        control: "text",
        required: false,
        requirement: "optional",
      }],
      variantAxes: [{
        id: "87",
        label: "尺寸",
        labelEn: "Size",
        role: "other",
        requirement: "recommended",
        supportsImages: false,
        options: [{
          id: "5718105", label: "210", labelEn: "210",
          groupId: "323", groupLabel: "国际码",
        }],
      }],
      variantAxisLimit: 3,
    });
  });

  test("keeps older parser output backward compatible", () => {
    expect(normalizeSheinRuleSet({
      categories: [{ id: "women-shoes", label: "Women Shoes" }],
      fields: [{ id: "material", label: "Material", control: "select", required: false }],
    }, "legacy").fields[0]).toEqual({
      id: "material", label: "Material", control: "select", required: false,
    });
  });
});
