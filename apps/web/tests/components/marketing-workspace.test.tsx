import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type {
  MarketingDiscountCampaignView,
  MarketingPlatformCampaignView,
  MarketingProposalView,
  MarketingStoreSkcView,
} from "@commerce/contracts";
import { MarketingCampaignsTab } from "../../src/components/marketing/marketing-campaigns-tab.js";
import { MarketingProposalsTab } from "../../src/components/marketing/marketing-proposals-tab.js";
import { MarketingSkcsTab } from "../../src/components/marketing/marketing-skcs-tab.js";
import { formatDateTimeLa } from "../../src/components/marketing/marketing-helpers.js";
import { MarketingWorkspace } from "../../src/components/marketing/marketing-workspace.js";
import {
  approveMarketingProposal,
  executeMarketingProposal,
  patchMarketingProposal,
  rejectMarketingProposal,
  triggerMarketingInspection,
} from "../../src/lib/marketing-service-client.js";

const sampleProposal: MarketingProposalView = {
  proposalId: "prop-1",
  storeId: "store-shoe-01",
  storeName: "女鞋-001",
  actionMode: "seamless_renewal",
  status: "pending_approval",
  activityName: "#GS1466983#限时折扣#2027-01-01#降50%",
  targetActivityId: null,
  sourceActivityId: "105063510",
  targetDropPct: 50,
  stockMode: "unlimited",
  purchaseLimitMode: "unlimited",
  durationDays: 29,
  plannedStartAt: "2027-01-01T12:56:00.000Z",
  plannedEndAt: "2027-01-30T12:56:00.000Z",
  dryRun: false,
  executionJobId: null,
  resultActivityId: null,
  riskFlags: ["loss_risk", "high_drop_confirmation_required"],
  summary: {
    totalSkcCount: 1,
    includedSkcCount: 1,
    lossRiskCount: 1,
    legacyMismatchCount: 0,
    unmatchedCount: 0,
    limitedStockExistingCount: 0,
    requiresHighDropModal: true,
    minProfitCny: -14.51,
    avgCostMarginPct: -13.1,
  },
  receipt: null,
  errorCode: null,
  errorDetail: null,
  approvedAt: null,
  approvedBy: null,
  rejectedAt: null,
  rejectedReason: null,
  executedAt: null,
  createdAt: "2026-12-31T04:00:00.000Z",
  updatedAt: "2026-12-31T04:00:00.000Z",
  items: [
    {
      proposalId: "prop-1",
      skc: "sx260901080968643266256",
      spu: "x2609010809686432",
      productCode: "998713909346",
      color: "亮皮棕色",
      title: "Boots",
      included: true,
      mainPriceUsd: 55.55,
      ppPriceUsd: 27.77,
      mainInventory: 335,
      ppInventory: 0,
      totalInventory: 335,
      currentActivityId: "105063510",
      currentDropPct: 50,
      matchedPlanId: "plan-1",
      matchedPlanName: "65% 折扣 · 10% 毛利",
      matchedPlanQuoteUsd: 40.26,
      matchedDiscountRate: 0.65,
      planTargetDropPct: 35,
      matchSource: "product_code_fallback",
      totalCostCny: 157.5,
      targetDropPct: 50,
      estimatedActivityUsd: 27.77,
      estimatedPpActivityUsd: 13.88,
      estimatedSettlementCny: 183.28,
      estimatedProfitCny: -14.51,
      estimatedCostMarginPct: -13.1,
      riskFlags: ["loss_risk", "high_drop_confirmation_required"],
      riskNotes: "按主码折后估算亏损 ¥14.51",
      verified: null,
      verifiedActivityUsd: null,
    },
  ],
};

describe("marketing dashboard components & client", () => {
  test("renders workspace header, read-only inspect button, KPI strip, and 3 tabs", () => {
    const html = renderToStaticMarkup(<MarketingWorkspace />);
    expect(html).toContain("营销活动与限时折扣");
    expect(html).toContain("发起只读巡检");
    expect(html).toContain("待确认执行清单");
    expect(html).toContain("在跑折扣与平台活动");
    expect(html).toContain("全店 SKC 覆盖明细");
    expect(html).toContain("折扣覆盖率");
  });

  test("renders grouped proposal cards, risk badges, Dry Run toggle, approve/reject actions, and verified receipt Activity ID", () => {
    const executed: MarketingProposalView = {
      ...sampleProposal,
      proposalId: "prop-exec",
      status: "executed",
      resultActivityId: "110602990",
      receipt: {
        detailVerification: {
          verified: true,
          verifiedSkcCount: 4,
          expectedSkcCount: 4,
          campaignStatus: "pending",
        },
      },
    };
    const dryRunVerified: MarketingProposalView = {
      ...sampleProposal,
      proposalId: "prop-dry",
      status: "dry_run_verified",
      dryRun: true,
    };
    const appendExisting: MarketingProposalView = {
      ...sampleProposal,
      proposalId: "prop-append",
      actionMode: "append_existing",
      targetActivityId: "109737025",
    };
    const html = renderToStaticMarkup(
      <MarketingProposalsTab
        proposals={[sampleProposal, executed, dryRunVerified, appendExisting]}
        busyProposalId={null}
        onPatchProposal={async () => undefined}
        onApproveProposal={async () => undefined}
        onExecuteProposal={async () => undefined}
        onRejectProposal={async () => undefined}
      />,
    );
    expect(html).toContain("无缝接档续期");
    expect(html).toContain("估算亏损");
    expect(html).toContain("Dry Run 预演");
    expect(html).toContain("批准并执行");
    expect(html).toContain("转为正式提交");
    expect(html).toContain("沿用原活动降幅 50%");
    expect(html).toContain("驳回");
    expect(html).toContain("活动ID: 110602990");
    expect(html).toContain("回读核验：通过");
  });

  test("P1-5/P2-4: formats LA timestamps consistently across PST/PDT/midnight and renders ended/unknown platform statuses explicitly", () => {
    expect(formatDateTimeLa("2027-01-01T12:56:00.000Z")).toBe("2027/01/01 04:56:00");
    expect(formatDateTimeLa("2027-07-01T11:56:00.000Z")).toBe("2027/07/01 04:56:00");
    expect(formatDateTimeLa("2027-01-01T08:05:00.000Z")).toBe("2027/01/01 00:05:00");

    const html = renderToStaticMarkup(
      <MarketingCampaignsTab
        discountCampaigns={[]}
        platformCampaigns={[
          {
            storeId: "s1",
            campaignId: "c-ended",
            name: "已过期活动",
            campaignType: "platform_activity",
            status: "ended",
            hostedCount: null,
            eligibleCount: null,
            merchantFundedPct: null,
            stacksWithLimitedDiscount: false,
            nonCancellable: false,
            startAt: null,
            endAt: null,
            recommendation: "review",
            riskFlags: [],
            riskReason: null,
            syncedAt: "2026-12-31T04:00:00.000Z",
          },
          {
            storeId: "s1",
            campaignId: "c-unknown",
            name: "状态未知活动",
            campaignType: "platform_activity",
            status: "unknown",
            hostedCount: null,
            eligibleCount: null,
            merchantFundedPct: null,
            stacksWithLimitedDiscount: false,
            nonCancellable: false,
            startAt: null,
            endAt: null,
            recommendation: "review",
            riskFlags: [],
            riskReason: null,
            syncedAt: "2026-12-31T04:00:00.000Z",
          },
        ]}
      />,
    );
    expect(html).toContain("已结束");
    expect(html).toContain("未知");
    expect(html).not.toContain(">可报名<");
  });

  test("renders campaigns tab with 34810 stacking coupon warning and SKC coverage table", () => {
    const discountCampaigns: MarketingDiscountCampaignView[] = [
      {
        storeId: "store-shoe-01",
        activityId: "105063510",
        name: "#GS1466983#降50%",
        status: "active",
        toolId: "30",
        dropPct: 50,
        stockMode: "unlimited",
        purchaseLimitMode: "unlimited",
        startAt: "2026-12-03T12:55:46.000Z",
        endAt: "2027-01-01T12:55:46.000Z",
        remainingDays: 1.4,
        expiringSoon: true,
        hasPendingRenewal: true,
        skcCount: 4,
        skcNames: ["skc-1"],
        detailUrl: null,
        syncedAt: "2026-12-31T04:00:00.000Z",
      },
    ];
    const platformCampaigns: MarketingPlatformCampaignView[] = [
      {
        storeId: "store-shoe-01",
        campaignId: "34810",
        name: "平台优惠券",
        campaignType: "platform_coupon",
        status: "available",
        hostedCount: null,
        eligibleCount: null,
        merchantFundedPct: 100,
        stacksWithLimitedDiscount: true,
        nonCancellable: true,
        startAt: null,
        endAt: null,
        recommendation: "skip_recommended",
        riskFlags: ["skip_recommended"],
        riskReason: "商家100%承担且可与限时折扣叠加，审核通过后不可撤销，建议默认跳过。",
        syncedAt: "2026-12-31T04:00:00.000Z",
      },
    ];
    const campaignsHtml = renderToStaticMarkup(
      <MarketingCampaignsTab
        discountCampaigns={discountCampaigns}
        platformCampaigns={platformCampaigns}
      />,
    );
    expect(campaignsHtml).toContain("高叠加风险提醒");
    expect(campaignsHtml).toContain("34810");
    expect(campaignsHtml).toContain("已建无缝接档");
    expect(campaignsHtml).toContain("建议跳过(高叠加风险)");

    const skcs: MarketingStoreSkcView[] = [
      {
        storeId: "store-shoe-01",
        skc: "sx260917003873876334862",
        spu: "x2609170038738763",
        productCode: "1067223815879",
        title: "Brown Boots",
        color: "棕色",
        imageUrl: "",
        shelfStatus: "online",
        firstShelfTime: null,
        mainPriceUsd: 42.54,
        ppPriceUsd: 21.27,
        mainInventory: 550,
        ppInventory: 0,
        totalInventory: 550,
        regularSizePricesUsd: [42.54],
        matchedSelectionId: "sel-1",
        matchedPlanId: "plan-1",
        matchedPlanName: "65% 折扣 · 10% 毛利",
        matchedPlanQuoteUsd: 42.06,
        matchedDiscountRate: 0.65,
        targetDropPct: 35,
        matchSource: "product_code_fallback",
        totalCostCny: 164,
        activeActivityId: "105061220",
        activeDropPct: 45,
        activeEndAt: null,
        activeStockMode: "unlimited",
        pendingActivityId: null,
        pendingDropPct: null,
        pendingStartAt: null,
        estimatedActivityUsd: 27.65,
        estimatedSettlementCny: 182.49,
        estimatedProfitCny: 18.49,
        estimatedCostMarginPct: 11.3,
        quoteDriftNote: "报价差+0.48",
        riskFlags: ["legacy_plan_mismatch"],
        capturedAt: "2026-12-31T04:00:00.000Z",
      },
    ];
    const skcsHtml = renderToStaticMarkup(<MarketingSkcsTab skcs={skcs} />);
    expect(skcsHtml).toContain("sx260917003873876334862");
    expect(skcsHtml).toContain("$42.54");
    expect(skcsHtml).toContain("报价/方案漂移");
  });

  test("service client calls exact marketing endpoints for inspect, patch, approve, and reject", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    try {
      await triggerMarketingInspection("store-shoe-01", true);
      await patchMarketingProposal("prop-1", { targetDropPct: 30, items: [{ skc: "skc-1", included: false }] });
      await approveMarketingProposal("prop-1", { dryRun: true, enqueueExecution: true });
      await executeMarketingProposal("prop-1", { dryRun: false });
      await rejectMarketingProposal("prop-1", "test reject");

      expect(calls[0]).toMatchObject({ url: "/api/marketing/stores/store-shoe-01/inspect", method: "POST" });
      expect(calls[1]).toMatchObject({ url: "/api/marketing/proposals/prop-1", method: "PATCH" });
      expect(calls[2]).toMatchObject({
        url: "/api/marketing/proposals/prop-1/approve",
        method: "POST",
        body: JSON.stringify({ dryRun: true, enqueueExecution: true }),
      });
      expect(calls[3]).toMatchObject({
        url: "/api/marketing/proposals/prop-1/execute",
        method: "POST",
        body: JSON.stringify({ dryRun: false }),
      });
      expect(calls[4]).toMatchObject({
        url: "/api/marketing/proposals/prop-1/reject",
        method: "POST",
        body: JSON.stringify({ reason: "test reject" }),
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
