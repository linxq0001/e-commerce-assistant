import { describe, expect, test } from "vitest";
import {
  analyzeMarketRankingSignals,
  applyCategorySearchAnchor,
  checkCompetitorCategoryScope,
  computeWeightedSelectionScore,
  defaultAutoSelectionConfig,
  estimateProductWeight,
  estimateWomenShoeWeight,
  evaluateCandidateHardGates,
  extractLargeShoeSizes,
  filterCompetitorCandidate,
  isOffSeasonProduct,
  isOffSeasonShoe,
  isSuspiciouslyHighCompetitorPrice,
  rankSupplierMatches,
  resolveRejectionCooldownDays,
  resolveSupplierEffectiveCostInputs,
  selectBestSupplierIndex,
  supplierPreferenceScore,
  supplierSalesScore,
  type AutoSelectionConfig,
} from "../src/auto-selection-rules.js";
import { evaluateWithForwarder } from "../src/product-selection.js";
import { buildCustomStrategyPack, SHEIN_US_WOMEN_APPAREL_PACK, SHEIN_US_WOMEN_BAGS_PACK, SHEIN_US_WOMEN_SHOES_PACK } from "../src/radar/strategy-packs.js";

const baseConfig: AutoSelectionConfig = {
  ...defaultAutoSelectionConfig,
  keywords: [{ keyword: "mesh ballet flats", rankingType: "fast_growing" }],
};

describe("auto selection rules", () => {
  test("keeps dress shoes in the shoe category and still blocks apparel terms outside the shoe phrase", () => {
    const scope = SHEIN_US_WOMEN_SHOES_PACK.categoryScope;
    expect(checkCompetitorCategoryScope({ title: "Women Dress Shoes", platformCategoryId: "1745" }, scope))
      .toEqual({ passed: true });
    expect(checkCompetitorCategoryScope({ title: "Floral Dress with Matching Shoes", platformCategoryId: "1745" }, scope))
      .toMatchObject({ passed: false, reason: "wrong_category:excluded:dress" });
  });

  test("classifies women's bags by structure and prices bulky packages by their billable weight", () => {
    const pack = SHEIN_US_WOMEN_BAGS_PACK;
    expect(estimateProductWeight("Laptop Backpack for Work", pack)).toEqual({ shoeType: "backpack", weightKg: 0.9 });
    expect(estimateProductWeight("Women's Tote Bag", pack)).toEqual({ shoeType: "commuter_bag", weightKg: 0.65 });
    expect(estimateProductWeight("Crossbody Shoulder Bag", pack)).toEqual({ shoeType: "fashion_bag", weightKg: 0.35 });
    const competitor = {
      productId: "801", title: "Laptop Backpack", priceUsd: 78, reviewCount: 300, salesCount: 1,
      canonicalUrl: "https://us.shein.com/Laptop-Backpack-p-801.html",
      mainImageUrl: "https://img.example.com/801.jpg", isNewArrival: false,
    };
    const context = {
      config: { ...baseConfig, category: pack.categoryCode },
      categoryScope: pack.categoryScope!,
      existingCompetitorUrls: new Set<string>(),
      existingCompetitorIds: new Set<string>(),
      recentImageDhashes: [],
    };
    expect(filterCompetitorCandidate(competitor, "laptop backpack", context)).toEqual({ passed: true });
    expect(filterCompetitorCandidate({ ...competitor, title: "Backpack Replacement Strap" }, "backpack", context))
      .toMatchObject({ passed: false, reason: "wrong_category:excluded:replacement strap" });

    const supplier = {
      productId: "81", title: "双肩电脑包", supplierPriceCny: 62, shippingCostCny: 5, weightKg: 0.9,
      moq: 1, salesHint: null, mainImageUrl: "", canonicalUrl: "https://detail.1688.com/offer/81.html",
      availableSizes: [], coreSizeCoverage: { covered: 0, total: 0, missingSizes: [] },
      packageDimensionsCm: { length: 40, width: 30, height: 10 },
    };
    expect(resolveSupplierEffectiveCostInputs(supplier, competitor.title, pack))
      .toMatchObject({ weightKg: 2, weightEstimated: false });
  });

  test("estimates women's shoe weight by shoe type when 1688 package weight is missing", () => {
    expect(estimateWomenShoeWeight("Summer Platform Slippers")).toEqual({ shoeType: "slipper", weightKg: 0.35 });
    expect(estimateWomenShoeWeight("Strappy Wedge Sandals")).toEqual({ shoeType: "sandal", weightKg: 0.45 });
    expect(estimateWomenShoeWeight("Mesh Mary Jane Ballet Flats")).toEqual({ shoeType: "flat_heel", weightKg: 0.55 });
    expect(estimateWomenShoeWeight("Chunky White Sneakers")).toEqual({ shoeType: "sneaker", weightKg: 0.65 });
    expect(estimateWomenShoeWeight("Ankle Chelsea Boots")).toEqual({ shoeType: "boot", weightKg: 0.75 });
    expect(estimateWomenShoeWeight("Fashion Footwear")).toEqual({ shoeType: "other", weightKg: 0.55 });
  });

  test("filters competitors by review count, price range, brand blocklist, selection dedup, and dHash similarity", () => {
    const context = {
      config: baseConfig,
      existingCompetitorUrls: new Set(["https://us.shein.com/Existing-p-555.html"]),
      existingCompetitorIds: new Set(["555"]),
      recentImageDhashes: ["0000000000000000"],
    };

    expect(filterCompetitorCandidate({
      productId: "100",
      canonicalUrl: "https://us.shein.com/Good-Flats-p-100.html",
      title: "Women Mesh Ballet Flats",
      priceUsd: 24.5,
      reviewCount: 12,
      mainImageUrl: "https://img.example.com/100.jpg",
      imageDhash: "ffffffffffffffff",
      isNewArrival: true,
    }, "mesh ballet flats", context)).toEqual({ passed: true });

    expect(filterCompetitorCandidate({
      productId: "101",
      canonicalUrl: "https://us.shein.com/Hot-p-101.html",
      title: "Popular Flats",
      priceUsd: 20,
      reviewCount: 120,
      mainImageUrl: "https://img.example.com/101.jpg",
      isNewArrival: false,
    }, "mesh ballet flats", context)).toMatchObject({ passed: false, reason: "review_count_exceeded:120>50" });

    expect(filterCompetitorCandidate({
      productId: "102",
      canonicalUrl: "https://us.shein.com/Pricey-p-102.html",
      title: "Luxury Heels",
      priceUsd: 79,
      reviewCount: 5,
      mainImageUrl: "https://img.example.com/102.jpg",
      isNewArrival: true,
    }, "heels", context)).toMatchObject({ passed: false, reason: "price_out_of_range:79" });

    expect(filterCompetitorCandidate({
      productId: "103",
      canonicalUrl: "https://us.shein.com/Brand-p-103.html",
      title: "Nike Inspired Running Sneakers",
      priceUsd: 25,
      reviewCount: 2,
      mainImageUrl: "https://img.example.com/103.jpg",
      isNewArrival: true,
    }, "sneakers", context)).toMatchObject({ passed: false, reason: "blocked_brand:nike" });

    expect(filterCompetitorCandidate({
      productId: "555",
      canonicalUrl: "https://us.shein.com/Existing-p-555.html",
      title: "Existing Shoe",
      priceUsd: 22,
      reviewCount: 3,
      mainImageUrl: "https://img.example.com/555.jpg",
      isNewArrival: true,
    }, "flats", context)).toMatchObject({ passed: false, reason: "already_selected_competitor" });

    expect(filterCompetitorCandidate({
      productId: "104",
      canonicalUrl: "https://us.shein.com/Similar-p-104.html",
      title: "Duplicate Image Flats",
      priceUsd: 22,
      reviewCount: 3,
      mainImageUrl: "https://img.example.com/104.jpg",
      imageDhash: "0000000000000003", // Hamming distance 2 <= 8
      isNewArrival: true,
    }, "flats", context)).toMatchObject({ passed: false, reason: "duplicate_or_cooldown_image_dhash" });
  });

  test("scores 1688 sales on a capped scale and treats unrelated metrics as unknown", () => {
    expect(["已售0", "成交10笔", "已售500双", "1,900+件", "月销1.2万+"].map(supplierSalesScore))
      .toEqual([0, 3, 7, 8, 10]);
    expect([null, "回头率90%", "成交3万元"].map(supplierSalesScore)).toEqual([5, 5, 5]);
  });

  test("prioritizes landed domestic cost but allows better quality to win a close comparison", () => {
    expect(supplierPreferenceScore(30, 30, 75)).toBeGreaterThan(supplierPreferenceScore(40, 30, 90));
    expect(supplierPreferenceScore(30, 30, 75)).toBeLessThan(supplierPreferenceScore(31, 30, 90));
  });

  test("prefers suppliers meeting MOQ and flags estimated weight/shipping", () => {
    const matches = [
      {
        productId: "111",
        canonicalUrl: "https://detail.1688.com/offer/111.html",
        title: "批发款高起批",
        mainImageUrl: "https://cbu01.alicdn.com/111.jpg",
        supplierPriceCny: 20,
        shippingCostCny: 0,
        weightKg: 0.45,
        moq: 10,
        salesHint: null,
        availableSizes: ["36", "37", "38", "39", "40"],
        coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
      },
      {
        productId: "222",
        canonicalUrl: "https://detail.1688.com/offer/222.html",
        title: "网纱芭蕾单鞋女一件代发",
        mainImageUrl: "https://cbu01.alicdn.com/222.jpg",
        supplierPriceCny: 28,
        shippingCostCny: null,
        weightKg: null,
        moq: 1,
        salesHint: "已售200双",
        availableSizes: ["36", "37", "38", "39", "40"],
        coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
      },
    ];
    expect(selectBestSupplierIndex(matches, 2)).toBe(1);
    const cheaper = { ...matches[1]!, availableSizes: [], coreSizeCoverage: { covered: 0, total: 5, missingSizes: [] } };
    const known = { ...matches[0]!, moq: 1, supplierPriceCny: 34 };
    expect(selectBestSupplierIndex([known, cheaper], 2)).toBe(1);
    expect(selectBestSupplierIndex([known, { ...cheaper, shippingCostCny: 7 }], 2)).toBe(0);
    expect(resolveSupplierEffectiveCostInputs(matches[1]!, "Women Mesh Ballet Flats")).toEqual({
      supplierPriceCny: 28,
      shippingCostCny: 5,
      shippingEstimated: true,
      weightKg: 0.55,
      weightEstimated: true,
      shoeType: "flat_heel",
    });
  });

  test("skips maxReviewCount cap for promotions and bestsellers while keeping it for new_arrivals", () => {
    const context = {
      config: baseConfig,
      existingCompetitorUrls: new Set<string>(),
      existingCompetitorIds: new Set<string>(),
      recentImageDhashes: [],
    };
    const highReviewItem = {
      productId: "301",
      canonicalUrl: "https://us.shein.com/Hot-Sale-Heels-p-301.html",
      title: "Hot Sale Strappy Heels",
      priceUsd: 24,
      reviewCount: 300,
      mainImageUrl: "https://img.example.com/301.jpg",
      isNewArrival: false,
    };

    expect(filterCompetitorCandidate(highReviewItem, "channel:new_arrivals", context, { channel: "new_arrivals" }))
      .toMatchObject({ passed: false, reason: "review_count_exceeded:300>50" });
    expect(filterCompetitorCandidate(highReviewItem, "channel:promotions", context, { channel: "promotions" }))
      .toEqual({ passed: true });
    expect(filterCompetitorCandidate(highReviewItem, "channel:bestsellers", context, { channel: "bestsellers" }))
      .toEqual({ passed: true });
  });

  test("applies loose SHEIN sales range (>100 and <1000) while passing items without sales", () => {
    const context = {
      config: { ...baseConfig, minSalesCount: 100, maxSalesCount: 1000 },
      existingCompetitorUrls: new Set<string>(),
      existingCompetitorIds: new Set<string>(),
      recentImageDhashes: [],
    };
    const makeItem = (salesCount?: number | null, salesText?: string | null) => ({
      productId: "310",
      canonicalUrl: "https://us.shein.com/Loafer-p-310.html",
      title: "Women Loafers",
      priceUsd: 24,
      reviewCount: 10,
      ...(salesCount !== undefined ? { salesCount } : {}),
      ...(salesText !== undefined ? { salesText } : {}),
      mainImageUrl: "https://img.example.com/310.jpg",
      isNewArrival: true,
    });

    // 缺失销量时宽松放行
    expect(filterCompetitorCandidate(makeItem(undefined), "channel:new_arrivals", context)).toEqual({ passed: true });
    expect(filterCompetitorCandidate(makeItem(null), "channel:new_arrivals", context)).toEqual({ passed: true });

    // <= 100 拦截（"100+ sold" 表示 >100，放行）
    expect(filterCompetitorCandidate(makeItem(80, "80 sold"), "channel:new_arrivals", context))
      .toMatchObject({ passed: false, reason: "sales_out_of_range:80<=100" });
    expect(filterCompetitorCandidate(makeItem(100, "100 sold"), "channel:new_arrivals", context))
      .toMatchObject({ passed: false, reason: "sales_out_of_range:100<=100" });
    expect(filterCompetitorCandidate(makeItem(100, "100+ sold"), "channel:new_arrivals", context))
      .toEqual({ passed: true });

    // 100 < sales < 1000 放行
    expect(filterCompetitorCandidate(makeItem(250, "250+ sold"), "channel:new_arrivals", context))
      .toEqual({ passed: true });

    // >= 1000 拦截
    expect(filterCompetitorCandidate(makeItem(1000, "1k+ sold"), "channel:new_arrivals", context))
      .toMatchObject({ passed: false, reason: "sales_out_of_range:1000>=1000" });
  });

  test("enforces minSalesCount=50, fallback minReviewCount=5 when sales missing, and maxListingAgeDays=90", () => {
    const now = new Date("2026-12-18T00:00:00.000Z");
    const context = {
      config: baseConfig,
      existingCompetitorUrls: new Set<string>(),
      existingCompetitorIds: new Set<string>(),
      recentImageDhashes: [],
    };
    const makeItem = (overrides: {
      salesCount?: number | null;
      salesText?: string | null;
      reviewCount?: number;
      listedAt?: string | null;
    } = {}) => ({
      productId: "311",
      canonicalUrl: "https://us.shein.com/Loafer-p-311.html",
      title: "Women Loafers",
      priceUsd: 24,
      reviewCount: overrides.reviewCount ?? 10,
      ...(overrides.salesCount !== undefined ? { salesCount: overrides.salesCount } : {}),
      ...(overrides.salesText !== undefined ? { salesText: overrides.salesText } : {}),
      ...(overrides.listedAt !== undefined ? { listedAt: overrides.listedAt } : {}),
      mainImageUrl: "https://img.example.com/311.jpg",
      isNewArrival: true,
    });

    // 默认销量下限 > 50（50+ sold 放行，50 无 + 拦截，40 拦截）
    expect(filterCompetitorCandidate(makeItem({ salesCount: 40, salesText: "40 sold", reviewCount: 0 }), "channel:new_arrivals", context, { now }))
      .toMatchObject({ passed: false, reason: "sales_out_of_range:40<=50" });
    expect(filterCompetitorCandidate(makeItem({ salesCount: 50, salesText: "50 sold", reviewCount: 0 }), "channel:new_arrivals", context, { now }))
      .toMatchObject({ passed: false, reason: "sales_out_of_range:50<=50" });
    expect(filterCompetitorCandidate(makeItem({ salesCount: 50, salesText: "50+ sold", reviewCount: 0 }), "channel:new_arrivals", context, { now }))
      .toEqual({ passed: true });
    expect(filterCompetitorCandidate(makeItem({ salesCount: 80, salesText: "80 sold", reviewCount: 0 }), "channel:new_arrivals", context, { now }))
      .toEqual({ passed: true });

    // 无销量时，评价 < 5 拦截（拒绝 0 评 0 销款）；评价 >= 5 放行；商家后台热销榜豁免
    expect(filterCompetitorCandidate(makeItem({ reviewCount: 0 }), "channel:new_arrivals", context, { now }))
      .toMatchObject({ passed: false, reason: "no_traction_zero_sales_and_low_reviews:0<5" });
    expect(filterCompetitorCandidate(makeItem({ reviewCount: 4 }), "channel:new_arrivals", context, { now }))
      .toMatchObject({ passed: false, reason: "no_traction_zero_sales_and_low_reviews:4<5" });
    expect(filterCompetitorCandidate(makeItem({ reviewCount: 5 }), "channel:new_arrivals", context, { now }))
      .toEqual({ passed: true });
    expect(filterCompetitorCandidate(makeItem({ reviewCount: 0 }), "channel:market_ranking", context, { now }))
      .toEqual({ passed: true });

    // 上架时间 > 90 天拦截；<= 90 天或缺失放行
    expect(filterCompetitorCandidate(makeItem({ reviewCount: 10, listedAt: "2026-09-01T00:00:00.000Z" }), "channel:new_arrivals", context, { now }))
      .toMatchObject({ passed: false, reason: "listing_too_old:108d>90d" });
    expect(filterCompetitorCandidate(makeItem({ reviewCount: 10, listedAt: "2026-11-20T00:00:00.000Z" }), "channel:new_arrivals", context, { now }))
      .toEqual({ passed: true });
  });

  test("deduplicates by productRelationId, resolves tiered rejection cooldowns, and analyzes market ranking deltas", () => {
    const context = {
      config: baseConfig,
      existingCompetitorUrls: new Set<string>(),
      existingCompetitorIds: new Set<string>(),
      existingRelationIds: new Set(["spu-shared-1"]),
      recentImageDhashes: [],
    };
    expect(filterCompetitorCandidate({
      productId: "302",
      productRelationId: "spu-shared-1",
      canonicalUrl: "https://us.shein.com/Pink-Variant-p-302.html",
      title: "Ballet Flats Pink",
      priceUsd: 24,
      reviewCount: 2,
      mainImageUrl: "https://img.example.com/302-pink.jpg",
      isNewArrival: true,
    }, "channel:new_arrivals", context, { channel: "new_arrivals" }))
      .toMatchObject({ passed: false, reason: "duplicate_relation_spu" });

    expect(resolveRejectionCooldownDays("temporary")).toBe(30);
    expect(resolveRejectionCooldownDays("infringement")).toBe(180);
    expect(resolveRejectionCooldownDays("craft_unsupported")).toBe(180);
    expect(resolveRejectionCooldownDays("wrong_category")).toBe(180);

    const prevItems = Array.from({ length: 10 }, (_, idx) => ({
      productId: `p-${idx + 1}`,
      rank: idx + 1,
    })).concat([{ productId: "p-30", rank: 30 }]);

    // Same period (top 10 identical): skips ranks <= maxConsumedRank (5)
    const samePeriodAnalysis = analyzeMarketRankingSignals(prevItems, {
      items: prevItems,
      maxConsumedRank: 5,
    });
    expect(samePeriodAnalysis.samePeriod).toBe(true);
    expect(samePeriodAnalysis.filteredIds?.has("p-1")).toBe(false);
    expect(samePeriodAnalysis.filteredIds?.has("p-6")).toBe(true);
    expect(samePeriodAnalysis.newMaxConsumedRank).toBe(30);

    // New period: detects new_entry and surging >= 20
    const nextItems = [
      { productId: "p-new-1", rank: 1 },
      { productId: "p-30", rank: 2 }, // rose +28
      { productId: "p-1", rank: 3 },
      { productId: "p-2", rank: 4 },
    ];
    const deltaAnalysis = analyzeMarketRankingSignals(nextItems, {
      items: prevItems,
      maxConsumedRank: 10,
    });
    expect(deltaAnalysis.samePeriod).toBe(false);
    expect(deltaAnalysis.orderedProductSignals.get("p-new-1")).toBe("new_entry");
    expect(deltaAnalysis.orderedProductSignals.get("p-30")).toBe("surging:+28");
    expect(deltaAnalysis.orderedProductSignals.has("p-1")).toBe(false);
  });

  test("evaluates hard gates (margin, resilience, MOQ, off-season) and computes 0-100 traffic-light score", () => {
    expect(extractLargeShoeSizes(["36", "38", "CN41", "EU42", "43"])).toEqual(["41", "42", "43"]);
    expect(isOffSeasonShoe("Women Winter Shearling Snow Boots", new Date("2026-05-01T00:00:00Z"))).toBe(true);
    expect(isOffSeasonShoe("Women Beach Flip Flops", new Date("2026-12-15T00:00:00Z"))).toBe(true);
    expect(isOffSeasonShoe("Women Mesh Ballet Flats", new Date("2026-05-01T00:00:00Z"))).toBe(false);

    const competitor = {
      productId: "401",
      canonicalUrl: "https://us.shein.com/Mesh-Ballet-Flats-p-401.html",
      title: "Women Mesh Ballet Flats",
      priceUsd: 26,
      reviewCount: 12,
      mainImageUrl: "https://img.example.com/401.jpg",
      isNewArrival: true,
    };
    const supplier = {
      productId: "9001",
      canonicalUrl: "https://detail.1688.com/offer/9001.html",
      title: "网纱芭蕾平底鞋",
      mainImageUrl: "https://cbu01.alicdn.com/9001.jpg",
      supplierPriceCny: 26,
      shippingCostCny: 0,
      weightKg: 0.45,
      moq: 1,
      salesHint: "已售500",
      availableSizes: ["36", "37", "38", "39", "40", "41", "42"],
      coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
    };
    const evaluation = evaluateWithForwarder({
      category: "women_shoes",
      productCode: "9001",
      supplierProductUrl: supplier.canonicalUrl,
      supplierPriceCny: 26,
      shippingCostCny: 0,
      weightKg: 0.45,
      competitorProductUrl: competitor.canonicalUrl,
      competitorPriceUsd: 26,
    }, null);

    // Green light with VLM upgrade
    const green = computeWeightedSelectionScore({
      evaluation,
      stressedMargin10Pct: 0.45,
      competitor,
      supplier,
      maxMoq: 2,
      keywordRankingType: "fast_growing",
      rankSignal: "new_entry",
      shoeTypePriceBand: { p25: 22, p50: 27, sampleSize: 10 },
      vlm: {
        status: "completed",
        model: "test-vl",
        ipRisk: "none",
        visualQuality: "good",
        diffDirection: "upgrade",
        diffPoints: ["鞋头更显瘦"],
        summary: "正向平替",
      },
      now: new Date("2026-04-01T00:00:00Z"),
    });
    expect(green.decision).toBe("green");
    expect(green.totalScore).toBeGreaterThanOrEqual(80);
    expect(green.gateFailures).toEqual([]);
    expect(green.dimensions.supply).toBe(17);
    const scoreFor = (salesHint: string) => computeWeightedSelectionScore({
      evaluation, stressedMargin10Pct: 0.45, competitor, maxMoq: 2,
      supplier: { ...supplier, salesHint, availableSizes: [], coreSizeCoverage: { covered: 0, total: 5, missingSizes: [] } },
      vlm: { status: "skipped_disabled" },
    });
    expect(scoreFor("已售500").dimensions.supply).toBe(green.dimensions.supply);
    expect(scoreFor("已售1万双").totalScore).toBeGreaterThan(scoreFor("已售10双").totalScore);
    const failedReview = computeWeightedSelectionScore({
      evaluation, stressedMargin10Pct: 0.45, competitor, maxMoq: 2,
      supplier: { ...supplier, moq: null },
      vlm: { status: "error" },
    });
    expect(failedReview).toMatchObject({
      decision: "red",
      gateFailures: ["GATE_VISUAL_REVIEW_REQUIRED"],
      dimensions: { supply: 10, vlm: 0 },
    });
    const negativeNet = computeWeightedSelectionScore({
      evaluation, stressedMargin10Pct: 0.45, competitor, supplier, maxMoq: 2,
      vlm: { status: "completed", matchLevel: "exact", ipRisk: "none", diffDirection: "upgrade", visualQuality: "good" },
      profitSandbox: {
        bestForwarderId: "yuntu", bestForwarderName: "云途", returnBufferRate: 0.15,
        returnAdjustedNetProfitUsd: -0.2, returnAdjustedNetMarginPct: -1,
        profitableCells3x3: 4, totalCells3x3: 9, forwarderCount: 1,
      },
    });
    expect(negativeNet.gateFailures).toEqual(["GATE_NET_PROFIT"]);
    expect(green.largeSizesCovered).toEqual(["41", "42"]);

    // Red light when VLM flags high IP risk even if margin is good
    const ipRed = computeWeightedSelectionScore({
      evaluation,
      stressedMargin10Pct: 0.45,
      competitor,
      supplier,
      maxMoq: 2,
      vlm: {
        status: "completed",
        model: "test-vl",
        ipRisk: "high",
        ipRiskNote: "疑似大牌红底/标志性五金",
        visualQuality: "good",
        diffDirection: "neutral",
      },
      now: new Date("2026-04-01T00:00:00Z"),
    });
    expect(ipRed.decision).toBe("red");
    expect(ipRed.gateFailures).toContain("GATE_IP_RISK");

    // Local hard gate flags low resilience + MOQ only
    const gateCheck = evaluateCandidateHardGates({
      evaluation,
      stressedMargin10Pct: 0.1,
      competitorTitle: "Women Mesh Ballet Flats",
      supplier: {
        ...supplier,
        moq: 5,
        coreSizeCoverage: { covered: 2, total: 5, missingSizes: ["CN38", "CN39", "CN40"] },
      },
      maxMoq: 2,
      now: new Date("2026-04-01T00:00:00Z"),
    });
    expect(gateCheck.passed).toBe(false);
    expect(gateCheck.failures).not.toContain("GATE_SIZE_GAP");
    expect(gateCheck.failures).toEqual(
      expect.arrayContaining(["GATE_PRICE_RESILIENCE", "GATE_MOQ"]),
    );

    // Visual mismatch triggers GATE_VISUAL_MISMATCH red light
    const mismatchRed = computeWeightedSelectionScore({
      evaluation,
      stressedMargin10Pct: 0.45,
      competitor,
      supplier,
      maxMoq: 2,
      vlm: {
        status: "completed",
        model: "test-vl",
        ipRisk: "none",
        visualQuality: "good",
        diffDirection: "neutral",
        matchLevel: "mismatch",
        matchNote: "竞品为尖头，1688为方头",
      },
      now: new Date("2026-04-01T00:00:00Z"),
    });
    expect(mismatchRed.decision).toBe("red");
    expect(mismatchRed.gateFailures).toContain("GATE_VISUAL_MISMATCH");
  });

  test("blocks competitors matching radar riskRules and demotes historically blocked suppliers in rankSupplierMatches", () => {
    const context = {
      config: baseConfig,
      existingCompetitorUrls: new Set<string>(),
      existingCompetitorIds: new Set<string>(),
      recentImageDhashes: [],
      riskRules: [
        {
          id: "rule-1",
          strategyPackId: "shein-us-women-shoes",
          ruleType: "trademark_term" as const,
          pattern: "red bottom",
          matchMode: "token" as const,
          severity: "block" as const,
          source: "seed" as const,
          note: null,
          enabled: true,
          createdAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    };

    expect(
      filterCompetitorCandidate(
        {
          productId: "601",
          canonicalUrl: "https://us.shein.com/Good-Flats-p-100.html",
          title: "Women Red Bottom Stiletto Pumps",
          priceUsd: 28,
          reviewCount: 5,
          mainImageUrl: "https://img.example.com/100.jpg",
          isNewArrival: true,
        },
        "pumps",
        context,
      ),
    ).toMatchObject({ passed: false, reason: "risk_rule:trademark_term:red bottom" });

    const matches = [
      {
        productId: "111",
        canonicalUrl: "https://detail.1688.com/offer/111.html",
        title: "低价但被拉黑工厂",
        mainImageUrl: "https://cbu01.alicdn.com/111.jpg",
        supplierPriceCny: 20,
        shippingCostCny: 0,
        weightKg: 0.45,
        moq: 1,
        salesHint: null,
        availableSizes: ["36", "37", "38", "39", "40"],
        coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
      },
      {
        productId: "222",
        canonicalUrl: "https://detail.1688.com/offer/222.html",
        title: "合规优质工厂",
        mainImageUrl: "https://cbu01.alicdn.com/222.jpg",
        supplierPriceCny: 26,
        shippingCostCny: 0,
        weightKg: 0.45,
        moq: 1,
        salesHint: null,
        availableSizes: ["36", "37", "38", "39", "40"],
        coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
      },
    ];
    const ranked = rankSupplierMatches(matches, 2, new Set(["111"]));
    expect(ranked).toEqual([1, 0]);
  });

  test("applies data-driven categoryScope anchor & filtering for both shoes and arbitrary custom categories", () => {
    const shoesScope = {
      searchAnchorTerm: "women shoes",
      platformCategoryIds: ["1745"],
      includeTerms: ["shoe", "shoes", "heel", "heels", "boot", "boots", "sandal", "sandals", "flat", "flats"],
      excludeTerms: ["sock", "socks", "insole", "shoe rack", "handbag", "men's"],
    };

    // Broad keyword gets anchor appended; specific keyword & SKC stay unchanged
    expect(applyCategorySearchAnchor("burgundy bow", shoesScope)).toBe("burgundy bow women shoes");
    expect(applyCategorySearchAnchor("mesh ballet flats", shoesScope)).toBe("mesh ballet flats");
    expect(applyCategorySearchAnchor("sx26010112345", shoesScope)).toBe("sx26010112345");

    // Exclude terms block accessories/wrong gender even if title contains shoe
    expect(checkCompetitorCategoryScope({ title: "5 Pairs Invisible No Show Socks for Women Shoes" }, shoesScope))
      .toMatchObject({ passed: false, reason: "wrong_category:excluded:socks" });
    // Native platformCategoryId passes when not excluded
    expect(checkCompetitorCategoryScope({ title: "Minimalist Summer Chic Style", platformCategoryId: "1745" }, shoesScope))
      .toEqual({ passed: true });
    // Non-shoe product without matching categoryId is blocked
    expect(checkCompetitorCategoryScope({ title: "Women Burgundy Satin Shoulder Bag" }, shoesScope))
      .toMatchObject({ passed: false, reason: "wrong_category:unmatched" });

    // Arbitrary custom category (pet supplies) works purely from config with zero hardcoded logic
    const petScope = {
      searchAnchorTerm: "dog harness",
      includeTerms: ["harness", "leash", "collar", "dog"],
      excludeTerms: ["cat litter", "aquarium"],
    };
    expect(applyCategorySearchAnchor("breathable mesh", petScope)).toBe("breathable mesh dog harness");
    expect(applyCategorySearchAnchor("reflective dog leash", petScope)).toBe("reflective dog leash");

    const context = {
      config: baseConfig,
      existingCompetitorUrls: new Set<string>(),
      existingCompetitorIds: new Set<string>(),
      recentImageDhashes: [],
      categoryScope: petScope,
    };
    expect(
      filterCompetitorCandidate(
        {
          productId: "701",
          canonicalUrl: "https://us.shein.com/Good-Flats-p-100.html",
          title: "Breathable Mesh Adjustable Dog Harness",
          priceUsd: 18,
          reviewCount: 6,
          mainImageUrl: "https://img.example.com/100.jpg",
          isNewArrival: true,
        },
        "breathable mesh",
        context,
      ),
    ).toEqual({ passed: true });
    expect(
      filterCompetitorCandidate(
        {
          productId: "702",
          canonicalUrl: "https://us.shein.com/Good-Flats-p-100.html",
          title: "Women Mesh Ballet Flats",
          priceUsd: 24,
          reviewCount: 4,
          mainImageUrl: "https://img.example.com/100.jpg",
          isNewArrival: true,
        },
        "breathable mesh",
        context,
      ),
    ).toMatchObject({ passed: false, reason: "wrong_category:unmatched" });
  });

  test("relaxes traction floor for new_arrivals while keeping age/price/cap gates, and skips GATE_SIZE_GAP for non-size packs", () => {
    const now = new Date("2026-12-18T00:00:00.000Z");
    const context = {
      config: baseConfig,
      existingCompetitorUrls: new Set<string>(),
      existingCompetitorIds: new Set<string>(),
      recentImageDhashes: [],
    };
    const zeroReviewNewArrival = {
      productId: "801",
      canonicalUrl: "https://us.shein.com/Fresh-Ballet-p-801.html",
      title: "Fresh Ballet Flats",
      priceUsd: 24,
      reviewCount: 0,
      listedAt: "2026-12-10T00:00:00.000Z",
      mainImageUrl: "https://img.example.com/801.jpg",
      isNewArrival: true,
      channel: "new_arrivals" as const,
    };

    // new_arrivals passes with 0 reviews and missing salesCount
    expect(filterCompetitorCandidate(zeroReviewNewArrival, "channel:new_arrivals", context, { channel: "new_arrivals", now }))
      .toEqual({ passed: true });
    // new_arrivals still enforces maxListingAgeDays and maxReviewCount
    expect(
      filterCompetitorCandidate(
        { ...zeroReviewNewArrival, listedAt: "2026-08-01T00:00:00.000Z" },
        "channel:new_arrivals",
        context,
        { channel: "new_arrivals", now },
      ),
    ).toMatchObject({ passed: false, reason: expect.stringContaining("listing_too_old") });
    // bestsellers still enforces minSalesCount
    expect(
      filterCompetitorCandidate(
        { ...zeroReviewNewArrival, salesCount: 10, channel: "bestsellers" },
        "channel:bestsellers",
        context,
        { channel: "bestsellers", now },
      ),
    ).toMatchObject({ passed: false, reason: "sales_out_of_range:10<=50" });

    // Non-size strategy pack (bags) uses pack default weight, skips shoe off-season, and skips GATE_SIZE_GAP
    const bagsPack = buildCustomStrategyPack({
      id: "shein-us-bags",
      displayName: "SHEIN US 箱包",
      categoryCode: "bags",
    });
    expect(estimateProductWeight("Women Quilted Crossbody Bag", bagsPack)).toEqual({
      shoeType: "other",
      weightKg: 0.4,
    });
    expect(estimateProductWeight("Women Oversized Puffer Coat", SHEIN_US_WOMEN_APPAREL_PACK)).toEqual({
      shoeType: "coat",
      weightKg: 0.65,
    });
    expect(isOffSeasonProduct("Beach Flip Flops Bag Charm", new Date("2026-12-15T00:00:00Z"), bagsPack)).toBe(false);

    const bagEval = evaluateWithForwarder({
      category: "bags",
      productCode: "bag-1",
      supplierProductUrl: "https://detail.1688.com/offer/8811.html",
      supplierPriceCny: 25,
      shippingCostCny: 0,
      weightKg: 0.4,
      competitorProductUrl: "https://us.shein.com/Bag-p-8811.html",
      competitorPriceUsd: 26,
    }, null);
    const bagGate = evaluateCandidateHardGates({
      evaluation: bagEval,
      stressedMargin10Pct: 0.35,
      competitorTitle: "Women Crossbody Bag",
      supplier: {
        productId: "8811",
        canonicalUrl: "https://detail.1688.com/offer/8811.html",
        title: "斜挎包女",
        mainImageUrl: "",
        supplierPriceCny: 25,
        shippingCostCny: 0,
        weightKg: 0.4,
        moq: 1,
        salesHint: null,
        availableSizes: ["均码"],
        coreSizeCoverage: { covered: 0, total: 0, missingSizes: [] },
      },
      maxMoq: 2,
      strategyPack: bagsPack,
      now,
    });
    expect(bagGate.passed).toBe(true);
    expect(bagGate.failures).not.toContain("GATE_SIZE_GAP");

    const bagScore = computeWeightedSelectionScore({
      evaluation: bagEval,
      stressedMargin10Pct: 0.35,
      competitor: {
        productId: "8811",
        canonicalUrl: "https://us.shein.com/Bag-p-8811.html",
        title: "Women Crossbody Bag",
        priceUsd: 26,
        reviewCount: 10,
        mainImageUrl: "https://img.example.com/8811.jpg",
        isNewArrival: true,
      },
      supplier: {
        productId: "8811",
        canonicalUrl: "https://detail.1688.com/offer/8811.html",
        title: "斜挎包女",
        mainImageUrl: "",
        supplierPriceCny: 25,
        shippingCostCny: 0,
        weightKg: 0.4,
        moq: 1,
        salesHint: null,
        availableSizes: [],
        coreSizeCoverage: { covered: 0, total: 0, missingSizes: [] },
      },
      maxMoq: 2,
      strategyPack: bagsPack,
      vlm: { status: "skipped_unconfigured" },
      now,
    });
    expect(bagScore.deductions.some((d) => d.includes("41-43"))).toBe(false);
    expect(bagScore.largeSizesCovered).toEqual([]);
  });

  test("flags suspiciously high competitor price relative to category price band", () => {
    expect(isSuspiciouslyHighCompetitorPrice(28.58, { p25: 12.1, p50: 15.18, sampleSize: 64 })).toBe(true);
    expect(isSuspiciouslyHighCompetitorPrice(18.0, { p25: 12.1, p50: 15.18, sampleSize: 64 })).toBe(false);
    expect(isSuspiciouslyHighCompetitorPrice(28.58, { p25: 12.1, p50: 15.18, sampleSize: 5 })).toBe(false);
    expect(isSuspiciouslyHighCompetitorPrice(28.58, null)).toBe(false);
  });
});
