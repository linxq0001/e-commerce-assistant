"use client";
/* eslint-disable @next/next/no-img-element */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ForwarderSelect } from "@/components/product-selection-evaluation";
import type {
  AutoSelectionCandidateRecord,
  AutoSelectionKeywordEntry,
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

interface AutoSelectionWorkspaceProps {
  initialData: {
    available: boolean;
    keywords: AutoSelectionKeywordsOverview;
    runs: AutoSelectionRunRecord[];
    candidates: AutoSelectionCandidateRecord[];
    strategyPacks?: StrategyPackSummary[];
  };
  forwarders: ForwarderDirectory | null;
  stores: ManagedStore[];
}

const FALLBACK_STRATEGY_PACKS: StrategyPackSummary[] = [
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
];

type DiscoveryTrackMode = "platform_channels" | "keyword_search" | "trending" | "csv_import";
type KeywordSourceMode = "latest" | "csv" | "manual";
export type PoolScopeMode = "run" | "all_pending";
export type ReviewStatusFilter = "pending" | "promoted" | "rejected" | "all";
export type CandidateGradeFilter = "all" | "green" | "yellow" | "red" | "unmatched" | "estimated";
export type CandidatePrimaryGrade = "green" | "yellow" | "red" | "unmatched";
type ReviewViewMode = "rapid" | "table";

const HARD_GATE_LABELS: Record<HardGateCode, string> = {
  GATE_MARGIN: "毛利/采价不达标",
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

const EVALUATION_GATE_LABELS: Record<"purchase_price" | "weight" | "competitor_margin", string> = {
  purchase_price: "供货价超上限",
  weight: "重量超范围",
  competitor_margin: "竞品毛利率不足",
};

const REJECTION_REASON_LABELS: Record<RejectionReason, string> = {
  temporary: "暂不考虑",
  infringement: "疑似侵权",
  craft_unsupported: "工艺/供应链不支持",
  wrong_category: "类目不符",
};

const SOURCE_FILTER_REASON_LABELS: Record<string, string> = {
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

function buildCandidateGateChecklist(candidate: AutoSelectionCandidateRecord): {
  items: GateChecklistItem[];
  failedSummaries: string[];
} {
  const items: GateChecklistItem[] = [];
  const failedSummaries: string[] = [];

  if (candidate.evaluation) {
    const { input, calculations: calc, parameters: params, recommendation } = candidate.evaluation;
    const failedBasic = new Set(recommendation.failedChecks);

    if (candidate.category !== "women_bags") {
      const purchaseFailed = failedBasic.has("purchase_price");
      items.push({
        key: "purchase_price",
        status: purchaseFailed ? "fail" : "pass",
        label: purchaseFailed
          ? `供货价 ¥${input.supplierPriceCny.toFixed(1)}（超上限 ¥${calc.purchaseLimitCny.toFixed(0)}）`
          : `供货价 ¥${input.supplierPriceCny.toFixed(1)}（≤ ¥${calc.purchaseLimitCny.toFixed(0)}）`,
      });
      if (purchaseFailed) failedSummaries.push(EVALUATION_GATE_LABELS.purchase_price);

      const weightFailed = failedBasic.has("weight");
      items.push({
        key: "weight",
        status: weightFailed ? "fail" : "pass",
        label: weightFailed
          ? `重量 ${input.weightKg.toFixed(2)} kg（需 ${params.minimumWeightKg}-${params.maximumWeightKg} kg）`
          : `重量 ${input.weightKg.toFixed(2)} kg（${params.minimumWeightKg}-${params.maximumWeightKg} kg）`,
      });
      if (weightFailed) failedSummaries.push(EVALUATION_GATE_LABELS.weight);
    }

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

  const scoreDetail = candidate.aiScoreDetail;
  if (scoreDetail) {
    const failedHard = new Set(scoreDetail.gateFailures);
    if (
      failedHard.has("GATE_MARGIN") &&
      (!candidate.evaluation || candidate.evaluation.recommendation.failedChecks.length === 0)
    ) {
      failedSummaries.push(HARD_GATE_LABELS.GATE_MARGIN);
    }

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

    const activeMatch = candidate.supplierMatches[candidate.selectedSupplierIndex];
    const moq = candidate.moq ?? activeMatch?.moq ?? null;
    const moqFailed = failedHard.has("GATE_MOQ");
    items.push({
      key: "GATE_MOQ",
      status: moqFailed ? "fail" : "pass",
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
    const mismatchFailed = failedHard.has("GATE_VISUAL_MISMATCH");
    items.push({
      key: "GATE_VISUAL_MISMATCH",
      status: !vlmCompleted ? "skip" : mismatchFailed ? "fail" : "pass",
      label: !vlmCompleted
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

function formatDecisionBadge(detail?: CandidateScoreBreakdown | null): {
  label: string;
  tone: "success" | "warning" | "danger";
} | null {
  if (!detail) return null;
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

function formatDiffDirection(dir?: "upgrade" | "neutral" | "downgrade"): string {
  if (dir === "upgrade") return "正向平替/微创新";
  if (dir === "downgrade") return "负向降级";
  return "中性平替";
}

function formatMatchLevel(level?: "exact" | "close_variant" | "mismatch"): {
  label: string;
  tone: "success" | "info" | "danger";
} | null {
  if (level === "exact") return { label: "精准同款", tone: "success" };
  if (level === "close_variant") return { label: "近似平替", tone: "info" };
  if (level === "mismatch") return { label: "非同款拦截", tone: "danger" };
  return null;
}

function buildPlatformChannelOptions(categoryDisplayName: string): Array<{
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

function formatSourceLabel(sourceKeyword: string): string {
  if (sourceKeyword === "channel:new_arrivals") return "平台新品";
  if (sourceKeyword === "channel:promotions") return "平台促销品";
  if (sourceKeyword === "channel:bestsellers") return "平台热销品";
  if (sourceKeyword === "channel:market_ranking" || sourceKeyword === "trending-products") {
    return "热销排行（市场分析）";
  }
  return sourceKeyword;
}

function formatRankSignal(signal?: string | null): { label: string; tone: "success" | "warning" } | null {
  if (!signal) return null;
  if (signal === "new_entry") return { label: "新上榜", tone: "success" };
  if (signal.startsWith("surging:+")) {
    return { label: `飙升 ${signal.slice("surging:".length)} 名`, tone: "warning" };
  }
  return null;
}

function isEstimatedCompetitorPrice(
  item: Pick<AutoSelectionCandidateRecord, "priceEstimated" | "sourceKeyword" | "competitorProductUrl">,
): boolean {
  return (
    Boolean(item.priceEstimated) ||
    (item.sourceKeyword === "channel:market_ranking" && item.competitorProductUrl.includes("/pdsearch/"))
  );
}

const CATEGORY_LABELS: Record<string, string> = {
  women_shoes: "女鞋",
  women_apparel: "女装",
  women_bags: "女包",
  women_clothing: "女装",
  mens_clothing: "男装",
  bags: "箱包",
  jewelry_accessories: "饰品",
  home_living: "家居",
};

function formatCategoryLabel(category?: string | null, packs?: readonly StrategyPackSummary[]): string {
  if (!category) return "全品类";
  const matched = packs?.find((pack) => pack.categoryCode === category);
  if (matched) return matched.displayName;
  return CATEGORY_LABELS[category] ?? category;
}

function formatRunStatus(status: AutoSelectionRunRecord["status"]): {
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

function formatStageStatus(status: AutoSelectionStageStatus): {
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

function formatSourceLogStatus(status: AutoSelectionSourceLog["status"]): {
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

function formatSourceMode(mode?: AutoSelectionSourceLog["mode"]): string {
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

function summarizeRunDataSource(run: AutoSelectionRunRecord): string {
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

function formatRunDuration(startIso: string, endIso?: string | null): string {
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

function deriveFallbackStages(run: AutoSelectionRunRecord): AutoSelectionStageRecord[] {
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

function deriveFallbackWarnings(run: AutoSelectionRunRecord): string[] {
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
): AutoSelectionCandidateRecord[] {
  return items.filter((item) => {
    if (reviewStatusFilter !== "all" && item.reviewStatus !== reviewStatusFilter) return false;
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

export function AutoSelectionWorkspace({
  initialData,
  forwarders,
  stores,
}: AutoSelectionWorkspaceProps) {
  const strategyPacks = useMemo(
    () => (initialData.strategyPacks && initialData.strategyPacks.length > 0
      ? initialData.strategyPacks
      : FALLBACK_STRATEGY_PACKS),
    [initialData.strategyPacks],
  );
  const [selectedStrategyId, setSelectedStrategyId] = useState(
    () => strategyPacks[0]?.id ?? "shein-us-women-shoes",
  );
  const activeStrategyPack = useMemo(
    () => strategyPacks.find((pack) => pack.id === selectedStrategyId) ?? strategyPacks[0]!,
    [selectedStrategyId, strategyPacks],
  );
  const channelOptions = useMemo(
    () => buildPlatformChannelOptions(activeStrategyPack.displayName),
    [activeStrategyPack.displayName],
  );

  const [keywordsOverview, setKeywordsOverview] = useState(initialData.keywords);
  const [runs, setRuns] = useState(initialData.runs);
  const [selectedRunId, setSelectedRunId] = useState(initialData.runs[0]?.runId ?? "");
  const [candidates, setCandidates] = useState(initialData.candidates);

  const [discoveryTrack, setDiscoveryTrack] = useState<DiscoveryTrackMode>("platform_channels");
  const [selectedChannels, setSelectedChannels] = useState<PlatformDiscoveryChannel[]>([
    "new_arrivals",
    "promotions",
  ]);
  const [includeMarketRanking, setIncludeMarketRanking] = useState(stores.length > 0);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [bypassCache, setBypassCache] = useState(false);
  const [enableVlmReview, setEnableVlmReview] = useState(true);
  const [trendingFetchLimit, setTrendingFetchLimit] = useState(50);
  const [benchmarkPriceUsd, setBenchmarkPriceUsd] = useState(25);
  const [competitorCsvText, setCompetitorCsvText] = useState("");
  const [sourceMode, setSourceMode] = useState<KeywordSourceMode>(
    initialData.keywords.latestSnapshot ? "latest" : "csv",
  );
  const [selectedStoreId, setSelectedStoreId] = useState(
    stores.find((s) => s.connectionStatus === "connected")?.storeId ?? stores[0]?.storeId ?? "",
  );
  const [selectedKeywords, setSelectedKeywords] = useState<Record<string, AutoSelectionKeywordEntry>>(() => {
    const seed =
      initialData.keywords.latestSnapshot?.fastGrowing ??
      initialData.keywords.localCsvSnapshot?.fastGrowing ??
      [];
    const next: Record<string, AutoSelectionKeywordEntry> = {};
    for (const item of seed.slice(0, 3)) {
      next[item.keyword] = item;
    }
    return next;
  });
  const [manualKeywordsText, setManualKeywordsText] = useState("");

  // 运行阈值配置
  const [sort, setSort] = useState<"newest" | "recommend">("recommend");
  const [minReviewCount, setMinReviewCount] = useState(5);
  const [maxReviewCount, setMaxReviewCount] = useState(200);
  const [minSalesCount, setMinSalesCount] = useState(50);
  const [maxSalesCount, setMaxSalesCount] = useState(1000);
  const [maxListingAgeDays, setMaxListingAgeDays] = useState(90);
  const [minPriceUsd, setMinPriceUsd] = useState(10);
  const [maxPriceUsd, setMaxPriceUsd] = useState(65);
  const [maxCompetitors, setMaxCompetitors] = useState(20);
  const [perKeywordLimit, setPerKeywordLimit] = useState(30);
  const [imageSearchLimit, setImageSearchLimit] = useState(20);
  const [maxMoq, setMaxMoq] = useState(2);
  const [forwarderId, setForwarderId] = useState(
    () => forwarders?.items.find((item) => item.enabled && item.name === "云途")?.forwarderId ?? "",
  );
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleCron, setScheduleCron] = useState("0 9 * * *");

  // 状态与提示
  const [retryingSourceKey, setRetryingSourceKey] = useState<string | null>(null);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [refreshingKeywords, setRefreshingKeywords] = useState(false);
  const [startingRun, setStartingRun] = useState(false);
  const [verifyingAuth, setVerifyingAuth] = useState(false);
  const [actingCandidateId, setActingCandidateId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  // 页面折叠与审核区状态
  const [showLauncher, setShowLauncher] = useState(() => initialData.runs.length === 0);
  const [poolScope, setPoolScope] = useState<PoolScopeMode>("run");
  const [progressExpandedOverride, setProgressExpandedOverride] = useState<boolean | null>(null);
  const [sourceDetailsOpen, setSourceDetailsOpen] = useState<boolean | null>(null);
  const [reviewStatusFilter, setReviewStatusFilter] = useState<ReviewStatusFilter>(() => {
    const firstRunId = initialData.runs[0]?.runId;
    const firstRunCandidates = firstRunId
      ? initialData.candidates.filter((c) => c.runId === firstRunId)
      : initialData.candidates;
    const pendingCount = firstRunCandidates.filter((c) => c.reviewStatus === "pending").length;
    return pendingCount === 0 && firstRunCandidates.length > 0 ? "all" : "pending";
  });
  const [gradeFilter, setGradeFilter] = useState<CandidateGradeFilter>("all");
  const [viewMode, setViewMode] = useState<ReviewViewMode>("rapid");
  const [rapidIndex, setRapidIndex] = useState(0);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<string[]>([]);
  const [batchActing, setBatchActing] = useState(false);
  const [draftEdits, setDraftEdits] = useState<Record<string, {
    productCode: string;
    competitorPriceUsd: string;
    supplierPriceCny: string;
    shippingCostCny: string;
    weightKg: string;
  }>>({});

  const activeRun = useMemo(
    () => runs.find((r) => r.runId === selectedRunId) ?? runs[0] ?? null,
    [runs, selectedRunId],
  );

  const activeSnapshot =
    sourceMode === "latest"
      ? keywordsOverview.latestSnapshot
      : sourceMode === "csv"
        ? keywordsOverview.localCsvSnapshot
        : null;

  const displayedKeywordList = useMemo(() => {
    if (!activeSnapshot) return [];
    const combined = [...activeSnapshot.fastGrowing, ...activeSnapshot.popular];
    const seen = new Set<string>();
    return combined.filter((entry) => {
      const key = entry.keyword.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 60);
  }, [activeSnapshot]);

  const loadCandidatesForScope = useCallback(async (scope: PoolScopeMode, runId?: string, silent = false) => {
    if (!silent) setLoadingCandidates(true);
    try {
      if (scope === "all_pending") {
        const query = new URLSearchParams({ reviewStatus: "pending", limit: "200" });
        const res = await fetch(`/api/selection/auto/candidates?${query.toString()}`, { cache: "no-store" });
        if (res.ok) {
          const data = await res.json() as { items?: AutoSelectionCandidateRecord[] };
          setCandidates(Array.isArray(data.items) ? data.items : []);
        }
        return;
      }
      if (!runId) {
        setCandidates([]);
        return;
      }
      const query = new URLSearchParams({ limit: "100", runId });
      const res = await fetch(`/api/selection/auto/candidates?${query.toString()}`, { cache: "no-store" });
      if (res.ok) {
        const data = await res.json() as { items?: AutoSelectionCandidateRecord[] };
        setCandidates(Array.isArray(data.items) ? data.items : []);
      }
    } finally {
      if (!silent) setLoadingCandidates(false);
    }
  }, []);

  const refreshRunsAndCandidates = useCallback(async (focusRunId?: string, silent = false) => {
    const runsRes = await fetch("/api/selection/auto/runs?limit=15", { cache: "no-store" });
    if (runsRes.ok) {
      const runsBody = await runsRes.json() as { items?: AutoSelectionRunRecord[] };
      const list = Array.isArray(runsBody.items) ? runsBody.items : [];
      setRuns(list);
      const targetId = focusRunId ?? selectedRunId ?? list[0]?.runId ?? "";
      if (!selectedRunId && list[0]?.runId) setSelectedRunId(list[0].runId);
      if (poolScope === "all_pending") {
        await loadCandidatesForScope("all_pending", undefined, silent);
      } else if (targetId) {
        await loadCandidatesForScope("run", targetId, silent);
      }
    }
  }, [loadCandidatesForScope, poolScope, selectedRunId]);

  useEffect(() => {
    if (poolScope !== "run") return;
    if (!activeRun || (activeRun.status !== "queued" && activeRun.status !== "running")) return;
    const timer = window.setInterval(() => {
      void refreshRunsAndCandidates(activeRun.runId, true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [activeRun, poolScope, refreshRunsAndCandidates]);

  const runCandidates = useMemo(
    () => (
      poolScope === "all_pending"
        ? candidates
        : candidates.filter((item) => !selectedRunId || item.runId === selectedRunId)
    ),
    [candidates, poolScope, selectedRunId],
  );

  const poolSummary = useMemo(() => summarizeCandidatePool(runCandidates), [runCandidates]);

  const statusScopedCandidates = useMemo(
    () => (
      reviewStatusFilter === "all"
        ? runCandidates
        : runCandidates.filter((item) => item.reviewStatus === reviewStatusFilter)
    ),
    [reviewStatusFilter, runCandidates],
  );

  const gradeSummary = useMemo(
    () => summarizeCandidatePool(statusScopedCandidates),
    [statusScopedCandidates],
  );

  const filteredCandidates = useMemo(
    () => filterAutoSelectionCandidates(runCandidates, reviewStatusFilter, gradeFilter),
    [gradeFilter, reviewStatusFilter, runCandidates],
  );

  const pendingFilteredCandidates = useMemo(
    () => filteredCandidates.filter((item) => item.reviewStatus === "pending"),
    [filteredCandidates],
  );

  const selectedPendingCandidates = useMemo(
    () => pendingFilteredCandidates.filter((item) => selectedCandidateIds.includes(item.candidateId)),
    [pendingFilteredCandidates, selectedCandidateIds],
  );

  const allFilteredPendingSelected =
    pendingFilteredCandidates.length > 0 &&
    selectedPendingCandidates.length === pendingFilteredCandidates.length;

  const cleanupPendingCandidates = useMemo(
    () => runCandidates.filter((item) => {
      if (item.reviewStatus !== "pending") return false;
      const grade = classifyCandidateGrade(item);
      return grade === "red" || grade === "unmatched";
    }),
    [runCandidates],
  );

  const activeStages = useMemo(
    () => (activeRun ? deriveFallbackStages(activeRun) : []),
    [activeRun],
  );

  const activeSourceLogs = useMemo(
    () => activeRun?.progress.sourceLogs ?? [],
    [activeRun],
  );

  const activeWarnings = useMemo(
    () => (activeRun ? deriveFallbackWarnings(activeRun) : []),
    [activeRun],
  );

  const hasSourceIssues = useMemo(
    () => activeSourceLogs.some((log) => log.status === "empty" || log.status === "error" || log.status === "paused"),
    [activeSourceLogs],
  );

  const effectiveProgressExpanded =
    progressExpandedOverride ?? shouldAutoExpandRunProgress(activeRun, activeWarnings, hasSourceIssues);

  const effectiveShowSourceDetails =
    sourceDetailsOpen !== null
      ? sourceDetailsOpen
      : hasSourceIssues || activeRun?.status === "running" || activeRun?.status === "queued";

  const safeRapidIndex = Math.min(rapidIndex, Math.max(0, filteredCandidates.length - 1));
  const currentRapidCandidate = filteredCandidates[safeRapidIndex] ?? null;

  const getDraftForCandidate = useCallback((candidate: AutoSelectionCandidateRecord) => {
    const existing = draftEdits[candidate.candidateId];
    if (existing) return existing;
    return {
      productCode: candidate.productCode || candidate.supplierProductId || "",
      competitorPriceUsd: String(candidate.competitorPriceUsd),
      supplierPriceCny: candidate.supplierPriceCny !== null ? String(candidate.supplierPriceCny) : "",
      shippingCostCny: candidate.shippingCostCny !== null ? String(candidate.shippingCostCny) : "0",
      weightKg: candidate.weightKg !== null ? String(candidate.weightKg) : "",
    };
  }, [draftEdits]);

  const handleStrategyChange = useCallback(async (nextId: string) => {
    setSelectedStrategyId(nextId);
    const nextPack = strategyPacks.find((pack) => pack.id === nextId);
    if (!nextPack) return;
    setSelectedKeywords({});
    const kwRes = await fetch(`/api/selection/auto/keywords?category=${encodeURIComponent(nextPack.categoryCode)}`, {
      cache: "no-store",
    });
    if (kwRes.ok) {
      const overview = await kwRes.json() as AutoSelectionKeywordsOverview;
      setKeywordsOverview(overview);
      const seed = overview.latestSnapshot?.fastGrowing ?? overview.localCsvSnapshot?.fastGrowing ?? [];
      const nextSelected: Record<string, AutoSelectionKeywordEntry> = {};
      for (const item of seed.slice(0, 3)) {
        nextSelected[item.keyword] = item;
      }
      setSelectedKeywords(nextSelected);
    }
  }, [strategyPacks]);

  const reSourceCandidate = useCallback(async (candidate: AutoSelectionCandidateRecord) => {
    setActingCandidateId(candidate.candidateId);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/selection/auto/candidates/${encodeURIComponent(candidate.candidateId)}/re-source`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const body = await res.json().catch(() => ({})) as {
        item?: AutoSelectionCandidateRecord;
        detail?: string;
        code?: string;
      };
      if (!res.ok || !body.item) {
        setError(body.detail ?? "重新以图寻源失败。");
        return;
      }
      setCandidates((prev) => prev.map((c) => (c.candidateId === body.item!.candidateId ? body.item! : c)));
      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[candidate.candidateId];
        return next;
      });
      setNotice(
        body.item.supplierProductUrl
          ? `已重新匹配到 1688 货源 #${body.item.supplierProductId} 并完成毛利评估。`
          : "已完成重新图搜，仍未找到可用 1688 货源，可尝试手动粘贴 1688 链接。",
      );
    } finally {
      setActingCandidateId(null);
    }
  }, []);

  const refreshCandidatePrice = useCallback(async (candidate: AutoSelectionCandidateRecord) => {
    setActingCandidateId(candidate.candidateId);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/selection/auto/candidates/${encodeURIComponent(candidate.candidateId)}/refresh-price`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const body = await res.json().catch(() => ({})) as {
        item?: AutoSelectionCandidateRecord;
        detail?: string;
        code?: string;
      };
      if (!res.ok || !body.item) {
        setError(body.detail ?? "重新抓取美区售价失败。");
        return;
      }
      setCandidates((prev) => prev.map((c) => (c.candidateId === body.item!.candidateId ? body.item! : c)));
      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[candidate.candidateId];
        return next;
      });
      const stillAnomalous = body.item.aiScoreDetail?.gateFailures?.includes("GATE_PRICE_ANOMALY_REVIEW_REQUIRED");
      setNotice(
        stillAnomalous
          ? `已重新抓取美区售价：$${body.item.competitorPriceUsd.toFixed(2)}（仍疑似异常价，建议人工核对后手动改价）`
          : `已重新抓取美区售价：$${body.item.competitorPriceUsd.toFixed(2)}`,
      );
    } finally {
      setActingCandidateId(null);
    }
  }, []);

  const retryRunSource = useCallback(async (runId: string, sourceKey?: string) => {
    setRetryingSourceKey(sourceKey ?? "__all__");
    setError("");
    setNotice(
      sourceKey
        ? "正在重新抓取该数据源（若含紫鸟市场分析通常需 10~60 秒），请稍候…"
        : "正在重新抓取异常/空抓数据源（若含紫鸟市场分析通常需 10~60 秒），请稍候…",
    );
    try {
      const res = await fetch(`/api/selection/auto/runs/${encodeURIComponent(runId)}/sources/retry`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(sourceKey ? { sourceKey } : {}),
          ...(selectedStoreId ? { storeId: selectedStoreId } : {}),
        }),
      });
      const body = await res.json().catch(() => ({})) as { item?: AutoSelectionRunRecord; detail?: string };
      if (!res.ok || !body.item) {
        setError(body.detail ?? "重试异常数据源失败。");
        setNotice("");
        return;
      }
      setRuns((prev) => prev.map((r) => (r.runId === body.item!.runId ? body.item! : r)));
      if (poolScope === "run" && selectedRunId === runId) {
        await loadCandidatesForScope("run", runId, true);
      }
      setNotice(sourceKey ? "已重新提交该数据源抓取任务。" : "已重新提交异常/空抓数据源。");
    } finally {
      setRetryingSourceKey(null);
    }
  }, [loadCandidatesForScope, poolScope, selectedRunId, selectedStoreId]);

  const updateCandidateField = useCallback(async (
    candidate: AutoSelectionCandidateRecord,
    patch: Record<string, unknown>,
  ) => {
    setActingCandidateId(candidate.candidateId);
    setError("");
    try {
      const res = await fetch(`/api/selection/auto/candidates/${encodeURIComponent(candidate.candidateId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      const body = await res.json().catch(() => ({})) as { item?: AutoSelectionCandidateRecord; detail?: string };
      if (!res.ok || !body.item) {
        setError(body.detail ?? "更新候选参数失败。");
        return;
      }
      setCandidates((prev) => prev.map((c) => (c.candidateId === body.item!.candidateId ? body.item! : c)));
      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[candidate.candidateId];
        return next;
      });
      setNotice("已重新计算毛利率与建议售价。");
    } finally {
      setActingCandidateId(null);
    }
  }, []);

  const promoteCandidate = useCallback(async (candidate: AutoSelectionCandidateRecord) => {
    setActingCandidateId(candidate.candidateId);
    setError("");
    setNotice("");
    const draft = getDraftForCandidate(candidate);
    try {
      const res = await fetch(`/api/selection/auto/candidates/${encodeURIComponent(candidate.candidateId)}/promote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          productCode: draft.productCode.trim() || undefined,
          competitorPriceUsd: Number(draft.competitorPriceUsd) || undefined,
          supplierPriceCny: Number(draft.supplierPriceCny) || undefined,
          shippingCostCny: Number.isFinite(Number(draft.shippingCostCny)) ? Number(draft.shippingCostCny) : undefined,
          weightKg: Number(draft.weightKg) || undefined,
        }),
      });
      const body = await res.json().catch(() => ({})) as {
        candidate?: AutoSelectionCandidateRecord;
        detail?: string;
      };
      if (!res.ok || !body.candidate) {
        setError(body.detail ?? "入选失败，请检查供货价、重量和链接是否完整。");
        return;
      }
      setCandidates((prev) => prev.map((c) => (c.candidateId === body.candidate!.candidateId ? body.candidate! : c)));
      setNotice(`已确认入选「${candidate.competitorTitle.slice(0, 28)}」并触发采集。`);
    } finally {
      setActingCandidateId(null);
    }
  }, [getDraftForCandidate]);

  const rejectCandidate = useCallback(async (
    candidate: AutoSelectionCandidateRecord,
    reason: RejectionReason = "temporary",
  ) => {
    setActingCandidateId(candidate.candidateId);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/selection/auto/candidates/${encodeURIComponent(candidate.candidateId)}/reject`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      const body = await res.json().catch(() => ({})) as {
        item?: AutoSelectionCandidateRecord;
        detail?: string;
      };
      if (!res.ok || !body.item) {
        setError(body.detail ?? "淘汰操作失败。");
        return;
      }
      setCandidates((prev) => prev.map((c) => {
        if (c.candidateId === body.item!.candidateId) return body.item!;
        if (
          body.item!.productRelationId &&
          c.runId === body.item!.runId &&
          c.productRelationId === body.item!.productRelationId &&
          c.reviewStatus === "pending"
        ) {
          return {
            ...c,
            reviewStatus: "rejected",
            rejectionReason: body.item!.rejectionReason ?? reason,
            cooldownUntil: body.item!.cooldownUntil,
          };
        }
        return c;
      }));
      const cooldownDaysLabel = reason === "temporary" ? "30" : "180";
      setNotice(`已淘汰该款式${candidate.productRelationId ? "（含同组配色）" : ""}并加入 ${cooldownDaysLabel} 天冷却期去重池。`);
    } finally {
      setActingCandidateId(null);
    }
  }, []);

  const batchRejectCandidates = useCallback(async (
    targets: AutoSelectionCandidateRecord[],
    reason: RejectionReason = "temporary",
  ) => {
    const pendingTargets = targets.filter((item) => item.reviewStatus === "pending");
    if (pendingTargets.length === 0) return;
    if (
      typeof window !== "undefined" &&
      !window.confirm(`确认批量淘汰这 ${pendingTargets.length} 款待审核商品（加入 30 天冷却期，含同组配色去重）？`)
    ) {
      return;
    }

    setBatchActing(true);
    setError("");
    setNotice("");
    const handledRelationKeys = new Set<string>();
    const updatedItems = new Map<string, AutoSelectionCandidateRecord>();
    const propagatedRelations = new Set<string>();
    let rejectedCount = 0;
    let failedCount = 0;

    try {
      for (const item of pendingTargets) {
        const relationKey = item.productRelationId ? `${item.runId}::${item.productRelationId}` : null;
        if (relationKey && handledRelationKeys.has(relationKey)) {
          continue;
        }
        const res = await fetch(`/api/selection/auto/candidates/${encodeURIComponent(item.candidateId)}/reject`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason }),
        });
        const body = await res.json().catch(() => ({})) as {
          item?: AutoSelectionCandidateRecord;
        };
        if (!res.ok || !body.item) {
          failedCount += 1;
          continue;
        }
        rejectedCount += 1;
        updatedItems.set(body.item.candidateId, body.item);
        if (body.item.productRelationId) {
          const key = `${body.item.runId}::${body.item.productRelationId}`;
          handledRelationKeys.add(key);
          propagatedRelations.add(key);
        }
      }

      if (updatedItems.size > 0) {
        setCandidates((prev) => prev.map((c) => {
          const direct = updatedItems.get(c.candidateId);
          if (direct) return direct;
          if (
            c.reviewStatus === "pending" &&
            c.productRelationId &&
            propagatedRelations.has(`${c.runId}::${c.productRelationId}`)
          ) {
            return {
              ...c,
              reviewStatus: "rejected",
              rejectionReason: reason,
            };
          }
          return c;
        }));
      }
      setSelectedCandidateIds([]);
      setRapidIndex(0);
      if (failedCount > 0) {
        setError(`批量淘汰完成：成功 ${rejectedCount} 次请求，失败 ${failedCount} 条。`);
      } else {
        setNotice(`已完成批量淘汰（共处理 ${pendingTargets.length} 款待审核商品，加入 30 天冷却期）。`);
      }
    } finally {
      setBatchActing(false);
    }
  }, []);

  const enrollWatchlist = useCallback(async (candidate: AutoSelectionCandidateRecord) => {
    setActingCandidateId(candidate.candidateId);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/selection/radar/watchlist/enroll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          category: activeRun?.config.category ?? "women_shoes",
          title: candidate.competitorTitle,
          productUrl: candidate.competitorProductUrl,
          imageUrl: candidate.competitorImageUrl || null,
          priceUsd: candidate.competitorPriceUsd,
          reviewCount: candidate.competitorReviewCount,
          opportunityScore: candidate.aiScoreDetail?.totalScore ?? null,
        }),
      });
      const body = await res.json().catch(() => ({})) as { detail?: string };
      if (!res.ok) {
        setError(body.detail ?? "加入雷达盯盘失败。");
        return;
      }
      setNotice(`已将「${candidate.competitorTitle.slice(0, 28)}」加入雷达盯盘，可在选品雷达「② 盯盘预警」持续跟踪价格与评论变化。`);
    } finally {
      setActingCandidateId(null);
    }
  }, [activeRun?.config.category]);

  // 极速 5 秒审图快捷键：A 入选 / D 淘汰 / 左右切换
  useEffect(() => {
    if (viewMode !== "rapid" || !currentRapidCandidate) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (actingCandidateId) return;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        setRapidIndex((idx) => Math.min(filteredCandidates.length - 1, idx + 1));
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        setRapidIndex((idx) => Math.max(0, idx - 1));
      } else if ((event.key === "a" || event.key === "A") && currentRapidCandidate.reviewStatus === "pending") {
        event.preventDefault();
        void promoteCandidate(currentRapidCandidate);
      } else if ((event.key === "d" || event.key === "D") && currentRapidCandidate.reviewStatus === "pending") {
        event.preventDefault();
        void rejectCandidate(currentRapidCandidate);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [actingCandidateId, currentRapidCandidate, filteredCandidates.length, promoteCandidate, rejectCandidate, viewMode]);

  async function refreshStoreKeywords() {
    if (!selectedStoreId) {
      setError("请先在店铺管理绑定并连接一个紫鸟 SHEIN 店铺。");
      return;
    }
    setRefreshingKeywords(true);
    setError("");
    setNotice("");
    try {
      const categoryCode = activeStrategyPack.categoryCode;
      const res = await fetch("/api/selection/auto/keywords/refresh", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ storeId: selectedStoreId, category: categoryCode, limit: 200 }),
      });
      const body = await res.json().catch(() => ({})) as { detail?: string };
      if (!res.ok) {
        setError(body.detail ?? "读取 SHEIN 市场分析热词失败。");
        return;
      }
      const kwRes = await fetch(`/api/selection/auto/keywords?category=${encodeURIComponent(categoryCode)}`, {
        cache: "no-store",
      });
      if (kwRes.ok) {
        setKeywordsOverview(await kwRes.json() as AutoSelectionKeywordsOverview);
        setSourceMode("latest");
        setNotice(`已从紫鸟店铺同步最新「${activeStrategyPack.displayName}」热搜词与飙升词。`);
      }
    } finally {
      setRefreshingKeywords(false);
    }
  }

  async function startAutoRun() {
    const sharedConfig = {
      category: activeStrategyPack.categoryCode,
      strategyId: activeStrategyPack.id,
      ...(activeStrategyPack.categoryScope ? { categoryScope: activeStrategyPack.categoryScope } : {}),
      sort,
      minReviewCount,
      maxReviewCount,
      minSalesCount,
      maxSalesCount,
      maxListingAgeDays,
      minPriceUsd,
      maxPriceUsd,
      maxCompetitors,
      perKeywordLimit,
      imageSearchLimit,
      maxMoq,
      enableVlmReview,
      ...(bypassCache ? { bypassCache: true } : {}),
      ...(forwarderId ? { forwarderId } : {}),
      scheduleConfig: {
        enabled: scheduleEnabled,
        ...(scheduleEnabled ? { cronExpression: scheduleCron.trim() || "0 9 * * *" } : {}),
      },
    };
    setStartingRun(true);
    setError("");
    setNotice("");
    try {
      let res: Response;
      if (discoveryTrack === "platform_channels") {
        if (selectedChannels.length === 0 && !includeMarketRanking) {
          setError("请至少勾选 1 个商品来源（平台新品、促销品、热销排行或平台热销品）。");
          return;
        }
        if (includeMarketRanking && !selectedStoreId) {
          setError("勾选「热销排行（市场分析）」时，请先在店铺管理绑定并连接一个紫鸟 SHEIN 店铺。");
          return;
        }
        res = await fetch("/api/selection/auto/runs", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...sharedConfig,
            ...(selectedChannels.length > 0 ? { channels: selectedChannels } : {}),
            ...(includeMarketRanking
              ? {
                  includeMarketRanking: true,
                  storeId: selectedStoreId,
                  fetchLimit: Math.max(maxCompetitors, trendingFetchLimit),
                  benchmarkPriceUsd,
                }
              : {}),
          }),
        });
      } else if (discoveryTrack === "trending") {
        if (!selectedStoreId) {
          setError("请先选择一个已绑定的紫鸟 SHEIN 店铺。");
          return;
        }
        res = await fetch("/api/selection/auto/runs/trending-products", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...sharedConfig,
            storeId: selectedStoreId,
            fetchLimit: trendingFetchLimit,
            benchmarkPriceUsd,
          }),
        });
      } else if (discoveryTrack === "csv_import") {
        if (!competitorCsvText.trim()) {
          setError("请先上传或粘贴竞品 CSV 数据。");
          return;
        }
        res = await fetch("/api/selection/auto/runs/import-competitors", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...sharedConfig,
            csvText: competitorCsvText,
          }),
        });
      } else {
        const manualList = manualKeywordsText
          .split(/\r?\n|,/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((keyword) => ({ keyword, rankingType: "manual" as const }));
        const keywordsPayload = sourceMode === "manual"
          ? manualList
          : Object.values(selectedKeywords).map((item) => ({
              keyword: item.keyword,
              rankingType: item.rankingType,
              translation: item.translation,
            }));
        if (keywordsPayload.length === 0) {
          setError("请至少勾选或输入 1 个关键词。");
          return;
        }
        res = await fetch("/api/selection/auto/runs", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...sharedConfig,
            keywords: keywordsPayload,
          }),
        });
      }

      const body = await res.json().catch(() => ({})) as { item?: AutoSelectionRunRecord; detail?: string };
      if (!res.ok || !body.item) {
        setError(body.detail ?? "发起自动选品任务失败。");
        return;
      }
      setPoolScope("run");
      setSelectedRunId(body.item.runId);
      setRuns((prev) => [body.item!, ...prev]);
      setShowLauncher(false);
      setProgressExpandedOverride(null);
      setSourceDetailsOpen(null);
      setSelectedCandidateIds([]);
      setRapidIndex(0);
      await loadCandidatesForScope("run", body.item.runId);
      setNotice(
        discoveryTrack === "platform_channels"
          ? "已启动自动选品任务，后台将按所选渠道（新品/促销品/热销排行/平台热销品）抓取并匹配 1688 货源。"
          : discoveryTrack === "keyword_search"
            ? "自动选品任务已入队，后台 Worker 正在执行（48h 缓存命中免抓前台）。"
            : "已跳过 SHEIN 前台搜索并完成前置过滤，后台 Worker 正在直接执行 1688 以图寻源。",
      );
    } finally {
      setStartingRun(false);
    }
  }

  async function openAuthVerification(run: AutoSelectionRunRecord) {
    const platform = run.pausePlatform === "shein" ? "shein" : "1688";
    setError("");
    setVerifyingAuth(true);
    try {
      setNotice(`正在等待「${platform === "1688" ? "1688" : "SHEIN"}」人工验证，请切换到弹出的浏览器窗口完成登录或人机验证，完成后会自动返回…`);
      const res = await fetch(`/api/collection/connections/${encodeURIComponent(platform)}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          forceVisible: true,
          ...(run.pauseRecoveryUrl ? { recoveryUrl: run.pauseRecoveryUrl } : {}),
        }),
      });
      const body = await res.json().catch(() => ({})) as { detail?: string };
      if (!res.ok) {
        setError(body.detail ?? "打开验证窗口失败，请确认后台没有正在进行的采集占用。");
        return;
      }
      setNotice("人工验证已通过！请点击右侧「继续运行」恢复选品任务。");
    } finally {
      setVerifyingAuth(false);
    }
  }

  async function resumeRun(runId: string) {
    setError("");
    const res = await fetch(`/api/selection/auto/runs/${encodeURIComponent(runId)}/resume`, { method: "POST" });
    const body = await res.json().catch(() => ({})) as { item?: AutoSelectionRunRecord; detail?: string };
    if (!res.ok || !body.item) {
      setError(body.detail ?? "恢复任务失败。");
      return;
    }
    setRuns((prev) => prev.map((r) => (r.runId === body.item!.runId ? body.item! : r)));
    setNotice("任务已恢复运行。");
  }

  async function cancelRun(runId: string) {
    setError("");
    const res = await fetch(`/api/selection/auto/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
    const body = await res.json().catch(() => ({})) as { item?: AutoSelectionRunRecord; detail?: string };
    if (!res.ok || !body.item) {
      setError(body.detail ?? "取消任务失败。");
      return;
    }
    setRuns((prev) => prev.map((r) => (r.runId === body.item!.runId ? body.item! : r)));
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              自动选品工作台
            </h1>
            {poolScope === "all_pending" ? (
              <StatusBadge tone="info">
                当前视图 · 全部历史待审核
              </StatusBadge>
            ) : activeRun ? (
              <StatusBadge tone="neutral">
                当前批次 · {formatCategoryLabel(activeRun.config.category, strategyPacks)} · {activeRun.createdAt.slice(5, 16).replace("T", " ")}
              </StatusBadge>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            清晰追踪每批选品的数据来源、4 阶段执行进度与货源匹配状态，避免空抓或漏抓
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={showLauncher ? "outline" : "default"}
            onClick={() => setShowLauncher((v) => !v)}
          >
            {showLauncher ? "收起新建面板" : "+ 新建选品任务"}
          </Button>
          <Link
            href="/selection-radar"
            className="inline-flex min-h-9 items-center rounded-md border border-[var(--border)] px-3 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
          >
            选品雷达 · 找方向
          </Link>
          <Link
            href="/selection"
            className="inline-flex min-h-9 items-center rounded-md border border-[var(--border)] px-3 text-sm text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
          >
            手工评估
          </Link>
          <Link
            href="/selections"
            className="inline-flex min-h-9 items-center rounded-md bg-stone-900 px-3 text-sm font-medium text-white hover:bg-stone-800"
          >
            已入选商品
          </Link>
        </div>
      </div>

      {!initialData.available && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          选品服务当前未连接，请确认 `selection-service` 与对应 worker 已启动。
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900">
          {error}
        </div>
      )}

      {/* 可折叠：新建自动选品任务 */}
      {showLauncher && (
      <Card className="p-5 space-y-4 border-stone-300">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">新建自动选品任务</h2>
            <p className="text-xs text-[var(--text-secondary)]">
              选择抓取来源（平台新品/促销品/热销排行/关键词/CSV）并启动任务，启动后自动收起并展示 4 阶段实时进度。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setShowAdvanced((v) => !v)}
            >
              {showAdvanced ? "收起高级筛选与更多来源" : "高级筛选与更多来源"}
            </Button>
            {runs.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setShowLauncher(false)}
              >
                收起
              </Button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs">
          <label className="flex items-center gap-2">
            <span className="font-medium text-[var(--text-primary)]">品类策略包</span>
            <select
              aria-label="选择品类策略包"
              value={activeStrategyPack.id}
              onChange={(e) => void handleStrategyChange(e.target.value)}
              className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs font-medium"
            >
              {strategyPacks.map((pack) => (
                <option key={pack.id} value={pack.id}>
                  {pack.displayName} ({pack.categoryCode})
                </option>
              ))}
            </select>
          </label>
          <span className="text-[var(--text-secondary)]">
            {activeStrategyPack.categoryScope?.searchAnchorTerm
              ? `搜索锚点：${activeStrategyPack.categoryScope.searchAnchorTerm}`
              : "未配置搜索锚点"}
          </span>
        </div>

        {discoveryTrack === "platform_channels" && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {channelOptions.slice(0, 2).map((option) => {
                const checked = selectedChannels.includes(option.id);
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      setSelectedChannels((prev) =>
                        prev.includes(option.id)
                          ? prev.filter((id) => id !== option.id)
                          : [...prev, option.id],
                      );
                    }}
                    className={`flex items-start gap-3 rounded-lg border p-3.5 text-left transition ${
                      checked
                        ? "border-stone-900 bg-stone-50 shadow-xs"
                        : "border-[var(--border)] hover:bg-[var(--bg-subtle)]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      readOnly
                      className="mt-1 h-4 w-4 accent-stone-900"
                    />
                    <div>
                      <div className="text-sm font-semibold text-[var(--text-primary)]">{option.label}</div>
                      <div className="mt-0.5 text-xs text-[var(--text-secondary)]">{option.description}</div>
                    </div>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setIncludeMarketRanking((v) => !v)}
                className={`flex items-start gap-3 rounded-lg border p-3.5 text-left transition ${
                  includeMarketRanking
                    ? "border-stone-900 bg-stone-50 shadow-xs"
                    : "border-[var(--border)] hover:bg-[var(--bg-subtle)]"
                }`}
              >
                <input
                  type="checkbox"
                  checked={includeMarketRanking}
                  readOnly
                  className="mt-1 h-4 w-4 accent-stone-900"
                />
                <div>
                  <div className="text-sm font-semibold text-[var(--text-primary)]">热销排行（市场分析）</div>
                  <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    商家后台「热销排行 · {activeStrategyPack.displayName}」，优先复用快照价格，零前台风控
                  </div>
                </div>
              </button>

              {channelOptions.slice(2).map((option) => {
                const checked = selectedChannels.includes(option.id);
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      setSelectedChannels((prev) =>
                        prev.includes(option.id)
                          ? prev.filter((id) => id !== option.id)
                          : [...prev, option.id],
                      );
                    }}
                    className={`flex items-start gap-3 rounded-lg border p-3.5 text-left transition ${
                      checked
                        ? "border-stone-900 bg-stone-50 shadow-xs"
                        : "border-[var(--border)] hover:bg-[var(--bg-subtle)]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      readOnly
                      className="mt-1 h-4 w-4 accent-stone-900"
                    />
                    <div>
                      <div className="text-sm font-semibold text-[var(--text-primary)]">{option.label}</div>
                      <div className="mt-0.5 text-xs text-[var(--text-secondary)]">{option.description}</div>
                    </div>
                  </button>
                );
              })}
            </div>
            {includeMarketRanking && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
                <span>市场分析店铺：</span>
                {stores.length > 0 ? (
                  <select
                    value={selectedStoreId}
                    onChange={(e) => setSelectedStoreId(e.target.value)}
                    className="h-7 rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs text-[var(--text-primary)]"
                  >
                    {stores.map((s) => (
                      <option key={s.storeId} value={s.storeId}>
                        {s.name} ({s.platformStoreId})
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-amber-700">暂无已绑定紫鸟 SHEIN 店铺，请先在店铺管理绑定或取消勾选此项。</span>
                )}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[var(--text-secondary)]">本批数量：</span>
            {([20, 30, 50] as const).map((count) => (
              <Button
                key={count}
                type="button"
                size="sm"
                variant={maxCompetitors === count ? "default" : "outline"}
                onClick={() => setMaxCompetitors(count)}
              >
                {count} 款
              </Button>
            ))}
          </div>
          <Button type="button" onClick={() => void startAutoRun()} disabled={startingRun}>
            {startingRun ? "正在启动..." : "一键开始自动选品"}
          </Button>
        </div>

        {showAdvanced && (
          <div className="space-y-4 border-t border-[var(--border)] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={discoveryTrack === "platform_channels" ? "default" : "outline"}
                  onClick={() => setDiscoveryTrack("platform_channels")}
                >
                  平台动态频道（新品/促销/热销）
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={discoveryTrack === "keyword_search" ? "default" : "outline"}
                  onClick={() => setDiscoveryTrack("keyword_search")}
                >
                  按关键词搜前台
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={discoveryTrack === "trending" ? "default" : "outline"}
                  onClick={() => setDiscoveryTrack("trending")}
                >
                  商家后台热销榜
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={discoveryTrack === "csv_import" ? "default" : "outline"}
                  onClick={() => setDiscoveryTrack("csv_import")}
                >
                  导入竞品 CSV
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={selectedStoreId}
                  onChange={(e) => setSelectedStoreId(e.target.value)}
                  className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                >
                  {stores.length === 0 ? (
                    <option value="">暂无已绑定店铺</option>
                  ) : (
                    stores.map((s) => (
                      <option key={s.storeId} value={s.storeId}>
                        {s.name} ({s.platformStoreId})
                      </option>
                    ))
                  )}
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void refreshStoreKeywords()}
                  disabled={refreshingKeywords || !selectedStoreId}
                >
                  {refreshingKeywords ? "正在从紫鸟同步..." : "同步市场热词"}
                </Button>
              </div>
            </div>

            {discoveryTrack === "trending" ? (
              <div className="rounded-md border border-emerald-200 bg-emerald-50/60 p-3 text-xs space-y-2">
                <div className="font-medium text-emerald-950">
                  读取已绑定紫鸟店铺的 SHEIN 商家后台「热销商品榜 ({activeStrategyPack.displayName})」。
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2">
                    <span className="text-[var(--text-secondary)]">拉取榜单前</span>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={trendingFetchLimit}
                      onChange={(e) => setTrendingFetchLimit(Math.max(1, Math.min(200, Number(e.target.value) || 50)))}
                      className="h-8 w-20 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                    />
                    <span className="text-[var(--text-secondary)]">名商品（按策略包边界自动过滤）</span>
                  </label>
                  <label className="flex items-center gap-2">
                    <span className="text-[var(--text-secondary)]">对标参考售价 ($)</span>
                    <input
                      type="number"
                      min={1}
                      step="0.5"
                      value={benchmarkPriceUsd}
                      onChange={(e) => setBenchmarkPriceUsd(Math.max(1, Number(e.target.value) || 25))}
                      className="h-8 w-20 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                    />
                    <span className="text-[var(--text-secondary)]">（后台榜无售价列时用于初算毛利）</span>
                  </label>
                </div>
              </div>
            ) : discoveryTrack === "csv_import" ? (
              <div className="space-y-2 rounded-md border border-[var(--border)] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-[var(--text-secondary)]">
                    支持外部选品表格 CSV，必填列：`url, title, priceUsd, imageUrl`（可选 `reviews, keyword, productId`）。
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      type="file"
                      accept=".csv,text/csv"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        void file.text().then((text) => setCompetitorCsvText(text));
                      }}
                      className="text-xs"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setCompetitorCsvText(
                          [
                            "url,title,priceUsd,imageUrl,reviews,keyword",
                            "https://us.shein.com/Women-Mesh-Ballet-Flats-p-12345678.html,Women Mesh Ballet Flats,24.5,https://img.ltwebstatic.com/images3_pi/2026/01/01/sample.jpg,12,mesh ballet flats",
                          ].join("\n"),
                        )
                      }
                      className="underline text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      填入示例模板
                    </button>
                  </div>
                </div>
                <textarea
                  value={competitorCsvText}
                  onChange={(e) => setCompetitorCsvText(e.target.value)}
                  rows={4}
                  placeholder="粘贴 CSV 内容，或选择本地 .csv 文件..."
                  className="w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] p-2.5 font-mono text-xs"
                />
              </div>
            ) : discoveryTrack === "keyword_search" ? (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={sourceMode === "latest" ? "default" : "outline"}
                    onClick={() => setSourceMode("latest")}
                  >
                    店铺最新快照 ({keywordsOverview.latestSnapshot ? `${keywordsOverview.latestSnapshot.fastGrowing.length} 飙升` : "未同步"})
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={sourceMode === "csv" ? "default" : "outline"}
                    onClick={() => setSourceMode("csv")}
                  >
                    本地 CSV 词库 ({keywordsOverview.localCsvSnapshot ? `${keywordsOverview.localCsvSnapshot.fastGrowing.length} 飙升` : "无"})
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={sourceMode === "manual" ? "default" : "outline"}
                    onClick={() => setSourceMode("manual")}
                  >
                    手动输入关键词
                  </Button>
                </div>
                {sourceMode === "manual" ? (
                  <textarea
                    value={manualKeywordsText}
                    onChange={(e) => setManualKeywordsText(e.target.value)}
                    rows={3}
                    placeholder="每行或逗号分隔一个英文关键词，例如：&#10;mesh ballet flats&#10;kitten heel sandals"
                    className="w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] p-3 text-sm"
                  />
                ) : (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
                      <span>
                        已选 {Object.keys(selectedKeywords).length} 个关键词
                        {activeSnapshot ? ` · 统计周期：${activeSnapshot.statisticsPeriod}` : ""}
                      </span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const next: Record<string, AutoSelectionKeywordEntry> = {};
                            for (const item of displayedKeywordList.slice(0, 5)) next[item.keyword] = item;
                            setSelectedKeywords(next);
                          }}
                          className="underline hover:text-[var(--text-primary)]"
                        >
                          选中前 5 个飙升词
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedKeywords({})}
                          className="underline hover:text-[var(--text-primary)]"
                        >
                          清空选择
                        </button>
                      </div>
                    </div>
                    <div className="grid max-h-48 grid-cols-1 gap-2 overflow-y-auto rounded-md border border-[var(--border)] p-3 sm:grid-cols-2 lg:grid-cols-3">
                      {displayedKeywordList.length === 0 ? (
                        <p className="col-span-full text-sm text-[var(--text-secondary)]">
                          当前来源暂无词库，请先点击「同步市场热词」或切换其他词库。
                        </p>
                      ) : (
                        displayedKeywordList.map((entry) => {
                          const checked = Boolean(selectedKeywords[entry.keyword]);
                          return (
                            <label
                              key={`${entry.rankingType}:${entry.keyword}`}
                              className={`flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-2 text-xs ${
                                checked ? "border-stone-900 bg-stone-50" : "border-[var(--border)]"
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  setSelectedKeywords((prev) => {
                                    const next = { ...prev };
                                    if (e.target.checked) next[entry.keyword] = entry;
                                    else delete next[entry.keyword];
                                    return next;
                                  });
                                }}
                                className="mt-0.5"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                                  <span className="truncate">{entry.keyword}</span>
                                  <StatusBadge tone={entry.rankingType === "fast_growing" ? "info" : "neutral"}>
                                    {entry.rankingType === "fast_growing" ? "飙升" : "热搜"} #{entry.rank}
                                  </StatusBadge>
                                </div>
                                <div className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)]">
                                  {entry.translation || "-"} · 热度 {entry.searchPopularity} · 增速 {entry.searchGrowthRate}
                                </div>
                              </div>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-3 pt-1 sm:grid-cols-4 lg:grid-cols-8">
              <label className="text-xs space-y-1">
                <span className="text-[var(--text-secondary)]">前台排序</span>
                <select
                  value={sort}
                  onChange={(e) => {
                    const nextSort = e.target.value === "recommend" ? "recommend" : "newest";
                    setSort(nextSort);
                    if (nextSort === "newest" && minReviewCount === 5) {
                      setMinReviewCount(0);
                    } else if (nextSort === "recommend" && minReviewCount === 0) {
                      setMinReviewCount(5);
                    }
                  }}
                  className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                >
                  <option value="newest">最新上架</option>
                  <option value="recommend">综合推荐</option>
                </select>
              </label>
              {activeStrategyPack.categoryCode !== "women_bags" && (<>
                <label className="text-xs space-y-1">
                  <span className="text-[var(--text-secondary)]">新品评论上限</span>
                  <input
                    type="number"
                    value={maxReviewCount}
                    onChange={(e) => setMaxReviewCount(Number(e.target.value) || 0)}
                    className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                  />
                </label>
                <label className="text-xs space-y-1">
                  <span className="text-[var(--text-secondary)]">最低价 ($)</span>
                  <input
                    type="number"
                    value={minPriceUsd}
                    onChange={(e) => setMinPriceUsd(Number(e.target.value) || 0)}
                    className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                  />
                </label>
                <label className="text-xs space-y-1">
                  <span className="text-[var(--text-secondary)]">最高价 ($)</span>
                  <input
                    type="number"
                    value={maxPriceUsd}
                    onChange={(e) => setMaxPriceUsd(Number(e.target.value) || 0)}
                    className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                  />
                </label>
              </>)}
              <label className="text-xs space-y-1">
                <span className="text-[var(--text-secondary)]">单批竞品上限</span>
                <input
                  type="number"
                  value={maxCompetitors}
                  onChange={(e) => setMaxCompetitors(Number(e.target.value) || 1)}
                  className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
              </label>
              <label className="text-xs space-y-1">
                <span className="text-[var(--text-secondary)]">每频道/词抓数</span>
                <input
                  type="number"
                  value={perKeywordLimit}
                  onChange={(e) => setPerKeywordLimit(Number(e.target.value) || 1)}
                  className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
              </label>
              <label className="text-xs space-y-1">
                <span className="text-[var(--text-secondary)]">起批量上限</span>
                <input
                  type="number"
                  value={maxMoq}
                  onChange={(e) => setMaxMoq(Number(e.target.value) || 1)}
                  className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
              </label>
              <label className="text-xs space-y-1">
                <span className="text-[var(--text-secondary)]">1688 搜图数</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={imageSearchLimit}
                  onChange={(e) => setImageSearchLimit(Number(e.target.value) || 1)}
                  className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs">
              <div className="w-56">
                <ForwarderSelect
                  directory={forwarders}
                  value={forwarderId}
                  onChange={(e) => setForwarderId(e.target.value)}
                  className="h-8 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                />
              </div>
              <label className="flex items-center gap-1.5 text-[var(--text-secondary)]" title="仅当页面展示销量时按此区间过滤；填 0 表示不限">
                <span>销量大于</span>
                <input
                  type="number"
                  min={0}
                  value={minSalesCount}
                  onChange={(e) => setMinSalesCount(Math.max(0, Number(e.target.value) || 0))}
                  className="h-8 w-20 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
              </label>
              <label className="flex items-center gap-1.5 text-[var(--text-secondary)]" title="仅当页面展示销量时按此区间过滤；填 0 表示不限">
                <span>销量小于</span>
                <input
                  type="number"
                  min={0}
                  value={maxSalesCount}
                  onChange={(e) => setMaxSalesCount(Math.max(0, Number(e.target.value) || 0))}
                  className="h-8 w-20 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
              </label>
              <label className="flex items-center gap-1.5 text-[var(--text-secondary)]" title="页面未展示销量时，至少需要达到此评价数才入池（避免 0 评 0 销款）；填 0 表示不限">
                <span>无销量时评价 ≥</span>
                <input
                  type="number"
                  min={0}
                  value={minReviewCount}
                  onChange={(e) => setMinReviewCount(Math.max(0, Number(e.target.value) || 0))}
                  className="h-8 w-16 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
                {sort === "newest" && minReviewCount > 1 && (
                  <span className="text-[11px] text-amber-700">最新上架多为 0 评论，建议设 0~1</span>
                )}
              </label>
              <label className="flex items-center gap-1.5 text-[var(--text-secondary)]" title="若抓到上架时间，过滤超过该天数的老款；抓不到不误杀，填 0 表示不限">
                <span>上架 ≤</span>
                <input
                  type="number"
                  min={0}
                  value={maxListingAgeDays}
                  onChange={(e) => setMaxListingAgeDays(Math.max(0, Number(e.target.value) || 0))}
                  className="h-8 w-16 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
                <span>天</span>
              </label>
              <label className="flex items-center gap-2 text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={enableVlmReview}
                  onChange={(e) => setEnableVlmReview(e.target.checked)}
                />
                <span>启用 VLM 视觉对比与侵权复检（仅对通过硬门槛的款调用）</span>
              </label>
              <label className="flex items-center gap-2 text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={bypassCache}
                  onChange={(e) => setBypassCache(e.target.checked)}
                />
                <span>跳过缓存强制抓最新</span>
              </label>
              <label className="flex items-center gap-2 text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={scheduleEnabled}
                  onChange={(e) => setScheduleEnabled(e.target.checked)}
                />
                <span>启用定时自动跑批</span>
              </label>
              {scheduleEnabled && (
                <select
                  aria-label="定时跑批频率"
                  value={scheduleCron}
                  onChange={(e) => setScheduleCron(e.target.value)}
                  className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                >
                  <option value="0 9 * * *">每天 09:00</option>
                  <option value="0 8,20 * * *">每天 08:00 / 20:00</option>
                  <option value="0 9 * * 1,3,5">每周一/三/五 09:00</option>
                  <option value="0 9 * * 1">每周一 09:00</option>
                </select>
              )}
            </div>
          </div>
        )}
      </Card>
      )}

      {/* 1. 批次上下文与执行进度 */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">1. 批次上下文与执行进度</h2>
            <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
              <Button
                type="button"
                size="sm"
                variant={poolScope === "run" ? "default" : "ghost"}
                onClick={() => {
                  if (poolScope === "run") return;
                  setPoolScope("run");
                  setRapidIndex(0);
                  setSelectedCandidateIds([]);
                  setProgressExpandedOverride(null);
                  setSourceDetailsOpen(null);
                  void loadCandidatesForScope("run", activeRun?.runId);
                }}
              >
                当前批次
              </Button>
              <Button
                type="button"
                size="sm"
                variant={poolScope === "all_pending" ? "default" : "ghost"}
                onClick={() => {
                  if (poolScope === "all_pending") return;
                  setPoolScope("all_pending");
                  setReviewStatusFilter("pending");
                  setRapidIndex(0);
                  setSelectedCandidateIds([]);
                  setProgressExpandedOverride(null);
                  setSourceDetailsOpen(null);
                  void loadCandidatesForScope("all_pending");
                }}
              >
                全部历史待审核
              </Button>
            </div>
            {poolScope === "run" && runs.length > 0 && (
              <select
                aria-label="选择历史选品批次"
                value={activeRun?.runId ?? ""}
                onChange={(e) => {
                  setSelectedRunId(e.target.value);
                  setRapidIndex(0);
                  setSelectedCandidateIds([]);
                  setProgressExpandedOverride(null);
                  setSourceDetailsOpen(null);
                  void loadCandidatesForScope("run", e.target.value);
                }}
                className="h-8 max-w-2xl rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
              >
                {runs.map((r) => (
                  <option key={r.runId} value={r.runId}>
                    {formatRunOptionLabel(r)}
                  </option>
                ))}
              </select>
            )}
          </div>
          {poolScope === "run" && activeRun ? (
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={formatRunStatus(activeRun.status).tone}>
                {formatRunStatus(activeRun.status).label}
              </StatusBadge>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void refreshRunsAndCandidates(activeRun.runId)}
              >
                刷新进度
              </Button>
              {(activeRun.status === "queued" || activeRun.status === "running") && (
                <Button type="button" size="sm" variant="outline" onClick={() => void cancelRun(activeRun.runId)}>
                  取消任务
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setProgressExpandedOverride(!effectiveProgressExpanded)}
              >
                {effectiveProgressExpanded ? "收起执行详情" : "展开执行详情"}
              </Button>
            </div>
          ) : poolScope === "all_pending" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void loadCandidatesForScope("all_pending")}
            >
              刷新列表
            </Button>
          ) : null}
        </div>

        {poolScope === "all_pending" ? (
          <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-950">
            当前正在跨批次集中查看全部「待审核」候选商品（最多加载最新 200 条），可一次完成审图入选或批量清理红灯/无货源款；切换回「当前批次」可查看单批抓取漏斗。
          </div>
        ) : activeRun ? (
          <>
            {/* 紧凑单行漏斗摘要条（已完成且无异常时默认仅展示这一行） */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-semibold text-[var(--text-primary)]">
                  抓 {activeRun.progress.discoveredCompetitors} → 过滤入池 {activeRun.progress.passedCompetitors} → 1688 匹配 {activeRun.progress.matchedCandidates} → 绿灯推荐 {activeRun.progress.recommendedCount}
                </span>
                <span className="text-[var(--text-secondary)]">
                  · 来源：{summarizeRunDataSource(activeRun)}
                </span>
                <span className="text-[var(--text-secondary)]">
                  · 耗时：{formatRunDuration(activeRun.createdAt, activeRun.finishedAt)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {(activeWarnings.length > 0 || activeRun.status === "failed" || hasSourceIssues) && (
                  <StatusBadge tone="warning">含告警/异常</StatusBadge>
                )}
                {!effectiveProgressExpanded && activeRun.progress.filteredOutCompetitors > 0 && (
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    前置规则淘汰 {activeRun.progress.filteredOutCompetitors} 款
                  </span>
                )}
              </div>
            </div>

            {effectiveProgressExpanded && (
              <>
            {/* 本次选品数据来源与筛选规则摘要 */}
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="font-semibold text-[var(--text-primary)]">本次选品数据来源</span>
                <span className="text-[var(--text-primary)]">
                  品类：<strong>{formatCategoryLabel(activeRun.config.category, strategyPacks)}</strong>
                </span>
                <span className="text-[var(--text-primary)]">
                  来源：<strong>{summarizeRunDataSource(activeRun)}</strong>
                </span>
                <span className="text-[var(--text-secondary)]">
                  耗时：{formatRunDuration(activeRun.createdAt, activeRun.finishedAt)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--text-secondary)]">
                <span>
                  筛选条件：售价 ${activeRun.config.minPriceUsd}-${activeRun.config.maxPriceUsd} · 评价 {activeRun.config.minReviewCount ?? 5}-{activeRun.config.maxReviewCount}（无销量时≥{activeRun.config.minReviewCount ?? 5}） · 销量 {activeRun.config.minSalesCount ?? 50}~{activeRun.config.maxSalesCount ?? 1000} · 上架 ≤ {activeRun.config.maxListingAgeDays ?? 90}天 · 起批 ≤ {activeRun.config.maxMoq} · 本批上限 {activeRun.config.maxCompetitors} 款
                </span>
                <span>
                  模式：{activeRun.config.bypassCache ? "强制实时抓最新" : "48h 缓存复用"} · {activeRun.config.enableVlmReview === false ? "未启用 VLM" : "启用 VLM 复检"}
                </span>
                {activeRun.progress.lastUpdatedAt && (
                  <span>最近更新：{activeRun.progress.lastUpdatedAt.slice(11, 19)}</span>
                )}
              </div>
            </div>

            {/* 数据获取异常告警 */}
            {(activeWarnings.length > 0 || activeRun.status === "failed") && (
              <div className="rounded-lg border border-amber-400 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 space-y-1">
                <div className="font-semibold">数据获取告警（避免空抓 / 漏抓）</div>
                <ul className="list-disc pl-4 space-y-0.5">
                  {activeRun.status === "failed" && activeRun.errorDetail && (
                    <li>任务异常中断：{activeRun.errorDetail}</li>
                  )}
                  {activeWarnings.map((warning, idx) => (
                    <li key={idx}>{warning}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* 4 阶段执行进度条 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {activeStages.map((stage, idx) => {
                const badge = formatStageStatus(stage.status);
                const stageTotal = stage.total ?? 0;
                const stageCompleted = stage.completed ?? 0;
                const pct =
                  stageTotal > 0
                    ? Math.min(100, Math.round((stageCompleted / stageTotal) * 100))
                    : stage.status === "completed"
                      ? 100
                      : 0;
                const barColor =
                  stage.status === "completed"
                    ? "bg-emerald-600"
                    : stage.status === "warning"
                      ? "bg-amber-500"
                      : stage.status === "failed" || stage.status === "paused"
                        ? "bg-rose-600"
                        : stage.status === "running"
                          ? "bg-blue-600"
                          : "bg-stone-300";
                const borderClass =
                  stage.status === "running"
                    ? "border-blue-400 bg-blue-50/30"
                    : stage.status === "warning"
                      ? "border-amber-300 bg-amber-50/40"
                      : stage.status === "failed" || stage.status === "paused"
                        ? "border-rose-300 bg-rose-50/40"
                        : "border-[var(--border)] bg-[var(--bg-subtle)]";
                return (
                  <div key={stage.stage} className={`rounded-lg border p-3 space-y-2 ${borderClass}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--text-primary)]">
                        阶段 {idx + 1} · {stage.label}
                      </span>
                      <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-200">
                      <div className={`h-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
                      <span className="truncate" title={stage.summary}>{stage.summary ?? "-"}</span>
                      {stageTotal > 0 && <span className="shrink-0 font-medium">{pct}%</span>}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 各数据源抓取明细（有空抓或异常时自动展开） */}
            {activeSourceLogs.length > 0 && (
              <div className="rounded-lg border border-[var(--border)]">
                <div className="flex w-full items-center justify-between px-3.5 py-2 text-left text-xs">
                  <button
                    type="button"
                    onClick={() => setSourceDetailsOpen(!effectiveShowSourceDetails)}
                    className="flex flex-1 flex-wrap items-center gap-2 text-left hover:opacity-80"
                  >
                    <span className="font-semibold text-[var(--text-primary)]">
                      各数据源抓取明细 ({activeSourceLogs.length} 个来源)
                    </span>
                    {hasSourceIssues && (
                      <StatusBadge tone="warning">存在空抓或失败源</StatusBadge>
                    )}
                    <span className="text-[var(--text-secondary)]">
                      {effectiveShowSourceDetails ? "（收起明细）" : "（展开明细）"}
                    </span>
                  </button>
                  {hasSourceIssues && activeRun.status !== "running" && activeRun.status !== "queued" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={retryingSourceKey !== null}
                      onClick={() => void retryRunSource(activeRun.runId)}
                    >
                      {retryingSourceKey === "__all__" ? "重试中..." : "重试异常数据源"}
                    </Button>
                  )}
                </div>
                {effectiveShowSourceDetails && (
                  <div className="overflow-x-auto border-t border-[var(--border)]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                        <tr>
                          <th className="px-3 py-2">数据源</th>
                          <th className="px-3 py-2">获取方式 / 页数</th>
                          <th className="px-3 py-2">原始抓取</th>
                          <th className="px-3 py-2">通过 / 过滤 / 已知</th>
                          <th className="px-3 py-2">状态</th>
                          <th className="px-3 py-2">淘汰分布（filterBreakdown）与诊断</th>
                          <th className="px-3 py-2 text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {activeSourceLogs.map((log) => {
                          const statusBadge = formatSourceLogStatus(log.status);
                          const breakdownEntries = Object.entries(log.filterBreakdown ?? {})
                            .filter(([, count]) => count > 0)
                            .sort((a, b) => b[1] - a[1]);
                          const canRetrySource =
                            (log.status === "empty" || log.status === "error") &&
                            activeRun.status !== "running" &&
                            activeRun.status !== "queued";
                          const rowClass =
                            log.status === "empty"
                              ? "bg-amber-50/60"
                              : log.status === "error" || log.status === "paused"
                                ? "bg-rose-50/60"
                                : log.status === "skipped"
                                  ? "bg-stone-50/60"
                                  : "";
                          return (
                            <tr key={log.sourceKey} className={rowClass}>
                              <td className="px-3 py-2 font-medium text-[var(--text-primary)]">
                                {log.label}
                              </td>
                              <td className="px-3 py-2 text-[var(--text-secondary)]">
                                {formatSourceMode(log.mode)}
                                {typeof log.pagesFetched === "number" && log.pagesFetched > 0
                                  ? ` · ${log.pagesFetched} 页`
                                  : ""}
                              </td>
                              <td className="px-3 py-2 font-medium">
                                {log.rawFetchedCount} 条
                              </td>
                              <td className="px-3 py-2 text-[var(--text-secondary)]">
                                通过 {log.passedCount} · 过滤 {log.filteredOutCount}
                                {(log.alreadyKnownCount ?? 0) > 0 ? ` · 已知 ${log.alreadyKnownCount}` : ""}
                              </td>
                              <td className="px-3 py-2">
                                <StatusBadge tone={statusBadge.tone}>{statusBadge.label}</StatusBadge>
                              </td>
                              <td className="px-3 py-2 text-[var(--text-secondary)] space-y-1">
                                <div>
                                  {log.status === "skipped"
                                    ? (log.skipReason ?? "已达本批目标数量，跳过剩余来源")
                                    : log.errorMessage
                                      ? log.errorMessage
                                      : log.status === "empty"
                                        ? "返回 0 条商品，建议检查品类/关键词或风控状态"
                                        : log.filteredOutCount > 0 || (log.alreadyKnownCount ?? 0) > 0
                                          ? formatSourceBreakdownText(log)
                                          : log.rawFetchedCount > 0 && log.passedCount === 0
                                            ? "抓取数据全部被规则或去重过滤"
                                            : "正常"}
                                </div>
                                {breakdownEntries.length > 0 && (
                                  <div className="flex flex-wrap gap-1">
                                    {breakdownEntries.map(([code, count]) => (
                                      <StatusBadge key={code} tone="neutral">
                                        {SOURCE_FILTER_REASON_LABELS[code] ?? code} {count}
                                      </StatusBadge>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right">
                                {canRetrySource ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={retryingSourceKey !== null}
                                    onClick={() => void retryRunSource(activeRun.runId, log.sourceKey)}
                                  >
                                    {retryingSourceKey === log.sourceKey ? "重试中..." : "重试此源"}
                                  </Button>
                                ) : (
                                  <span className="text-[11px] text-[var(--text-secondary)]">-</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {activeRun.status === "paused_auth" && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
                <div>
                  <div className="font-semibold">
                    「{activeRun.pausePlatform === "1688" ? "1688" : "SHEIN 前台"}」任务已暂停
                  </div>
                  <div className="text-xs mt-0.5">
                    {activeRun.pauseReason ?? "请在采集工作台重新连接对应来源并完成人工验证，完成后点击右侧继续运行。"}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!activeRun.pauseReason?.includes("熔断暂停") && <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={verifyingAuth}
                    onClick={() => void openAuthVerification(activeRun)}
                  >
                    {verifyingAuth ? "等待浏览器完成验证…" : "打开浏览器人工验证"}
                  </Button>}
                  <Link
                    href="/collection"
                    className="inline-flex h-8 items-center rounded-md border border-amber-700 px-3 text-xs font-medium text-amber-950 hover:bg-amber-100"
                  >
                    前往采集连接处理
                  </Link>
                  <Button type="button" size="sm" onClick={() => void resumeRun(activeRun.runId)}>
                    {activeRun.pauseReason?.includes("熔断暂停") ? "排查后继续运行" : "已完成验证，继续运行"}
                  </Button>
                </div>
              </div>
            )}
              </>
            )}
          </>
        ) : (
          <p className="text-sm text-[var(--text-secondary)]">暂无运行记录，请点击右上角「+ 新建选品任务」启动一次任务。</p>
        )}
      </Card>

      {/* 2. 候选商品审核池 */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">2. 候选商品审核池</h2>
            {poolScope === "all_pending" ? (
              <StatusBadge tone="info">归属：全部历史待审核</StatusBadge>
            ) : activeRun ? (
              <StatusBadge tone="neutral">
                归属：{activeRun.createdAt.slice(5, 16).replace("T", " ")} · {summarizeRunDataSource(activeRun)}
              </StatusBadge>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={viewMode === "rapid" ? "default" : "outline"}
              onClick={() => setViewMode("rapid")}
            >
              极速 5 秒审图模式 ({filteredCandidates.length})
            </Button>
            <Button
              type="button"
              size="sm"
              variant={viewMode === "table" ? "default" : "outline"}
              onClick={() => setViewMode("table")}
            >
              列表模式 ({filteredCandidates.length})
            </Button>
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2.5 space-y-2">
          <div className="text-xs text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">
              入池 {poolSummary.total} 款
            </span>{" "}
            = 绿灯 {poolSummary.green} · 黄灯 {poolSummary.yellow} · 红灯 {poolSummary.red} · 无货源 {poolSummary.unmatched}
            {poolScope === "run" && activeRun && activeRun.progress.filteredOutCompetitors > 0 && (
              <span> · 另有 {activeRun.progress.filteredOutCompetitors} 款已被规则前置淘汰（未入池）</span>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-[var(--text-secondary)] mr-1">审核状态：</span>
              {(
                [
                  ["pending", `待审核 (${poolSummary.pending})`],
                  ["promoted", `已入选 (${poolSummary.promoted})`],
                  ["rejected", `已淘汰 (${poolSummary.rejected})`],
                  ["all", `全部 (${poolSummary.total})`],
                ] as const
              ).map(([mode, label]) => (
                <Button
                  key={mode}
                  type="button"
                  size="sm"
                  variant={reviewStatusFilter === mode ? "default" : "outline"}
                  onClick={() => {
                    setReviewStatusFilter(mode);
                    setRapidIndex(0);
                    setSelectedCandidateIds([]);
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-[var(--text-secondary)] mr-1">AI 评级与货源：</span>
              {(
                [
                  ["all", `全部 (${gradeSummary.total})`],
                  ["green", `绿灯推荐 (${gradeSummary.green})`],
                  ["yellow", `黄灯复核 (${gradeSummary.yellow})`],
                  ["red", `红灯拦截 (${gradeSummary.red})`],
                  ["unmatched", `无货源 (${gradeSummary.unmatched})`],
                  ["estimated", `含估算 (${gradeSummary.estimated})`],
                ] as const
              ).map(([mode, label]) => (
                <Button
                  key={mode}
                  type="button"
                  size="sm"
                  variant={gradeFilter === mode ? "default" : "outline"}
                  onClick={() => {
                    setGradeFilter(mode);
                    setRapidIndex(0);
                    setSelectedCandidateIds([]);
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
        </div>

        {filteredCandidates.length === 0 ? (
          <div className="py-8 text-center space-y-3">
            <p className="text-sm text-[var(--text-secondary)]">
              {loadingCandidates
                ? "正在加载候选商品…"
                : runCandidates.length > 0
                  ? `当前筛选条件下暂无商品（当前范围共有 ${runCandidates.length} 条入池记录）。`
                  : "当前范围暂无入池候选商品。"}
            </p>
            {runCandidates.length > 0 && (reviewStatusFilter !== "all" || gradeFilter !== "all") && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setReviewStatusFilter("all");
                  setGradeFilter("all");
                  setRapidIndex(0);
                  setSelectedCandidateIds([]);
                }}
              >
                查看全部候选 ({runCandidates.length})
              </Button>
            )}
          </div>
        ) : viewMode === "rapid" && currentRapidCandidate ? (
          <RapidCandidateCard
            key={currentRapidCandidate.candidateId}
            candidate={currentRapidCandidate}
            index={safeRapidIndex}
            total={filteredCandidates.length}
            draft={getDraftForCandidate(currentRapidCandidate)}
            busy={actingCandidateId === currentRapidCandidate.candidateId}
            onPrev={() => setRapidIndex((i) => Math.max(0, i - 1))}
            onNext={() => setRapidIndex((i) => Math.min(filteredCandidates.length - 1, i + 1))}
            onDraftChange={(next) =>
              setDraftEdits((prev) => ({ ...prev, [currentRapidCandidate.candidateId]: next }))
            }
            onSwitchSupplier={(supplierIndex) =>
              void updateCandidateField(currentRapidCandidate, { selectedSupplierIndex: supplierIndex })
            }
            onRecalculate={(draft) =>
              void updateCandidateField(currentRapidCandidate, {
                productCode: draft.productCode.trim() || undefined,
                competitorPriceUsd: Number(draft.competitorPriceUsd) || undefined,
                supplierPriceCny: Number(draft.supplierPriceCny) || undefined,
                shippingCostCny: Number.isFinite(Number(draft.shippingCostCny))
                  ? Number(draft.shippingCostCny)
                  : undefined,
                weightKg: Number(draft.weightKg) || undefined,
              })
            }
            onPromote={() => void promoteCandidate(currentRapidCandidate)}
            onReject={(reason) => void rejectCandidate(currentRapidCandidate, reason)}
            onWatchlist={() => void enrollWatchlist(currentRapidCandidate)}
            onReSource={() => void reSourceCandidate(currentRapidCandidate)}
            onRefreshPrice={() => void refreshCandidatePrice(currentRapidCandidate)}
            onQuickSavePrice={(priceUsd) =>
              void updateCandidateField(currentRapidCandidate, { competitorPriceUsd: priceUsd })
            }
            onBindManualSupplier={(payload) => void updateCandidateField(currentRapidCandidate, payload)}
          />
        ) : (
          <div className="space-y-3">
            {(selectedPendingCandidates.length > 0 || poolSummary.cleanupCandidatesCount > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  {selectedPendingCandidates.length > 0 ? (
                    <>
                      <span className="font-medium text-[var(--text-primary)]">
                        已选 {selectedPendingCandidates.length} 款待审核商品
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={batchActing}
                        onClick={() => void batchRejectCandidates(selectedPendingCandidates, "temporary")}
                      >
                        {batchActing ? "批量淘汰中..." : `批量淘汰已选 (${selectedPendingCandidates.length})`}
                      </Button>
                    </>
                  ) : (
                    <span className="text-[var(--text-secondary)]">
                      勾选待审核款式可批量淘汰，或直接一键清理红灯/无货源款
                    </span>
                  )}
                </div>
                {poolSummary.cleanupCandidatesCount > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={batchActing}
                    onClick={() => void batchRejectCandidates(cleanupPendingCandidates, "temporary")}
                  >
                    {batchActing
                      ? "批量清理中..."
                      : `一键淘汰红灯/无货源 (${poolSummary.cleanupCandidatesCount})`}
                  </Button>
                )}
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="py-2 pr-2 w-8">
                      <input
                        type="checkbox"
                        aria-label="全选当前列表待审核商品"
                        checked={allFilteredPendingSelected}
                        disabled={pendingFilteredCandidates.length === 0 || batchActing}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedCandidateIds(pendingFilteredCandidates.map((item) => item.candidateId));
                          } else {
                            setSelectedCandidateIds([]);
                          }
                        }}
                      />
                    </th>
                    <th className="py-2 pr-3">SHEIN 竞品</th>
                    <th className="py-2 pr-3">1688 货源</th>
                    <th className="py-2 pr-3">供货/运费/重量</th>
                    <th className="py-2 pr-3">当前方案 / 利润</th>
                    <th className="py-2 pr-3">漏斗评分 / 状态</th>
                    <th className="py-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredCandidates.map((item, idx) => {
                    const reviewBadge = formatReviewStatus(item.reviewStatus);
                    const isChecked = selectedCandidateIds.includes(item.candidateId);
                    return (
                      <tr key={item.candidateId}>
                        <td className="py-2.5 pr-2 align-top">
                          <input
                            type="checkbox"
                            aria-label={`选择 ${item.competitorTitle}`}
                            checked={isChecked}
                            disabled={item.reviewStatus !== "pending" || batchActing}
                            onChange={(e) => {
                              setSelectedCandidateIds((prev) =>
                                e.target.checked
                                  ? [...prev, item.candidateId]
                                  : prev.filter((id) => id !== item.candidateId),
                              );
                            }}
                          />
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="flex items-center gap-2">
                            <img
                              src={item.competitorImageUrl}
                              alt={item.competitorTitle}
                              referrerPolicy="no-referrer"
                              className="h-12 w-12 rounded object-cover border border-[var(--border)]"
                            />
                            <div className="max-w-xs">
                              <a
                                href={item.competitorProductUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="font-medium hover:underline line-clamp-2"
                              >
                                {item.competitorTitle}
                              </a>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                                <span>
                                  ${item.competitorPriceUsd} · 评论 {item.competitorReviewCount}
                                  {(item.competitorSalesText || (item.competitorSalesCount !== null && item.competitorSalesCount !== undefined))
                                    ? ` · 销量 ${item.competitorSalesText || item.competitorSalesCount}`
                                    : ""}
                                  {item.competitorListedAt ? ` · 上架 ${item.competitorListedAt.slice(0, 10)}` : ""}
                                  {" "}· {formatSourceLabel(item.sourceKeyword)}
                                </span>
                                {isEstimatedCompetitorPrice(item) && (
                                  <span title="市场分析榜单未返回美区售价，且暂未查到美区实时售价，利润按参考价估算">
                                    <StatusBadge tone="warning">参考价</StatusBadge>
                                  </span>
                                )}
                                {item.nicheMeta && (
                                  <StatusBadge tone="info">雷达：{item.nicheMeta.displayName}</StatusBadge>
                                )}
                                {(() => {
                                  const badge = formatRankSignal(item.rankSignal);
                                  return badge ? <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge> : null;
                                })()}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 pr-3">
                          {item.supplierProductUrl ? (
                            <div className="space-y-0.5">
                              <a
                                href={item.supplierProductUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-blue-700 hover:underline"
                              >
                                1688 #{item.supplierProductId}
                              </a>
                              <div className="text-[11px] text-[var(--text-secondary)]">
                                起批 {item.moq ?? "-"} ·{" "}
                                {item.coreSizeCoverage
                                  ? (item.coreSizeCoverage.total > 0
                                      ? `核心码 ${item.coreSizeCoverage.covered}/${item.coreSizeCoverage.total}`
                                      : "非尺码类目")
                                  : "核心码 -"}
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-0.5">
                              <StatusBadge tone="danger">无货源</StatusBadge>
                              <div className="text-[11px] text-[var(--text-secondary)]">
                                {item.sourcingError ?? "未匹配到可用货源"}
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 pr-3">
                          <div>
                            ¥{item.supplierPriceCny ?? "-"} + 运 ¥{item.shippingCostCny ?? "-"} · {item.weightKg ?? "-"}kg
                          </div>
                          {(item.weightEstimated || item.shippingEstimated) && (
                            <StatusBadge tone="warning" className="mt-0.5">
                              含估算值
                            </StatusBadge>
                          )}
                        </td>
                        <td className="py-2.5 pr-3">
                          {item.currentPricingPlan ? (() => {
                            const plan = item.currentPricingPlan;
                            const profitColor = plan.stressedProfitRate10Pct >= 0.1
                              ? "text-emerald-700"
                              : plan.competitorProfitRate >= 0.1
                                ? "text-amber-700"
                                : "text-rose-700";
                            const statusPill = plan.stressedProfitRate10Pct >= 0.1
                              ? { label: "抗核价", tone: "success" as const }
                              : plan.competitorProfitRate >= 0.1
                                ? { label: "擦边", tone: "warning" as const }
                                : { label: "低于保底", tone: "danger" as const };
                            return (
                              <div className="space-y-0.5 whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <span className={`font-semibold ${profitColor}`}>
                                    {plan.competitorProfitCny >= 0
                                      ? `赚 ¥${plan.competitorProfitCny.toFixed(1)}`
                                      : `亏 ¥${Math.abs(plan.competitorProfitCny).toFixed(1)}`}{" "}
                                    ({(plan.competitorProfitRate * 100).toFixed(1)}%)
                                  </span>
                                  <StatusBadge tone={statusPill.tone}>{statusPill.label}</StatusBadge>
                                </div>
                                <div className="text-[11px] text-[var(--text-secondary)]">
                                  {plan.planName} · 报 ${plan.quoteUsd.toFixed(2)} ({Math.round(plan.discountRate * 100)}%折 → 实卖 ${plan.effectivePriceUsd.toFixed(2)})
                                </div>
                                <div className={`text-[11px] ${plan.priceGapUsd >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
                                  {plan.priceGapUsd >= 0
                                    ? `比竞品低 $${plan.priceGapUsd.toFixed(2)}`
                                    : `高于竞品 $${Math.abs(plan.priceGapUsd).toFixed(2)}`}{" "}
                                  · 压价10%{" "}
                                  {plan.stressedProfitCny10Pct >= 0
                                    ? `赚 ¥${plan.stressedProfitCny10Pct.toFixed(1)}`
                                    : `亏 ¥${Math.abs(plan.stressedProfitCny10Pct).toFixed(1)}`}{" "}
                                  ({(plan.stressedProfitRate10Pct * 100).toFixed(1)}%)
                                </div>
                              </div>
                            );
                          })() : item.evaluation ? (
                            <div>
                              <span className={item.recommended ? "font-semibold text-emerald-700" : "text-rose-700"}>
                                {(item.evaluation.calculations.competitorMargin * 100).toFixed(1)}%
                              </span>
                              <span className="text-[var(--text-secondary)]">
                                {" "}· 建议 ${item.evaluation.calculations.suggestedSalePriceUsd.toFixed(2)}
                              </span>
                              {item.aiScoreDetail && (
                                <div className="text-[11px] text-[var(--text-secondary)]">
                                  压价10%毛利 {(item.aiScoreDetail.stressedMargin10Pct * 100).toFixed(1)}%
                                </div>
                              )}
                            </div>
                          ) : "-"}
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="flex flex-wrap items-center gap-1">
                            {(() => {
                              const decisionBadge = formatDecisionBadge(item.aiScoreDetail);
                              return decisionBadge ? (
                                <StatusBadge tone={decisionBadge.tone}>{decisionBadge.label}</StatusBadge>
                              ) : null;
                            })()}
                            <StatusBadge tone={reviewBadge.tone}>{reviewBadge.label}</StatusBadge>
                          </div>
                          {(() => {
                            const matchBadge = item.aiScoreDetail?.vlm.status === "completed"
                              ? formatMatchLevel(item.aiScoreDetail.vlm.matchLevel)
                              : null;
                            const sandbox = item.aiScoreDetail?.profitSandbox;
                            return (matchBadge || sandbox) ? (
                              <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
                                {matchBadge && <StatusBadge tone={matchBadge.tone}>{matchBadge.label}</StatusBadge>}
                                {sandbox && (
                                  <span className="text-[var(--text-secondary)]">
                                    {sandbox.bestForwarderName} · 含退货净利 {sandbox.returnAdjustedNetMarginPct}% · 压测 {sandbox.profitableCells3x3}/{sandbox.totalCells3x3}
                                  </span>
                                )}
                              </div>
                            ) : null;
                          })()}
                          {(() => {
                            const basicFailed = item.evaluation?.recommendation.failedChecks ?? [];
                            const hardFailed = item.aiScoreDetail?.gateFailures ?? [];
                            const visibleHardFailed = basicFailed.length > 0
                              ? hardFailed.filter((code) => code !== "GATE_MARGIN")
                              : hardFailed;
                            const rejectLabel = item.reviewStatus === "rejected" && item.rejectionReason
                              ? (REJECTION_REASON_LABELS[item.rejectionReason as RejectionReason] ?? item.rejectionReason)
                              : null;
                            if (basicFailed.length === 0 && visibleHardFailed.length === 0 && !rejectLabel) return null;
                            return (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {basicFailed.map((code) => (
                                  <StatusBadge key={code} tone="danger">{EVALUATION_GATE_LABELS[code]}</StatusBadge>
                                ))}
                                {visibleHardFailed.map((code) => (
                                  <StatusBadge key={code} tone="danger">{HARD_GATE_LABELS[code] ?? code}</StatusBadge>
                                ))}
                                {rejectLabel && (
                                  <StatusBadge tone="neutral">淘汰：{rejectLabel}</StatusBadge>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td className="py-2.5 text-right space-x-1.5 whitespace-nowrap">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setRapidIndex(idx);
                              setViewMode("rapid");
                            }}
                          >
                            详情
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={actingCandidateId === item.candidateId}
                            onClick={() => void enrollWatchlist(item)}
                          >
                            加入雷达盯盘
                          </Button>
                          {item.reviewStatus === "pending" && (
                            <>
                              {!item.supplierProductUrl && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={actingCandidateId === item.candidateId}
                                  onClick={() => void reSourceCandidate(item)}
                                >
                                  重新图搜
                                </Button>
                              )}
                              {item.supplierProductUrl && (
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={actingCandidateId === item.candidateId}
                                  onClick={() => void promoteCandidate(item)}
                                >
                                  入选
                                </Button>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={actingCandidateId === item.candidateId}
                                onClick={() => void rejectCandidate(item, "temporary")}
                              >
                                淘汰
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={actingCandidateId === item.candidateId}
                                onClick={() => void rejectCandidate(item, "craft_unsupported")}
                                title="侵权 / 工艺不支持 / 非目标鞋型：180 天长冷却"
                              >
                                拉黑180天
                              </Button>
                            </>
                          )}
                          {item.reviewStatus === "promoted" && (
                            <Link href="/selections" className="text-emerald-700 underline">
                              查看入选记录
                            </Link>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}



function RapidCandidateCard({
  candidate,
  index,
  total,
  draft,
  busy,
  onPrev,
  onNext,
  onDraftChange,
  onSwitchSupplier,
  onRecalculate,
  onPromote,
  onReject,
  onWatchlist,
  onReSource,
  onRefreshPrice,
  onQuickSavePrice,
  onBindManualSupplier,
}: {
  candidate: AutoSelectionCandidateRecord;
  index: number;
  total: number;
  draft: {
    productCode: string;
    competitorPriceUsd: string;
    supplierPriceCny: string;
    shippingCostCny: string;
    weightKg: string;
  };
  busy: boolean;
  onPrev: () => void;
  onNext: () => void;
  onDraftChange: (next: {
    productCode: string;
    competitorPriceUsd: string;
    supplierPriceCny: string;
    shippingCostCny: string;
    weightKg: string;
  }) => void;
  onSwitchSupplier: (supplierIndex: number) => void;
  onRecalculate: (draft: {
    productCode: string;
    competitorPriceUsd: string;
    supplierPriceCny: string;
    shippingCostCny: string;
    weightKg: string;
  }) => void;
  onPromote: () => void;
  onReject: (reason?: RejectionReason) => void;
  onWatchlist: () => void;
  onReSource: () => void;
  onRefreshPrice: () => void;
  onQuickSavePrice: (priceUsd: number) => void;
  onBindManualSupplier: (payload: {
    supplierProductUrl: string;
    supplierPriceCny: number;
    shippingCostCny?: number;
    weightKg?: number;
  }) => void;
}) {
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [editingPrice, setEditingPrice] = useState(false);
  const [quickPriceInput, setQuickPriceInput] = useState(String(candidate.competitorPriceUsd));
  const [manual1688Url, setManual1688Url] = useState("");
  const [manualPriceCny, setManualPriceCny] = useState("");
  const [manualShippingCny, setManualShippingCny] = useState("5");
  const [manualWeightKg, setManualWeightKg] = useState("");
  const activeMatch = candidate.supplierMatches[candidate.selectedSupplierIndex];
  const calc = candidate.evaluation?.calculations;
  const signalBadge = formatRankSignal(candidate.rankSignal);
  const scoreDetail = candidate.aiScoreDetail ?? null;
  const decisionBadge = formatDecisionBadge(scoreDetail);
  const reviewBadge = formatReviewStatus(candidate.reviewStatus);
  const matchBadge = scoreDetail?.vlm.status === "completed"
    ? formatMatchLevel(scoreDetail.vlm.matchLevel)
    : null;
  const hasEstimatedValues =
    candidate.weightEstimated || candidate.shippingEstimated || isEstimatedCompetitorPrice(candidate);

  return (
    <div className="space-y-4 rounded-lg border border-[var(--border)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
          <span className="font-semibold text-[var(--text-primary)]">
            第 {index + 1} / {total} 款
          </span>
          <span>· 来源：{formatSourceLabel(candidate.sourceKeyword)}</span>
          {candidate.nicheMeta && (
            <StatusBadge tone="info">
              雷达方向：{candidate.nicheMeta.displayName}
              {typeof candidate.nicheMeta.nicheOpportunityScore === "number"
                ? ` (${candidate.nicheMeta.nicheOpportunityScore.toFixed(0)}分)`
                : ""}
            </StatusBadge>
          )}
          {decisionBadge && <StatusBadge tone={decisionBadge.tone}>{decisionBadge.label}</StatusBadge>}
          <StatusBadge tone={reviewBadge.tone}>{reviewBadge.label}</StatusBadge>
          {signalBadge && <StatusBadge tone={signalBadge.tone}>{signalBadge.label}</StatusBadge>}
          <span>· 快捷键：A 入选 / D 淘汰 / ← → 翻页</span>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={onPrev} disabled={index <= 0}>
            上一款 (←)
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={onNext} disabled={index >= total - 1}>
            下一款 (→)
          </Button>
        </div>
      </div>

      {/* 3 个核心快速决策结论 */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs space-y-1">
          <div className="text-[11px] text-[var(--text-secondary)]">同款与风险</div>
          <div className="flex flex-wrap items-center gap-1.5">
            {!activeMatch ? (
              <StatusBadge tone="danger">未匹配 1688 货源</StatusBadge>
            ) : matchBadge ? (
              <StatusBadge tone={matchBadge.tone}>{matchBadge.label}</StatusBadge>
            ) : (
              <StatusBadge tone="neutral">VLM 未复检</StatusBadge>
            )}
            {scoreDetail?.vlm.ipRisk && scoreDetail.vlm.ipRisk !== "none" && (
              <StatusBadge tone={scoreDetail.vlm.ipRisk === "high" ? "danger" : "warning"}>
                侵权风险：{scoreDetail.vlm.ipRiskNote || scoreDetail.vlm.ipRisk}
              </StatusBadge>
            )}
            {scoreDetail && scoreDetail.gateFailures.length > 0 && (
              <StatusBadge tone="danger">
                门控未过 {scoreDetail.gateFailures.length} 项
              </StatusBadge>
            )}
          </div>
          {!activeMatch && candidate.sourcingError && (
            <div className="truncate text-[11px] text-[var(--text-secondary)]" title={candidate.sourcingError}>
              {candidate.sourcingError}
            </div>
          )}
        </div>

        <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs space-y-1">
          <div className="text-[11px] text-[var(--text-secondary)]">
            按竞品价利润 (${candidate.competitorPriceUsd.toFixed(2)})
          </div>
          {candidate.currentPricingPlan ? (() => {
            const plan = candidate.currentPricingPlan;
            const profitColor = plan.stressedProfitRate10Pct >= 0.1
              ? "text-emerald-700"
              : plan.competitorProfitRate >= 0.1
                ? "text-amber-700"
                : "text-rose-700";
            return (
              <div>
                <div className={`text-sm font-semibold ${profitColor}`}>
                  {plan.competitorProfitCny >= 0
                    ? `赚 ¥${plan.competitorProfitCny.toFixed(1)}`
                    : `亏 ¥${Math.abs(plan.competitorProfitCny).toFixed(1)}`}{" "}
                  ({(plan.competitorProfitRate * 100).toFixed(1)}%)
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  压价10%{" "}
                  {plan.stressedProfitCny10Pct >= 0
                    ? `赚 ¥${plan.stressedProfitCny10Pct.toFixed(1)}`
                    : `亏 ¥${Math.abs(plan.stressedProfitCny10Pct).toFixed(1)}`}{" "}
                  ({(plan.stressedProfitRate10Pct * 100).toFixed(1)}%)
                </div>
              </div>
            );
          })() : calc ? (
            <div>
              <div className={`text-sm font-semibold ${candidate.recommended ? "text-emerald-700" : "text-rose-700"}`}>
                {(calc.competitorMargin * 100).toFixed(1)}%
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                建议售价 ${calc.suggestedSalePriceUsd.toFixed(2)}
              </div>
            </div>
          ) : (
            <div className="text-sm font-medium text-[var(--text-secondary)]">-</div>
          )}
        </div>

        <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs space-y-1">
          <div className="text-[11px] text-[var(--text-secondary)]">供应链门槛</div>
          {activeMatch ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-[var(--text-primary)]">
                起批 {activeMatch.moq ?? "未知"} · 核心码 {activeMatch.coreSizeCoverage.covered}/{activeMatch.coreSizeCoverage.total}
              </span>
              {hasEstimatedValues && <StatusBadge tone="warning">含估算值</StatusBadge>}
            </div>
          ) : (
            <div className="font-medium text-[var(--text-secondary)]">无可用货源</div>
          )}
          {activeMatch && activeMatch.coreSizeCoverage.missingSizes.length > 0 && (
            <div className="text-[11px] text-rose-700">
              缺码：{activeMatch.coreSizeCoverage.missingSizes.join(", ")}
            </div>
          )}
        </div>
      </div>

      {(() => {
        const rejectionLabel = candidate.reviewStatus === "rejected" && candidate.rejectionReason
          ? (REJECTION_REASON_LABELS[candidate.rejectionReason as RejectionReason] ?? candidate.rejectionReason)
          : null;
        if (!candidate.evaluation && !scoreDetail && !rejectionLabel) return null;
        const checklist = buildCandidateGateChecklist(candidate);
        const passedCount = checklist.items.filter((item) => item.status === "pass").length;
        const failedCount = checklist.items.filter((item) => item.status === "fail").length;
        return (
          <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2.5 text-xs space-y-1.5">
            {checklist.items.length > 0 && (
              <>
                <div className={`font-medium ${failedCount === 0 ? "text-emerald-700" : "text-rose-700"}`}>
                  {failedCount === 0
                    ? `全部门控检查（${passedCount}/${checklist.items.length} 通过）`
                    : `全部门控检查（${passedCount}/${checklist.items.length} 通过 · 未过 ${failedCount} 项：${checklist.failedSummaries.join("、")}）`}
                </div>
                <div className="grid grid-cols-1 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-2 lg:grid-cols-3">
                  {checklist.items.map((item) => (
                    <div
                      key={item.key}
                      className={
                        item.status === "pass"
                          ? "text-emerald-700"
                          : item.status === "fail"
                            ? "text-rose-700 font-medium"
                            : "text-[var(--text-secondary)]"
                      }
                    >
                      {item.status === "pass" ? "✓" : item.status === "fail" ? "✗" : "–"} {item.label}
                    </div>
                  ))}
                </div>
              </>
            )}
            {scoreDetail && scoreDetail.deductions.length > 0 && (
              <div className={`text-[11px] ${scoreDetail.decision === "red" ? "text-rose-700" : "text-amber-800"}`}>
                未推荐/扣分原因：{scoreDetail.deductions.join("；")}
              </div>
            )}
            {rejectionLabel && (
              <div className="text-[11px] font-medium text-rose-700">
                人工淘汰原因：{rejectionLabel}
              </div>
            )}
          </div>
        );
      })()}

      {/* 双图并排对比置顶 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* 左侧：SHEIN 对标竞品 */}
        <div className="rounded-md border border-[var(--border)] p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-secondary)]">SHEIN US 对标竞品</span>
            <div className="flex items-center gap-1.5">
              {candidate.aiScoreDetail?.gateFailures?.includes("GATE_PRICE_ANOMALY_REVIEW_REQUIRED") && (
                <span title="抓回的售价远高于同鞋型主流价格带或存在页面风控波动迹象，建议点击重新抓价或手动修正实际美区售价">
                  <StatusBadge tone="danger">疑似异常价</StatusBadge>
                </span>
              )}
              {isEstimatedCompetitorPrice(candidate) && (
                <span title="市场分析榜单未返回美区售价，且暂未查到美区实时售价，利润按参考价估算">
                  <StatusBadge tone="warning">参考价</StatusBadge>
                </span>
              )}
              <StatusBadge tone="neutral">
                ${candidate.competitorPriceUsd.toFixed(2)} · 评论 {candidate.competitorReviewCount}
                {(candidate.competitorSalesText || (candidate.competitorSalesCount !== null && candidate.competitorSalesCount !== undefined))
                  ? ` · 销量 ${candidate.competitorSalesText || candidate.competitorSalesCount}`
                  : ""}
                {candidate.competitorListedAt ? ` · 上架 ${candidate.competitorListedAt.slice(0, 10)}` : ""}
              </StatusBadge>
            </div>
          </div>
          <div className="flex gap-3">
            <img
              src={candidate.competitorImageUrl}
              alt={candidate.competitorTitle}
              referrerPolicy="no-referrer"
              className="h-52 w-44 shrink-0 rounded-md object-cover border border-[var(--border)]"
            />
            <div className="min-w-0 flex-1 space-y-2 text-xs">
              <a
                href={candidate.competitorProductUrl}
                target="_blank"
                rel="noreferrer"
                className="block font-medium text-sm text-[var(--text-primary)] hover:underline line-clamp-3"
              >
                {candidate.competitorTitle}
              </a>
              <div className="text-[var(--text-secondary)]">SHEIN 商品 ID：{candidate.competitorProductId}</div>
              {candidate.reviewStatus !== "promoted" && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {editingPrice ? (
                    <>
                      <span className="text-[var(--text-secondary)]">$</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        value={quickPriceInput}
                        onChange={(e) => setQuickPriceInput(e.target.value)}
                        disabled={busy}
                        aria-label="实际美区售价"
                        className="h-7 w-24 rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                      />
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={busy || !(Number(quickPriceInput) > 0)}
                        onClick={() => {
                          const parsed = Number(quickPriceInput);
                          if (!(parsed > 0)) return;
                          setEditingPrice(false);
                          onQuickSavePrice(parsed);
                        }}
                      >
                        保存重算
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                          setQuickPriceInput(String(candidate.competitorPriceUsd));
                          setEditingPrice(false);
                        }}
                      >
                        取消
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setQuickPriceInput(String(candidate.competitorPriceUsd));
                          setEditingPrice(true);
                        }}
                      >
                        改价
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={onRefreshPrice}
                      >
                        重新抓价
                      </Button>
                    </>
                  )}
                </div>
              )}
              {calc && candidate.currentPricingPlan && (
                <div className="rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-2 text-[11px] space-y-1">
                  <div className="font-medium text-[var(--text-primary)]">
                    {candidate.currentPricingPlan.planName} · 报 ${candidate.currentPricingPlan.quoteUsd.toFixed(2)} ({Math.round(candidate.currentPricingPlan.discountRate * 100)}%折 → 实卖 ${candidate.currentPricingPlan.effectivePriceUsd.toFixed(2)})
                  </div>
                  <div className={candidate.currentPricingPlan.priceGapUsd >= 0 ? "text-emerald-700" : "text-rose-700"}>
                    {candidate.currentPricingPlan.priceGapUsd >= 0
                      ? `折后低于竞品 $${candidate.currentPricingPlan.priceGapUsd.toFixed(2)}`
                      : `折后高于竞品 $${Math.abs(candidate.currentPricingPlan.priceGapUsd).toFixed(2)}`}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 右侧：1688 匹配货源 */}
        <div className="rounded-md border border-[var(--border)] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-secondary)]">1688 匹配货源</span>
            {candidate.supplierMatches.length > 0 && (
              <select
                value={candidate.selectedSupplierIndex}
                onChange={(e) => onSwitchSupplier(Number(e.target.value))}
                disabled={busy || candidate.reviewStatus === "promoted"}
                className="h-7 max-w-xs rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
              >
                {candidate.supplierMatches.map((m, idx) => (
                  <option key={m.productId} value={idx}>
                    #{idx + 1} ¥{m.supplierPriceCny} · 起批{m.moq ?? "?"} · {m.coreSizeCoverage.total > 0 ? `核心码${m.coreSizeCoverage.covered}/${m.coreSizeCoverage.total}` : "非尺码类目"} ({m.title.slice(0, 18)})
                  </option>
                ))}
              </select>
            )}
          </div>

          {activeMatch ? (
            <div className="flex gap-3">
              {activeMatch.mainImageUrl ? (
                <img
                  src={activeMatch.mainImageUrl}
                  alt={activeMatch.title}
                  referrerPolicy="no-referrer"
                  className="h-52 w-44 shrink-0 rounded-md object-cover border border-[var(--border)]"
                />
              ) : (
                <div className="flex h-52 w-44 shrink-0 items-center justify-center rounded-md border border-[var(--border)] text-xs text-[var(--text-secondary)]">
                  无主图
                </div>
              )}
              <div className="min-w-0 flex-1 space-y-2 text-xs">
                <a
                  href={activeMatch.canonicalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="block font-medium text-sm text-blue-700 hover:underline line-clamp-3"
                >
                  {activeMatch.title}
                </a>
                <div className="font-medium text-[var(--text-primary)]">
                  供货 ¥{activeMatch.supplierPriceCny} + 运 ¥{candidate.shippingCostCny ?? "-"} · {candidate.weightKg ?? "-"}kg
                  {candidate.category === "women_bags" && activeMatch.packageDimensionsCm && (
                    <> · 包装 {activeMatch.packageDimensionsCm.length} × {activeMatch.packageDimensionsCm.width} × {activeMatch.packageDimensionsCm.height} cm</>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <StatusBadge tone="neutral">起批 {activeMatch.moq ?? "未知"}</StatusBadge>
                  {activeMatch.coreSizeCoverage.total > 0 ? (
                    <StatusBadge tone="neutral">
                      核心码 {activeMatch.coreSizeCoverage.covered}/{activeMatch.coreSizeCoverage.total}
                      {activeMatch.coreSizeCoverage.missingSizes.length > 0
                        ? ` (缺 ${activeMatch.coreSizeCoverage.missingSizes.join(",")})`
                        : ""}
                    </StatusBadge>
                  ) : (
                    <StatusBadge tone="neutral">非尺码类目</StatusBadge>
                  )}
                  {activeMatch.salesHint && <StatusBadge tone="info">{activeMatch.salesHint}</StatusBadge>}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  货号：{draft.productCode || activeMatch.productId}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3 py-3 text-xs">
              <div className="text-center text-[var(--text-secondary)]">
                {candidate.sourcingError ?? "尚未匹配到 1688 货源"}
              </div>
              {candidate.reviewStatus !== "promoted" && (
                <div className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[var(--text-primary)]">异常款局部恢复</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={onReSource}
                    >
                      {busy ? "重新图搜中..." : "一键重新图搜 1688"}
                    </Button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                    <input
                      type="url"
                      placeholder="粘贴 1688 链接 (https://detail.1688.com/offer/...)"
                      value={manual1688Url}
                      onChange={(e) => setManual1688Url(e.target.value)}
                      className="h-8 rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs sm:col-span-2"
                    />
                    <input
                      type="number"
                      step="0.1"
                      placeholder="供货价 ¥"
                      value={manualPriceCny}
                      onChange={(e) => setManualPriceCny(e.target.value)}
                      className="h-8 rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                    />
                    <div className="flex gap-1">
                      <input
                        type="number"
                        step="0.01"
                        placeholder="重量 kg(可选)"
                        value={manualWeightKg}
                        onChange={(e) => setManualWeightKg(e.target.value)}
                        className="h-8 w-full rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                      />
                      <input
                        type="number"
                        step="0.5"
                        placeholder="运费 ¥"
                        value={manualShippingCny}
                        onChange={(e) => setManualShippingCny(e.target.value)}
                        className="h-8 w-20 rounded border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || !manual1688Url.trim() || !(Number(manualPriceCny) > 0)}
                      onClick={() =>
                        onBindManualSupplier({
                          supplierProductUrl: manual1688Url.trim(),
                          supplierPriceCny: Number(manualPriceCny),
                          ...(Number.isFinite(Number(manualShippingCny)) && Number(manualShippingCny) >= 0
                            ? { shippingCostCny: Number(manualShippingCny) }
                            : {}),
                          ...(Number(manualWeightKg) > 0 ? { weightKg: Number(manualWeightKg) } : {}),
                        })
                      }
                    >
                      绑定 1688 链接并重算毛利
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 折叠区：评分明细、利润压测与手动调价 */}
      <div className="rounded-md border border-[var(--border)]">
        <button
          type="button"
          onClick={() => setDetailsExpanded((v) => !v)}
          className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-[var(--bg-subtle)]"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[var(--text-primary)]">评分压测与成本调价</span>
            {scoreDetail && (
              <span className="text-[var(--text-secondary)]">
                四维 {scoreDetail.totalScore} 分
                {scoreDetail.profitSandbox ? ` · 3×3 压测 ${scoreDetail.profitSandbox.profitableCells3x3}/${scoreDetail.profitSandbox.totalCells3x3}` : ""}
              </span>
            )}
            {hasEstimatedValues && (
              <StatusBadge tone="warning">含估算值建议核对</StatusBadge>
            )}
          </div>
          <span className="text-[var(--text-secondary)]">
            {detailsExpanded ? "收起详情" : "展开评分压测与调价"}
          </span>
        </button>

        {detailsExpanded && (
          <div className="space-y-3 border-t border-[var(--border)] p-3 text-xs">
            {(candidate.weightEstimated || candidate.shippingEstimated) && (
              <div className="rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-amber-900">
                注意：
                {candidate.weightEstimated
                  ? (candidate.category === "women_shoes"
                      ? `1688 详情未提供件重尺，当前重量（${candidate.weightKg}kg）按鞋型（${candidate.shoeType ?? "other"}）自动估算；`
                      : `1688 详情未提供件重尺，当前重量（${candidate.weightKg}kg）按品类策略包默认规则估算；`)
                  : ""}
                {candidate.shippingEstimated
                  ? `国内运费未明确标明，按默认 ${candidate.shippingCostCny ?? 5} 元估算；`
                  : ""}
                入选前请人工核对。
              </div>
            )}

            {scoreDetail && (
              <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[var(--text-primary)]">
                      四维量化分：市场 {scoreDetail.dimensions.market}/30 · 抗核价 {scoreDetail.dimensions.price}/25 · 供应链 {scoreDetail.dimensions.supply}/20 · 视觉 {scoreDetail.dimensions.vlm}/25
                    </span>
                    <span className="text-[var(--text-secondary)]">
                      · 压价10%毛利 {(scoreDetail.stressedMargin10Pct * 100).toFixed(1)}%
                    </span>
                    {scoreDetail.largeSizesCovered.length > 0 && (
                      <StatusBadge tone="info">大码覆盖 {scoreDetail.largeSizesCovered.join("/")}</StatusBadge>
                    )}
                  </div>
                  {scoreDetail.gateFailures.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {scoreDetail.gateFailures.map((code) => (
                        <StatusBadge key={code} tone="danger">{HARD_GATE_LABELS[code] ?? code}</StatusBadge>
                      ))}
                    </div>
                  )}
                </div>
                {scoreDetail.deductions.length > 0 && (
                  <div className="text-amber-800">
                    扣分/风险提示：{scoreDetail.deductions.join("；")}
                  </div>
                )}
                {scoreDetail.profitSandbox && (
                  <div className="flex flex-wrap items-center gap-2 rounded border border-[var(--border)] bg-[var(--bg-card)] px-2.5 py-1.5">
                    <StatusBadge tone={scoreDetail.profitSandbox.returnAdjustedNetMarginPct >= 15 ? "success" : "warning"}>
                      最优货代：{scoreDetail.profitSandbox.bestForwarderName}
                    </StatusBadge>
                    <span className="text-[var(--text-primary)]">
                      含 {Math.round(scoreDetail.profitSandbox.returnBufferRate * 100)}% 退货损耗净利 ${scoreDetail.profitSandbox.returnAdjustedNetProfitUsd.toFixed(2)}（{scoreDetail.profitSandbox.returnAdjustedNetMarginPct}%）
                    </span>
                    <span className="text-[var(--text-secondary)]">
                      · 3×3 售价/退货压测 {scoreDetail.profitSandbox.profitableCells3x3}/{scoreDetail.profitSandbox.totalCells3x3} 档盈利（对比 {scoreDetail.profitSandbox.forwarderCount} 家货代）
                    </span>
                  </div>
                )}
                {scoreDetail.vlm.status === "completed" && (
                  <div className="rounded border border-[var(--border)] bg-[var(--bg-card)] p-2 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {matchBadge && (
                        <StatusBadge tone={matchBadge.tone}>同款校验：{matchBadge.label}</StatusBadge>
                      )}
                      <StatusBadge
                        tone={
                          scoreDetail.vlm.diffDirection === "upgrade"
                            ? "success"
                            : scoreDetail.vlm.diffDirection === "downgrade"
                              ? "danger"
                              : "neutral"
                        }
                      >
                        VLM 对比：{formatDiffDirection(scoreDetail.vlm.diffDirection)}
                      </StatusBadge>
                      {scoreDetail.vlm.ipRisk && scoreDetail.vlm.ipRisk !== "none" && (
                        <StatusBadge tone={scoreDetail.vlm.ipRisk === "high" ? "danger" : "warning"}>
                          侵权风险：{scoreDetail.vlm.ipRiskNote || scoreDetail.vlm.ipRisk}
                        </StatusBadge>
                      )}
                      {scoreDetail.vlm.summary && (
                        <span className="text-[var(--text-primary)]">{scoreDetail.vlm.summary}</span>
                      )}
                    </div>
                    {scoreDetail.vlm.matchNote && (
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        同款判定说明：{scoreDetail.vlm.matchNote}
                      </div>
                    )}
                    {scoreDetail.vlm.diffPoints && scoreDetail.vlm.diffPoints.length > 0 && (
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        视觉差异：{scoreDetail.vlm.diffPoints.join(" | ")}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {calc && candidate.currentPricingPlan && (
              <div className="rounded border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5 flex flex-wrap items-center gap-x-6 gap-y-1">
                <span>总成本：<strong>¥{calc.totalCostCny.toFixed(2)}</strong></span>
                <span>供货利润：<strong>¥{candidate.currentPricingPlan.profitCny.toFixed(2)} (+{(candidate.currentPricingPlan.profitRate * 100).toFixed(1)}%)</strong></span>
                <span>PP 码保本价：<strong>${candidate.currentPricingPlan.ppCodePriceUsd.toFixed(2)}</strong></span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              <label className="space-y-0.5">
                <span className="text-[11px] text-[var(--text-secondary)]">对标竞品售价 ($)</span>
                <input
                  type="number"
                  step="0.5"
                  value={draft.competitorPriceUsd}
                  onChange={(e) => onDraftChange({ ...draft, competitorPriceUsd: e.target.value })}
                  disabled={candidate.reviewStatus === "promoted"}
                  className="h-8 w-full rounded border border-[var(--border)] px-2 text-xs"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[11px] text-[var(--text-secondary)]">货号</span>
                <input
                  value={draft.productCode}
                  onChange={(e) => onDraftChange({ ...draft, productCode: e.target.value })}
                  disabled={candidate.reviewStatus === "promoted"}
                  className="h-8 w-full rounded border border-[var(--border)] px-2 text-xs"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[11px] text-[var(--text-secondary)]">供货价 (CNY)</span>
                <input
                  type="number"
                  step="0.01"
                  value={draft.supplierPriceCny}
                  onChange={(e) => onDraftChange({ ...draft, supplierPriceCny: e.target.value })}
                  disabled={candidate.reviewStatus === "promoted"}
                  className="h-8 w-full rounded border border-[var(--border)] px-2 text-xs"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[11px] text-[var(--text-secondary)]">
                  国内运费 (CNY){candidate.shippingEstimated ? " · 估算" : ""}
                </span>
                <input
                  type="number"
                  step="0.5"
                  value={draft.shippingCostCny}
                  onChange={(e) => onDraftChange({ ...draft, shippingCostCny: e.target.value })}
                  disabled={candidate.reviewStatus === "promoted"}
                  className="h-8 w-full rounded border border-[var(--border)] px-2 text-xs"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[11px] text-[var(--text-secondary)]">
                  {candidate.category === "women_bags" ? "计费重量 (kg)" : "重量 (kg)"}
                  {candidate.weightEstimated ? " · 估算" : ""}
                </span>
                <input
                  type="number"
                  step="0.01"
                  value={draft.weightKg}
                  onChange={(e) => onDraftChange({ ...draft, weightKg: e.target.value })}
                  disabled={candidate.reviewStatus === "promoted"}
                  className="h-8 w-full rounded border border-[var(--border)] px-2 text-xs"
                />
              </label>
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-3">
        <div className="text-xs text-[var(--text-secondary)]">
          当前状态：
          <strong className="text-[var(--text-primary)]">{reviewBadge.label}</strong>
          {candidate.supplierMatches.length > 1 && ` · 将自动携带其余 ${Math.min(10, candidate.supplierMatches.length - 1)} 个备用 1688 链接`}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {candidate.reviewStatus === "promoted" ? (
            <Link
              href="/selections"
              className="inline-flex h-9 items-center rounded-md bg-emerald-700 px-4 text-sm font-medium text-white hover:bg-emerald-800"
            >
              已入选并触发采集 · 查看已入选商品
            </Link>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onWatchlist}
              >
                加入雷达盯盘
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy || !activeMatch}
                onClick={() => onRecalculate(draft)}
              >
                重算毛利
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy || candidate.reviewStatus === "rejected"}
                onClick={() => onReject("temporary")}
              >
                淘汰 30天 (D)
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy || candidate.reviewStatus === "rejected"}
                onClick={() => onReject("craft_unsupported")}
                title="侵权风险 / 工艺不支持 / 非目标鞋型"
              >
                长周期拉黑 180天
              </Button>
              <Button
                type="button"
                disabled={busy || !activeMatch}
                onClick={onPromote}
              >
                确认入选并采集 (A)
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
