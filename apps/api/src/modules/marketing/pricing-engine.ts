/**
 * SHEIN limited-time discount pricing & platform campaign risk helpers.
 *
 * IMPORTANT SEMANTICS GUARD:
 * `selection.product_selection_pricing_plans.discount_rate` is a RETENTION MULTIPLIER
 * (`0 < discountRate <= 1`, e.g. `0.65` = 65折 -> SHEIN drop `35%`).
 *
 * DO NOT import or reuse `apps/api/src/modules/selection/radar/scoring/profit-simulator.ts`,
 * which uses the opposite `1 - marketingDiscountRate` convention.
 */

import type {
  MarketingRiskFlag,
  PlatformCampaignRecommendation,
} from "@commerce/contracts";

export const DEFAULT_EXCHANGE_RATE_CNY_PER_USD = 6.6;
export const SHEIN_MIN_DROP_PCT = 5;
export const SHEIN_MAX_DROP_PCT = 90;
export const SHEIN_MAX_DURATION_DAYS = 30;
export const SHEIN_DEFAULT_DURATION_DAYS = 29;
export const SHEIN_MAX_SKCS_PER_CAMPAIGN = 500;
export const SEAMLESS_RENEWAL_OFFSET_SECONDS = 14;
export const APPEND_MIN_REMAINING_DAYS = 7;
export const DEFAULT_FALLBACK_DROP_PCT = 35;
export const QUOTE_DRIFT_TOLERANCE_USD = 0.05;

function round2(value: number): number {
  return Math.round((value + 1e-12) * 100) / 100;
}

function round4(value: number): number {
  return Math.round((value + 1e-12) * 10_000) / 10_000;
}

/**
 * Converts a selection pricing plan retention multiplier (0 < rate <= 1)
 * to SHEIN's limited-time discount drop percentage (e.g. 0.65 -> 35).
 */
export function retentionMultiplierToDropPct(discountRate: number): number {
  if (!Number.isFinite(discountRate) || discountRate <= 0 || discountRate > 1) {
    throw new RangeError(
      `Invalid retention multiplier discountRate=${String(discountRate)}; expected 0 < rate <= 1.`,
    );
  }
  return Math.round((1 - discountRate) * 100);
}

/**
 * Floors the SHEIN activity price to cents:
 * `Math.floor(origUsd * (1 - dropPct / 100) * 100 + 1e-9) / 100`.
 */
export function calculateSheinActivityPriceUsd(origUsd: number, dropPct: number): number {
  if (!Number.isFinite(origUsd) || origUsd <= 0) {
    throw new RangeError(`Invalid origUsd=${String(origUsd)}; expected > 0.`);
  }
  if (!Number.isFinite(dropPct) || dropPct < 0 || dropPct > 100) {
    throw new RangeError(`Invalid dropPct=${String(dropPct)}; expected 0 <= dropPct <= 100.`);
  }
  return Math.floor(origUsd * (1 - dropPct / 100) * 100 + 1e-9) / 100;
}

export interface SkcDiscountEconomicsInput {
  /** Always pass main-size quote here — NEVER the half-price CN32 PP SKU price. */
  mainPriceUsd: number | null;
  ppPriceUsd?: number | null;
  dropPct: number;
  totalCostCny: number | null;
  exchangeRateCnyPerUsd?: number;
}

export interface SkcDiscountEconomics {
  activityUsd: number | null;
  ppActivityUsd: number | null;
  settlementCny: number | null;
  profitCny: number | null;
  costMarginRatio: number | null;
  costMarginPct: number | null;
  lossRisk: boolean;
}

/**
 * Evaluates SKC profitability at a given SHEIN drop percentage using ONLY the
 * main-size quote (PP size follows the same drop % and is computed for display only).
 */
export function evaluateSkcDiscountEconomics(
  input: SkcDiscountEconomicsInput,
): SkcDiscountEconomics {
  const fx = input.exchangeRateCnyPerUsd ?? DEFAULT_EXCHANGE_RATE_CNY_PER_USD;
  const ppActivityUsd =
    input.ppPriceUsd !== undefined
    && input.ppPriceUsd !== null
    && Number.isFinite(input.ppPriceUsd)
    && input.ppPriceUsd > 0
      ? calculateSheinActivityPriceUsd(input.ppPriceUsd, input.dropPct)
      : null;

  if (input.mainPriceUsd === null || !Number.isFinite(input.mainPriceUsd) || input.mainPriceUsd <= 0) {
    return {
      activityUsd: null,
      ppActivityUsd,
      settlementCny: null,
      profitCny: null,
      costMarginRatio: null,
      costMarginPct: null,
      lossRisk: false,
    };
  }

  const activityUsd = calculateSheinActivityPriceUsd(input.mainPriceUsd, input.dropPct);
  const settlementCny = round2(activityUsd * fx);
  if (input.totalCostCny === null || !Number.isFinite(input.totalCostCny) || input.totalCostCny <= 0) {
    return {
      activityUsd,
      ppActivityUsd,
      settlementCny,
      profitCny: null,
      costMarginRatio: null,
      costMarginPct: null,
      lossRisk: false,
    };
  }

  const profitCny = round2(settlementCny - input.totalCostCny);
  const costMarginRatio = round4(profitCny / input.totalCostCny);
  const costMarginPct = round2(costMarginRatio * 100);
  return {
    activityUsd,
    ppActivityUsd,
    settlementCny,
    profitCny,
    costMarginRatio,
    costMarginPct,
    lossRisk: profitCny < 0,
  };
}

export interface PlatformCampaignRiskResult {
  recommendation: PlatformCampaignRecommendation;
  riskFlags: MarketingRiskFlag[];
  riskReason: string | null;
}

const KNOWN_STACKING_COUPON_IDS = new Set(["34810"]);

/**
 * Flags 100%-merchant-funded stacking coupon campaigns (such as `34810`)
 * as `skip_recommended` because they stack with limited-time discounts and
 * are non-cancellable once enrolled.
 */
export function classifyPlatformCampaignRisk(campaign: {
  campaignId: string;
  name: string;
  campaignType?: string;
  status: string;
  merchantFundedPct?: number | null;
  stacksWithLimitedDiscount?: boolean;
  nonCancellable?: boolean;
}): PlatformCampaignRiskResult {
  const combined = `${campaign.name} ${campaign.campaignType ?? ""}`.toLowerCase();
  const looksLikeCoupon = /优惠券|coupon|满减|voucher/.test(combined);
  const looksMerchant100 =
    (typeof campaign.merchantFundedPct === "number" && campaign.merchantFundedPct >= 100)
    || /100%|全额承担|商家100%/.test(combined);
  const looksStacking =
    campaign.stacksWithLimitedDiscount === true
    || /叠加|stack/.test(combined);

  if (
    KNOWN_STACKING_COUPON_IDS.has(campaign.campaignId.trim())
    || (looksMerchant100 && looksStacking)
    || (looksLikeCoupon && looksMerchant100)
  ) {
    return {
      recommendation: "skip_recommended",
      riskFlags: ["skip_recommended"],
      riskReason: "商家100%承担且可与限时折扣叠加，审核通过后不可撤销，建议默认跳过。",
    };
  }

  if (campaign.status === "hosted" || campaign.status === "enrolled") {
    return {
      recommendation: "hosted_ok",
      riskFlags: [],
      riskReason: null,
    };
  }

  if (campaign.nonCancellable) {
    return {
      recommendation: "review",
      riskFlags: [],
      riskReason: "报名审核后不可撤销，请人工核对利润空间后再决定是否报名。",
    };
  }

  return {
    recommendation: "eligible",
    riskFlags: [],
    riskReason: null,
  };
}
