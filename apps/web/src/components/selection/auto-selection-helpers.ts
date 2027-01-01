import type {
  AutoSelectionCandidateRecord,
  AutoSelectionKeywordsOverview,
  AutoSelectionRunRecord,
  AutoSelectionSourceLog,
  AutoSelectionStageRecord,
  AutoSelectionStageStatus,
  CandidateScoreBreakdown,
  HardGateCode,
  PlatformDiscoveryChannel,
  RejectionReason,
  StrategyPackSummary,
} from "@/lib/auto-selection-types";
import type { ForwarderDirectory } from "@/lib/product-selection-types";
import type { ManagedStore } from "@/lib/store-service-client";

export type CandidateDraftEdit = {
  shoeVerification?: import("@/lib/auto-selection-types").ShoeVerification;
  productCode: string;
  competitorPriceUsd: string;
  supplierPriceCny: string;
  shippingCostCny: string;
  weightKg: string;
};

export function candidateDraft(candidate: AutoSelectionCandidateRecord, existing?: CandidateDraftEdit): CandidateDraftEdit {
  if (existing && (!existing.shoeVerification || existing.shoeVerification.productId === candidate.supplierProductId)) return existing;
  return {
    productCode: candidate.productCode || candidate.supplierProductId || "",
    competitorPriceUsd: String(candidate.competitorPriceUsd),
    supplierPriceCny: candidate.supplierPriceCny !== null ? String(candidate.supplierPriceCny) : "",
    shippingCostCny: candidate.shippingCostCny !== null ? String(candidate.shippingCostCny) : "0",
    weightKg: candidate.weightKg !== null ? String(candidate.weightKg) : "",
  };
}

export function needsShoeSave(candidate: AutoSelectionCandidateRecord, draft: CandidateDraftEdit) {
  return candidate.category === "women_shoes" && !!draft.shoeVerification;
}

export interface AutoSelectionWorkspaceProps {
  initialData: {
    available: boolean;
    keywords: AutoSelectionKeywordsOverview;
    runs: AutoSelectionRunRecord[];
    runsTotal?: number;
    runsHasMore?: boolean;
    candidates: AutoSelectionCandidateRecord[];
    strategyPacks?: StrategyPackSummary[];
  };
  forwarders: ForwarderDirectory | null;
  stores: ManagedStore[];
}

export const FALLBACK_STRATEGY_PACKS: StrategyPackSummary[] = [
  {
    id: "shein-us-women-shoes",
    displayName: "SHEIN US 女鞋",
    platform: "shein",
    market: "US",
    categoryCode: "women_shoes",
    requiredUsSizes: ["US6", "US7", "US8", "US9", "US10", "US11"],
    coreSizeTemplate: {
      sizes: ["36", "37", "38", "39", "40"],
      largeSizes: ["41", "42", "43"],
    },
  },
  {
    id: "shein-us-women-apparel",
    displayName: "SHEIN US 女装",
    platform: "shein",
    market: "US",
    categoryCode: "women_apparel",
    requiredUsSizes: ["S", "M", "L", "XL"],
    coreSizeTemplate: {
      sizes: ["S", "M", "L", "XL"],
      largeSizes: ["XL", "XXL", "2XL"],
    },
  },
  {
    id: "shein-us-women-bags",
    displayName: "SHEIN US 女包",
    platform: "shein",
    market: "US",
    categoryCode: "women_bags",
    requiredUsSizes: [],
    coreSizeTemplate: null,
  },
  {
    id: "shein-us-women-brooches",
    displayName: "SHEIN US 女士胸针",
    platform: "shein",
    market: "US",
    categoryCode: "women_brooches",
    requiredUsSizes: [],
    coreSizeTemplate: null,
  },
];

export type DiscoveryTrackMode = "platform_channels" | "keyword_search" | "trending" | "csv_import";
export type KeywordSourceMode = "latest" | "csv" | "manual";
export type PoolScopeMode = "run" | "all_pending";
export type ReviewStatusFilter = "pending" | "promoted" | "rejected" | "all";
export type CandidateGradeFilter = "all" | "green" | "yellow" | "red" | "unmatched" | "estimated";
export type CandidatePrimaryGrade = "green" | "yellow" | "red" | "unmatched";
export type ReviewViewMode = "rapid" | "table";

export const HARD_GATE_LABELS: Record<HardGateCode, string> = {
  GATE_SHOE_REVIEW_REQUIRED: "货源待核实",
  GATE_SHOE_SALES: "近30天成交不足30双",
  GATE_MARGIN: "成本或重量超限",
  GATE_VISUAL_REVIEW_REQUIRED: "图片待核",
  GATE_NET_PROFIT: "净利待复核",
  GATE_PROFIT_REVIEW_REQUIRED: "缺少净利测算",
  GATE_BAG_SPEC_REVIEW_REQUIRED: "女包规格待核",
  GATE_RISK_REVIEW_REQUIRED: "风险规则待核",
  GATE_IMAGE_DUPLICATE_REVIEW_REQUIRED: "相似主图待核",
  GATE_PRICE_REVIEW_REQUIRED: "竞品售价待核",
  GATE_PRICE_ANOMALY_REVIEW_REQUIRED: "疑似风控异常价",
  GATE_PRICE_RESILIENCE: "抗核价缓冲不足",
  GATE_MOQ: "起批量超限",
  GATE_SIZE_GAP: "齐码率不足",
  GATE_OFF_SEASON: "反季款拦截",
  GATE_IP_RISK: "疑似侵权",
  GATE_VISUAL_QUALITY: "视觉质感差",
  GATE_VISUAL_MISMATCH: "非同款/视觉不符",
};

export const EVALUATION_GATE_LABELS: Record<"purchase_price" | "weight" | "competitor_margin", string> = {
  purchase_price: "供货价超上限",
  weight: "重量超范围",
  competitor_margin: "竞品毛利率不足",
};

export const REJECTION_REASON_LABELS: Record<RejectionReason, string> = {
  temporary: "暂不考虑",
  infringement: "疑似侵权",
  craft_unsupported: "工艺/供应链不支持",
  wrong_category: "类目不符",
};

export const SOURCE_FILTER_REASON_LABELS: Record<string, string> = {
  review_count_exceeded: "评论超上限",
  no_traction_zero_sales_and_low_reviews: "0销且评论不足",
  price_out_of_range: "价格超范围",
  sales_out_of_range: "销量超范围",
  listing_too_old: "上架超期",
  wrong_category: "类目不符",
  risk_rule: "风控/自营词拦截",
  blocked_brand: "品牌词拦截",
  brand_blocked: "品牌词拦截",
  duplicate_relation_spu: "同款SPU去重",
  duplicate_image_in_run: "同批次同图去重",
  duplicate_image_dhash: "历史同图去重",
  duplicate_or_cooldown_image_dhash: "同图去重",
  duplicate_image_url: "同图链接去重",
  already_selected_competitor: "已选竞品去重",
  rejected_in_cooldown: "淘汰冷却期",
};

export function formatSourceBreakdownText(log: AutoSelectionSourceLog): string {
  const breakdown = log.filterBreakdown ?? {};
  const duplicateFiltered =
    (breakdown.duplicate_relation_spu ?? 0) + (breakdown.already_selected_competitor ?? 0);
  const priorBatchDup = typeof log.inRunDuplicateCount === "number"
    ? Math.max(0, log.inRunDuplicateCount)
    : (() => {
        const rawDup = Math.max(0, (log.alreadyKnownCount ?? 0) - duplicateFiltered);
        if (typeof log.rawFetchedCount === "number" && typeof log.discoveredCount === "number") {
          return Math.min(rawDup, Math.max(0, log.rawFetchedCount - log.discoveredCount));
        }
        return rawDup;
      })();
  const parts: string[] = [];
  if (log.passedCount > 0) {
    parts.push(`通过 ${log.passedCount} 条`);
  }
  if (priorBatchDup > 0) {
    parts.push(`重复 ${priorBatchDup} 条`);
  }
  if (log.filteredOutCount > 0) {
    const entries = Object.entries(breakdown)
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([code, count]) => `${SOURCE_FILTER_REASON_LABELS[code] ?? code} ${count}`);
    parts.push(
      entries.length > 0
        ? `淘汰 ${log.filteredOutCount} 条（${entries.join("、")}）`
        : `淘汰 ${log.filteredOutCount} 条`,
    );
  }
  return parts.join("；");
}

type GateChecklistItem = {
  key: string;
  status: "pass" | "fail" | "skip";
  label: string;
};

export function buildCandidateGateChecklist(candidate: AutoSelectionCandidateRecord): {
  items: GateChecklistItem[];
  failedSummaries: string[];
} {
  const items: GateChecklistItem[] = [];
  const failedSummaries: string[] = [];

  if (candidate.evaluation) {
    const { input, calculations: calc, parameters: params, recommendation } = candidate.evaluation;
    const failedBasic = new Set(recommendation.failedChecks);

    if (candidate.category !== "women_bags") {
      const proof = candidate.supplierMatches[candidate.selectedSupplierIndex]?.shoeVerification;
      const shoes = candidate.category === "women_shoes";
      const purchaseFailed = failedBasic.has("purchase_price");
      items.push({
        key: "purchase_price",
        status: shoes && (!proof?.unitPrice) ? "skip" : purchaseFailed ? "fail" : "pass",
        label: purchaseFailed
          ? `供货价 ¥${input.supplierPriceCny.toFixed(1)}（超上限 ¥${calc.purchaseLimitCny.toFixed(0)}）`
          : `供货价 ¥${input.supplierPriceCny.toFixed(1)}（≤ ¥${calc.purchaseLimitCny.toFixed(0)}）`,
      });
      if (purchaseFailed) failedSummaries.push(EVALUATION_GATE_LABELS.purchase_price);

      const weightFailed = failedBasic.has("weight");
      items.push({
        key: "weight",
        status: shoes && (!proof?.packedWeight || candidate.weightEstimated) ? "skip" : weightFailed ? "fail" : "pass",
        label: weightFailed
          ? `重量 ${input.weightKg.toFixed(2)} kg（需 ${params.minimumWeightKg}-${params.maximumWeightKg} kg）`
          : `重量 ${input.weightKg.toFixed(2)} kg（${params.minimumWeightKg}-${params.maximumWeightKg} kg）`,
      });
      if (weightFailed) failedSummaries.push(EVALUATION_GATE_LABELS.weight);
    }

    if (candidate.category !== "women_shoes") {
      const marginFailed = failedBasic.has("competitor_margin");
      items.push({
        key: "competitor_margin",
        status: marginFailed ? "fail" : "pass",
        label: marginFailed
          ? `竞品毛利率 ${(calc.competitorMargin * 100).toFixed(1)}%（低于 ${(params.minimumCompetitorMargin * 100).toFixed(0)}%）`
          : `竞品毛利率 ${(calc.competitorMargin * 100).toFixed(1)}%（≥ ${(params.minimumCompetitorMargin * 100).toFixed(0)}%）`,
      });
      if (marginFailed) failedSummaries.push(EVALUATION_GATE_LABELS.competitor_margin);
    }
  }

  const scoreDetail = candidate.aiScoreDetail;
  if (scoreDetail) {
    const failedHard = new Set(scoreDetail.gateFailures);
    if (
      failedHard.has("GATE_MARGIN") &&
      (!candidate.evaluation || candidate.evaluation.recommendation.failedChecks.length === 0)
    ) {
      failedSummaries.push(HARD_GATE_LABELS.GATE_MARGIN);
    }

    if (candidate.category !== "women_shoes") {
      const resilienceFailed = failedHard.has("GATE_PRICE_RESILIENCE");
      const stressedPct = (scoreDetail.stressedMargin10Pct * 100).toFixed(1);
      items.push({
        key: "GATE_PRICE_RESILIENCE",
        status: resilienceFailed ? "fail" : "pass",
        label: resilienceFailed
          ? `压价10%毛利 ${stressedPct}%（< 15%）`
          : `压价10%毛利 ${stressedPct}%（≥ 15%）`,
      });
      if (resilienceFailed) failedSummaries.push(HARD_GATE_LABELS.GATE_PRICE_RESILIENCE);

    }
    const activeMatch = candidate.supplierMatches[candidate.selectedSupplierIndex];
    for (const key of ["GATE_SHOE_SALES", "GATE_SHOE_REVIEW_REQUIRED"] as const) {
      if (!failedHard.has(key)) continue;
      items.push({ key, status: key === "GATE_SHOE_SALES" ? "fail" : "skip", label: HARD_GATE_LABELS[key] });
      failedSummaries.push(HARD_GATE_LABELS[key]);
    }
    const moq = candidate.moq ?? activeMatch?.moq ?? null;
    const moqFailed = failedHard.has("GATE_MOQ");
    items.push({
      key: "GATE_MOQ",
      status: moqFailed ? "fail" : candidate.category === "women_shoes" && !activeMatch?.shoeVerification?.singlePair ? "skip" : "pass",
      label: moqFailed
        ? `起批量超限（${moq ?? "未知"}）`
        : `起批量 ${moq ?? "未知"}`,
    });
    if (moqFailed) failedSummaries.push(HARD_GATE_LABELS.GATE_MOQ);

    const seasonFailed = failedHard.has("GATE_OFF_SEASON");
    items.push({
      key: "GATE_OFF_SEASON",
      status: seasonFailed ? "fail" : "pass",
      label: seasonFailed ? "季节窗口：反季款拦截" : "季节窗口：当季可售",
    });
    if (seasonFailed) failedSummaries.push(HARD_GATE_LABELS.GATE_OFF_SEASON);

    const vlmCompleted = scoreDetail.vlm.status === "completed";
    const similar = candidate.category === "women_shoes" && scoreDetail.vlm.matchLevel === "close_variant";
    const mismatchFailed = failedHard.has("GATE_VISUAL_MISMATCH");
    items.push({
      key: "GATE_VISUAL_MISMATCH",
      status: !vlmCompleted || similar ? "skip" : mismatchFailed ? "fail" : "pass",
      label: similar ? "视觉相似款，独立核验" : !vlmCompleted
        ? "视觉同款：待复核"
        : mismatchFailed
          ? "视觉同款：非同款/差异过大"
          : "视觉同款：通过",
    });
    if (mismatchFailed) failedSummaries.push(HARD_GATE_LABELS.GATE_VISUAL_MISMATCH);

    const ipFailed = failedHard.has("GATE_IP_RISK");
    items.push({
      key: "GATE_IP_RISK",
      status: !vlmCompleted ? "skip" : ipFailed ? "fail" : "pass",
      label: !vlmCompleted
        ? "侵权风险：VLM 未复检"
        : ipFailed
          ? "侵权风险：高侵权风险"
          : "侵权风险：通过",
    });
    if (ipFailed) failedSummaries.push(HARD_GATE_LABELS.GATE_IP_RISK);

    const qualityFailed = failedHard.has("GATE_VISUAL_QUALITY");
    items.push({
      key: "GATE_VISUAL_QUALITY",
      status: !vlmCompleted ? "skip" : qualityFailed ? "fail" : "pass",
      label: !vlmCompleted
        ? "视觉质感：VLM 未复检"
        : qualityFailed
          ? "视觉质感：主图/质感差"
          : "视觉质感：通过",
    });
    if (qualityFailed) failedSummaries.push(HARD_GATE_LABELS.GATE_VISUAL_QUALITY);
  }

  return { items, failedSummaries };
}

export function formatDecisionBadge(detail?: CandidateScoreBreakdown | null): {
  label: string;
  tone: "success" | "warning" | "danger";
} | null {
  if (!detail) return null;
  if (detail.gateFailures.includes("GATE_SHOE_REVIEW_REQUIRED") && detail.gateFailures.every(g => g.endsWith("REVIEW_REQUIRED"))) {
    return { label: "货源待核", tone: "warning" };
  }
  const pendingVerification = detail.gateFailures.every((code) =>
    code === "GATE_VISUAL_REVIEW_REQUIRED" || code === "GATE_NET_PROFIT" ||
    code === "GATE_PROFIT_REVIEW_REQUIRED" || code === "GATE_BAG_SPEC_REVIEW_REQUIRED" ||
    code === "GATE_RISK_REVIEW_REQUIRED" || code === "GATE_IMAGE_DUPLICATE_REVIEW_REQUIRED" ||
    code === "GATE_PRICE_REVIEW_REQUIRED" || code === "GATE_PRICE_ANOMALY_REVIEW_REQUIRED");
  if (pendingVerification && (detail.gateFailures.length > 0 || detail.vlm.status !== "completed")) {
    return { label: `待复核 ${detail.totalScore}分`, tone: "warning" };
  }
  if (detail.decision === "green") return { label: `绿灯 ${detail.totalScore}分`, tone: "success" };
  if (detail.decision === "yellow") return { label: `黄灯 ${detail.totalScore}分`, tone: "warning" };
  return { label: `红灯 ${detail.totalScore}分`, tone: "danger" };
}

export function formatDiffDirection(dir?: "upgrade" | "neutral" | "downgrade"): string {
  if (dir === "upgrade") return "正向平替/微创新";
  if (dir === "downgrade") return "负向降级";
  return "中性平替";
}

export function formatMatchLevel(level?: "exact" | "close_variant" | "mismatch"): {
  label: string;
  tone: "success" | "info" | "danger";
} | null {
  if (level === "exact") return { label: "精准同款", tone: "success" };
  if (level === "close_variant") return { label: "近似平替", tone: "info" };
  if (level === "mismatch") return { label: "非同款拦截", tone: "danger" };
  return null;
}

export function buildPlatformChannelOptions(categoryDisplayName: string): Array<{
  id: PlatformDiscoveryChannel;
  label: string;
  description: string;
}> {
  return [
    { id: "new_arrivals", label: "平台新品", description: `us.shein.com 最新上架「${categoryDisplayName}」，放宽评论门槛并按上架时间与视觉去重` },
    { id: "promotions", label: "平台促销品", description: `us.shein.com「${categoryDisplayName}」折扣/活动促销款，自动翻页` },
    { id: "bestsellers", label: "平台热销品", description: `us.shein.com 实时热销「${categoryDisplayName}」，维持动销门槛` },
  ];
}

export function formatSourceLabel(sourceKeyword: string): string {
  if (sourceKeyword === "channel:new_arrivals") return "平台新品";
  if (sourceKeyword === "channel:promotions") return "平台促销品";
  if (sourceKeyword === "channel:bestsellers") return "平台热销品";
  if (sourceKeyword === "channel:market_ranking" || sourceKeyword === "trending-products") {
    return "热销排行（市场分析）";
  }
  return sourceKeyword;
}

export function formatRankSignal(signal?: string | null): { label: string; tone: "success" | "warning" } | null {
  if (!signal) return null;
  if (signal === "new_entry") return { label: "新上榜", tone: "success" };
  if (signal.startsWith("surging:+")) {
    return { label: `飙升 ${signal.slice("surging:".length)} 名`, tone: "warning" };
  }
  return null;
}

export function isEstimatedCompetitorPrice(
  item: Pick<AutoSelectionCandidateRecord, "priceEstimated" | "sourceKeyword" | "competitorProductUrl">,
): boolean {
  return item.priceEstimated ?? (
    (item.sourceKeyword === "channel:market_ranking" && item.competitorProductUrl.includes("/pdsearch/"))
  );
}

export const CATEGORY_LABELS: Record<string, string> = {
  women_shoes: "女鞋",
  women_apparel: "女装",
  women_bags: "女包",
  women_brooches: "女士胸针",
  women_clothing: "女装",
  mens_clothing: "男装",
  bags: "箱包",
  home_living: "家居",
};

export function formatCategoryLabel(category?: string | null, packs?: readonly StrategyPackSummary[]): string {
  if (!category) return "全品类";
  const matched = packs?.find((pack) => pack.categoryCode === category);
  if (matched) return matched.displayName;
  return CATEGORY_LABELS[category] ?? category;
}

export function formatRunStatus(status: AutoSelectionRunRecord["status"]): {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral";
} {
  switch (status) {
    case "completed":
      return { label: "已完成", tone: "success" };
    case "running":
      return { label: "执行中", tone: "info" };
    case "queued":
      return { label: "排队中", tone: "neutral" };
    case "paused_auth":
      return { label: "已暂停", tone: "danger" };
    case "failed":
      return { label: "执行失败", tone: "danger" };
    case "cancelled":
      return { label: "已取消", tone: "warning" };
    default:
      return { label: status, tone: "neutral" };
  }
}

export function formatStageStatus(status: AutoSelectionStageStatus): {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral";
} {
  switch (status) {
    case "completed":
      return { label: "已完成", tone: "success" };
    case "running":
      return { label: "进行中", tone: "info" };
    case "warning":
      return { label: "有告警", tone: "warning" };
    case "paused":
      return { label: "已暂停", tone: "danger" };
    case "failed":
      return { label: "失败", tone: "danger" };
    default:
      return { label: "待执行", tone: "neutral" };
  }
}

export function formatSourceLogStatus(status: AutoSelectionSourceLog["status"]): {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral";
} {
  switch (status) {
    case "ok":
      return { label: "已获取", tone: "success" };
    case "empty":
      return { label: "0 条数据", tone: "warning" };
    case "running":
      return { label: "抓取中", tone: "info" };
    case "paused":
      return { label: "风控暂停", tone: "danger" };
    case "error":
      return { label: "抓取失败", tone: "danger" };
    case "skipped":
      return { label: "已跳过", tone: "neutral" };
    default:
      return { label: "待抓取", tone: "neutral" };
  }
}

export function formatSourceMode(mode?: AutoSelectionSourceLog["mode"]): string {
  switch (mode) {
    case "live":
      return "实时抓取";
    case "cache":
      return "48h 缓存";
    case "store_api":
      return "商家后台";
    case "csv":
      return "CSV 导入";
    default:
      return "-";
  }
}

export function summarizeRunDataSource(run: AutoSelectionRunRecord): string {
  const parts: string[] = [];
  const logs = run.progress.sourceLogs ?? [];
  const hasMarketLog = logs.some((l) => l.sourceKey === "channel:market_ranking");
  const hasCsvLog = logs.some((l) => l.sourceKey === "csv:import");

  if (run.config.channels && run.config.channels.length > 0) {
    parts.push(...run.config.channels.map((ch) => formatSourceLabel(`channel:${ch}`)));
  }
  if (hasMarketLog) {
    parts.push("热销排行（市场分析）");
  }
  if (hasCsvLog) {
    parts.push("CSV 导入");
  }

  const nonChannelKeywords = run.config.keywords.filter((k) => !k.channel);
  if (nonChannelKeywords.length > 0) {
    const radarCount = nonChannelKeywords.filter((k) => Boolean(k.nicheId || k.nicheMeta)).length;
    const preview = nonChannelKeywords
      .slice(0, 2)
      .map((k) => k.nicheMeta?.displayName || k.keyword)
      .join("、");
    const suffix = nonChannelKeywords.length > 2 ? ` 等${nonChannelKeywords.length}个` : "";
    if (radarCount > 0) {
      parts.push(`雷达方向(${nonChannelKeywords.length}): ${preview}${suffix}`);
    } else {
      parts.push(`关键词(${nonChannelKeywords.length}): ${preview}${suffix}`);
    }
  }

  if (parts.length === 0) {
    if (run.progress.totalKeywords === 0 && run.progress.discoveredCompetitors > 0) {
      return "商家后台热销榜 / CSV 导入";
    }
    return "默认频道";
  }
  return Array.from(new Set(parts)).join(" + ");
}

export function formatRunDuration(startIso: string, endIso?: string | null): string {
  const start = Date.parse(startIso);
  if (!Number.isFinite(start)) return "-";
  const end = endIso ? Date.parse(endIso) : Date.now();
  if (!Number.isFinite(end) || end < start) return "-";
  const secs = Math.max(0, Math.round((end - start) / 1000));
  if (secs < 60) return `${secs}秒`;
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  return remSecs > 0 ? `${mins}分${remSecs}秒` : `${mins}分`;
}

export function deriveFallbackStages(run: AutoSelectionRunRecord): AutoSelectionStageRecord[] {
  if (run.progress.stages && run.progress.stages.length > 0) {
    return run.progress.stages;
  }
  const p = run.progress;
  const isFinished = run.status === "completed";
  const isPaused = run.status === "paused_auth";
  const isFailed = run.status === "failed";
  const isRunning = run.status === "running";
  const totalSources = Math.max(p.totalKeywords, p.discoveredCompetitors > 0 ? 1 : 0);
  const completedSources = p.totalKeywords > 0 ? Math.min(p.keywordIndex, p.totalKeywords) : (p.discoveredCompetitors > 0 ? 1 : 0);
  const discoveryDone = p.keywordIndex >= p.totalKeywords && (isFinished || p.passedCompetitors > 0 || p.discoveredCompetitors > 0);
  const evaluated = Math.min(p.passedCompetitors, p.matchedCandidates);

  const discoverStatus: AutoSelectionStageStatus =
    isPaused && run.pausePlatform === "shein"
      ? "paused"
      : isFailed && !discoveryDone
        ? "failed"
        : discoveryDone
          ? p.discoveredCompetitors === 0
            ? "warning"
            : "completed"
          : isRunning
            ? "running"
            : "pending";

  const filterStatus: AutoSelectionStageStatus =
    discoveryDone
      ? p.discoveredCompetitors > 0 && p.passedCompetitors === 0
        ? "warning"
        : "completed"
      : p.discoveredCompetitors > 0
        ? "running"
        : "pending";

  const sourceStatus: AutoSelectionStageStatus =
    isPaused && run.pausePlatform === "1688"
      ? "paused"
      : isFailed && discoveryDone
        ? "failed"
        : isFinished
          ? p.passedCompetitors > 0 && p.matchedCandidates === 0
            ? "warning"
            : "completed"
          : discoveryDone && p.passedCompetitors > 0 && isRunning
            ? "running"
            : "pending";

  const evaluateStatus: AutoSelectionStageStatus =
    isFinished
      ? "completed"
      : p.matchedCandidates > 0 && isRunning
        ? "running"
        : "pending";

  return [
    {
      stage: "discover",
      label: "竞品数据抓取",
      status: discoverStatus,
      completed: completedSources,
      total: totalSources,
      summary: `已抓取 ${p.discoveredCompetitors} 款（源 ${completedSources}/${totalSources}）`,
    },
    {
      stage: "filter",
      label: "规则过滤与去重",
      status: filterStatus,
      completed: p.passedCompetitors + p.filteredOutCompetitors,
      total: p.discoveredCompetitors,
      summary: `通过 ${p.passedCompetitors} 款 · 淘汰 ${p.filteredOutCompetitors} 款`,
    },
    {
      stage: "source_1688",
      label: "1688 以图寻源",
      status: sourceStatus,
      completed: isFinished ? p.passedCompetitors : evaluated,
      total: p.passedCompetitors,
      summary: `已匹配 ${p.matchedCandidates} / ${p.passedCompetitors} 款`,
    },
    {
      stage: "evaluate",
      label: "利润试算与 AI 评估",
      status: evaluateStatus,
      completed: isFinished ? p.passedCompetitors : evaluated,
      total: p.passedCompetitors,
      summary: `符合推荐 ${p.recommendedCount} 款`,
    },
  ];
}

export function deriveFallbackWarnings(run: AutoSelectionRunRecord): string[] {
  if (run.progress.warnings && run.progress.warnings.length > 0) {
    return run.progress.warnings;
  }
  const warnings: string[] = [];
  if (run.status === "completed") {
    if (run.progress.discoveredCompetitors === 0) {
      warnings.push("本次任务未抓取到任何竞品数据，请检查登录状态、品类范围或放宽筛选条件。");
    } else if (run.progress.passedCompetitors === 0) {
      warnings.push(`共抓取 ${run.progress.discoveredCompetitors} 款竞品，但全部被价格/评论/去重规则过滤。`);
    } else if (run.progress.matchedCandidates === 0) {
      warnings.push(`进入 1688 寻源的 ${run.progress.passedCompetitors} 款均未匹配到可用货源。`);
    }
  }
  return warnings;
}

export function formatReviewStatus(status: AutoSelectionCandidateRecord["reviewStatus"]): {
  label: string;
  tone: "neutral" | "success" | "danger";
} {
  if (status === "promoted") return { label: "已入选", tone: "success" };
  if (status === "rejected") return { label: "已淘汰", tone: "danger" };
  return { label: "待审核", tone: "neutral" };
}

export function classifyCandidateGrade(item: AutoSelectionCandidateRecord): CandidatePrimaryGrade {
  if (!item.supplierProductUrl) return "unmatched";
  if (item.category === "women_shoes" && item.aiScoreDetail?.gateFailures.length && item.aiScoreDetail.gateFailures.every(g => g.endsWith("REVIEW_REQUIRED"))) return "yellow";
  if (item.aiScoreDetail?.decision === "green" || (!item.aiScoreDetail && item.recommended)) {
    return "green";
  }
  if (item.aiScoreDetail?.decision === "yellow") return "yellow";
  return "red";
}

export function summarizeCandidatePool(items: AutoSelectionCandidateRecord[]): {
  total: number;
  pending: number;
  promoted: number;
  rejected: number;
  green: number;
  yellow: number;
  red: number;
  unmatched: number;
  estimated: number;
  cleanupCandidatesCount: number;
} {
  let pending = 0;
  let promoted = 0;
  let rejected = 0;
  let green = 0;
  let yellow = 0;
  let red = 0;
  let unmatched = 0;
  let estimated = 0;
  let cleanupCandidatesCount = 0;

  for (const item of items) {
    if (item.reviewStatus === "pending") pending += 1;
    else if (item.reviewStatus === "promoted") promoted += 1;
    else if (item.reviewStatus === "rejected") rejected += 1;

    const grade = classifyCandidateGrade(item);
    if (grade === "green") green += 1;
    else if (grade === "yellow") yellow += 1;
    else if (grade === "red") red += 1;
    else unmatched += 1;

    if (item.weightEstimated || item.shippingEstimated) estimated += 1;
    if (item.reviewStatus === "pending" && (grade === "red" || grade === "unmatched")) {
      cleanupCandidatesCount += 1;
    }
  }

  return {
    total: items.length,
    pending,
    promoted,
    rejected,
    green,
    yellow,
    red,
    unmatched,
    estimated,
    cleanupCandidatesCount,
  };
}

export function filterAutoSelectionCandidates(
  items: AutoSelectionCandidateRecord[],
  reviewStatusFilter: ReviewStatusFilter,
  gradeFilter: CandidateGradeFilter,
  pinnedCandidateId?: string | null,
): AutoSelectionCandidateRecord[] {
  return items.filter((item) => {
    if (reviewStatusFilter !== "all" && item.reviewStatus !== reviewStatusFilter) return false;
    if (pinnedCandidateId && item.candidateId === pinnedCandidateId) return true;
    if (gradeFilter === "all") return true;
    if (gradeFilter === "estimated") return Boolean(item.weightEstimated || item.shippingEstimated);
    return classifyCandidateGrade(item) === gradeFilter;
  });
}

export function shouldAutoExpandRunProgress(
  run: AutoSelectionRunRecord | null,
  warnings: string[],
  hasSourceIssues: boolean,
): boolean {
  if (!run) return false;
  if (
    run.status === "queued" ||
    run.status === "running" ||
    run.status === "paused_auth" ||
    run.status === "failed"
  ) {
    return true;
  }
  return warnings.length > 0 || hasSourceIssues;
}

export function formatRunOptionLabel(run: AutoSelectionRunRecord): string {
  const statusInfo = formatRunStatus(run.status);
  return `${run.createdAt.slice(0, 16).replace("T", " ")} · ${formatCategoryLabel(run.config.category)} · ${summarizeRunDataSource(run)} · ${statusInfo.label} · 抓${run.progress.discoveredCompetitors} → 入池${run.progress.passedCompetitors}（绿灯${run.progress.recommendedCount}）`;
}

