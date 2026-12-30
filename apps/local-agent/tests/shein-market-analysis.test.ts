import { describe, expect, it } from "vitest";
import {
  sheinMarketAnalysisScript,
  sheinTrendingProductsScript,
} from "../src/scrapers/shein-market-analysis.js";
import { buildSheinDiscoveryUrl } from "../src/scrapers/shein-search-discovery.js";

describe("sheinMarketAnalysisScript", () => {
  it("selects shein-us site, 女士鞋子 category, and 搜索人气榜 / 搜索增速榜 sub-tabs for women_shoes", () => {
    for (const script of [
      sheinMarketAnalysisScript({ category: "women_shoes" }),
      sheinMarketAnalysisScript({}),
    ]) {
      expect(script).toContain('["Women Shoes","女士鞋子"]');
      expect(script).toContain("ensureSearchRankingFilters");
      expect(script).toContain("shein-us");
      expect(script).toContain("soui-cascader-picker-wrapper-show");
      expect(script).toContain("soui-cascader-option-inner");
      expect(script).toContain("soui-cascader-tag");
      expect(script).toContain('["鞋子","Shoes"]');
      expect(script).toContain("女士鞋子");
      expect(script).toContain("搜索人气榜");
      expect(script).toContain("搜索增速榜");
    }
  });

  it("uses soui-cascader picker selectors in sheinTrendingProductsScript", () => {
    const script = sheinTrendingProductsScript({ category: "women_shoes" });
    expect(script).toContain("soui-cascader-picker-wrapper-show");
    expect(script).toContain("soui-cascader-option-inner");
    expect(script).toContain("soui-cascader-tag");
    expect(script).toContain("女士鞋子");
  });

  it("navigates 3-level 服饰装饰品 > 女士配饰 > 女士胸针 path for women_brooches", () => {
    for (const script of [
      sheinMarketAnalysisScript({ category: "women_brooches" }),
      sheinTrendingProductsScript({ category: "women_brooches" }),
    ]) {
      expect(script).toContain("服饰装饰品");
      expect(script).toContain("女士配饰");
      expect(script).toContain("女士胸针");
      expect(script).toContain("Women Brooches");
      expect(script).toContain("categoryPath");
    }
    expect(buildSheinDiscoveryUrl({ category: "women_brooches", channel: "promotions" }))
      .toContain("women-brooches-sale");
    expect(buildSheinDiscoveryUrl({ category: "women_brooches", channel: "new_arrivals" }))
      .toContain("women-brooches");
  });

  it("navigates 2-level 箱包 > 女士包包 path and fails fast on category switch error for women_bags", () => {
    for (const script of [
      sheinMarketAnalysisScript({ category: "women_bags" }),
      sheinTrendingProductsScript({ category: "women_bags" }),
    ]) {
      expect(script).toContain("箱包");
      expect(script).toContain("女士包包");
      expect(script).toContain("categoryPath");
      expect(script).toContain("category_switch_failed");
    }
  });
});
