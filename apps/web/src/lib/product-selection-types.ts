export type ProductSelectionCategory = "women_apparel" | "women_shoes" | "women_bags" | "women_brooches";

export interface ForwarderSummary {
  forwarderId: string;
  name: string;
  isPrimary: boolean;
}

export interface ForwarderComparisonEntry {
  forwarderId: string;
  name: string;
  isPrimary: boolean;
  isEffective: boolean;
  totalCostCny: number;
  suggestedSalePriceUsd: number;
  competitorMargin: number;
  recommended: boolean;
  failedChecks: Array<"purchase_price" | "weight" | "competitor_margin">;
}

export interface ForwarderDirectory {
  primaryForwarderId: string | null;
  items: Array<{
    forwarderId: string;
    name: string;
    internationalFreightCnyPerKg: number;
    packingFeeCny: number;
    operationFeeCny: number;
    lastMileFeeCny: number;
    enabled: boolean;
    isPrimary: boolean;
    createdAt?: string;
    updatedAt?: string;
  }>;
}

export interface ProductSelectionInput {
  category: ProductSelectionCategory;
  productCode: string;
  supplierProductUrl: string;
  supplierPriceCny: number;
  shippingCostCny: number;
  weightKg: number;
  competitorProductUrl: string;
  competitorPriceUsd: number;
}

export interface ProductSelectionEvaluation {
  input: ProductSelectionInput;
  parameters: {
    exchangeRateCnyPerUsd: number;
    shippingSubsidyThresholdUsd: number;
    targetShippingSubsidyThresholdCny: number;
    shippingSubsidyCny: number;
    internationalFreightCnyPerKg: number;
    packingFeeCny: number;
    operationFeeCny: number;
    lastMileFeeCny: number;
    womenApparelPurchaseLimitCny: number;
    womenShoesPurchaseLimitCny: number;
    minimumWeightKg: number;
    maximumWeightKg: number;
    minimumCompetitorMargin: number;
    targetGrossMargin: number;
    discountRate: number;
    effectiveDiscountRate: number;
    marketingDiscountRate: number;
    ppCodeInternationalFreightCnyPerKg: number;
  };
  calculations: {
    purchaseLimitCny: number;
    competitorPriceCny: number;
    competitorShippingSubsidyCny: number;
    competitorRevenueCny: number;
    internationalFreightCny: number;
    totalCostCny: number;
    targetRevenueCny: number;
    targetShippingSubsidyCny: number;
    targetProductRevenueCny: number;
    suggestedSalePriceUsd: number;
    unsubsidizedSuggestedSalePriceUsd: number;
    suggestedListPriceCny: number;
    suggestedListPriceUsd: number;
    targetGrossProfitCny: number;
    targetGrossMargin: number;
    competitorProfitCny: number;
    competitorMargin: number;
    ppCodeTotalCostCny: number;
    ppCodeShippingSubsidyCny: number;
    ppCodeBreakEvenPriceUsd: number;
    ppCodeHalfPriceUsd: number;
    ppCodeHalfPriceRevenueCny: number;
    ppCodeHalfPriceProfitCny: number;
    ppCodePriceUsd: number;
  };
  forwarder: ForwarderSummary;
  forwarderComparison?: ForwarderComparisonEntry[];
  recommendation: {
    recommended: boolean;
    failedChecks: Array<"purchase_price" | "weight" | "competitor_margin">;
  };
}

export interface ProductSelectionPricingPlan {
  planId: string;
  forwarderId: string;
  name: string;
  quoteUsd: number;
  discountRate: number;
  isCurrent: boolean;
}

export interface ProductSelectionRecord extends ProductSelectionEvaluation {
  selectionId: string;
  decision: "selected";
  backupSupplierProductUrls: string[];
  forwarderId: string | null;
  forwarderComparison?: ForwarderComparisonEntry[];
  forwarderSettings?: Array<{
    forwarderId: string;
    supplierPriceCny: number;
    shippingCostCny: number;
    weightKg: number;
    quoteUsd: number | null;
    marketingDiscountRate: number | null;
  }>;
  pricingPlans?: ProductSelectionPricingPlan[];
  marketingPricing?: {
    quoteUsd: number;
    discountRate: number;
    productOriginalPriceCny: number;
    productRevenueCny: number;
    shippingSubsidyCny: number;
    totalRevenueCny: number;
    grossProfitCny: number;
    grossMargin: number;
  } | null;
  collection: {
    batchId: string | null;
    batchStatus: string | null;
    itemStatus: string | null;
    sourceProductId: string | null;
    errorDetail: string | null;
  };
  publishing?: {
    status: string;
    storeId: string | null;
    storeIds: string[];
    platform?: string | null;
    draftId?: string | null;
    sourceProductId: string | null;
    result: { templateId?:string; target?:string; kind?: string; stores?: import("@/components/selection/shoe-publishing").ShoeStore[]; taskId?: string; draftId?: string | null; status?: string } | null;
    errorDetail: string | null;
  };
  createdAt: string;
  updatedAt: string;
}

export interface ProductSelectionPageData {
  available: boolean;
  items: ProductSelectionRecord[];
  page: { limit: number; offset: number; total: number };
}
