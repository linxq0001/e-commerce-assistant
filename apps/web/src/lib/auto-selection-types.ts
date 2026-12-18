import type { ProductSelectionEvaluation } from "@/lib/product-selection-types";

export interface AutoSelectionKeywordEntry {
  rank: number;
  keyword: string;
  translation: string;
  category: string;
  searchPopularity: string;
  searchGrowthRate: string;
  rankingType: "popular" | "fast_growing";
}

export interface AutoSelectionKeywordSnapshot {
  snapshotId: string;
  category: "women_shoes" | "women_apparel";
  source: "store_market_analysis" | "csv_import" | "manual";
  storeId: string | null;
  statisticsPeriod: string;
  popular: AutoSelectionKeywordEntry[];
  fastGrowing: AutoSelectionKeywordEntry[];
  createdAt: string;
}

export interface AutoSelectionKeywordsOverview {
  latestSnapshot: AutoSelectionKeywordSnapshot | null;
  localCsvSnapshot: AutoSelectionKeywordSnapshot | null;
}

export type AutoSelectionRunStatus =
  | "queued"
  | "running"
  | "paused_auth"
  | "completed"
  | "failed"
  | "cancelled";

export type SheinDiscoveryChannel = "new_arrivals" | "promotions" | "bestsellers" | "keyword";
export type PlatformDiscoveryChannel = "new_arrivals" | "promotions" | "bestsellers";

export interface AutoSelectionRunRecord {
  runId: string;
  category: "women_shoes" | "women_apparel";
  status: AutoSelectionRunStatus;
  config: {
    category: "women_shoes" | "women_apparel";
    channels?: PlatformDiscoveryChannel[];
    includeMarketRanking?: boolean;
    bypassCache?: boolean;
    keywords: Array<{
      keyword: string;
      rankingType?: string;
      translation?: string;
      channel?: SheinDiscoveryChannel;
      page?: number;
    }>;
    sort: "newest" | "recommend";
    maxReviewCount: number;
    minPriceUsd: number;
    maxPriceUsd: number;
    maxCompetitors: number;
    perKeywordLimit: number;
    imageSearchLimit: number;
    maxMoq: number;
    minCoreSizesCovered: number;
    forwarderId?: string;
  };
  progress: {
    keywordIndex: number;
    totalKeywords: number;
    discoveredCompetitors: number;
    filteredOutCompetitors: number;
    passedCompetitors: number;
    matchedCandidates: number;
    recommendedCount: number;
    failedSourcingCount: number;
  };
  scheduleConfig: {
    enabled: boolean;
    cronExpression?: string;
  };
  pausePlatform: "shein" | "1688" | null;
  pauseReason: string | null;
  pauseRecoveryUrl: string | null;
  errorDetail: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface AlibabaSupplierMatch {
  productId: string;
  canonicalUrl: string;
  title: string;
  mainImageUrl: string;
  supplierPriceCny: number;
  shippingCostCny: number | null;
  weightKg: number | null;
  moq: number | null;
  salesHint: string | null;
  availableSizes: string[];
  coreSizeCoverage: {
    covered: number;
    total: number;
    missingSizes: string[];
  };
}

export type RejectionReason =
  | "temporary"
  | "infringement"
  | "craft_unsupported"
  | "wrong_category";

export type HardGateCode =
  | "GATE_MARGIN"
  | "GATE_PRICE_RESILIENCE"
  | "GATE_MOQ"
  | "GATE_SIZE_GAP"
  | "GATE_OFF_SEASON"
  | "GATE_IP_RISK"
  | "GATE_VISUAL_QUALITY";

export type TrafficLightDecision = "green" | "yellow" | "red";

export interface VlmComparisonResult {
  status:
    | "completed"
    | "skipped_unconfigured"
    | "skipped_disabled"
    | "skipped_hard_gate"
    | "error";
  model?: string;
  ipRisk?: "none" | "medium" | "high";
  ipRiskNote?: string;
  visualQuality?: "good" | "acceptable" | "poor";
  diffDirection?: "upgrade" | "neutral" | "downgrade";
  diffPoints?: string[];
  summary?: string;
  error?: string;
}

export interface CandidateScoreBreakdown {
  totalScore: number;
  decision: TrafficLightDecision;
  gateFailures: HardGateCode[];
  stressedMargin10Pct: number;
  shoeTypePriceBand: { p25: number; p50: number; sampleSize: number } | null;
  largeSizesCovered: string[];
  dimensions: {
    market: number;
    price: number;
    supply: number;
    vlm: number;
  };
  deductions: string[];
  vlm: VlmComparisonResult;
}

export interface CandidateCurrentPricingPlan {
  source: "selection_current_plan" | "default_plan";
  planName: string;
  quoteUsd: number;
  discountRate: number;
  effectivePriceUsd: number;
  supplyPriceCny: number;
  profitCny: number;
  profitRate: number;
  ppCodePriceUsd: number;
  competitorProfitCny: number;
  competitorProfitRate: number;
  stressedProfitCny10Pct: number;
  stressedProfitRate10Pct: number;
  priceGapUsd: number;
}

export interface AutoSelectionCandidateRecord {
  candidateId: string;
  runId: string;
  category: "women_shoes" | "women_apparel";
  sourceKeyword: string;
  keywordRankingType: "popular" | "fast_growing" | "manual";
  competitorProductId: string;
  productRelationId?: string | null;
  competitorProductUrl: string;
  competitorTitle: string;
  competitorPriceUsd: number;
  priceEstimated?: boolean;
  competitorReviewCount: number;
  competitorImageUrl: string;
  imageDhash: string | null;
  rankSignal?: string | null;
  shoeType: string | null;
  filterStatus: "passed" | "filtered_out";
  filterReason: string | null;
  supplierMatches: AlibabaSupplierMatch[];
  selectedSupplierIndex: number;
  supplierProductId: string | null;
  supplierProductUrl: string | null;
  supplierPriceCny: number | null;
  shippingCostCny: number | null;
  shippingEstimated: boolean;
  weightKg: number | null;
  weightEstimated: boolean;
  moq: number | null;
  coreSizeCoverage: { covered: number; total: number; missingSizes: string[] } | null;
  productCode: string;
  forwarderId: string | null;
  evaluation: ProductSelectionEvaluation | null;
  currentPricingPlan?: CandidateCurrentPricingPlan | null;
  recommended: boolean;
  rankScore: number;
  aiScore?: number | null;
  aiScoreDetail?: CandidateScoreBreakdown | null;
  reviewStatus: "pending" | "promoted" | "rejected";
  rejectionReason?: string | null;
  cooldownUntil: string | null;
  promotedSelectionId: string | null;
  sourcingError: string | null;
  createdAt: string;
  updatedAt: string;
}
