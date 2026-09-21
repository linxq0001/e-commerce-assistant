export type ProductSelectionCategory = "women_apparel" | "women_shoes";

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
    lastMileFeeCny: number;
    womenApparelPurchaseLimitCny: number;
    womenShoesPurchaseLimitCny: number;
    minimumWeightKg: number;
    maximumWeightKg: number;
    minimumCompetitorMargin: number;
    targetGrossMargin: number;
    discountRate: number;
    marketingDiscountRate: number;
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
    suggestedListPriceCny: number;
    suggestedListPriceUsd: number;
    targetGrossProfitCny: number;
    targetGrossMargin: number;
    competitorProfitCny: number;
    competitorMargin: number;
  };
  recommendation: {
    recommended: boolean;
    failedChecks: Array<"purchase_price" | "weight" | "competitor_margin">;
  };
}

export interface ProductSelectionRecord extends ProductSelectionEvaluation {
  selectionId: string;
  decision: "selected";
  backupSupplierProductUrls: string[];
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
    result: { taskId?: string; draftId?: string | null; status?: string } | null;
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
