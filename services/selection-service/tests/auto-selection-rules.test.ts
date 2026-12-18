import { describe, expect, test } from "vitest";
import {
  analyzeMarketRankingSignals,
  computeWeightedSelectionScore,
  defaultAutoSelectionConfig,
  estimateWomenShoeWeight,
  evaluateCandidateHardGates,
  extractLargeShoeSizes,
  filterCompetitorCandidate,
  isOffSeasonShoe,
  resolveRejectionCooldownDays,
  resolveSupplierEffectiveCostInputs,
  selectBestSupplierIndex,
  type AutoSelectionConfig,
} from "../src/auto-selection-rules.js";
import { evaluateWithForwarder } from "../src/product-selection.js";

const baseConfig: AutoSelectionConfig = {
  ...defaultAutoSelectionConfig,
  keywords: [{ keyword: "mesh ballet flats", rankingType: "fast_growing" }],
};

describe("auto selection rules", () => {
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

  test("prefers suppliers meeting MOQ and core size coverage and flags estimated weight/shipping", () => {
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
    expect(selectBestSupplierIndex(matches, 2, 4)).toBe(1);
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

  test("evaluates hard gates (margin, resilience, MOQ, size gap, off-season) and computes 0-100 traffic-light score", () => {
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
      minCoreSizesCovered: 4,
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
    expect(green.largeSizesCovered).toEqual(["41", "42"]);

    // Red light when VLM flags high IP risk even if margin is good
    const ipRed = computeWeightedSelectionScore({
      evaluation,
      stressedMargin10Pct: 0.45,
      competitor,
      supplier,
      maxMoq: 2,
      minCoreSizesCovered: 4,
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

    // Local hard gate flags low resilience + MOQ + size gap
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
      minCoreSizesCovered: 4,
      now: new Date("2026-04-01T00:00:00Z"),
    });
    expect(gateCheck.passed).toBe(false);
    expect(gateCheck.failures).toEqual(
      expect.arrayContaining(["GATE_PRICE_RESILIENCE", "GATE_MOQ", "GATE_SIZE_GAP"]),
    );
  });
});
