import type {
  ForwarderDirectory,
  ProductSelectionInput,
  ProductSelectionRecord,
} from "@/lib/product-selection-types";

export function productSettingsForForwarder(
  item: ProductSelectionRecord,
  directory: ForwarderDirectory | null | undefined,
  forwarderId: string,
) {
  const effectiveForwarderId = forwarderId || directory?.primaryForwarderId || item.forwarder.forwarderId;
  return item.forwarderSettings?.find((settings) => settings.forwarderId === effectiveForwarderId);
}

export function temporaryGrossMargin(
  quoteUsd: number,
  item: Pick<ProductSelectionRecord, "parameters" | "calculations">,
): number {
  return temporaryPricingFromQuote(quoteUsd, item).grossMargin;
}

export function temporaryPricingFromQuote(
  quoteUsd: number,
  item: Pick<ProductSelectionRecord, "parameters" | "calculations">,
) {
  const productOriginalPriceCny = quoteUsd * item.parameters.exchangeRateCnyPerUsd;
  const discountedPriceCny = productOriginalPriceCny * item.parameters.marketingDiscountRate;
  const productRevenueCny = Math.round(discountedPriceCny * 100) / 100;
  const shippingSubsidyCny = 0;
  const revenueCny = productRevenueCny;
  const grossProfitCny = revenueCny - item.calculations.totalCostCny;
  const profitRate = item.calculations.totalCostCny > 0 ? grossProfitCny / item.calculations.totalCostCny : 0;
  return {
    quoteUsd,
    productOriginalPriceCny,
    shippingSubsidyCny,
    totalRevenueCny: revenueCny,
    productRevenueCny,
    grossProfitCny,
    profitRate,
    grossMargin: profitRate,
  };
}

export function minimumFloorPricing(
  quoteUsd: number,
  item: Pick<ProductSelectionRecord, "parameters" | "calculations">,
) {
  const minSupplyPriceCny = Math.round(item.calculations.totalCostCny * 1.1 * 100) / 100;
  const minQuoteUsd = temporaryQuoteUsd(0.1, item);
  const discountedPriceCny = quoteUsd
    * item.parameters.exchangeRateCnyPerUsd
    * item.parameters.marketingDiscountRate;
  return {
    minSupplyPriceCny,
    minQuoteUsd,
    isBelowCost: discountedPriceCny + 1e-6 < item.calculations.totalCostCny,
    isBelowFloor: discountedPriceCny + 1e-6 < item.calculations.totalCostCny * 1.1,
  };
}

export function calculateTemporaryPpCodePricing(
  mainProductPriceUsd: number,
  item: Pick<ProductSelectionRecord, "parameters" | "calculations">,
) {
  const totalCostCny = item.calculations.ppCodeTotalCostCny;
  const candidateSubsidyCny = totalCostCny - item.parameters.shippingSubsidyCny < item.parameters.targetShippingSubsidyThresholdCny
    ? item.parameters.shippingSubsidyCny
    : 0;
  const subsidizedBreakEvenPriceUsd = Math.ceil((
    (totalCostCny - candidateSubsidyCny)
    / item.parameters.exchangeRateCnyPerUsd
    / item.parameters.marketingDiscountRate
    - 1e-9
  ) * 100) / 100;
  const subsidizedBreakEvenProductRevenueCny = subsidizedBreakEvenPriceUsd
    * item.parameters.exchangeRateCnyPerUsd
    * item.parameters.marketingDiscountRate;
  const unsubsidizedBreakEvenPriceUsd = Math.ceil((
    totalCostCny
    / item.parameters.exchangeRateCnyPerUsd
    / item.parameters.marketingDiscountRate
    - 1e-9
  ) * 100) / 100;
  const unsubsidizedBreakEvenProductRevenueCny = unsubsidizedBreakEvenPriceUsd
    * item.parameters.exchangeRateCnyPerUsd
    * item.parameters.marketingDiscountRate;
  const keepsSubsidy = candidateSubsidyCny > 0
    && subsidizedBreakEvenProductRevenueCny < item.parameters.targetShippingSubsidyThresholdCny;
  const shippingSubsidyCny = keepsSubsidy ? candidateSubsidyCny : 0;
  const breakEvenPriceUsd = keepsSubsidy ? subsidizedBreakEvenPriceUsd : unsubsidizedBreakEvenPriceUsd;
  const breakEvenProductRevenueCny = keepsSubsidy
    ? subsidizedBreakEvenProductRevenueCny
    : unsubsidizedBreakEvenProductRevenueCny;
  const halfPriceUsd = Math.round((mainProductPriceUsd * 0.5 + 1e-9) * 100) / 100;
  const halfPriceProductRevenueCny = halfPriceUsd
    * item.parameters.exchangeRateCnyPerUsd
    * item.parameters.marketingDiscountRate;
  const halfPriceShippingSubsidyCny = halfPriceProductRevenueCny < item.parameters.targetShippingSubsidyThresholdCny
    ? item.parameters.shippingSubsidyCny
    : 0;
  const halfPriceProfitCny = halfPriceProductRevenueCny + halfPriceShippingSubsidyCny - totalCostCny;
  return {
    totalCostCny,
    shippingSubsidyCny,
    breakEvenPriceUsd,
    breakEvenProductRevenueCny,
    unsubsidizedBreakEvenPriceUsd,
    unsubsidizedBreakEvenProductRevenueCny,
    halfPriceUsd,
    halfPriceProfitCny,
    priceUsd: halfPriceProfitCny >= 0 ? halfPriceUsd : breakEvenPriceUsd,
  };
}

export function temporaryQuoteUsd(
  profitRate: number,
  item: Pick<ProductSelectionRecord, "parameters" | "calculations">,
): number {
  const targetSupplyPriceCny = item.calculations.totalCostCny * (1 + profitRate);
  const rawQuoteUsd = targetSupplyPriceCny
    / item.parameters.marketingDiscountRate
    / item.parameters.exchangeRateCnyPerUsd;
  return Math.max(0.01, Math.ceil((rawQuoteUsd - 1e-9) * 100) / 100);
}

export function hasTemporaryPricing(
  quoteUsd: string,
  grossMarginPercent: string,
  item: Pick<ProductSelectionRecord, "calculations">,
): boolean {
  return Number(quoteUsd) !== Number(item.calculations.suggestedSalePriceUsd.toFixed(2)) ||
    Number(grossMarginPercent) !== Number((item.calculations.targetGrossMargin * 100).toFixed(1));
}

export function missingSelectionLinkLabels(
  input: Pick<ProductSelectionInput, "supplierProductUrl" | "competitorProductUrl">,
): string[] {
  return [
    ...(!input.supplierProductUrl.trim() ? ["1688 供货链接"] : []),
  ];
}
