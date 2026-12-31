import { shoeChecks } from "./shoe-supply.js";
import { normalizeSourceUrl } from "./collection-url.js";
import type {
  AlibabaSupplierMatch,
  SheinDiscoveryChannel,
  SheinSearchCompetitorItem,
} from "./ports.js";
import type { ProductSelectionCategory, ProductSelectionEvaluation } from "./product-selection.js";
import { matchRiskRules, type RiskRuleRecord } from "./radar/risk-rules.js";
import {
  type CategoryScopeConfig,
  type CategoryStrategyPack,
} from "./radar/strategy-packs.js";

export type { SheinDiscoveryChannel };

export type WomenShoeType =
  | "slipper"
  | "sandal"
  | "flat_heel"
  | "sneaker"
  | "boot"
  | "other";

export interface NicheMetaSummary {
  nicheId: string;
  displayName: string;
  lifecycleStage?: string;
  nicheOpportunityScore?: number;
  blueOceanGapScore?: number;
}

export interface AutoSelectionConfig {
  category: ProductSelectionCategory;
  strategyId?: string;
  categoryScope?: CategoryScopeConfig;
  storeId?: string;
  keywords: Array<{
    keyword: string;
    rankingType?: "popular" | "fast_growing" | "manual";
    translation?: string;
    channel?: SheinDiscoveryChannel;
    page?: number;
    nicheId?: string;
    nicheMeta?: NicheMetaSummary;
  }>;
  channels?: Array<"new_arrivals" | "promotions" | "bestsellers">;
  includeMarketRanking?: boolean;
  bypassCache?: boolean;
  enableVlmReview?: boolean;
  enableSeasonGate?: boolean;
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
  dhashMaxDistance: number;
  rejectionCooldownDays: number;
  forwarderId?: string;
  brandBlocklist: string[];
}

export const defaultBrandBlocklist = [
  "nike",
  "adidas",
  "ugg",
  "birkenstock",
  "crocs",
  "dr. martens",
  "drmartens",
  "gucci",
  "chanel",
  "dior",
  "hermes",
  "ysl",
  "saint laurent",
  "louis vuitton",
  "prada",
  "balenciaga",
  "vans",
  "converse",
  "new balance",
  "skechers",
  "steve madden",
  "sam edelman",
  "dolce vita",
  "timberland",
  "puma",
  "reebok",
  "asics",
  "fila",
  "champion",
  "tory burch",
  "michael kors",
  "coach",
  "kate spade",
  "valentino",
  "jimmy choo",
  "christian louboutin",
  "manolo blahnik",
  "celine",
  "fendi",
  "loewe",
  "bottega veneta",
] as const;

export const defaultAutoSelectionConfig: Omit<AutoSelectionConfig, "keywords"> = {
  category: "women_shoes",
  sort: "newest",
  minReviewCount: 5,
  maxReviewCount: 50,
  minSalesCount: 50,
  maxSalesCount: 1000,
  maxListingAgeDays: 90,
  minPriceUsd: 10,
  maxPriceUsd: 45,
  maxCompetitors: 20,
  perKeywordLimit: 25,
  imageSearchLimit: 20,
  maxMoq: 2,
  dhashMaxDistance: 8,
  rejectionCooldownDays: 30,
  brandBlocklist: [...defaultBrandBlocklist],
};

export const DEFAULT_ESTIMATED_DOMESTIC_SHIPPING_CNY = 5;

const shoeWeightRules: Array<{ shoeType: WomenShoeType; weightKg: number; pattern: RegExp }> = [
  {
    shoeType: "slipper",
    weightKg: 0.35,
    pattern: /\b(slipper|slippers|slide|slides|mule|mules|flip[- ]?flop|clog|clogs|scuff)\b|拖鞋|凉拖|洞洞鞋|半拖/i,
  },
  {
    shoeType: "sandal",
    weightKg: 0.45,
    pattern: /\b(sandal|sandals|espadrille|wedge|wedges|slingback)\b|凉鞋|罗马鞋|鱼嘴|坡跟/i,
  },
  {
    shoeType: "boot",
    weightKg: 0.75,
    pattern: /\b(boot|boots|bootie|booties|ankle boot|knee[- ]?high|chelsea|combat boot|cowboy)\b|靴|短靴|长靴|马丁靴|雪地靴|切尔西/i,
  },
  {
    shoeType: "sneaker",
    weightKg: 0.65,
    pattern: /\b(sneaker|sneakers|trainer|trainers|running|skate|canvas shoe|tennis shoe)\b|运动鞋|休闲鞋|帆布鞋|老爹鞋|板鞋|小白鞋/i,
  },
  {
    shoeType: "flat_heel",
    weightKg: 0.55,
    pattern: /\b(flat|flats|ballet|ballerina|loafer|loafers|mary jane|pump|pumps|heel|heels|stiletto|oxford|moccasin)\b|单鞋|芭蕾|乐福|玛丽珍|高跟|浅口|豆豆鞋/i,
  },
];

export function estimateWomenShoeWeight(title: string): {
  shoeType: WomenShoeType;
  weightKg: number;
} {
  for (const rule of shoeWeightRules) {
    if (rule.pattern.test(title)) {
      return { shoeType: rule.shoeType, weightKg: rule.weightKg };
    }
  }
  return { shoeType: "other", weightKg: 0.55 };
}

export function estimateProductWeight(
  title: string,
  strategyPack?: CategoryStrategyPack | null,
): { shoeType: string; weightKg: number } {
  if (strategyPack?.weightRules && strategyPack.weightRules.length > 0) {
    for (const rule of strategyPack.weightRules) {
      try {
        if (new RegExp(rule.pattern, "i").test(title)) {
          return { shoeType: rule.type, weightKg: rule.weightKg };
        }
      } catch {
        // Ignore invalid user-configured regex pattern
      }
    }
    return { shoeType: "other", weightKg: strategyPack.defaultWeightKg ?? 0.4 };
  }
  if (!strategyPack || strategyPack.categoryCode === "women_shoes") {
    return estimateWomenShoeWeight(title);
  }
  return { shoeType: "other", weightKg: strategyPack.defaultWeightKg ?? 0.4 };
}

export function hammingDistanceHex64(a: string, b: string): number {
  if (!/^[0-9a-f]{16}$/i.test(a) || !/^[0-9a-f]{16}$/i.test(b)) {
    return Number.POSITIVE_INFINITY;
  }
  let diff = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (diff > 0n) {
    diff &= diff - 1n;
    count += 1;
  }
  return count;
}

export function matchesBlockedBrand(text: string, blocklist: readonly string[]): string | null {
  const normalized = text.toLowerCase();
  for (const term of blocklist) {
    const clean = term.trim().toLowerCase();
    if (!clean) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i");
    if (regex.test(normalized)) {
      return term;
    }
  }
  return null;
}

export type RejectionReason =
  | "temporary"
  | "infringement"
  | "craft_unsupported"
  | "wrong_category";

export function resolveRejectionCooldownDays(
  reason: RejectionReason | string | undefined | null,
  defaultTemporaryDays = 30,
): number {
  if (
    reason === "infringement" ||
    reason === "craft_unsupported" ||
    reason === "wrong_category"
  ) {
    return 180;
  }
  return defaultTemporaryDays;
}

export interface MarketRankingSnapshotItem {
  productId: string;
  rank: number;
}

export interface MarketRankingAnalysis {
  samePeriod: boolean;
  orderedProductSignals: Map<string, string>;
  filteredIds: Set<string> | null;
  newMaxConsumedRank: number;
}

export function analyzeMarketRankingSignals(
  currentItems: ReadonlyArray<MarketRankingSnapshotItem>,
  previousSnapshot: {
    items: ReadonlyArray<MarketRankingSnapshotItem>;
    maxConsumedRank: number;
  } | null,
): MarketRankingAnalysis {
  const orderedProductSignals = new Map<string, string>();
  const maxCurrentRank = currentItems.reduce((max, item) => Math.max(max, item.rank), 0);
  if (!previousSnapshot || previousSnapshot.items.length === 0) {
    return {
      samePeriod: false,
      orderedProductSignals,
      filteredIds: null,
      newMaxConsumedRank: maxCurrentRank,
    };
  }

  const prevTop10 = previousSnapshot.items.slice(0, 10).map((item) => item.productId);
  const currTop10 = currentItems.slice(0, 10).map((item) => item.productId);
  const overlapCount = currTop10.filter((id, idx) => prevTop10[idx] === id).length;
  const threshold = Math.min(9, Math.max(3, Math.floor(currTop10.length * 0.9)));
  const samePeriod =
    currTop10.length >= 3 &&
    prevTop10.length >= 3 &&
    overlapCount >= threshold;

  if (samePeriod) {
    const remaining = currentItems.filter((item) => item.rank > previousSnapshot.maxConsumedRank);
    if (remaining.length > 0) {
      return {
        samePeriod: true,
        orderedProductSignals,
        filteredIds: new Set(remaining.map((item) => item.productId)),
        newMaxConsumedRank: Math.max(
          previousSnapshot.maxConsumedRank,
          ...remaining.map((item) => item.rank),
        ),
      };
    }
    return {
      samePeriod: true,
      orderedProductSignals,
      filteredIds: null,
      newMaxConsumedRank: previousSnapshot.maxConsumedRank,
    };
  }

  const prevRankMap = new Map(previousSnapshot.items.map((item) => [item.productId, item.rank]));
  for (const item of currentItems) {
    const prevRank = prevRankMap.get(item.productId);
    if (prevRank === undefined) {
      orderedProductSignals.set(item.productId, "new_entry");
    } else {
      const delta = prevRank - item.rank;
      if (delta >= 20) {
        orderedProductSignals.set(item.productId, `surging:+${delta}`);
      }
    }
  }

  return {
    samePeriod: false,
    orderedProductSignals,
    filteredIds: null,
    newMaxConsumedRank: maxCurrentRank,
  };
}

function matchesCategoryTerm(text: string, term: string): boolean {
  const clean = term.trim().toLowerCase();
  if (!clean) return false;
  const normalized = text.toLowerCase();
  if (/[\u4e00-\u9fff]/.test(clean)) {
    return normalized.includes(clean);
  }
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i");
  return regex.test(normalized);
}

/**
 * 全品类通用搜索锚点补齐：完全由策略包 categoryScope 驱动，不在代码中写死具体类目。
 * 若搜索词本身像 SKC/商品编号，或已命中 includeTerms / 锚点词，则保持原词不变。
 */
export function applyCategorySearchAnchor(
  keyword: string,
  scope?: CategoryScopeConfig | null,
): string {
  const trimmed = keyword.trim();
  if (!trimmed) return trimmed;
  const anchor = scope?.searchAnchorTerm?.trim();
  if (!anchor) return trimmed;
  if (/^(?:s[a-z]\d{8,}|\d{6,})$/i.test(trimmed)) return trimmed;
  if (matchesCategoryTerm(trimmed, anchor)) return trimmed;
  if (scope?.includeTerms?.some((term) => matchesCategoryTerm(trimmed, term))) {
    return trimmed;
  }
  return `${trimmed} ${anchor}`;
}

/**
 * 全品类通用类目边界校验：完全由策略包 categoryScope 配置驱动。
 * 优先级：1. excludeTerms 排除词 -> 2. 平台原生 platformCategoryIds 命中 -> 3. includeTerms 白名单词。
 */
export function checkCompetitorCategoryScope(
  competitor: Pick<SheinSearchCompetitorItem, "title" | "platformCategoryId" | "platformCategoryName">,
  scope?: CategoryScopeConfig | null,
): { passed: true } | { passed: false; reason: string } {
  if (!scope) return { passed: true };
  const haystack = [competitor.title, competitor.platformCategoryName ?? ""].filter(Boolean).join(" ");
  if (scope.excludeTerms && scope.excludeTerms.length > 0) {
    for (const term of scope.excludeTerms) {
      const text = term.toLowerCase() === "dress" && scope.includeTerms?.includes("shoes")
        ? haystack.replace(/\bdress (?=shoes?\b|boots?\b|sandals?\b|pumps?\b|heels?\b)/gi, "")
        : haystack;
      if (matchesCategoryTerm(text, term)) {
        return { passed: false, reason: `wrong_category:excluded:${term}` };
      }
    }
  }
  if (
    scope.platformCategoryIds &&
    scope.platformCategoryIds.length > 0 &&
    competitor.platformCategoryId &&
    scope.platformCategoryIds.includes(competitor.platformCategoryId.trim())
  ) {
    return { passed: true };
  }
  if (scope.includeTerms && scope.includeTerms.length > 0) {
    const matched = scope.includeTerms.some((term) => matchesCategoryTerm(haystack, term));
    if (!matched) {
      return { passed: false, reason: "wrong_category:unmatched" };
    }
  }
  return { passed: true };
}

export interface CompetitorFilterContext {
  config: AutoSelectionConfig;
  existingCompetitorUrls: Set<string>;
  existingCompetitorIds: Set<string>;
  existingRelationIds?: Set<string>;
  recentImageDhashes: string[];
  riskRules?: readonly RiskRuleRecord[];
  categoryScope?: CategoryScopeConfig | null;
}

export function filterCompetitorCandidate(
  competitor: SheinSearchCompetitorItem,
  sourceKeyword: string,
  context: CompetitorFilterContext,
  options?: { channel?: SheinDiscoveryChannel; now?: Date },
): { passed: true } | { passed: false; reason: string } {
  const { config } = context;
  const channel = options?.channel ?? competitor.channel ?? "keyword";
  const enforceReviewCap = channel !== "promotions" && channel !== "bestsellers";
  const useTractionGates = config.category !== "women_bags";
  if (useTractionGates && enforceReviewCap && competitor.reviewCount > config.maxReviewCount) {
    return {
      passed: false,
      reason: `review_count_exceeded:${competitor.reviewCount}>${config.maxReviewCount}`,
    };
  }
  if (config.category !== "women_shoes" && (competitor.priceUsd <= 0 || (useTractionGates &&
    (competitor.priceUsd < config.minPriceUsd || competitor.priceUsd > config.maxPriceUsd)))) {
    return {
      passed: false,
      reason: `price_out_of_range:${competitor.priceUsd}`,
    };
  }
  const categoryCheck = checkCompetitorCategoryScope(competitor, context.categoryScope);
  if (!categoryCheck.passed) {
    return categoryCheck;
  }
  const matchedBrand =
    matchesBlockedBrand(competitor.title, config.brandBlocklist) ??
    matchesBlockedBrand(sourceKeyword, config.brandBlocklist);
  if (matchedBrand) {
    return {
      passed: false,
      reason: `blocked_brand:${matchedBrand}`,
    };
  }
  if (context.riskRules && context.riskRules.length > 0) {
    const titleMatches = matchRiskRules(competitor.title, context.riskRules);
    const keywordMatches = matchRiskRules(sourceKeyword, context.riskRules);
    const blockingRule = [...titleMatches, ...keywordMatches].find((m) => m.severity === "block");
    if (blockingRule) {
      return {
        passed: false,
        reason: `risk_rule:${blockingRule.ruleType}:${blockingRule.pattern}`,
      };
    }
  }
  const normalized = normalizeSourceUrl(competitor.canonicalUrl, "detail");
  if (
    context.existingCompetitorIds.has(competitor.productId) ||
    (normalized?.productId && context.existingCompetitorIds.has(normalized.productId)) ||
    (normalized?.canonicalUrl && context.existingCompetitorUrls.has(normalized.canonicalUrl))
  ) {
    return {
      passed: false,
      reason: "already_selected_competitor",
    };
  }
  if (competitor.productRelationId && context.existingRelationIds?.has(competitor.productRelationId)) {
    return {
      passed: false,
      reason: "duplicate_relation_spu",
    };
  }
  if (useTractionGates && competitor.imageDhash) {
    const similar = context.recentImageDhashes.some(
      (hash) => hammingDistanceHex64(competitor.imageDhash!, hash) <= config.dhashMaxDistance,
    );
    if (similar) {
      return {
        passed: false,
        reason: "duplicate_or_cooldown_image_dhash",
      };
    }
  }
  if (!useTractionGates) return { passed: true };

  const isNewArrivalsChannel = channel === "new_arrivals";
  const hasSales = typeof competitor.salesCount === "number" && Number.isFinite(competitor.salesCount);
  if (hasSales) {
    const salesCount = competitor.salesCount!;
    const hasPlusSuffix = typeof competitor.salesText === "string" && /\+/.test(competitor.salesText);
    if (!isNewArrivalsChannel && typeof config.minSalesCount === "number" && config.minSalesCount > 0) {
      if (salesCount < config.minSalesCount || (salesCount === config.minSalesCount && !hasPlusSuffix)) {
        return {
          passed: false,
          reason: `sales_out_of_range:${salesCount}<=${config.minSalesCount}`,
        };
      }
    }
    if (typeof config.maxSalesCount === "number" && config.maxSalesCount > 0) {
      if (salesCount >= config.maxSalesCount) {
        return {
          passed: false,
          reason: `sales_out_of_range:${salesCount}>=${config.maxSalesCount}`,
        };
      }
    }
  } else {
    const isMarketRankingSource = sourceKeyword === "channel:market_ranking" || sourceKeyword === "trending-products";
    if (
      !isNewArrivalsChannel &&
      !isMarketRankingSource &&
      typeof config.minReviewCount === "number" &&
      config.minReviewCount > 0 &&
      competitor.reviewCount < config.minReviewCount
    ) {
      return {
        passed: false,
        reason: `no_traction_zero_sales_and_low_reviews:${competitor.reviewCount}<${config.minReviewCount}`,
      };
    }
  }
  if (competitor.listedAt && typeof config.maxListingAgeDays === "number" && config.maxListingAgeDays > 0) {
    const listedMs = Date.parse(competitor.listedAt);
    if (Number.isFinite(listedMs)) {
      const ageDays = ((options?.now ?? new Date()).getTime() - listedMs) / (24 * 60 * 60 * 1000);
      if (ageDays > config.maxListingAgeDays) {
        return {
          passed: false,
          reason: `listing_too_old:${Math.floor(ageDays)}d>${config.maxListingAgeDays}d`,
        };
      }
    }
  }
  return { passed: true };
}

export function resolveSupplierEffectiveCostInputs(
  supplier: AlibabaSupplierMatch,
  competitorTitle: string,
  strategyPack?: CategoryStrategyPack | null,
): {
  supplierPriceCny: number;
  shippingCostCny: number;
  shippingEstimated: boolean;
  weightKg: number;
  weightEstimated: boolean;
  shoeType: string;
} {
  const estimated = estimateProductWeight(`${competitorTitle} ${supplier.title}`, strategyPack);
  const weightEstimated = supplier.weightKg === null || supplier.weightKg <= 0;
  const shippingEstimated = supplier.shippingCostCny === null || supplier.shippingCostCny < 0;
  const actualWeightKg = weightEstimated ? estimated.weightKg : supplier.weightKg!;
  const dimensions = strategyPack?.categoryCode === "women_bags" ? supplier.packageDimensionsCm : undefined;
  const billableWeightKg = dimensions
    ? Math.max(actualWeightKg, dimensions.length * dimensions.width * dimensions.height / 6000)
    : actualWeightKg;
  return {
    supplierPriceCny: supplier.supplierPriceCny,
    shippingCostCny: shippingEstimated ? DEFAULT_ESTIMATED_DOMESTIC_SHIPPING_CNY : supplier.shippingCostCny!,
    shippingEstimated,
    weightKg: billableWeightKg,
    weightEstimated,
    shoeType: estimated.shoeType,
  };
}

// 销量按数量级计分，未知取中值，成交金额和回头率不代表销量。
export function supplierSalesScore(hint: string | null): number {
  const match = hint?.replace(/[\s,+]/g, "").match(/^(?:已售|月销|销量|成交)?(\d+(?:\.\d+)?)(万)?[件双笔]?$/);
  if (!match) return 5;
  const units = Number(match[1]) * (match[2] ? 10_000 : 1);
  return Math.min(10, Math.round(2.5 * Math.log10(1 + units)));
}

export function rankSupplierMatches(
  matches: readonly AlibabaSupplierMatch[],
  maxMoq: number,
  blockedSupplierIds?: ReadonlySet<string>,
): number[] {
  if (matches.length === 0) return [];
  const scored = matches.map((match, index) => {
    const blocked = blockedSupplierIds?.has(match.productId) ?? false;
    const moqPriority = match.moq === null ? 1 : match.moq <= maxMoq ? 0 : 2;
    const shipping = match.shippingCostCny ?? DEFAULT_ESTIMATED_DOMESTIC_SHIPPING_CNY;
    const baseCost = match.supplierPriceCny + shipping;
    return {
      index,
      blocked,
      moqPriority,
      priority: match.shoeSales?.status === "priority" ? 2 : match.shoeSales?.status === "pass" ? 1 : 0,
      salesScore: match.shoeSales ? 0 : supplierSalesScore(match.salesHint),
      hasExactWeight: match.weightKg !== null && match.weightKg > 0,
      baseCost,
    };
  });
  scored.sort((a, b) => {
    if (a.blocked !== b.blocked) return a.blocked ? 1 : -1;
    if (a.priority !== b.priority) return b.priority - a.priority;
    if (a.moqPriority !== b.moqPriority) return a.moqPriority - b.moqPriority;
    return a.baseCost - b.baseCost || b.salesScore - a.salesScore || Number(b.hasExactWeight) - Number(a.hasExactWeight);
  });
  return scored.map((item) => item.index);
}

// 同款两家比价，成本最低者拿满 65 分，另一家按成本比例计分。
export function supplierPreferenceScore(cost: number, lowestCost: number, totalScore: number): number {
  return 65 * (lowestCost / cost) + 0.35 * totalScore;
}

export function selectBestSupplierIndex(
  matches: readonly AlibabaSupplierMatch[],
  maxMoq: number,
  blockedSupplierIds?: ReadonlySet<string>,
): number {
  const ranked = rankSupplierMatches(matches, maxMoq, blockedSupplierIds);
  return ranked.length > 0 ? ranked[0]! : -1;
}

export function computeCandidateRankScore(input: {
  evaluation: ProductSelectionEvaluation;
  competitor: SheinSearchCompetitorItem;
  supplier: AlibabaSupplierMatch;
  maxMoq: number;
  keywordRankingType?: "popular" | "fast_growing" | "manual";
}): number {
  let score = 0;
  if (input.evaluation.recommendation.recommended) score += 1000;
  const moqOk = input.supplier.moq !== null && input.supplier.moq <= input.maxMoq;
  if (moqOk) score += 200;
  if (input.supplier.weightKg !== null) score += 40;
  if (input.evaluation.input.category !== "women_shoes") score += Math.round(input.evaluation.calculations.competitorMargin * 300);
  score += Math.max(0, 50 - input.competitor.reviewCount);
  if (input.keywordRankingType === "fast_growing") score += 30;
  if (input.competitor.isNewArrival) score += 20;
  return score;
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

export const bagChecks = ["shape", "closure", "straps", "interior", "dimensions"] as const;
export type BagCheck = (typeof bagChecks)[number];
export type BagCheckResult = "match" | "minor_difference" | "mismatch" | "unknown";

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
  bagChecks?: Record<BagCheck, BagCheckResult>;
  summary?: string;
  error?: string;
}

export interface ShoeTypePriceBand {
  p25: number;
  p50: number;
  sampleSize: number;
}

export function isSuspiciouslyHighCompetitorPrice(
  priceUsd: number,
  band: ShoeTypePriceBand | null,
): boolean {
  if (
    !band ||
    band.sampleSize < 10 ||
    !Number.isFinite(band.p50) ||
    band.p50 <= 0 ||
    !Number.isFinite(priceUsd) ||
    priceUsd <= 0
  ) {
    return false;
  }
  return priceUsd > Math.max(band.p50 * 1.8, band.p50 + 12);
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
  shoeTypePriceBand: ShoeTypePriceBand | null;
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

export function extractLargeSizes(
  availableSizes: readonly string[],
  targetLargeSizes: readonly string[] = ["41", "42", "43"],
): string[] {
  const large: string[] = [];
  for (const target of targetLargeSizes) {
    const cleanTarget = target.toUpperCase().trim();
    const isNumeric = /^\d+$/.test(cleanTarget);
    const found = availableSizes.some((size) => {
      const normalized = size.toUpperCase().trim();
      if (isNumeric) {
        const match = normalized.match(/(?:CN|EU|码)?\s*(\d{2})(?:\b|[^\d])/i);
        return match?.[1] === cleanTarget || normalized === cleanTarget;
      }
      const escaped = cleanTarget.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?:^|[^A-Z0-9])${escaped}(?:码|[^A-Z0-9]|$)`, "i").test(normalized);
    });
    if (found) large.push(target);
  }
  return large;
}

export function extractLargeShoeSizes(availableSizes: readonly string[]): string[] {
  return extractLargeSizes(availableSizes, ["41", "42", "43"]);
}

export function isOffSeasonShoe(title: string, now: Date): boolean {
  // 美区女鞋预留约 5 周上架与物流窗口，按目标月判断明显反季款
  const targetDate = new Date(now.getTime() + 35 * 24 * 60 * 60 * 1000);
  const month = targetDate.getUTCMonth() + 1;
  const text = title.toLowerCase();
  const isHeavyWinterBoot = /\b(snow boots?|shearling|fleece lined|plush lined|fur lined)\b|雪地靴|加绒|棉靴|毛毛靴/i.test(text);
  const isPureSummerBeach = /\b(flip[- ]?flops?|jelly sandals?|beach slippers?|thong sandals?)\b|人字拖|沙滩拖|果冻凉鞋/i.test(text);

  if (month >= 4 && month <= 8 && isHeavyWinterBoot) return true;
  if ((month === 11 || month === 12 || month === 1 || month === 2) && isPureSummerBeach) return true;
  return false;
}

export function isOffSeasonProduct(
  title: string,
  now: Date,
  strategyPack?: CategoryStrategyPack | null,
): boolean {
  if (strategyPack?.offSeasonRules !== undefined) {
    if (strategyPack.offSeasonRules.length === 0) return false;
    const leadDays = strategyPack.seasonLeadDays ?? 35;
    const targetDate = new Date(now.getTime() + leadDays * 24 * 60 * 60 * 1000);
    const month = targetDate.getUTCMonth() + 1;
    for (const rule of strategyPack.offSeasonRules) {
      if (!rule.offSeasonMonths.includes(month)) continue;
      try {
        if (new RegExp(rule.pattern, "i").test(title)) return true;
      } catch {
        // Ignore invalid pattern
      }
    }
    return false;
  }
  if (!strategyPack || strategyPack.categoryCode === "women_shoes") {
    return isOffSeasonShoe(title, now);
  }
  return false;
}

export function evaluateCandidateHardGates(input: {
  evaluation: ProductSelectionEvaluation;
  stressedMargin10Pct: number;
  competitorTitle: string;
  supplier: AlibabaSupplierMatch;
  maxMoq: number;
  strategyPack?: CategoryStrategyPack | null;
  enableSeasonGate?: boolean;
  now?: Date;
}): { passed: boolean; failures: HardGateCode[]; reasons: string[] } {
  const failures: HardGateCode[] = [];
  const reasons: string[] = [];

  const shoes = input.evaluation.input.category === "women_shoes";
  if (shoes && input.evaluation.recommendation.failedChecks.some(code => code !== "competitor_margin")) {
    failures.push("GATE_MARGIN");
    reasons.push("采购价或重量超限");
  }
  if (!shoes && (!input.evaluation.recommendation.recommended || input.evaluation.calculations.competitorMargin < 0.2)) {
    failures.push("GATE_MARGIN");
    const pct = (input.evaluation.calculations.competitorMargin * 100).toFixed(1);
    reasons.push(`毛利或采购上限未达标 (${pct}%)`);
  }
  if (!shoes && input.stressedMargin10Pct < 0.15) {
    failures.push("GATE_PRICE_RESILIENCE");
    reasons.push(`压价10%后抗核价毛利仅 ${(input.stressedMargin10Pct * 100).toFixed(1)}% (<15%)`);
  }
  if (input.supplier.moq !== null && input.supplier.moq > (shoes ? 1 : input.maxMoq)) {
    failures.push("GATE_MOQ");
    reasons.push(`起批量 ${input.supplier.moq} 高于上限 ${shoes ? 1 : input.maxMoq}`);
  }
  if (
    input.enableSeasonGate !== false &&
    isOffSeasonProduct(input.competitorTitle, input.now ?? new Date(), input.strategyPack)
  ) {
    failures.push("GATE_OFF_SEASON");
    reasons.push("命中美区反季款拦截窗口");
  }

  return {
    passed: failures.length === 0,
    failures,
    reasons,
  };
}

export function computeWeightedSelectionScore(input: {
  evaluation: ProductSelectionEvaluation;
  stressedMargin10Pct: number;
  competitor: SheinSearchCompetitorItem;
  supplier: AlibabaSupplierMatch;
  maxMoq: number;
  strategyPack?: CategoryStrategyPack | null;
  keywordRankingType?: "popular" | "fast_growing" | "manual";
  rankSignal?: string | null;
  shoeTypePriceBand?: ShoeTypePriceBand | null;
  vlm: VlmComparisonResult;
  profitSandbox?: CandidateProfitSandbox | null;
  enableSeasonGate?: boolean;
  now?: Date;
}): CandidateScoreBreakdown {
  const localGate = evaluateCandidateHardGates({
    evaluation: input.evaluation,
    stressedMargin10Pct: input.stressedMargin10Pct,
    competitorTitle: input.competitor.title,
    supplier: input.supplier,
    maxMoq: input.maxMoq,
    ...(input.strategyPack !== undefined ? { strategyPack: input.strategyPack } : {}),
    ...(input.enableSeasonGate !== undefined ? { enableSeasonGate: input.enableSeasonGate } : {}),
    ...(input.now ? { now: input.now } : {}),
  });

  const gateFailures: HardGateCode[] = [...localGate.failures];
  const deductions: string[] = [...localGate.reasons];
  const isBag = input.strategyPack?.categoryCode === "women_bags";
  const checks = input.vlm.bagChecks;
  if (isBag && (
    !input.supplier.packageDimensionsCm || !input.supplier.weightKg ||
    input.supplier.shippingCostCny === null || input.supplier.moq === null ||
    input.vlm.matchLevel !== "exact" || input.vlm.ipRisk !== "none" ||
    !checks || bagChecks.some((key) => checks[key] === "unknown" || checks[key] === "mismatch")
  )) {
    gateFailures.push("GATE_BAG_SPEC_REVIEW_REQUIRED");
    deductions.push("需核实女包规格、同款、风险及包装计费数据");
  }

  if (input.vlm.status === "completed") {
    if (input.vlm.matchLevel === "mismatch") {
      gateFailures.push("GATE_VISUAL_MISMATCH");
      deductions.push(input.vlm.matchNote || "VLM 判定 1688 货源与对标款视觉差异过大（非同款）");
    }
    if (input.vlm.ipRisk === "high") {
      gateFailures.push("GATE_IP_RISK");
      deductions.push(input.vlm.ipRiskNote || "VLM 识别高侵权/仿款风险");
    } else if (input.vlm.ipRisk === "medium") {
      deductions.push(input.vlm.ipRiskNote || "VLM 提示存在中度外观相似风险");
    }
    if (input.vlm.visualQuality === "poor") {
      gateFailures.push("GATE_VISUAL_QUALITY");
      deductions.push("VLM 判定主图清晰度或工艺质感较差");
    }
    if (input.vlm.diffDirection === "downgrade") {
      deductions.push("货源相比竞品呈负向降级");
    }
  }

  const shoes = input.evaluation.input.category === "women_shoes";
  const proof = input.supplier.shoeVerification?.productId === input.supplier.productId ? input.supplier.shoeVerification : undefined;
  const checks1688 = shoeChecks(input.supplier.salesRaw ?? input.supplier.salesHint, proof);
  if (shoes) {
    if (checks1688.sales.status === "reject") {
      gateFailures.push("GATE_SHOE_SALES");
      deductions.push("本货源近30天成交不足30双");
    }
    if (checks1688.missing.length) {
      gateFailures.push("GATE_SHOE_REVIEW_REQUIRED");
      deductions.push("待核实：" + checks1688.missing.join("、"));
    }
    if (input.vlm.status === "completed" && (input.vlm.matchLevel === "close_variant" || (!input.vlm.matchLevel && proof?.exact !== true))) {
      gateFailures.push("GATE_VISUAL_REVIEW_REQUIRED");
      deductions.push("相似款或同款未确认，须独立复核");
    }
  }
  if (input.vlm.status !== "completed" && localGate.passed && !(shoes && proof?.exact === true)) {
    gateFailures.push("GATE_VISUAL_REVIEW_REQUIRED");
    deductions.push("图片比对未完成，需人工复核同款和风险");
  }
  if (!shoes && input.profitSandbox === null) {
    gateFailures.push("GATE_PROFIT_REVIEW_REQUIRED");
    deductions.push("缺少所选货代的净利测算");
  } else if (!shoes && input.profitSandbox && (
    input.profitSandbox.returnAdjustedNetProfitUsd <= 0 || input.profitSandbox.profitableCells3x3 === 0
  )) {
    gateFailures.push("GATE_NET_PROFIT");
    deductions.push("所选货代无补贴情景下净利未达标，需复核成本");
  }

  // 1. 市场匹配与趋势 (0..30)
  let market = 16;
  if (input.rankSignal === "new_entry") market += 8;
  else if (input.rankSignal?.startsWith("surging:+")) market += 7;
  if (input.keywordRankingType === "fast_growing") market += 4;
  else if (input.keywordRankingType === "popular") market += 2;
  if (input.competitor.isNewArrival) market += 2;

  if (input.competitor.reviewCount <= 30) market += 4;
  else if (input.competitor.reviewCount <= 150) market += 2;
  else if (input.competitor.reviewCount > 1000) {
    market -= 7;
    deductions.push(`评论数 ${input.competitor.reviewCount} 偏高，红海竞争激烈`);
  } else if (input.competitor.reviewCount > 500) {
    market -= 4;
    deductions.push(`评论数 ${input.competitor.reviewCount} 超过 500`);
  }
  if (isBag) {
    const { salesCount, reviewCount, salesText, listedAt, isNewArrival } = input.competitor;
    const hasSales = salesCount !== null && salesCount !== undefined;
    const inRange = hasSales && salesCount < 1000 && (salesCount > 50 || (salesCount === 50 && salesText?.includes("+")));
    const buyerSignal = inRange ? 10 : hasSales ? (salesCount > 0 ? 5 : 0) : reviewCount >= 5 ? 5 : 0;
    const rankSignal = input.rankSignal === "new_entry" || input.rankSignal?.startsWith("surging:+") ? 10
      : input.competitor.channel === "bestsellers" ? 5 : 0;
    const ageMs = listedAt ? (input.now ?? new Date()).getTime() - Date.parse(listedAt) : Infinity;
    market = buyerSignal + rankSignal + (isNewArrival || ageMs <= 90 * 86400000 ? 10 : 0);
  }
  market = Math.max(0, Math.min(30, market));

  // 2. 价格竞争力与抗核价 (0..25)
  let price = input.stressedMargin10Pct >= 0.35
    ? 18
    : input.stressedMargin10Pct >= 0.25
      ? 14
      : input.stressedMargin10Pct >= 0.18
        ? 10
        : input.stressedMargin10Pct >= 0.15
          ? 6
          : 2;

  const band = input.shoeTypePriceBand ?? null;
  if (shoes) {
    price = 18; // 仅评价可按成本反推报价，前台价不参与排序。
  } else if (isBag) {
    const cells = input.profitSandbox?.profitableCells3x3 ?? 0;
    price += cells >= 7 ? 7 : cells >= 4 ? 4 : cells >= 1 ? 1 : 0;
  } else if (band && band.sampleSize >= 3) {
    if (input.competitor.priceUsd >= band.p25 && input.competitor.priceUsd <= band.p50 * 1.15) {
      price += 7;
    } else if (input.competitor.priceUsd <= band.p50 * 1.35) {
      price += 4;
    } else {
      price += 1;
      deductions.push(`售价 $${input.competitor.priceUsd.toFixed(1)} 偏离同鞋型主流价格带 ($${band.p25.toFixed(1)}-$${band.p50.toFixed(1)})`);
    }
  } else {
    price += input.competitor.priceUsd >= 15 && input.competitor.priceUsd <= 38 ? 5 : 3;
  }
  price = Math.max(0, Math.min(25, price));

  // 3. 供应链与扩量潜力 (0..20)
  let supply = shoes ? (checks1688.sales.status === "priority" ? 10 : checks1688.sales.status === "pass" ? 7 : 0) : supplierSalesScore(input.supplier.salesHint);
  if (input.supplier.moq !== null && input.supplier.moq <= 1) supply += 7;
  else if (input.supplier.moq !== null && input.supplier.moq <= input.maxMoq) supply += 5;

  const targetLargeSizes = input.strategyPack?.coreSizeTemplate?.largeSizes
    ?? (!input.strategyPack || input.strategyPack.categoryCode === "women_shoes" ? ["41", "42", "43"] : []);
  const largeSizesCovered = extractLargeSizes(input.supplier.availableSizes, targetLargeSizes);

  if (input.supplier.weightKg !== null && input.supplier.weightKg > 0) supply += 3;
  else supply += 1;
  if (isBag) {
    const moq = input.supplier.moq;
    supply = (moq === 1 ? 7 : moq === 2 ? 4 : 0)
      + (moq !== null && moq <= input.maxMoq && input.vlm.matchLevel === "exact" ? 2 : 0)
      + (input.supplier.weightKg !== null && input.supplier.weightKg > 0 ? 4 : 0)
      + (input.supplier.packageDimensionsCm ? 4 : 0);
  }
  supply = Math.max(0, Math.min(20, supply));

  // 4. 视觉差异化与侵权 (0..25)
  let vlmScore = 0;
  if (input.vlm.status === "completed") {
    vlmScore = input.vlm.diffDirection === "upgrade"
      ? 24
      : input.vlm.diffDirection === "downgrade"
        ? 6
        : 17;
    if (input.vlm.matchLevel === "exact") vlmScore += 2;
    else if (input.vlm.matchLevel === "mismatch") vlmScore -= 12;
    if (input.vlm.visualQuality === "good") vlmScore += 1;
    else if (input.vlm.visualQuality === "poor") vlmScore -= 10;
    if (input.vlm.ipRisk === "medium") vlmScore -= 6;
    else if (input.vlm.ipRisk === "high") vlmScore -= 20;
  }
  if (isBag) {
    vlmScore = input.vlm.status === "completed" && checks
      ? bagChecks.reduce((score, key) => score + (checks[key] === "match" ? 5 : checks[key] === "minor_difference" ? 2 : 0), 0)
      : 0;
  }
  vlmScore = Math.max(0, Math.min(25, vlmScore));

  const totalScore = Math.max(0, Math.min(100, Math.round(market + price + supply + vlmScore)));
  const reviewOnly = shoes && gateFailures.length > 0 && gateFailures.every(code => code.endsWith("REVIEW_REQUIRED"));
  const decision: TrafficLightDecision = reviewOnly ? "yellow" : gateFailures.length > 0
    ? "red"
    : totalScore >= 80
      ? "green"
      : totalScore >= 60
        ? "yellow"
        : "red";

  return {
    totalScore,
    decision,
    gateFailures,
    stressedMargin10Pct: input.stressedMargin10Pct,
    shoeTypePriceBand: band,
    largeSizesCovered,
    dimensions: {
      market,
      price,
      supply,
      vlm: vlmScore,
    },
    deductions: [...new Set(deductions)],
    vlm: input.vlm,
    ...(input.profitSandbox !== undefined ? { profitSandbox: input.profitSandbox } : {}),
  };
}
