import { seedForwarderQuote, type ForwarderRecord } from "../../forwarders.js";
import { globalSelectionParameters } from "../../product-selection.js";
import type { CategoryStrategyPack } from "../strategy-packs.js";

export interface ProfitSimulationInput {
  strategyPack: CategoryStrategyPack;
  targetPriceUsd: number | null;
  unitCostCny: number | null;
  domesticFreightCny: number | null;
  weightGrams: number | null;
  dimensionsCm?: { length: number; width: number; height: number } | null;
  forwarders: readonly ForwarderRecord[];
  primaryForwarderId?: string | null;
  marketingDiscountRate?: number;
  includeShippingSubsidy?: boolean;
  fixedMonthlyLaunchBudgetUsd?: number;
}

export interface ForwarderProfitBreakdown {
  forwarderId: string;
  forwarderName: string;
  isPrimary: boolean;
  actualWeightKg: number;
  volumetricWeightKg: number | null;
  billableWeightKg: number;
  volumetricRatio: number | null;
  weightEstimated: boolean;
  internationalFreightCny: number;
  landedCostCny: number;
  landedCostUsd: number;
  effectiveRevenueUsd: number;
  netProfitUsd: number;
  netMarginPct: number;
  noSubsidySuggestedPriceUsd: number;
  ppCodeBreakevenUsd: number | null;
  breakevenPriceUsd: number;
  breakevenDailyUnits: number | null;
}

export interface SensitivityCell {
  priceFactor: number;
  priceUsd: number;
  returnRate: number;
  netProfitUsd: number;
  netMarginPct: number;
  profitable: boolean;
}

export interface ProfitSimulationResult {
  canSimulate: boolean;
  missingFields: string[];
  exchangeRateCnyPerUsd: number;
  bestForwarder: ForwarderProfitBreakdown | null;
  primaryForwarder: ForwarderProfitBreakdown | null;
  forwarderComparisons: ForwarderProfitBreakdown[];
  sensitivityMatrix3x3: SensitivityCell[][];
}

const DEFAULT_ESTIMATED_WEIGHT_KG: Record<CategoryStrategyPack["categoryCode"], number> = {
  women_shoes: 0.65,
  women_apparel: 0.35,
  women_bags: 0.45,
  women_brooches: 0.03,
};

function computeSingleForwarder(input: {
  forwarder: ForwarderRecord;
  strategyPack: CategoryStrategyPack;
  targetPriceUsd: number;
  unitCostCny: number;
  domesticFreightCny: number;
  actualWeightKg: number;
  weightEstimated: boolean;
  volumetricWeightKg: number | null;
  marketingDiscountRate: number;
  includeShippingSubsidy: boolean;
  returnBufferRate: number;
  fixedMonthlyLaunchBudgetUsd: number;
}): ForwarderProfitBreakdown {
  const fx = globalSelectionParameters.exchangeRateCnyPerUsd;
  const billableWeightKg = input.volumetricWeightKg !== null
    ? Math.max(input.actualWeightKg, input.volumetricWeightKg)
    : input.actualWeightKg;
  const volumetricRatio = input.volumetricWeightKg !== null && input.actualWeightKg > 0
    ? Number((input.volumetricWeightKg / input.actualWeightKg).toFixed(2))
    : null;

  const internationalFreightCny = Number((billableWeightKg * input.forwarder.internationalFreightCnyPerKg).toFixed(2));
  const landedCostCny = Number((
    input.unitCostCny +
    input.domesticFreightCny +
    internationalFreightCny +
    input.forwarder.packingFeeCny +
    input.forwarder.operationFeeCny +
    input.forwarder.lastMileFeeCny
  ).toFixed(2));
  const landedCostUsd = Number((landedCostCny / fx).toFixed(2));

  const discountedPriceUsd = input.targetPriceUsd * (1 - input.marketingDiscountRate);
  const shippingSubsidyUsd = input.includeShippingSubsidy && discountedPriceUsd >= globalSelectionParameters.shippingSubsidyThresholdUsd
    ? globalSelectionParameters.shippingSubsidyCny / fx
    : 0;
  const effectiveRevenueUsd = Number(
    (
      discountedPriceUsd *
        (1 - input.strategyPack.platformCommissionRate) *
        (1 - input.returnBufferRate) +
      shippingSubsidyUsd
    ).toFixed(2),
  );
  const netProfitUsd = Number((effectiveRevenueUsd - landedCostUsd).toFixed(2));
  const netMarginPct = discountedPriceUsd > 0
    ? Number(((netProfitUsd / discountedPriceUsd) * 100).toFixed(2))
    : 0;

  // Target price without shipping subsidy at pack minNetMarginPct
  const retentionMultiplier =
    (1 - input.marketingDiscountRate) *
    (1 - input.strategyPack.platformCommissionRate) *
    (1 - input.returnBufferRate);
  const targetMarginRatio = input.strategyPack.hardGates.minNetMarginPct / 100;
  const denominator = Math.max(retentionMultiplier - (1 - input.marketingDiscountRate) * targetMarginRatio, 0.15);
  const noSubsidySuggestedPriceUsd = Number((landedCostUsd / denominator).toFixed(2));
  const breakevenPriceUsd = Number((landedCostUsd / Math.max(retentionMultiplier, 0.15)).toFixed(2));

  // PP-code breakeven floor for women shoes (standard logistics 72 CNY/kg)
  let ppCodeBreakevenUsd: number | null = null;
  if (input.strategyPack.categoryCode === "women_shoes") {
    const ppCostCny =
      input.unitCostCny +
      input.domesticFreightCny +
      billableWeightKg * globalSelectionParameters.ppCodeInternationalFreightCnyPerKg +
      input.forwarder.packingFeeCny +
      input.forwarder.operationFeeCny +
      input.forwarder.lastMileFeeCny;
    const ppBreakeven = (ppCostCny / fx) / Math.max(1 - input.strategyPack.platformCommissionRate, 0.5);
    ppCodeBreakevenUsd = Number(Math.max(input.targetPriceUsd * 0.5, ppBreakeven).toFixed(2));
  }

  const breakevenDailyUnits = netProfitUsd > 0
    ? Number((input.fixedMonthlyLaunchBudgetUsd / 30 / netProfitUsd).toFixed(2))
    : null;

  return {
    forwarderId: input.forwarder.forwarderId,
    forwarderName: input.forwarder.name,
    isPrimary: input.forwarder.isPrimary,
    actualWeightKg: Number(input.actualWeightKg.toFixed(3)),
    volumetricWeightKg: input.volumetricWeightKg !== null ? Number(input.volumetricWeightKg.toFixed(3)) : null,
    billableWeightKg: Number(billableWeightKg.toFixed(3)),
    volumetricRatio,
    weightEstimated: input.weightEstimated,
    internationalFreightCny,
    landedCostCny,
    landedCostUsd,
    effectiveRevenueUsd,
    netProfitUsd,
    netMarginPct,
    noSubsidySuggestedPriceUsd,
    ppCodeBreakevenUsd,
    breakevenPriceUsd,
    breakevenDailyUnits,
  };
}

export function simulateFullChainProfit(input: ProfitSimulationInput): ProfitSimulationResult {
  const missingFields: string[] = [];
  if (input.targetPriceUsd === null || !Number.isFinite(input.targetPriceUsd) || input.targetPriceUsd <= 0) {
    missingFields.push("benchmarkPriceUsd");
  }
  if (input.unitCostCny === null || !Number.isFinite(input.unitCostCny) || input.unitCostCny <= 0) {
    missingFields.push("supplierUnitCostCny");
  }
  const weightEstimated = input.weightGrams === null || !Number.isFinite(input.weightGrams) || input.weightGrams <= 0;
  if (weightEstimated) {
    missingFields.push("weightGrams");
  }

  const fx = globalSelectionParameters.exchangeRateCnyPerUsd;
  if (input.targetPriceUsd === null || input.unitCostCny === null || input.targetPriceUsd <= 0 || input.unitCostCny <= 0) {
    return {
      canSimulate: false,
      missingFields,
      exchangeRateCnyPerUsd: fx,
      bestForwarder: null,
      primaryForwarder: null,
      forwarderComparisons: [],
      sensitivityMatrix3x3: [],
    };
  }

  const activeForwarders: ForwarderRecord[] = input.forwarders.filter((f) => f.enabled);
  const effectiveForwarders: ForwarderRecord[] = activeForwarders.length > 0
    ? activeForwarders
    : [{
      forwarderId: "forwarder-default",
      name: "默认货代",
      ...seedForwarderQuote,
      enabled: true,
      isPrimary: true,
      createdAt: "",
      updatedAt: "",
    }];

  const actualWeightKg = weightEstimated
    ? (input.strategyPack.defaultWeightKg ?? DEFAULT_ESTIMATED_WEIGHT_KG[input.strategyPack.categoryCode] ?? 0.5)
    : input.weightGrams! / 1000;
  const volumetricWeightKg = input.dimensionsCm
    && input.dimensionsCm.length > 0
    && input.dimensionsCm.width > 0
    && input.dimensionsCm.height > 0
    ? (input.dimensionsCm.length * input.dimensionsCm.width * input.dimensionsCm.height) / 6000
    : null;

  const domesticFreightCny = input.domesticFreightCny ?? 0;
  const marketingDiscountRate = input.marketingDiscountRate ?? input.strategyPack.defaultMarketingDiscountRate;
  const fixedMonthlyLaunchBudgetUsd = input.fixedMonthlyLaunchBudgetUsd ?? 150;

  const comparisons = effectiveForwarders.map((forwarder) => computeSingleForwarder({
    forwarder,
    strategyPack: input.strategyPack,
    targetPriceUsd: input.targetPriceUsd!,
    unitCostCny: input.unitCostCny!,
    domesticFreightCny,
    actualWeightKg,
    weightEstimated,
    volumetricWeightKg,
    marketingDiscountRate,
    includeShippingSubsidy: input.includeShippingSubsidy !== false,
    returnBufferRate: input.strategyPack.returnBufferRate,
    fixedMonthlyLaunchBudgetUsd,
  }));

  const primaryForwarder = comparisons.find((c) => c.forwarderId === input.primaryForwarderId)
    ?? comparisons.find((c) => c.isPrimary)
    ?? comparisons[0]!;
  const bestForwarder = [...comparisons].sort((a, b) => b.netMarginPct - a.netMarginPct)[0] ?? primaryForwarder;

  // 3x3 sensitivity matrix: price (-10%, base, +10%) x return buffer (optimistic, base, pessimistic)
  const priceFactors = [0.9, 1.0, 1.1];
  const baseReturn = input.strategyPack.returnBufferRate;
  const returnScenarios = [
    Math.max(0.03, Number((baseReturn - 0.05).toFixed(2))),
    baseReturn,
    Math.min(0.45, Number((baseReturn + 0.07).toFixed(2))),
  ];
  const baseForwarderRecord = effectiveForwarders.find((f) => f.forwarderId === primaryForwarder.forwarderId)
    ?? effectiveForwarders[0]!;

  const sensitivityMatrix3x3: SensitivityCell[][] = priceFactors.map((priceFactor) => {
    const scenarioPriceUsd = Number((input.targetPriceUsd! * priceFactor).toFixed(2));
    return returnScenarios.map((returnRate) => {
      const result = computeSingleForwarder({
        forwarder: baseForwarderRecord,
        strategyPack: input.strategyPack,
        targetPriceUsd: scenarioPriceUsd,
        unitCostCny: input.unitCostCny!,
        domesticFreightCny,
        actualWeightKg,
        weightEstimated,
        volumetricWeightKg,
        marketingDiscountRate,
        includeShippingSubsidy: input.includeShippingSubsidy !== false,
        returnBufferRate: returnRate,
        fixedMonthlyLaunchBudgetUsd,
      });
      return {
        priceFactor,
        priceUsd: scenarioPriceUsd,
        returnRate,
        netProfitUsd: result.netProfitUsd,
        netMarginPct: result.netMarginPct,
        profitable: result.netProfitUsd > 0,
      };
    });
  });

  return {
    canSimulate: true,
    missingFields,
    exchangeRateCnyPerUsd: fx,
    bestForwarder,
    primaryForwarder,
    forwarderComparisons: comparisons,
    sensitivityMatrix3x3,
  };
}
