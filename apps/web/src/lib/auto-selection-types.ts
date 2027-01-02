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

export interface StrategyPackCategoryScope {
  platformCategoryUrl?: string;
  platformPromoSlug?: string;
  platformCategoryIds?: string[];
  searchAnchorTerm?: string;
  includeTerms?: string[];
  excludeTerms?: string[];
}

export interface StrategyPackSummary {
  id: string;
  displayName: string;
  platform: string;
  market: string;
  categoryCode: string;
  requiredUsSizes: string[];
  coreSizeTemplate?: {
    sizes: string[];
    pattern?: string;
    largeSizes?: string[];
  } | null;
  categoryScope?: StrategyPackCategoryScope;
  defaultIpBlocklist?: string[];
}

export interface AutoSelectionKeywordSnapshot {
  snapshotId: string;
  category: string;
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

export type AutoSelectionStageId = "discover" | "filter" | "source_1688" | "evaluate";

export type AutoSelectionStageStatus =
  | "pending"
  | "running"
  | "completed"
  | "warning"
  | "paused"
  | "failed";

export interface AutoSelectionStageRecord {
  stage: AutoSelectionStageId;
  label: string;
  status: AutoSelectionStageStatus;
  startedAt?: string | null;
  finishedAt?: string | null;
  summary?: string;
  completed?: number;
  total?: number;
}

export interface AutoSelectionSourceLog {
  sourceKey: string;
  label: string;
  sourceType: "market_ranking" | "platform_channel" | "radar_niche" | "keyword" | "csv_import";
  mode?: "live" | "cache" | "store_api" | "csv";
  pagesFetched?: number;
  rawFetchedCount: number;
  discoveredCount: number;
  passedCount: number;
  filteredOutCount: number;
  alreadyKnownCount?: number;
  inRunDuplicateCount?: number;
  filterBreakdown?: Record<string, number>;
  status: "pending" | "running" | "ok" | "empty" | "error" | "paused" | "skipped";
  skipReason?: string;
  errorMessage?: string;
  updatedAt: string;
}

export interface AutoSelectionRunRecord {
  runId: string;
  category: string;
  status: AutoSelectionRunStatus;
  config: {
    category: string;
    strategyId?: string;
    categoryScope?: StrategyPackCategoryScope;
    channels?: PlatformDiscoveryChannel[];
    includeMarketRanking?: boolean;
    bypassCache?: boolean;
    enableVlmReview?: boolean;
    enableSeasonGate?: boolean;
    keywords: Array<{
      keyword: string;
      rankingType?: string;
      translation?: string;
      channel?: SheinDiscoveryChannel;
      page?: number;
      nicheId?: string;
      nicheMeta?: NicheMetaSummary;
    }>;
    sort: "newest" | "recommend";
    minReviewCount?: number;
    maxReviewCount: number;
    minSalesCount?: number;
    maxSalesCount?: number;
    maxListingAgeDays?: number;
    minPriceUsd: number;
    maxPriceUsd: number;
    maxCompetitors: number;
    perKeywordLimit: number;
    imageSearchLimit: number;
    maxMoq: number;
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
    currentKeywordPage?: number;
    retrySourceKeys?: string[];
    runtimeWarnings?: string[];
    currentStage?: AutoSelectionStageId | null;
    stages?: AutoSelectionStageRecord[];
    sourceLogs?: AutoSelectionSourceLog[];
    warnings?: string[];
    lastUpdatedAt?: string;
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
  pendingCount?: number;
  promotedCount?: number;
  rejectedCount?: number;
}

export type ShoeVerification = {
  productId: string;
  target?: string;
  sales?: string;
  onePairPerItem?: boolean;
  dropship?: boolean;
  singlePair?: boolean;
  dispatch48h?: boolean;
  inStock?: boolean;
  packedWeight?: boolean;
  unitPrice?: boolean;
  exact?: boolean;
  freight?: boolean;
};

export interface AlibabaSupplierMatch {
  supplierName?: string;
  shoeVlm?: VlmComparisonResult;
  shoeVerification?: ShoeVerification;
  productId: string;
  canonicalUrl: string;
  title: string;
  mainImageUrl: string;
  supplierPriceCny: number;
  shippingCostCny: number | null;
  weightKg: number | null;
  packageDimensionsCm?: { length: number; width: number; height: number };
  moq: number | null;
  shoeSales?: { period: string | null; unit: string | null; lower: number | null; upper: number | null; status: string };
  salesRaw?: string;
  salesHint: string | null;
  availableSizes: string[];
  coreSizeCoverage: {
    covered: number;
    total: number;
    missingSizes: string[];
  };
  warnings?: string[];
  detailAuthBlocked?: boolean;
}

export type RejectionReason =
  | "temporary"
  | "infringement"
  | "craft_unsupported"
  | "wrong_category";

export interface NicheMetaSummary {
  nicheId: string;
  displayName: string;
  lifecycleStage?: string;
  nicheOpportunityScore?: number;
  blueOceanGapScore?: number;
}

export type HardGateCode =
  | "GATE_SHOE_REVIEW_REQUIRED"
  | "GATE_SHOE_SALES"
  | "GATE_MARGIN"
  | "GATE_PRICE_RESILIENCE"
  | "GATE_MOQ"
  | "GATE_SIZE_GAP"
  | "GATE_OFF_SEASON"
  | "GATE_IP_RISK"
  | "GATE_VISUAL_QUALITY"
  | "GATE_VISUAL_MISMATCH"
  | "GATE_VISUAL_REVIEW_REQUIRED"
  | "GATE_NET_PROFIT"
  | "GATE_PROFIT_REVIEW_REQUIRED"
  | "GATE_BAG_SPEC_REVIEW_REQUIRED"
  | "GATE_RISK_REVIEW_REQUIRED"
  | "GATE_IMAGE_DUPLICATE_REVIEW_REQUIRED"
  | "GATE_PRICE_REVIEW_REQUIRED"
  | "GATE_PRICE_ANOMALY_REVIEW_REQUIRED";

export type TrafficLightDecision = "green" | "yellow" | "red";

export interface VlmComparisonResult {
  status:
    | "completed"
    | "skipped_unconfigured"
    | "skipped_disabled"
    | "skipped_hard_gate"
    | "error";
  model?: string;
  matchLevel?: "exact" | "close_variant" | "mismatch";
  matchNote?: string;
  ipRisk?: "none" | "medium" | "high";
  ipRiskNote?: string;
  visualQuality?: "good" | "acceptable" | "poor";
  diffDirection?: "upgrade" | "neutral" | "downgrade";
  diffPoints?: string[];
  summary?: string;
  error?: string;
}

export interface CandidateProfitSandbox {
  bestForwarderId: string;
  bestForwarderName: string;
  returnBufferRate: number;
  returnAdjustedNetProfitUsd: number;
  returnAdjustedNetMarginPct: number;
  profitableCells3x3: number;
  totalCells3x3: number;
  forwarderCount: number;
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
  profitSandbox?: CandidateProfitSandbox | null;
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
  category: string;
  sourceKeyword: string;
  keywordRankingType: "popular" | "fast_growing" | "manual";
  nicheId?: string | null;
  nicheMeta?: NicheMetaSummary | null;
  competitorProductId: string;
  productRelationId?: string | null;
  competitorProductUrl: string;
  competitorTitle: string;
  competitorPriceUsd: number;
  priceEstimated?: boolean;
  competitorReviewCount: number;
  competitorSalesCount?: number | null;
  competitorSalesText?: string | null;
  competitorListedAt?: string | null;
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
  shoeBlocked?: boolean;
  shoeReviewNote?: string | null;
  rejectionReason?: string | null;
  cooldownUntil: string | null;
  promotedSelectionId: string | null;
  sourcingError: string | null;
  createdAt: string;
  updatedAt: string;
}
