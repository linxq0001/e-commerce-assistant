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
  CandidateScoreBreakdown,
  HardGateCode,
  PlatformDiscoveryChannel,
  RejectionReason,
} from "@/lib/auto-selection-types";
import type { ForwarderDirectory } from "@/lib/product-selection-types";
import type { ManagedStore } from "@/lib/store-service-client";

interface AutoSelectionWorkspaceProps {
  initialData: {
    available: boolean;
    keywords: AutoSelectionKeywordsOverview;
    runs: AutoSelectionRunRecord[];
    candidates: AutoSelectionCandidateRecord[];
  };
  forwarders: ForwarderDirectory | null;
  stores: ManagedStore[];
}

type DiscoveryTrackMode = "platform_channels" | "keyword_search" | "trending" | "csv_import";
type KeywordSourceMode = "latest" | "csv" | "manual";
type CandidateFilterMode = "all" | "green" | "yellow" | "red" | "pending" | "estimated";
type ReviewViewMode = "rapid" | "table";

const HARD_GATE_LABELS: Record<HardGateCode, string> = {
  GATE_MARGIN: "毛利/采价不达标",
  GATE_PRICE_RESILIENCE: "抗核价缓冲不足",
  GATE_MOQ: "起批量超限",
  GATE_SIZE_GAP: "齐码率不足",
  GATE_OFF_SEASON: "反季款拦截",
  GATE_IP_RISK: "疑似侵权",
  GATE_VISUAL_QUALITY: "视觉质感差",
};

function formatDecisionBadge(detail?: CandidateScoreBreakdown | null): {
  label: string;
  tone: "success" | "warning" | "danger";
} | null {
  if (!detail) return null;
  if (detail.decision === "green") return { label: `绿灯 ${detail.totalScore}分`, tone: "success" };
  if (detail.decision === "yellow") return { label: `黄灯 ${detail.totalScore}分`, tone: "warning" };
  return { label: `红灯 ${detail.totalScore}分`, tone: "danger" };
}

function formatDiffDirection(dir?: "upgrade" | "neutral" | "downgrade"): string {
  if (dir === "upgrade") return "正向平替/微创新";
  if (dir === "downgrade") return "负向降级";
  return "中性平替";
}

const PLATFORM_CHANNEL_OPTIONS: Array<{
  id: PlatformDiscoveryChannel;
  label: string;
  description: string;
}> = [
  { id: "new_arrivals", label: "平台新品", description: "us.shein.com 最新上架女鞋，自动翻页" },
  { id: "promotions", label: "平台促销品", description: "us.shein.com 折扣/活动促销款，自动翻页" },
  { id: "bestsellers", label: "平台热销品", description: "us.shein.com 实时热销女鞋，自动翻页" },
];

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

export function AutoSelectionWorkspace({
  initialData,
  forwarders,
  stores,
}: AutoSelectionWorkspaceProps) {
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
  const [sort, setSort] = useState<"newest" | "recommend">("newest");
  const [maxReviewCount, setMaxReviewCount] = useState(50);
  const [minPriceUsd, setMinPriceUsd] = useState(10);
  const [maxPriceUsd, setMaxPriceUsd] = useState(45);
  const [maxCompetitors, setMaxCompetitors] = useState(30);
  const [perKeywordLimit, setPerKeywordLimit] = useState(25);
  const [imageSearchLimit, setImageSearchLimit] = useState(5);
  const [maxMoq, setMaxMoq] = useState(2);
  const [minCoreSizesCovered, setMinCoreSizesCovered] = useState(4);
  const [forwarderId, setForwarderId] = useState("");
  const [scheduleEnabled, setScheduleEnabled] = useState(false);

  // 状态与提示
  const [refreshingKeywords, setRefreshingKeywords] = useState(false);
  const [startingRun, setStartingRun] = useState(false);
  const [verifyingAuth, setVerifyingAuth] = useState(false);
  const [actingCandidateId, setActingCandidateId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  // 审核区状态
  const [filterMode, setFilterMode] = useState<CandidateFilterMode>("pending");
  const [viewMode, setViewMode] = useState<ReviewViewMode>("rapid");
  const [rapidIndex, setRapidIndex] = useState(0);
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

  const loadCandidatesForRun = useCallback(async (runId?: string) => {
    const query = new URLSearchParams({ limit: "100" });
    if (runId) query.set("runId", runId);
    const res = await fetch(`/api/selection/auto/candidates?${query.toString()}`, { cache: "no-store" });
    if (res.ok) {
      const data = await res.json() as { items?: AutoSelectionCandidateRecord[] };
      setCandidates(Array.isArray(data.items) ? data.items : []);
    }
  }, []);

  const refreshRunsAndCandidates = useCallback(async (focusRunId?: string) => {
    const runsRes = await fetch("/api/selection/auto/runs?limit=15", { cache: "no-store" });
    if (runsRes.ok) {
      const runsBody = await runsRes.json() as { items?: AutoSelectionRunRecord[] };
      const list = Array.isArray(runsBody.items) ? runsBody.items : [];
      setRuns(list);
      const targetId = focusRunId ?? selectedRunId ?? list[0]?.runId ?? "";
      if (targetId) {
        if (!selectedRunId && list[0]?.runId) setSelectedRunId(list[0].runId);
        await loadCandidatesForRun(targetId);
      }
    }
  }, [loadCandidatesForRun, selectedRunId]);

  useEffect(() => {
    if (!activeRun || (activeRun.status !== "queued" && activeRun.status !== "running")) return;
    const timer = window.setInterval(() => {
      void refreshRunsAndCandidates(activeRun.runId);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [activeRun, refreshRunsAndCandidates]);

  const filteredCandidates = useMemo(() => {
    return candidates.filter((item) => {
      if (selectedRunId && item.runId !== selectedRunId) return false;
      if (filterMode === "green") return item.aiScoreDetail?.decision === "green" || (!item.aiScoreDetail && item.recommended);
      if (filterMode === "yellow") return item.aiScoreDetail?.decision === "yellow";
      if (filterMode === "red") return item.aiScoreDetail?.decision === "red";
      if (filterMode === "pending") return item.reviewStatus === "pending";
      if (filterMode === "estimated") return item.weightEstimated || item.shippingEstimated;
      return true;
    });
  }, [candidates, filterMode, selectedRunId]);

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
      const res = await fetch("/api/selection/auto/keywords/refresh", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ storeId: selectedStoreId, category: "women_shoes", limit: 200 }),
      });
      const body = await res.json().catch(() => ({})) as { detail?: string };
      if (!res.ok) {
        setError(body.detail ?? "读取 SHEIN 市场分析热词失败。");
        return;
      }
      const kwRes = await fetch("/api/selection/auto/keywords?category=women_shoes", { cache: "no-store" });
      if (kwRes.ok) {
        setKeywordsOverview(await kwRes.json() as AutoSelectionKeywordsOverview);
        setSourceMode("latest");
        setNotice("已从紫鸟店铺同步最新 SHEIN US 女鞋热搜词与飙升词。");
      }
    } finally {
      setRefreshingKeywords(false);
    }
  }

  async function startAutoRun() {
    const sharedConfig = {
      category: "women_shoes" as const,
      sort,
      maxReviewCount,
      minPriceUsd,
      maxPriceUsd,
      maxCompetitors,
      perKeywordLimit,
      imageSearchLimit,
      maxMoq,
      minCoreSizesCovered,
      enableVlmReview,
      ...(bypassCache ? { bypassCache: true } : {}),
      ...(forwarderId ? { forwarderId } : {}),
      scheduleConfig: { enabled: scheduleEnabled },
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
      setSelectedRunId(body.item.runId);
      setRuns((prev) => [body.item!, ...prev]);
      await loadCandidatesForRun(body.item.runId);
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
      setNotice(`正在打开浏览器窗口进行「${platform === "1688" ? "1688" : "SHEIN"}」人工验证，请在弹出的窗口中完成验证…`);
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
      setNotice("人工验证已通过！请点击右侧「已完成验证，继续运行」恢复选品任务。");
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
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            自动选品工作台 · SHEIN US 女鞋
          </h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            SHEIN US 平台新品 / 促销品 / 热销品自动翻页抓取 → 去重过滤 → 1688 以图寻源与利润评估 → 极速人工审图入选
          </p>
        </div>
        <div className="flex items-center gap-2">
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

      {/* 1. 选择要抓取的 SHEIN 平台商品 */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">1. 选择要抓取的 SHEIN 平台商品</h2>
            <p className="text-xs text-[var(--text-secondary)]">
              直接抓取 SHEIN US 实时新品、促销品和热销品，每次启动自动翻页换新，告别固定榜单。
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setShowAdvanced((v) => !v)}
          >
            {showAdvanced ? "收起高级筛选与更多来源" : "高级筛选与更多来源"}
          </Button>
        </div>

        {discoveryTrack === "platform_channels" && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {PLATFORM_CHANNEL_OPTIONS.slice(0, 2).map((option) => {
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
                    商家后台「热销排行 · shein-us 女士鞋子」，零前台风控
                  </div>
                </div>
              </button>

              {PLATFORM_CHANNEL_OPTIONS.slice(2).map((option) => {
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
            {([15, 30, 50] as const).map((count) => (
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
                  读取已绑定紫鸟店铺的 SHEIN 商家后台「热销商品榜 (MarketingGoodsRank · US 女鞋)」。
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
                    <span className="text-[var(--text-secondary)]">名商品（自动剔除鞋配）</span>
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
                  onChange={(e) => setSort(e.target.value === "recommend" ? "recommend" : "newest")}
                  className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                >
                  <option value="newest">最新上架</option>
                  <option value="recommend">综合推荐</option>
                </select>
              </label>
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
              <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                <span>核心码(36-40)最少覆盖</span>
                <input
                  type="number"
                  min={0}
                  max={5}
                  value={minCoreSizesCovered}
                  onChange={(e) => setMinCoreSizesCovered(Number(e.target.value) || 0)}
                  className="h-8 w-14 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-sm"
                />
                <span>码</span>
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
                <span>预留定时自动跑批</span>
              </label>
            </div>
          </div>
        )}
      </Card>

      {/* 2. 任务进度与风控恢复 */}
      <Card className="p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">2. 执行进度与风控恢复</h2>
            {runs.length > 0 && (
              <select
                value={activeRun?.runId ?? ""}
                onChange={(e) => {
                  setSelectedRunId(e.target.value);
                  setRapidIndex(0);
                  void loadCandidatesForRun(e.target.value);
                }}
                className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 text-xs"
              >
                {runs.map((r) => (
                  <option key={r.runId} value={r.runId}>
                    {r.createdAt.slice(0, 19).replace("T", " ")} · {r.status} · 推荐 {r.progress.recommendedCount}
                  </option>
                ))}
              </select>
            )}
          </div>
          {activeRun && (
            <div className="flex items-center gap-2">
              <StatusBadge tone={activeRun.status === "completed" ? "success" : activeRun.status === "paused_auth" ? "danger" : "neutral"}>
                {activeRun.status}
              </StatusBadge>
              {(activeRun.status === "queued" || activeRun.status === "running") && (
                <Button type="button" size="sm" variant="outline" onClick={() => void cancelRun(activeRun.runId)}>
                  取消任务
                </Button>
              )}
            </div>
          )}
        </div>

        {activeRun ? (
          <>
            <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-6">
              <StatTile
                label={activeRun.config.channels && activeRun.config.channels.length > 0 ? "频道进度" : "关键词进度"}
                value={`${activeRun.progress.keywordIndex} / ${activeRun.progress.totalKeywords}`}
              />
              <StatTile label="抓取竞品数" value={String(activeRun.progress.discoveredCompetitors)} />
              <StatTile label="规则前置淘汰" value={String(activeRun.progress.filteredOutCompetitors)} />
              <StatTile label="进入寻源池" value={String(activeRun.progress.passedCompetitors)} />
              <StatTile label="1688 已匹配" value={String(activeRun.progress.matchedCandidates)} />
              <StatTile label="符合毛利推荐" value={String(activeRun.progress.recommendedCount)} />
            </div>

            {activeRun.status === "paused_auth" && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
                <div>
                  <div className="font-semibold">
                    任务因「{activeRun.pausePlatform === "1688" ? "1688" : "SHEIN 前台"}」登录失效或人机验证而自动暂停
                  </div>
                  <div className="text-xs mt-0.5">
                    {activeRun.pauseReason ?? "请在采集工作台重新连接对应来源并完成人工验证，完成后点击右侧继续运行。"}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={verifyingAuth}
                    onClick={() => void openAuthVerification(activeRun)}
                  >
                    {verifyingAuth ? "验证窗口打开中…" : "打开浏览器人工验证"}
                  </Button>
                  <Link
                    href="/collection"
                    className="inline-flex h-8 items-center rounded-md border border-amber-700 px-3 text-xs font-medium text-amber-950 hover:bg-amber-100"
                  >
                    前往采集连接处理
                  </Link>
                  <Button type="button" size="sm" onClick={() => void resumeRun(activeRun.runId)}>
                    已完成验证，继续运行
                  </Button>
                </div>
              </div>
            )}
          </>
        ) : (
          <p className="text-sm text-[var(--text-secondary)]">暂无运行记录，请先在上方勾选关键词启动一次任务。</p>
        )}
      </Card>

      {/* 3. 候选商品审核 */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">3. 候选商品审核池</h2>
            <div className="flex gap-1">
              {(
                [
                  ["pending", "待审核"],
                  ["green", "绿灯推荐 (≥80)"],
                  ["yellow", "黄灯复核 (60-79)"],
                  ["red", "红灯拦截"],
                  ["estimated", "含估算重量/运费"],
                  ["all", "全部"],
                ] as const
              ).map(([mode, label]) => (
                <Button
                  key={mode}
                  type="button"
                  size="sm"
                  variant={filterMode === mode ? "default" : "outline"}
                  onClick={() => {
                    setFilterMode(mode);
                    setRapidIndex(0);
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={viewMode === "rapid" ? "default" : "outline"}
              onClick={() => setViewMode("rapid")}
            >
              极速 5 秒审图模式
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

        {filteredCandidates.length === 0 ? (
          <p className="py-8 text-center text-sm text-[var(--text-secondary)]">
            当前筛选条件下暂无候选商品。
          </p>
        ) : viewMode === "rapid" && currentRapidCandidate ? (
          <RapidCandidateCard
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
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border)] text-[var(--text-secondary)]">
                <tr>
                  <th className="py-2 pr-3">SHEIN 竞品</th>
                  <th className="py-2 pr-3">1688 货源</th>
                  <th className="py-2 pr-3">供货/运费/重量</th>
                  <th className="py-2 pr-3">当前方案 / 利润</th>
                  <th className="py-2 pr-3">漏斗评分 / 状态</th>
                  <th className="py-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {filteredCandidates.map((item, idx) => (
                  <tr key={item.candidateId}>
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
                              ${item.competitorPriceUsd} · 评论 {item.competitorReviewCount} · {formatSourceLabel(item.sourceKeyword)}
                            </span>
                            {isEstimatedCompetitorPrice(item) && (
                              <span title="市场分析榜单未返回美区售价，且暂未查到美区实时售价，利润按参考价估算">
                                <StatusBadge tone="warning">参考价</StatusBadge>
                              </span>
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
                            起批 {item.moq ?? "-"} · 核心码 {item.coreSizeCoverage ? `${item.coreSizeCoverage.covered}/5` : "-"}
                          </div>
                        </div>
                      ) : (
                        <span className="text-[var(--text-secondary)]">{item.sourcingError ?? "匹配中"}</span>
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
                        <StatusBadge tone={item.reviewStatus === "promoted" ? "success" : "neutral"}>
                          {item.reviewStatus}
                        </StatusBadge>
                      </div>
                      {item.aiScoreDetail && item.aiScoreDetail.gateFailures.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {item.aiScoreDetail.gateFailures.map((code) => (
                            <StatusBadge key={code} tone="danger">{HARD_GATE_LABELS[code] ?? code}</StatusBadge>
                          ))}
                        </div>
                      )}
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
                      {item.reviewStatus === "pending" && item.supplierProductUrl && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            disabled={actingCandidateId === item.candidateId}
                            onClick={() => void promoteCandidate(item)}
                          >
                            入选
                          </Button>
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
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2">
      <div className="text-[11px] text-[var(--text-secondary)]">{label}</div>
      <div className="mt-0.5 text-base font-semibold text-[var(--text-primary)]">{value}</div>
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
}) {
  const activeMatch = candidate.supplierMatches[candidate.selectedSupplierIndex];
  const calc = candidate.evaluation?.calculations;
  const signalBadge = formatRankSignal(candidate.rankSignal);
  const scoreDetail = candidate.aiScoreDetail ?? null;
  const decisionBadge = formatDecisionBadge(scoreDetail);

  return (
    <div className="space-y-4 rounded-lg border border-[var(--border)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
          <span className="font-semibold text-[var(--text-primary)]">
            第 {index + 1} / {total} 款
          </span>
          <span>· 来源：{formatSourceLabel(candidate.sourceKeyword)}</span>
          {decisionBadge && <StatusBadge tone={decisionBadge.tone}>{decisionBadge.label}</StatusBadge>}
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

      {(candidate.weightEstimated || candidate.shippingEstimated) && (
        <div className="rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          注意：
          {candidate.weightEstimated
            ? `1688 详情未提供件重尺，当前重量（${candidate.weightKg}kg）按鞋型（${candidate.shoeType ?? "other"}）自动估算；`
            : ""}
          {candidate.shippingEstimated
            ? `国内运费未明确标明，按默认 ${candidate.shippingCostCny ?? 5} 元估算；`
            : ""}
          入选前请人工核对。
        </div>
      )}

      {scoreDetail && (
        <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-3 text-xs space-y-2">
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
          {scoreDetail.vlm.status === "completed" && (
            <div className="rounded border border-[var(--border)] bg-[var(--bg-card)] p-2 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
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
              {scoreDetail.vlm.diffPoints && scoreDetail.vlm.diffPoints.length > 0 && (
                <div className="text-[11px] text-[var(--text-secondary)]">
                  视觉差异：{scoreDetail.vlm.diffPoints.join(" | ")}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* 左侧：SHEIN 对标竞品 */}
        <div className="rounded-md border border-[var(--border)] p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-secondary)]">SHEIN US 对标竞品</span>
            <div className="flex items-center gap-1.5">
              {isEstimatedCompetitorPrice(candidate) && (
                <span title="市场分析榜单未返回美区售价，且暂未查到美区实时售价，利润按参考价估算">
                  <StatusBadge tone="warning">参考价</StatusBadge>
                </span>
              )}
              <StatusBadge tone="neutral">${candidate.competitorPriceUsd.toFixed(2)} · 评论 {candidate.competitorReviewCount}</StatusBadge>
            </div>
          </div>
          <div className="flex gap-3">
            <img
              src={candidate.competitorImageUrl}
              alt={candidate.competitorTitle}
              referrerPolicy="no-referrer"
              className="h-44 w-36 shrink-0 rounded-md object-cover border border-[var(--border)]"
            />
            <div className="min-w-0 flex-1 space-y-2 text-xs">
              <a
                href={candidate.competitorProductUrl}
                target="_blank"
                rel="noreferrer"
                className="block font-medium text-sm text-[var(--text-primary)] hover:underline"
              >
                {candidate.competitorTitle}
              </a>
              <div className="text-[var(--text-secondary)]">SHEIN 商品 ID：{candidate.competitorProductId}</div>
              <label className="flex items-center gap-2">
                <span className="text-[11px] text-[var(--text-secondary)]">对标竞品售价 ($)</span>
                <input
                  type="number"
                  step="0.5"
                  value={draft.competitorPriceUsd}
                  onChange={(e) => onDraftChange({ ...draft, competitorPriceUsd: e.target.value })}
                  disabled={candidate.reviewStatus === "promoted"}
                  className="h-7 w-24 rounded border border-[var(--border)] px-2 text-xs"
                />
              </label>
              {calc && candidate.currentPricingPlan ? (() => {
                const plan = candidate.currentPricingPlan;
                const profitColor = plan.stressedProfitRate10Pct >= 0.1
                  ? "text-emerald-700"
                  : plan.competitorProfitRate >= 0.1
                    ? "text-amber-700"
                    : "text-rose-700";
                return (
                  <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[var(--text-primary)]">商品当前定价方案</span>
                      <StatusBadge tone={plan.source === "selection_current_plan" ? "info" : "neutral"}>
                        {plan.planName} · {Math.round(plan.discountRate * 100)}% 折扣
                      </StatusBadge>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <div className="text-[11px] text-[var(--text-secondary)]">总成本</div>
                        <div className="text-sm font-semibold">¥{calc.totalCostCny.toFixed(2)}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[var(--text-secondary)]">当前方案报价</div>
                        <div className="text-sm font-semibold">${plan.quoteUsd.toFixed(2)}</div>
                        <div className="text-[10px] text-[var(--text-secondary)]">
                          折后 ${plan.effectivePriceUsd.toFixed(2)} · 供货 ¥{plan.supplyPriceCny.toFixed(2)} (+{(plan.profitRate * 100).toFixed(1)}%)
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          按竞品价卖 (${candidate.competitorPriceUsd.toFixed(2)})
                        </div>
                        <div className={`text-sm font-semibold ${profitColor}`}>
                          {plan.competitorProfitCny >= 0
                            ? `赚 ¥${plan.competitorProfitCny.toFixed(2)}`
                            : `亏 ¥${Math.abs(plan.competitorProfitCny).toFixed(2)}`}{" "}
                          ({(plan.competitorProfitRate * 100).toFixed(1)}%)
                        </div>
                        <div className="text-[10px] text-[var(--text-secondary)]">
                          压价10%{" "}
                          {plan.stressedProfitCny10Pct >= 0
                            ? `赚 ¥${plan.stressedProfitCny10Pct.toFixed(2)}`
                            : `亏 ¥${Math.abs(plan.stressedProfitCny10Pct).toFixed(2)}`}{" "}
                          ({(plan.stressedProfitRate10Pct * 100).toFixed(1)}%)
                        </div>
                      </div>
                    </div>
                    <div className="border-t border-[var(--border)] pt-1.5 text-[11px] text-[var(--text-secondary)]">
                      PP 码保本价 ${plan.ppCodePriceUsd.toFixed(2)}（折后平本）·{" "}
                      <span className={plan.priceGapUsd >= 0 ? "font-medium text-emerald-700" : "font-medium text-rose-700"}>
                        {plan.priceGapUsd >= 0
                          ? `当前方案折后价低于竞品 $${plan.priceGapUsd.toFixed(2)}`
                          : `当前方案折后价高于竞品 $${Math.abs(plan.priceGapUsd).toFixed(2)}`}
                      </span>
                    </div>
                  </div>
                );
              })() : calc ? (
                <div className="grid grid-cols-2 gap-2 rounded bg-[var(--bg-subtle)] p-2">
                  <div>
                    <div className="text-[11px] text-[var(--text-secondary)]">预估竞品毛利率</div>
                    <div className={`text-sm font-semibold ${candidate.recommended ? "text-emerald-700" : "text-rose-700"}`}>
                      {(calc.competitorMargin * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--text-secondary)]">目标建议售价</div>
                    <div className="text-sm font-semibold">${calc.suggestedSalePriceUsd.toFixed(2)}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--text-secondary)]">总成本</div>
                    <div className="font-medium">¥{calc.totalCostCny.toFixed(2)}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--text-secondary)]">PP 码起售价</div>
                    <div className="font-medium">${calc.ppCodePriceUsd.toFixed(2)}</div>
                  </div>
                </div>
              ) : null}
              {candidate.evaluation && !candidate.recommended && (
                <div className="text-rose-700">
                  未通过门控：{candidate.evaluation.recommendation.failedChecks.join("、")}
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
                    #{idx + 1} ¥{m.supplierPriceCny} · 起批{m.moq ?? "?"} · 核心码{m.coreSizeCoverage.covered}/5 ({m.title.slice(0, 18)})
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
                  className="h-44 w-36 shrink-0 rounded-md object-cover border border-[var(--border)]"
                />
              ) : (
                <div className="flex h-44 w-36 shrink-0 items-center justify-center rounded-md border border-[var(--border)] text-xs text-[var(--text-secondary)]">
                  无主图
                </div>
              )}
              <div className="min-w-0 flex-1 space-y-2 text-xs">
                <a
                  href={activeMatch.canonicalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="block font-medium text-sm text-blue-700 hover:underline line-clamp-2"
                >
                  {activeMatch.title}
                </a>
                <div className="flex flex-wrap gap-1.5">
                  <StatusBadge tone="neutral">起批 {activeMatch.moq ?? "未知"}</StatusBadge>
                  <StatusBadge tone={activeMatch.coreSizeCoverage.covered >= 4 ? "success" : "danger"}>
                    核心码 {activeMatch.coreSizeCoverage.covered}/{activeMatch.coreSizeCoverage.total}
                    {activeMatch.coreSizeCoverage.missingSizes.length > 0
                      ? ` (缺 ${activeMatch.coreSizeCoverage.missingSizes.join(",")})`
                      : ""}
                  </StatusBadge>
                  {activeMatch.salesHint && <StatusBadge tone="info">{activeMatch.salesHint}</StatusBadge>}
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1">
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
                      重量 (kg){candidate.weightEstimated ? " · 估算" : ""}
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
            </div>
          ) : (
            <div className="py-12 text-center text-xs text-[var(--text-secondary)]">
              {candidate.sourcingError ?? "尚未匹配到 1688 货源"}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-3">
        <div className="text-xs text-[var(--text-secondary)]">
          当前状态：
          <strong className="text-[var(--text-primary)]">{candidate.reviewStatus}</strong>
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
