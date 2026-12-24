import type { CategoryStrategyPack } from "../strategy-packs.js";

export interface SupplierOfferInput {
  offerId: string;
  offerUrl: string;
  supplierName?: string | null;
  unitCostCny: number;
  domesticFreightCny?: number | null;
  moq?: number | null;
  repeatBuyerRate?: number | null; // 0..100
  shipWithinHours?: number | null;
  visualSimilarity?: number | null; // 0..1
  availableSizes?: readonly string[];
  weightGrams?: number | null;
  dimensionsCm?: { length: number; width: number; height: number } | null;
}

export interface ScoredSupplierOffer extends SupplierOfferInput {
  usSizeCoverageRatio: number | null;
  missingCoreSizes: string[];
  supplyResilienceScore: number; // 0..100
  isPrimary: boolean;
}

const CN_TO_US_WOMEN_SHOE_SIZE: Record<string, string> = {
  "35": "US5",
  "36": "US6",
  "37": "US6.5",
  "38": "US7",
  "39": "US8",
  "40": "US9",
  "41": "US9.5",
  "42": "US10",
  "43": "US11",
  "44": "US11.5",
};

export function normalizeSizeToUsCode(raw: string, category: CategoryStrategyPack["categoryCode"]): string | null {
  const clean = raw.trim().toUpperCase();
  if (!clean) return null;
  if (category === "women_apparel") {
    const match = /\b(XXS|XS|S|M|L|XL|XXL|2XL|3XL)\b/.exec(clean);
    return match ? match[1]! : null;
  }
  const usMatch = /US\s*(\d+(?:\.\d+)?)/.exec(clean);
  if (usMatch) return `US${usMatch[1]}`;
  const cnMatch = /(?:CN|EU|EUR|码)?\s*(3[5-9]|4[0-4])\b/.exec(clean);
  if (cnMatch && CN_TO_US_WOMEN_SHOE_SIZE[cnMatch[1]!]) {
    return CN_TO_US_WOMEN_SHOE_SIZE[cnMatch[1]!]!;
  }
  return null;
}

export function computeUsSizeCoverage(
  availableSizes: readonly string[] | undefined,
  strategyPack: CategoryStrategyPack,
): { coverageRatio: number | null; missingCoreSizes: string[] } {
  if (!availableSizes || availableSizes.length === 0) {
    return { coverageRatio: null, missingCoreSizes: [...strategyPack.requiredUsSizes] };
  }
  const normalizedSet = new Set(
    availableSizes
      .map((s) => normalizeSizeToUsCode(s, strategyPack.categoryCode))
      .filter((s): s is string => Boolean(s)),
  );
  if (normalizedSet.size === 0) {
    return { coverageRatio: null, missingCoreSizes: [...strategyPack.requiredUsSizes] };
  }
  const missingCoreSizes = strategyPack.requiredUsSizes.filter((req) => !normalizedSet.has(req));
  const covered = strategyPack.requiredUsSizes.length - missingCoreSizes.length;
  const coverageRatio = Number((covered / Math.max(strategyPack.requiredUsSizes.length, 1)).toFixed(4));
  return { coverageRatio, missingCoreSizes };
}

/**
 * Scores a horizontal set of 1688 supplier offers (ideally >= 3 factories) on:
 * landed cost competitiveness, US size completeness, MOQ friendliness,
 * repeat buyer rate, shipping lead time, and package parameter availability.
 */
export function rankSupplierOffers(
  offers: readonly SupplierOfferInput[],
  strategyPack: CategoryStrategyPack,
): ScoredSupplierOffer[] {
  if (offers.length === 0) return [];
  const totalCosts = offers.map((o) => o.unitCostCny + (o.domesticFreightCny ?? 0));
  const minCost = Math.min(...totalCosts);
  const maxCost = Math.max(...totalCosts);

  const scored = offers.map((offer, index) => {
    const cost = totalCosts[index]!;
    const costScore = maxCost > minCost
      ? (1 - (cost - minCost) / (maxCost - minCost)) * 100
      : 80;

    const { coverageRatio, missingCoreSizes } = computeUsSizeCoverage(offer.availableSizes, strategyPack);
    const sizeScore = coverageRatio !== null ? coverageRatio * 100 : 45;

    const moq = offer.moq ?? null;
    const moqScore = moq === null ? 50 : (moq <= 2 ? 100 : (moq <= strategyPack.hardGates.maxSupplierMoq ? 75 : 15));

    const repeatScore = offer.repeatBuyerRate !== null && offer.repeatBuyerRate !== undefined
      ? Math.min(100, offer.repeatBuyerRate * 2.2)
      : 50;

    const shipScore = offer.shipWithinHours !== null && offer.shipWithinHours !== undefined
      ? (offer.shipWithinHours <= 48 ? 100 : (offer.shipWithinHours <= 72 ? 75 : 40))
      : 50;

    const similarityScore = offer.visualSimilarity !== null && offer.visualSimilarity !== undefined
      ? Math.min(100, Math.max(0, offer.visualSimilarity * 100))
      : 70;

    const hasPackageMetaBonus = offer.weightGrams ? 5 : 0;

    const resilience = Math.min(
      100,
      Number(
        (
          costScore * 0.28 +
          sizeScore * 0.24 +
          moqScore * 0.16 +
          repeatScore * 0.12 +
          shipScore * 0.10 +
          similarityScore * 0.10 +
          hasPackageMetaBonus
        ).toFixed(2),
      ),
    );

    return {
      ...offer,
      usSizeCoverageRatio: coverageRatio,
      missingCoreSizes,
      supplyResilienceScore: resilience,
      isPrimary: false,
    };
  });

  scored.sort((a, b) => b.supplyResilienceScore - a.supplyResilienceScore);
  if (scored[0]) scored[0].isPrimary = true;
  return scored;
}
