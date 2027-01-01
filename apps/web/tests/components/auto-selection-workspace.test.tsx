import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import {
  AutoSelectionWorkspace,
  classifyCandidateGrade,
  filterAutoSelectionCandidates,
  formatReviewStatus,
  formatRunOptionLabel,
  formatSourceBreakdownText,
  shouldAutoExpandRunProgress,
  summarizeCandidatePool,
} from "../../src/components/auto-selection-workspace.js";
import type {
  AutoSelectionCandidateRecord,
  AutoSelectionRunRecord,
} from "../../src/lib/auto-selection-types.js";

function makeRun(overrides: Partial<AutoSelectionRunRecord> = {}): AutoSelectionRunRecord {
  return {
    runId: "run-1",
    category: "women_shoes",
    status: "completed",
    config: {
      category: "women_shoes",
      channels: ["new_arrivals"],
      keywords: [],
      sort: "newest",
      maxReviewCount: 50,
      minPriceUsd: 10,
      maxPriceUsd: 45,
      maxCompetitors: 30,
      perKeywordLimit: 25,
      imageSearchLimit: 5,
      maxMoq: 2,
    },
    progress: {
      keywordIndex: 1,
      totalKeywords: 1,
      discoveredCompetitors: 30,
      filteredOutCompetitors: 12,
      passedCompetitors: 18,
      matchedCandidates: 15,
      recommendedCount: 3,
      failedSourcingCount: 3,
    },
    scheduleConfig: { enabled: false },
    pausePlatform: null,
    pauseReason: null,
    pauseRecoveryUrl: null,
    errorDetail: null,
    createdAt: "2026-12-18T10:30:00.000Z",
    updatedAt: "2026-12-18T10:35:00.000Z",
    startedAt: "2026-12-18T10:30:05.000Z",
    finishedAt: "2026-12-18T10:35:00.000Z",
    ...overrides,
  };
}

function makeCandidate(overrides: Partial<AutoSelectionCandidateRecord> = {}): AutoSelectionCandidateRecord {
  return {
    candidateId: "cand-1",
    runId: "run-1",
    category: "women_shoes",
    sourceKeyword: "channel:new_arrivals",
    keywordRankingType: "fast_growing",
    competitorProductId: "shein-1",
    competitorProductUrl: "https://us.shein.com/item-1.html",
    competitorTitle: "Women Chunky Loafers",
    competitorPriceUsd: 24,
    competitorReviewCount: 12,
    competitorImageUrl: "https://img.example.com/1.jpg",
    imageDhash: null,
    shoeType: "loafers",
    filterStatus: "passed",
    filterReason: null,
    supplierMatches: [
      {
        productId: "1688-1",
        canonicalUrl: "https://detail.1688.com/offer/1.html",
        title: "乐福鞋女款",
        mainImageUrl: "https://img.example.com/s1.jpg",
        supplierPriceCny: 35,
        shippingCostCny: 5,
        weightKg: 0.65,
        moq: 1,
        salesHint: "月销 500+",
        availableSizes: ["36", "37", "38", "39", "40"],
        coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
      },
    ],
    selectedSupplierIndex: 0,
    supplierProductId: "1688-1",
    supplierProductUrl: "https://detail.1688.com/offer/1.html",
    supplierPriceCny: 35,
    shippingCostCny: 5,
    shippingEstimated: false,
    weightKg: 0.65,
    weightEstimated: false,
    moq: 1,
    coreSizeCoverage: { covered: 5, total: 5, missingSizes: [] },
    productCode: "1688-1",
    forwarderId: null,
    evaluation: null,
    recommended: true,
    rankScore: 88,
    aiScore: 86,
    aiScoreDetail: {
      totalScore: 86,
      decision: "green",
      gateFailures: [],
      stressedMargin10Pct: 0.18,
      shoeTypePriceBand: null,
      largeSizesCovered: ["40", "41"],
      dimensions: { market: 26, price: 22, supply: 18, vlm: 20 },
      deductions: [],
      vlm: { status: "completed", matchLevel: "exact", ipRisk: "none", diffDirection: "neutral" },
    },
    reviewStatus: "pending",
    cooldownUntil: null,
    promotedSelectionId: null,
    sourcingError: null,
    createdAt: "2026-12-18T10:31:00.000Z",
    updatedAt: "2026-12-18T10:32:00.000Z",
    ...overrides,
  };
}

describe("auto selection workspace helpers & rendering", () => {
  test("classifies candidate grades mutually exclusively and summarizes pool accurately", () => {
    const greenPending = makeCandidate({ candidateId: "c-green", reviewStatus: "pending" });
    const yellowPromoted = makeCandidate({
      candidateId: "c-yellow",
      reviewStatus: "promoted",
      recommended: false,
      aiScoreDetail: {
        ...makeCandidate().aiScoreDetail!,
        decision: "yellow",
        totalScore: 68,
      },
    });
    const redPending = makeCandidate({
      candidateId: "c-red",
      reviewStatus: "pending",
      recommended: false,
      weightEstimated: true,
      aiScoreDetail: {
        ...makeCandidate().aiScoreDetail!,
        decision: "red",
        totalScore: 42,
      },
    });
    const unmatchedPending = makeCandidate({
      candidateId: "c-unmatched",
      reviewStatus: "pending",
      supplierMatches: [],
      supplierProductId: null,
      supplierProductUrl: null,
      recommended: false,
      aiScoreDetail: null,
      sourcingError: "1688 未搜到同款",
    });
    const unmatchedRejected = makeCandidate({
      candidateId: "c-unmatched-rej",
      reviewStatus: "rejected",
      supplierMatches: [],
      supplierProductId: null,
      supplierProductUrl: null,
      recommended: false,
      aiScoreDetail: null,
    });

    const items = [greenPending, yellowPromoted, redPending, unmatchedPending, unmatchedRejected];
    expect(classifyCandidateGrade(greenPending)).toBe("green");
    expect(classifyCandidateGrade(yellowPromoted)).toBe("yellow");
    expect(classifyCandidateGrade(redPending)).toBe("red");
    expect(classifyCandidateGrade(unmatchedPending)).toBe("unmatched");

    const summary = summarizeCandidatePool(items);
    expect(summary).toEqual({
      total: 5,
      pending: 3,
      promoted: 1,
      rejected: 1,
      green: 1,
      yellow: 1,
      red: 1,
      unmatched: 2,
      estimated: 1,
      cleanupCandidatesCount: 2,
    });
    expect(summary.green + summary.yellow + summary.red + summary.unmatched).toBe(summary.total);
  });

  test("filters candidates orthogonally by review status and AI grade", () => {
    const items = [
      makeCandidate({ candidateId: "c1", reviewStatus: "pending" }),
      makeCandidate({ candidateId: "c2", reviewStatus: "promoted" }),
      makeCandidate({
        candidateId: "c3",
        reviewStatus: "pending",
        supplierProductUrl: null,
        supplierMatches: [],
        aiScoreDetail: null,
      }),
      makeCandidate({
        candidateId: "c4",
        reviewStatus: "pending",
        weightEstimated: true,
        aiScoreDetail: { ...makeCandidate().aiScoreDetail!, decision: "red" },
      }),
    ];

    expect(filterAutoSelectionCandidates(items, "pending", "green").map((i) => i.candidateId)).toEqual(["c1"]);
    expect(filterAutoSelectionCandidates(items, "all", "unmatched").map((i) => i.candidateId)).toEqual(["c3"]);
    expect(filterAutoSelectionCandidates(items, "pending", "estimated").map((i) => i.candidateId)).toEqual(["c4"]);
    expect(filterAutoSelectionCandidates(items, "promoted", "green").map((i) => i.candidateId)).toEqual(["c2"]);
    expect(filterAutoSelectionCandidates(items, "pending", "green", "c4").map((i) => i.candidateId)).toEqual(["c1", "c4"]);
    expect(filterAutoSelectionCandidates(items, "pending", "green", "c2").map((i) => i.candidateId)).toEqual(["c1"]);
  });

  test("auto-expands run progress only when active, paused, failed, or warning", () => {
    expect(shouldAutoExpandRunProgress(null, [], false)).toBe(false);
    expect(shouldAutoExpandRunProgress(makeRun({ status: "completed" }), [], false)).toBe(false);
    expect(shouldAutoExpandRunProgress(makeRun({ status: "cancelled" }), [], false)).toBe(false);
    expect(shouldAutoExpandRunProgress(makeRun({ status: "completed" }), ["仅抓到部分"], false)).toBe(true);
    expect(shouldAutoExpandRunProgress(makeRun({ status: "completed" }), [], true)).toBe(true);
    expect(shouldAutoExpandRunProgress(makeRun({ status: "running" }), [], false)).toBe(true);
    expect(shouldAutoExpandRunProgress(makeRun({ status: "paused_auth" }), [], false)).toBe(true);
    expect(shouldAutoExpandRunProgress(makeRun({ status: "failed" }), [], false)).toBe(true);
  });

  test("formats run selector option label with funnel counts and Chinese review labels", () => {
    const label = formatRunOptionLabel(makeRun());
    expect(label).toContain("抓30 → 入池18（绿灯3）");
    expect(formatReviewStatus("pending").label).toBe("待审核");
    expect(formatReviewStatus("promoted").label).toBe("已入选");
    expect(formatReviewStatus("rejected").label).toBe("已淘汰");
  });

  test("renders collapsed funnel for clean completed run and expanded stages for running run", () => {
    const completedRun = makeRun({ status: "completed" });
    const candidates = [
      makeCandidate({
        candidateId: "c1",
        reviewStatus: "pending",
        competitorSalesCount: 300,
        competitorSalesText: "300+ sold",
        competitorListedAt: "2026-12-01T00:00:00.000Z",
      }),
      makeCandidate({
        candidateId: "c2",
        reviewStatus: "pending",
        supplierProductUrl: null,
        supplierMatches: [],
        recommended: false,
        aiScoreDetail: null,
      }),
    ];

    const completedHtml = renderToStaticMarkup(
      <AutoSelectionWorkspace
        initialData={{
          available: true,
          keywords: { latestSnapshot: null, localCsvSnapshot: null },
          runs: [completedRun],
          candidates,
        }}
        forwarders={null}
        stores={[]}
      />,
    );

    expect(completedHtml).toContain("抓 30 → 过滤入池 18 → 1688 匹配 15 → 绿灯推荐 3");
    expect(completedHtml).toContain("展开执行详情");
    expect(completedHtml).toContain("近30天成交判定");
    expect(completedHtml).toContain("目标色码均有现货");
    expect(completedHtml).toContain("保存核验并重算");
    expect(completedHtml).not.toContain("压价10%毛利");
    expect(completedHtml).toContain("删除批次");
    expect(completedHtml).toContain("收起批次栏");
    expect(completedHtml).toContain("清理已审完");
    expect(completedHtml).toContain("清理失败");
    expect(completedHtml).not.toContain("阶段 1 · 竞品数据抓取");
    expect(completedHtml).toContain("归属：12-18 10:30 · 平台新品");
    expect(completedHtml).toContain("入池 2 款");
    expect(completedHtml).toContain("待审核");
    expect(completedHtml).toContain("销量 300+ sold");
    expect(completedHtml).toContain("上架 2026-12-01");
    expect(completedHtml).not.toContain(">pending<");
    expect(completedHtml).toContain("全部历史待审核");

    const runningHtml = renderToStaticMarkup(
      <AutoSelectionWorkspace
        initialData={{
          available: true,
          keywords: { latestSnapshot: null, localCsvSnapshot: null },
          runs: [makeRun({ status: "running" })],
          candidates,
        }}
        forwarders={null}
        stores={[]}
      />,
    );

    expect(runningHtml).toContain("收起执行详情");
    expect(runningHtml).toContain("阶段 1 · 竞品数据抓取");
  });

  test("scopes AI grade filter counts to the active review status filter", () => {
    const baseYellow = {
      ...makeCandidate().aiScoreDetail!,
      decision: "yellow" as const,
      totalScore: 66,
    };
    const baseRed = {
      ...makeCandidate().aiScoreDetail!,
      decision: "red" as const,
      totalScore: 40,
    };
    const candidates = [
      // 3 pending yellow + 2 pending red = 5 pending
      makeCandidate({ candidateId: "p-y-1", reviewStatus: "pending", recommended: false, aiScoreDetail: baseYellow }),
      makeCandidate({ candidateId: "p-y-2", reviewStatus: "pending", recommended: false, aiScoreDetail: baseYellow }),
      makeCandidate({ candidateId: "p-y-3", reviewStatus: "pending", recommended: false, aiScoreDetail: baseYellow }),
      makeCandidate({ candidateId: "p-r-1", reviewStatus: "pending", recommended: false, aiScoreDetail: baseRed }),
      makeCandidate({ candidateId: "p-r-2", reviewStatus: "pending", recommended: false, aiScoreDetail: baseRed }),
      // 5 promoted yellow
      makeCandidate({ candidateId: "pr-y-1", reviewStatus: "promoted", recommended: false, aiScoreDetail: baseYellow }),
      makeCandidate({ candidateId: "pr-y-2", reviewStatus: "promoted", recommended: false, aiScoreDetail: baseYellow }),
      makeCandidate({ candidateId: "pr-y-3", reviewStatus: "promoted", recommended: false, aiScoreDetail: baseYellow }),
      makeCandidate({ candidateId: "pr-y-4", reviewStatus: "promoted", recommended: false, aiScoreDetail: baseYellow }),
      makeCandidate({ candidateId: "pr-y-5", reviewStatus: "promoted", recommended: false, aiScoreDetail: baseYellow }),
    ];

    const html = renderToStaticMarkup(
      <AutoSelectionWorkspace
        initialData={{
          available: true,
          keywords: { latestSnapshot: null, localCsvSnapshot: null },
          runs: [makeRun({ status: "completed" })],
          candidates,
        }}
        forwarders={null}
        stores={[]}
      />,
    );

    expect(html).toContain("入池 10 款");
    expect(html).toContain("待审核 (5)");
    expect(html).toContain("已入选 (5)");
    expect(html).toContain("黄灯复核 (3)");
    expect(html).toContain("红灯拦截 (2)");
    expect(html).not.toContain("黄灯复核 (8)");
    expect(html).toContain("极速 5 秒审图模式 (5)");
    expect(html).toContain("列表模式 (5)");
  });

  test("formats source breakdown without double-counting filtered items as in-run duplicates", () => {
    const exactCase = formatSourceBreakdownText({
      sourceKey: "channel:new_arrivals",
      label: "平台新品",
      sourceType: "platform_channel",
      status: "ok",
      rawFetchedCount: 20,
      discoveredCount: 20,
      filteredOutCount: 20,
      passedCount: 0,
      alreadyKnownCount: 20,
      inRunDuplicateCount: 0,
      filterBreakdown: {
        already_selected_competitor: 13,
        review_count_exceeded: 7,
      },
      updatedAt: "2026-12-20T08:00:00.000Z",
    });
    expect(exactCase).not.toContain("重复");
    expect(exactCase).toBe("淘汰 20 条（已选竞品去重 13、评论超上限 7）");

    const legacyFallback = formatSourceBreakdownText({
      sourceKey: "channel:new_arrivals",
      label: "平台新品",
      sourceType: "platform_channel",
      status: "ok",
      rawFetchedCount: 20,
      discoveredCount: 20,
      filteredOutCount: 20,
      passedCount: 0,
      alreadyKnownCount: 20,
      filterBreakdown: {
        already_selected_competitor: 13,
        review_count_exceeded: 7,
      },
      updatedAt: "2026-12-20T08:00:00.000Z",
    });
    expect(legacyFallback).not.toContain("重复");
    expect(legacyFallback).toBe("淘汰 20 条（已选竞品去重 13、评论超上限 7）");

    const withRealInRunDup = formatSourceBreakdownText({
      sourceKey: "channel:new_arrivals",
      label: "平台新品",
      sourceType: "platform_channel",
      status: "ok",
      rawFetchedCount: 20,
      discoveredCount: 17,
      filteredOutCount: 17,
      passedCount: 0,
      alreadyKnownCount: 10,
      inRunDuplicateCount: 3,
      filterBreakdown: {
        already_selected_competitor: 10,
        review_count_exceeded: 7,
      },
      updatedAt: "2026-12-20T08:00:00.000Z",
    });
    expect(withRealInRunDup).toBe(
      "重复 3 条；淘汰 17 条（已选竞品去重 10、评论超上限 7）",
    );
  });

  test("renders anomaly price badge and marks GATE_PRICE_ANOMALY_REVIEW_REQUIRED as pending review", () => {
    const anomalyCandidate = makeCandidate({
      competitorPriceUsd: 28.58,
      aiScoreDetail: {
        totalScore: 55,
        decision: "red",
        gateFailures: ["GATE_PRICE_ANOMALY_REVIEW_REQUIRED"],
        stressedMargin10Pct: 0.48,
        shoeTypePriceBand: { p25: 12.1, p50: 15.18, sampleSize: 64 },
        largeSizesCovered: [],
        dimensions: { market: 21, price: 19, supply: 15, vlm: 0 },
        deductions: ["竞品售价 $28.58 远高于同鞋型中位数 ($15.2)，疑似 SHEIN 风控异常价，请核实或重新抓价"],
        vlm: { status: "skipped_hard_gate" },
      },
    });
    const html = renderToStaticMarkup(
      <AutoSelectionWorkspace
        initialData={{
          available: true,
          keywords: { latestSnapshot: null, localCsvSnapshot: null },
          runs: [makeRun({ status: "completed" })],
          candidates: [anomalyCandidate],
        }}
        forwarders={null}
        stores={[]}
      />,
    );
    expect(html).toContain("疑似异常价");
    expect(html).toContain("待复核 55分");
    expect(html).toContain("改价");
    expect(html).toContain("重新抓价");
  });
});

test("estimated shipping weight and unverified price are not checked off", async () => {
  const { buildCandidateGateChecklist } = await import("../../src/components/selection/auto-selection-helpers.js");
  const { evaluateAutoSelectionWithForwarder } = await import("../../../api/src/modules/selection/product-selection.js");
  const evaluation = evaluateAutoSelectionWithForwarder({
    category: "women_shoes", supplierPriceCny: 20, weightKg: 0.55, shippingCostCny: 5, competitorPriceUsd: 25,
  }, null);
  const checks = buildCandidateGateChecklist(makeCandidate({ weightEstimated: true, evaluation: { ...evaluation, input: { ...evaluation.input, category: "women_shoes" } } }));
  expect(checks.items.filter(i => ["weight", "purchase_price"].includes(i.key)).map(i => i.status)).toEqual(["skip", "skip"]);
});

test("only the active shoe offer can reuse its draft and unsaved proof blocks promotion", async () => {
  const { candidateDraft, needsShoeSave } = await import("../../src/components/selection/auto-selection-helpers.js");
  const first = makeCandidate();
  const draft = { ...candidateDraft(first), shoeVerification: { productId: "1688-1", exact: true } };
  expect(needsShoeSave(first, candidateDraft(first, draft))).toBe(true);
  const next = makeCandidate({ supplierProductId: "1688-2", supplierPriceCny: 43 });
  expect(candidateDraft(next, draft)).toEqual(candidateDraft(next));
  expect(needsShoeSave(next, candidateDraft(next))).toBe(false);
});

test("shoe opportunity shows coverage, source and the first-stage warning", async () => {
  const { ShoeEvidence } = await import("../../src/components/selection/shoe-market.js");
  expect(renderToStaticMarkup(<ShoeEvidence signal="new_entry" />)).toBe("");
  const html = renderToStaticMarkup(<ShoeEvidence signal="shoe:00001|机会 55/100 · 2026-12-20 至 2026-12-26 · 商品#4 · 证据不足 · 覆盖 3/6 · 来源 鞋01、鞋07" />);
  expect(html).toContain("覆盖 3/6");
  expect(html).toContain("鞋01、鞋07");
  expect(html).toContain("仍需人工核实货源");
});

test("shoe operators can compare exact, similar and unknown offers separately", async () => {
  const { ShoeComparison } = await import("../../src/components/selection/shoe-review.js");
  const base = makeCandidate().supplierMatches[0]!;
  const candidate = makeCandidate({supplierMatches:[
    {...base,supplierName:"示例鞋厂",shoeVlm:{status:"completed",matchLevel:"exact"}},
    {...base,productId:"2",supplierPriceCny:40,shoeVlm:{status:"completed",matchLevel:"close_variant"}},
    {...base,productId:"3",weightKg:null},
  ]});
  const html = renderToStaticMarkup(<ShoeComparison candidate={candidate} busy={false} onSwitch={()=>{}}/>);
  for (const label of ["示例鞋厂","相似款","待比对","重量待核","+5.00"]) expect(html).toContain(label);
});
