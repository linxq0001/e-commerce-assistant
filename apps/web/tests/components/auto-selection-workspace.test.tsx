import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import {
  AutoSelectionWorkspace,
  classifyCandidateGrade,
  filterAutoSelectionCandidates,
  formatReviewStatus,
  formatRunOptionLabel,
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
      minCoreSizesCovered: 4,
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
});
