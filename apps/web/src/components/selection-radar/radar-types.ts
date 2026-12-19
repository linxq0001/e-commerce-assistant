export interface StrategyPackItem {
  id: string;
  version: number;
  updatedAt: string;
  config: {
    id: string;
    displayName: string;
    platform: string;
    market: string;
    categoryCode: string;
    returnBufferRate: number;
    seasonLeadDays: number;
    dimensionWeights: Record<string, number>;
    hardGates: {
      minNetMarginPct: number;
      maxVolumetricRatio: number;
      maxCompetitorSaturation: number;
      minCompetitorRating: number;
      maxSupplierMoq: number;
      minUsSizeCoverageRatio: number;
    };
    verdictThresholds: {
      goMinOpportunityScore: number;
      watchMinOpportunityScore: number;
      minCompletenessForGo: number;
    };
    categoryScope?: {
      platformCategoryUrl?: string;
      platformPromoSlug?: string;
      platformCategoryIds?: string[];
      searchAnchorTerm?: string;
      includeTerms?: string[];
      excludeTerms?: string[];
    };
    automation?: {
      autoRefreshEnabled?: boolean;
      refreshMode?: "local_csv" | "live_store" | "external_google_trends";
      refreshStoreId?: string;
      refreshIntervalHours?: number;
      lastAutoRefreshAt?: string | null;
      autoDispatchEnabled?: boolean;
      autoDispatchMinScore?: number;
      autoDispatchCooldownDays?: number;
      autoDispatchMaxNichesPerCycle?: number;
      watchlistAutoCheckEnabled?: boolean;
      watchlistCheckIntervalHours?: number;
      lastWatchlistCheckAt?: string | null;
    };
  };
}

export interface NicheItem {
  id: string;
  clusterKey: string;
  displayName: string;
  canonicalKeywords: string[];
  intentClusters: string[];
  lifecycleStage: string;
  weightedSearchVolume: number | null;
  topCompetitorCoveragePct: number | null;
  blueOceanGapScore: number;
  demandIndex: number;
  momentumIndex: number;
  externalConvergenceScore: number;
  seasonalityStabilityScore: number | null;
  nicheOpportunityScore: number;
  dataCompletenessRatio: number;
  missingFields: string[];
  riskStatus: string;
  riskReasons: string[];
  sourceSignalCount: number;
  deltaStatus?: "new_entry" | "surging" | "steady";
  prevOpportunityScore?: number | null;
  lastDispatchedAt?: string | null;
}

export interface VisualComboItem {
  id: string;
  weekStart: string;
  comboKey: string;
  comboLabels: string[];
  comboArity: number;
  itemCount: number;
  prevWeekItemCount: number;
  wowSlopePct: number | null;
  avgPriceUsd: number | null;
}

export interface SupplierMatrixRow {
  id: string;
  offerId: string;
  offerUrl: string;
  supplierName: string | null;
  unitCostCny: number;
  domesticFreightCny: number | null;
  moq: number | null;
  repeatBuyerRate: number | null;
  shipWithinHours: number | null;
  availableSizes: string[];
  usSizeCoverageRatio: number | null;
  weightGrams: number | null;
  supplyResilienceScore: number;
  isPrimary: boolean;
}

export interface SensitivityCell {
  priceFactor: number;
  priceUsd: number;
  returnRate: number;
  netProfitUsd: number;
  netMarginPct: number;
  profitable: boolean;
}

export interface CandidateItem {
  id: string;
  nicheId: string | null;
  nicheName: string | null;
  engineOrigin: "market_pull" | "supplier_push" | "hybrid_verified";
  title: string;
  primaryImageUrl: string | null;
  visualDna: Record<string, string | string[]>;
  matchedComboKeys: string[];
  inStoreDuplicateStatus: string;
  benchmarkProductUrl: string | null;
  benchmarkPriceUsd: number | null;
  benchmarkRating: number | null;
  benchmarkReviewCount: number | null;
  similarCompetitorCount: number | null;
  gateStatus: "passed" | "blocked";
  gateReasons: string[];
  dataCompletenessRatio: number;
  missingFields: string[];
  verdict: "go" | "watch" | "reject";
  opportunityScore: number;
  opportunityRawRatio: number | null;
  scoreBreakdown: {
    verdictReason?: string;
    weightedLinearScore?: number;
    warnings?: string[];
    dimensions?: Record<string, { score: number; weight: number; summary: string }>;
  };
  profitSimulation: {
    canSimulate?: boolean;
    bestForwarder?: {
      forwarderName: string;
      netProfitUsd: number;
      netMarginPct: number;
      billableWeightKg: number;
      weightEstimated: boolean;
      noSubsidySuggestedPriceUsd: number;
      ppCodeBreakevenUsd: number | null;
      breakevenPriceUsd: number;
      breakevenDailyUnits: number | null;
    } | null;
    sensitivityMatrix3x3?: SensitivityCell[][];
  };
  reviewStatus: "pending" | "watchlist" | "promoted" | "rejected";
  rejectReasonCode: string | null;
  promotedSelectionId: string | null;
  suppliers: SupplierMatrixRow[];
  voc: {
    sampledCompetitorCount: number;
    sampledReviewCount: number;
    negativeReviewCount: number;
    categoryCommonComplaints: Array<{ topic: string; freqPct: number; severity1To5: number; solvableBySourcing: boolean }>;
    competitorUniqueWeaknesses: Array<{ topic: string; freqPct: number; severity1To5: number; competitorId: string }>;
    mustHaveSellingPoints: Array<{ point: string; mentionPct: number }>;
    listingCopyHints: string[];
  } | null;
}

export interface TimelineCandidate {
  candidateId: string;
  title: string;
  verdict: string;
  opportunityScore: number;
  latestSignal: "opening_alert" | "stable" | "closing_warning";
  latestReason: string | null;
  snapshots: Array<{
    id: string;
    observedDate: string;
    priceUsd: number | null;
    reviewCount: number | null;
    negativeReviewRatePct: number | null;
    windowSignal: string;
    windowSignalReason: string;
  }>;
}

export interface RiskRuleItem {
  id: string;
  strategyPackId: string | null;
  ruleType: string;
  pattern: string;
  matchMode: string;
  severity: "block" | "warn";
  note: string | null;
  enabled: boolean;
}

export interface SupplierWatchItem {
  id: string;
  supplierName: string;
  supplierUrl: string;
  reliabilityTier: string;
  avgShipHours: number | null;
  repeatBuyerRate: number | null;
}

export interface CalibrationProposalItem {
  id: string;
  periodStart: string;
  periodEnd: string;
  sampleSelectionCount: number;
  performanceSummary: {
    avgPredictedMarginPct: number;
    avgRealizedMarginPct: number;
    marginBiasPct: number;
    avgRealizedReturnRate: number;
    recommendedReturnBufferRate: number;
    byEngineOrigin: Record<string, { count: number; avgRealizedMarginPct: number; hitRatePct: number }>;
    topWinningDnaTags: Array<{ tag: string; count: number; avgRealizedMarginPct: number }>;
  };
  currentWeights: Record<string, number>;
  proposedWeights: Record<string, number>;
  status: string;
  createdAt: string;
}
