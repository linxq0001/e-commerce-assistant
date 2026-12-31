import { describe, expect, test } from "vitest";
import {
  calculateSheinActivityPriceUsd,
  classifyPlatformCampaignRisk,
  evaluateSkcDiscountEconomics,
  retentionMultiplierToDropPct,
} from "../../../src/modules/marketing/pricing-engine.js";
import {
  generateDiscountProposals,
  type ProposalCampaignInput,
  type ProposalSkcInput,
} from "../../../src/modules/marketing/proposal-engine.js";

function makeSkc(overrides: Partial<ProposalSkcInput> & Pick<ProposalSkcInput, "skc">): ProposalSkcInput {
  return {
    spu: "x1",
    productCode: "1001",
    color: "黑色",
    title: "Shoes",
    shelfStatus: "online",
    mainPriceUsd: 42.54,
    ppPriceUsd: 21.27,
    mainInventory: 350,
    ppInventory: 1,
    totalInventory: 351,
    matchedPlanId: "plan-65",
    matchedPlanName: "65% 折扣 · 10% 毛利",
    matchedPlanQuoteUsd: 42.06,
    matchedDiscountRate: 0.65,
    planTargetDropPct: 35,
    matchSource: "product_code_fallback",
    totalCostCny: 164.0,
    ...overrides,
  };
}

describe("marketing pricing engine", () => {
  test("converts retention multiplier discountRate to SHEIN drop % and validates bounds", () => {
    expect(retentionMultiplierToDropPct(0.65)).toBe(35);
    expect(retentionMultiplierToDropPct(0.75)).toBe(25);
    expect(retentionMultiplierToDropPct(0.5)).toBe(50);
    expect(retentionMultiplierToDropPct(1)).toBe(0);
    expect(() => retentionMultiplierToDropPct(0)).toThrow(RangeError);
    expect(() => retentionMultiplierToDropPct(-0.1)).toThrow(RangeError);
    expect(() => retentionMultiplierToDropPct(1.2)).toThrow(RangeError);
  });

  test("floors SHEIN activity prices to cents matching live shoe01 receipts", () => {
    expect(calculateSheinActivityPriceUsd(42.54, 35)).toBe(27.65);
    expect(calculateSheinActivityPriceUsd(55.55, 50)).toBe(27.77);
    expect(calculateSheinActivityPriceUsd(29.41, 50)).toBe(14.7);
    expect(calculateSheinActivityPriceUsd(14.7, 50)).toBe(7.35);
  });

  test("evaluates profitability strictly from main-size quote (never PP price) and flags loss_risk", () => {
    const profitable = evaluateSkcDiscountEconomics({
      mainPriceUsd: 42.54,
      ppPriceUsd: 21.27,
      dropPct: 35,
      totalCostCny: 164.0,
      exchangeRateCnyPerUsd: 6.6,
    });
    expect(profitable.activityUsd).toBe(27.65);
    expect(profitable.ppActivityUsd).toBe(13.82);
    expect(profitable.settlementCny).toBe(182.49);
    expect(profitable.profitCny).toBe(18.49);
    expect(profitable.lossRisk).toBe(false);

    const losing = evaluateSkcDiscountEconomics({
      mainPriceUsd: 22.45,
      ppPriceUsd: 11.23,
      dropPct: 35,
      totalCostCny: 110.8,
      exchangeRateCnyPerUsd: 6.6,
    });
    expect(losing.activityUsd).toBe(14.59);
    expect(losing.settlementCny).toBe(96.29);
    expect(losing.profitCny).toBe(-14.51);
    expect(losing.lossRisk).toBe(true);

    // P2-4: non-finite ppPriceUsd must not produce NaN
    const badPp = evaluateSkcDiscountEconomics({
      mainPriceUsd: 42.54,
      ppPriceUsd: Number.NaN,
      dropPct: 35,
      totalCostCny: 164.0,
    });
    expect(badPp.ppActivityUsd).toBeNull();
    expect(badPp.activityUsd).toBe(27.65);
    const infPp = evaluateSkcDiscountEconomics({
      mainPriceUsd: 42.54,
      ppPriceUsd: Number.POSITIVE_INFINITY,
      dropPct: 35,
      totalCostCny: 164.0,
    });
    expect(infPp.ppActivityUsd).toBeNull();
  });

  test("classifies 34810 and 100%-merchant-funded stacking coupon campaigns as skip_recommended", () => {
    const known = classifyPlatformCampaignRisk({
      campaignId: "34810",
      name: "平台优惠券",
      status: "available",
    });
    expect(known.recommendation).toBe("skip_recommended");
    expect(known.riskFlags).toContain("skip_recommended");

    const generic = classifyPlatformCampaignRisk({
      campaignId: "99999",
      name: "大促叠加券",
      campaignType: "platform_coupon",
      status: "available",
      merchantFundedPct: 100,
      stacksWithLimitedDiscount: true,
      nonCancellable: true,
    });
    expect(generic.recommendation).toBe("skip_recommended");

    const hosted = classifyPlatformCampaignRisk({
      campaignId: "65118",
      name: "超级爆品托管",
      status: "hosted",
    });
    expect(hosted.recommendation).toBe("hosted_ok");
    expect(hosted.riskFlags).toEqual([]);
  });
});

describe("marketing proposal engine", () => {
  const now = new Date("2026-12-31T04:00:00.000Z");

  test("routes uncovered SKCs to append_existing ONLY for unlimited campaigns with >=7d remaining and <500 SKCs", () => {
    const campaigns: ProposalCampaignInput[] = [
      {
        activityId: "109737025",
        name: "#GS1466983#降35%",
        status: "active",
        dropPct: 35,
        stockMode: "unlimited",
        purchaseLimitMode: "unlimited",
        startAt: "2026-12-24T07:13:37.000Z",
        endAt: "2027-01-23T07:13:37.000Z",
        skcCount: 8,
        skcNames: ["skc-existing"],
      },
      {
        activityId: "109737815",
        name: "#GS1466983#限量降30%",
        status: "active",
        dropPct: 30,
        stockMode: "limited",
        purchaseLimitMode: "unlimited",
        startAt: "2026-12-24T07:18:02.000Z",
        endAt: "2027-01-23T07:18:02.000Z",
        skcCount: 2,
        skcNames: ["skc-limited"],
      },
    ];

    const proposals = generateDiscountProposals({
      storeCode: "GS1466983",
      now,
      campaigns,
      skcSnapshots: [
        makeSkc({ skc: "skc-append-35", planTargetDropPct: 35 }),
        makeSkc({ skc: "skc-new-30", planTargetDropPct: 30 }),
      ],
    });

    const append = proposals.find((p) => p.actionMode === "append_existing");
    expect(append).toBeDefined();
    expect(append?.status).toBe("pending_approval");
    expect(append?.targetActivityId).toBe("109737025");
    expect(append?.items.map((i) => i.skc)).toEqual(["skc-append-35"]);

    const createNew = proposals.find((p) => p.actionMode === "create_new");
    expect(createNew).toBeDefined();
    expect(createNew?.targetDropPct).toBe(30);
    expect(createNew?.stockMode).toBe("unlimited");
    expect(createNew?.items.map((i) => i.skc)).toEqual(["skc-new-30"]);
    expect(createNew?.riskFlags).toContain("limited_stock_existing");
  });

  test("creates seamless_renewal starting currentEnd + 14s for 29 days and skips SKCs already renewed", () => {
    const expiringEnd = "2027-01-01T12:55:46.000Z";
    const campaigns: ProposalCampaignInput[] = [
      {
        activityId: "105063510",
        name: "#GS1466983#降50%",
        status: "active",
        dropPct: 50,
        stockMode: "unlimited",
        purchaseLimitMode: "unlimited",
        startAt: "2026-12-03T12:55:46.000Z",
        endAt: expiringEnd,
        skcCount: 2,
        skcNames: ["skc-need-renew", "skc-already-renewed"],
      },
      {
        activityId: "110602990",
        name: "#GS1466983#接档降50%",
        status: "pending",
        dropPct: 50,
        stockMode: "unlimited",
        purchaseLimitMode: "unlimited",
        startAt: "2027-01-01T12:56:00.000Z",
        endAt: "2027-01-30T12:56:00.000Z",
        skcCount: 1,
        skcNames: ["skc-already-renewed"],
      },
    ];

    const proposals = generateDiscountProposals({
      storeCode: "GS1466983",
      now,
      campaigns,
      skcSnapshots: [
        makeSkc({ skc: "skc-need-renew", mainPriceUsd: 55.55, planTargetDropPct: 50, totalCostCny: 157.5 }),
        makeSkc({ skc: "skc-already-renewed", mainPriceUsd: 29.41, planTargetDropPct: 50, totalCostCny: 90.0 }),
      ],
    });

    expect(proposals).toHaveLength(1);
    const renewal = proposals[0]!;
    expect(renewal.actionMode).toBe("seamless_renewal");
    expect(renewal.sourceActivityId).toBe("105063510");
    expect(renewal.plannedStartAt).toBe("2027-01-01T12:56:00.000Z");
    expect(renewal.plannedEndAt).toBe("2027-01-30T12:56:00.000Z");
    expect(renewal.items.map((i) => i.skc)).toEqual(["skc-need-renew"]);
    expect(renewal.riskFlags).toContain("high_drop_confirmation_required");
  });

  test("chunks create_new proposals at 500 SKCs per campaign", () => {
    const skcs = Array.from({ length: 505 }, (_, i) =>
      makeSkc({ skc: `skc-${i}`, planTargetDropPct: 35, matchSource: "unmatched", matchedPlanId: null }),
    );
    const proposals = generateDiscountProposals({
      storeCode: "GS1466983",
      now,
      campaigns: [],
      skcSnapshots: skcs,
    });

    expect(proposals).toHaveLength(2);
    expect(proposals[0]!.items).toHaveLength(500);
    expect(proposals[1]!.items).toHaveLength(5);
    expect(proposals[0]!.riskFlags).toContain("unmatched_plan");
  });

  test("P1-2: skips already-expired active campaigns instead of scheduling past seamless_renewal", () => {
    const proposals = generateDiscountProposals({
      storeCode: "GS1466983",
      now,
      campaigns: [
        {
          activityId: "105060001",
          name: "#GS1466983#已过期",
          status: "active",
          dropPct: 35,
          stockMode: "unlimited",
          purchaseLimitMode: "unlimited",
          startAt: "2026-11-01T00:00:00.000Z",
          endAt: "2026-12-30T00:00:00.000Z",
          skcCount: 1,
          skcNames: ["skc-expired"],
        },
      ],
      skcSnapshots: [makeSkc({ skc: "skc-expired", planTargetDropPct: 35 })],
    });
    expect(proposals).toHaveLength(1);
    expect(proposals[0]!.actionMode).toBe("create_new");
    expect(Date.parse(proposals[0]!.plannedStartAt!)).toBeGreaterThan(now.getTime());
  });
});
