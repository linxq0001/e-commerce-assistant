"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AutoSelectionCandidateRecord,
  AutoSelectionKeywordEntry,
  AutoSelectionKeywordsOverview,
  AutoSelectionRunRecord,
  PlatformDiscoveryChannel,
  RejectionReason,
} from "@/lib/auto-selection-types";
import {
  type AutoSelectionWorkspaceProps,
  type CandidateDraftEdit,
  type CandidateGradeFilter,
  type DiscoveryTrackMode,
  type KeywordSourceMode,
  type PoolScopeMode,
  type ReviewStatusFilter,
  type ReviewViewMode,
  FALLBACK_STRATEGY_PACKS,
  REJECTION_REASON_LABELS,
  buildPlatformChannelOptions,
  candidateDraft,
  needsShoeSave,
  deriveFallbackStages,
  deriveFallbackWarnings,
  classifyCandidateGrade,
  summarizeCandidatePool,
  filterAutoSelectionCandidates,
  shouldAutoExpandRunProgress,
} from "./auto-selection-helpers";

export function useAutoSelectionWorkspace({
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
  const [storeMarket, setStoreMarket] = useState(false);
  const [marketMode, setMarketMode] = useState(false);
  const dailyShoes = activeStrategyPack.categoryCode === "women_shoes" &&
    ((marketMode && discoveryTrack === "csv_import") || (storeMarket && discoveryTrack === "trending"));
  const [boards, setBoards] = useState(() => {
    const blank = { site: "US", category: "women_shoes", start: "", end: "", total: 200, csv: "" };
    return { store: "", target: 15, products: blank, popular: blank, rising: blank };
  });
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
  const [deletingRunId, setDeletingRunId] = useState<string | null>(null);
  const [actingCandidateId, setActingCandidateId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  // 页面折叠与审核区状态
  const [showLauncher, setShowLauncher] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [runCategoryFilter, setRunCategoryFilter] = useState<string>("all");
  const [runStatusFilter, setRunStatusFilter] = useState<string>("all");
  const [runsTotal, setRunsTotal] = useState<number>(() => initialData.runsTotal ?? initialData.runs.length);
  const [runsHasMore, setRunsHasMore] = useState<boolean>(() => initialData.runsHasMore ?? false);
  const [loadingMoreRuns, setLoadingMoreRuns] = useState(false);
  const [selectedRunIds, setSelectedRunIds] = useState<string[]>([]);
  const [batchDeletingRuns, setBatchDeletingRuns] = useState(false);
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
  const [rapidIndex, setRapidIndexRaw] = useState(0);
  const [pinnedRapidCandidateId, setPinnedRapidCandidateId] = useState<string | null>(null);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<string[]>([]);
  const [batchActing, setBatchActing] = useState(false);
  const [draftEdits, setDraftEdits] = useState<Record<string, CandidateDraftEdit>>({});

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

  const loadRunsPage = useCallback(async (options?: {
    offset?: number;
    append?: boolean;
    category?: string;
    status?: string;
  }): Promise<AutoSelectionRunRecord[]> => {
    const offset = options?.offset ?? 0;
    const append = options?.append ?? false;
    const category = options?.category ?? runCategoryFilter;
    const status = options?.status ?? runStatusFilter;
    if (append) setLoadingMoreRuns(true);
    try {
      const query = new URLSearchParams({ limit: "20", offset: String(offset) });
      if (category && category !== "all") query.set("category", category);
      if (status && status !== "all") query.set("status", status);
      const runsRes = await fetch(`/api/selection/auto/runs?${query.toString()}`, { cache: "no-store" });
      if (!runsRes.ok) return runs;
      const runsBody = await runsRes.json() as {
        items?: AutoSelectionRunRecord[];
        total?: number;
        hasMore?: boolean;
      };
      const fetched = Array.isArray(runsBody.items) ? runsBody.items : [];
      const nextList = append
        ? Array.from(new Map([...runs, ...fetched].map((item) => [item.runId, item])).values())
        : fetched;
      setRuns(nextList);
      setRunsTotal(typeof runsBody.total === "number" ? runsBody.total : nextList.length);
      setRunsHasMore(Boolean(runsBody.hasMore));
      if (!append) {
        setSelectedRunIds((prev) => prev.filter((id) => nextList.some((r) => r.runId === id)));
      }
      return nextList;
    } finally {
      if (append) setLoadingMoreRuns(false);
    }
  }, [runCategoryFilter, runStatusFilter, runs]);

  const refreshRunsAndCandidates = useCallback(async (focusRunId?: string, silent = false) => {
    const query = new URLSearchParams({ limit: "20", offset: "0" });
    if (runCategoryFilter && runCategoryFilter !== "all") query.set("category", runCategoryFilter);
    if (runStatusFilter && runStatusFilter !== "all") query.set("status", runStatusFilter);
    const runsRes = await fetch(`/api/selection/auto/runs?${query.toString()}`, { cache: "no-store" });
    if (runsRes.ok) {
      const runsBody = await runsRes.json() as {
        items?: AutoSelectionRunRecord[];
        total?: number;
        hasMore?: boolean;
      };
      const list = Array.isArray(runsBody.items) ? runsBody.items : [];
      setRuns(list);
      setRunsTotal(typeof runsBody.total === "number" ? runsBody.total : list.length);
      setRunsHasMore(Boolean(runsBody.hasMore));
      const targetId = focusRunId ?? selectedRunId ?? list[0]?.runId ?? "";
      if (!selectedRunId && list[0]?.runId) setSelectedRunId(list[0].runId);
      if (poolScope === "all_pending") {
        await loadCandidatesForScope("all_pending", undefined, silent);
      } else if (targetId) {
        await loadCandidatesForScope("run", targetId, silent);
      }
    }
  }, [loadCandidatesForScope, poolScope, runCategoryFilter, runStatusFilter, selectedRunId]);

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
    () => filterAutoSelectionCandidates(runCandidates, reviewStatusFilter, gradeFilter, pinnedRapidCandidateId),
    [gradeFilter, pinnedRapidCandidateId, reviewStatusFilter, runCandidates],
  );

  const canBatchReject = useCallback((item: AutoSelectionCandidateRecord) =>
    item.reviewStatus === "pending" && (item.category !== "women_shoes" || (
      runs.some(r => r.runId === item.runId && r.status === "completed") &&
      !draftEdits[item.candidateId] && !item.shoeReviewNote && !item.sourcingError && !!item.supplierMatches[item.selectedSupplierIndex]?.shoeVerification &&
      !!item.aiScoreDetail && !item.aiScoreDetail.gateFailures.some(g => g.endsWith("REVIEW_REQUIRED"))
    )), [runs, draftEdits]);
  const pendingFilteredCandidates = useMemo(
    () => filteredCandidates.filter(canBatchReject),
    [filteredCandidates, canBatchReject],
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
      if (!canBatchReject(item)) return false;
      const grade = classifyCandidateGrade(item);
      return grade === "red" || grade === "unmatched";
    }),
    [runCandidates, canBatchReject],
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

  const pinnedIndex = pinnedRapidCandidateId
    ? filteredCandidates.findIndex((item) => item.candidateId === pinnedRapidCandidateId)
    : -1;
  const safeRapidIndex = pinnedIndex >= 0
    ? pinnedIndex
    : Math.min(rapidIndex, Math.max(0, filteredCandidates.length - 1));
  const currentRapidCandidate = filteredCandidates[safeRapidIndex] ?? null;

  const setRapidIndex = useCallback((next: number | ((prev: number) => number)) => {
    setPinnedRapidCandidateId(null);
    setRapidIndexRaw((prev) => {
      const base = pinnedIndex >= 0 ? pinnedIndex : prev;
      return typeof next === "function" ? next(base) : next;
    });
  }, [pinnedIndex]);

  const setPoolScopeWrapped = useCallback((next: PoolScopeMode | ((prev: PoolScopeMode) => PoolScopeMode)) => {
    setPinnedRapidCandidateId(null);
    setPoolScope(next);
  }, []);

  const setReviewStatusFilterWrapped = useCallback((
    next: ReviewStatusFilter | ((prev: ReviewStatusFilter) => ReviewStatusFilter),
  ) => {
    setPinnedRapidCandidateId(null);
    setReviewStatusFilter(next);
  }, []);

  const setGradeFilterWrapped = useCallback((
    next: CandidateGradeFilter | ((prev: CandidateGradeFilter) => CandidateGradeFilter),
  ) => {
    setPinnedRapidCandidateId(null);
    setGradeFilter(next);
  }, []);

  const getDraftForCandidate = useCallback((candidate: AutoSelectionCandidateRecord): CandidateDraftEdit => {
    return candidateDraft(candidate, draftEdits[candidate.candidateId]);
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

  const hasChanges = useCallback((candidate: AutoSelectionCandidateRecord) => {
    if (candidate.category !== "women_shoes" || !draftEdits[candidate.candidateId]) return false;
    setError("该款有未保存修改，请先保存核验并重算。");
    return true;
  }, [draftEdits]);

  useEffect(() => {
    if (!candidates.some(c => c.category === "women_shoes" && draftEdits[c.candidateId])) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [candidates, draftEdits]);

  const holdShoe = async (candidate: AutoSelectionCandidateRecord) => {
    if (hasChanges(candidate)) return;
    const note = candidate.shoeReviewNote ? "" : window.prompt("待复核原因（仅当前候选，保留在待审核池，解除前不可入选或批量淘汰）")?.trim();
    if (!candidate.shoeReviewNote && !note) return;
    setActingCandidateId(candidate.candidateId);
    setError("");
    try {
      const res = await fetch("/api/selection/auto/candidates/"+encodeURIComponent(candidate.candidateId)+"/hold", {
        method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({note}),
      });
      const body = await res.json() as { item?: AutoSelectionCandidateRecord; detail?: string };
      const saved = body.item;
      if (!res.ok || !saved) return setError(body.detail ?? "保存复核状态失败");
      setCandidates(prev=>prev.map(c=>c.candidateId===candidate.candidateId?saved:c));
      setNotice(note ? "已标记待复核 · "+note : "已解除待复核，仍需按货源核验");
    } catch {setError("复核状态保存失败，请刷新确认")} finally {setActingCandidateId(null)}
  };

  const reSourceCandidate = useCallback(async (candidate: AutoSelectionCandidateRecord) => {
    if (hasChanges(candidate)) return;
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
      setPinnedRapidCandidateId(candidate.candidateId);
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
  }, [hasChanges]);

  const refreshCandidatePrice = useCallback(async (candidate: AutoSelectionCandidateRecord) => {
    if (hasChanges(candidate)) return;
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
      setPinnedRapidCandidateId(candidate.candidateId);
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
  }, [hasChanges]);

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
    if (!("shoeVerification" in patch) && hasChanges(candidate)) return;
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
      setPinnedRapidCandidateId(candidate.candidateId);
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
  }, [hasChanges]);

  const promoteCandidate = useCallback(async (candidate: AutoSelectionCandidateRecord) => {
    if (hasChanges(candidate) || candidate.shoeReviewNote) return;
    const draft = getDraftForCandidate(candidate);
    if (needsShoeSave(candidate, draft)) {
      setError("请先保存货源核验并重算");
      return;
    }
    setActingCandidateId(candidate.candidateId);
    setError("");
    setNotice("");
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
      setPinnedRapidCandidateId(null);
      setCandidates((prev) => prev.map((c) => (c.candidateId === body.candidate!.candidateId ? body.candidate! : c)));
      setNotice(`已确认入选「${candidate.competitorTitle.slice(0, 28)}」并触发采集。`);
    } finally {
      setActingCandidateId(null);
    }
  }, [hasChanges, getDraftForCandidate]);

  const rejectCandidate = useCallback(async (
    candidate: AutoSelectionCandidateRecord,
    reason: RejectionReason = "temporary",
  ) => {
    if (hasChanges(candidate)) return;
    const block = candidate.category === "women_shoes" && reason !== "temporary";
    if (block) {
      const why = window.prompt("选择拉黑原因：1 侵权风险，2 工艺不支持，3 非目标鞋型");
      if (!why || !["1","2","3"].includes(why)) return;
      reason = why === "1" ? "infringement" : why === "2" ? "craft_unsupported" : "wrong_category";
      if (!window.confirm("确认因"+REJECTION_REASON_LABELS[reason]+"拉黑美国女鞋商品 #"+candidate.competitorProductId+"？七店共享 180 天，清理批次后仍生效。")) return;
    }
    setActingCandidateId(candidate.candidateId);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/selection/auto/candidates/${encodeURIComponent(candidate.candidateId)}/reject`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason, confirmed: block }),
      });
      const body = await res.json().catch(() => ({})) as {
        item?: AutoSelectionCandidateRecord;
        detail?: string;
      };
      if (!res.ok || !body.item) {
        setError(body.detail ?? "淘汰操作失败。");
        return;
      }
      setPinnedRapidCandidateId(null);
      setCandidates((prev) => prev.map((c) => {
        if (c.candidateId === body.item!.candidateId) return body.item!;
        if (
          c.category !== "women_shoes" && body.item!.productRelationId &&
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
      setNotice(candidate.category === "women_shoes" ? (block ? "已长期拉黑该商品 · 七店共享 180 天" : "已淘汰当前候选 · 30 天冷却，未拉黑") : `已淘汰该款式${candidate.productRelationId ? "（含同组配色）" : ""}并加入 ${cooldownDaysLabel} 天冷却期去重池。`);
    } finally {
      setActingCandidateId(null);
    }
  }, [hasChanges]);

  const batchRejectCandidates = useCallback(async (
    targets: AutoSelectionCandidateRecord[],
    reason: RejectionReason = "temporary",
  ) => {
    const pendingTargets = targets.filter(canBatchReject);
    if (pendingTargets.length === 0) return;
    if (
      typeof window !== "undefined" &&
      !window.confirm(`确认批量淘汰这 ${pendingTargets.length} 款待审核商品（加入 30 天冷却期，女鞋逐款处理）？`)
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
        const relationKey = item.category !== "women_shoes" && item.productRelationId ? `${item.runId}::${item.productRelationId}` : null;
        if (relationKey && handledRelationKeys.has(relationKey)) {
          continue;
        }
        const res = await fetch(`/api/selection/auto/candidates/${encodeURIComponent(item.candidateId)}/reject`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason, batch: true }),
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
        if (body.item.category !== "women_shoes" && body.item.productRelationId) {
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
  }, [canBatchReject]);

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
  }, [actingCandidateId, currentRapidCandidate, filteredCandidates.length, promoteCandidate, rejectCandidate, setRapidIndex, viewMode]);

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
            ...(dailyShoes ? { threeBoards: true, target: boards.target } : {}),
            fetchLimit: trendingFetchLimit,
            benchmarkPriceUsd,
          }),
        });
      } else if (discoveryTrack === "csv_import") {
        if (!dailyShoes && !competitorCsvText.trim()) {
          setError("请先上传或粘贴竞品 CSV 数据。");
          return;
        }
        res = await fetch("/api/selection/auto/runs/import-competitors", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...sharedConfig,
            csvText: competitorCsvText,
            ...(dailyShoes ? { market: boards } : {}),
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
      if (dailyShoes && !runs.some(run => run.runId === body.item!.runId)) setRunsTotal(total => total + 1);
      setRuns((prev) => [body.item!, ...prev.filter(run => run.runId !== body.item!.runId)]);
      setShowLauncher(false);
      setProgressExpandedOverride(null);
      setSourceDetailsOpen(null);
      setSelectedCandidateIds([]);
      setRapidIndex(0);
      await loadCandidatesForScope("run", body.item.runId);
      setNotice(
        dailyShoes ? `今日全店共用三榜批次，入池 ${body.item.progress.passedCompetitors} 款，需人工确认。` : discoveryTrack === "platform_channels"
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

  async function deleteRun(runId: string) {
    setDeletingRunId(runId);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/selection/auto/runs/${encodeURIComponent(runId)}`, { method: "DELETE" });
      const body = await res.json().catch(() => ({})) as { detail?: string };
      if (!res.ok) {
        setError(body.detail ?? "删除批次失败。");
        return;
      }
      const remaining = runs.filter((r) => r.runId !== runId);
      const nextRunId = remaining[0]?.runId ?? "";
      setRuns(remaining);
      setRunsTotal((prev) => Math.max(remaining.length, prev - 1));
      setSelectedRunIds((prev) => prev.filter((id) => id !== runId));
      setSelectedRunId(nextRunId);
      setRapidIndex(0);
      setSelectedCandidateIds([]);
      setProgressExpandedOverride(null);
      setSourceDetailsOpen(null);
      await loadCandidatesForScope(poolScope, nextRunId || undefined);
      setNotice("已删除该历史选品批次。");
    } finally {
      setDeletingRunId(null);
    }
  }

  function toggleRunSelected(runId: string) {
    setSelectedRunIds((prev) =>
      prev.includes(runId) ? prev.filter((id) => id !== runId) : [...prev, runId],
    );
  }

  function clearSelectedRuns() {
    setSelectedRunIds([]);
  }

  async function batchDeleteRuns(input: {
    runIds?: string[];
    mode?: "completed_reviewed" | "failed_or_cancelled";
  }) {
    setBatchDeletingRuns(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/selection/auto/runs/batch-delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      const body = await res.json().catch(() => ({})) as {
        deletedRunIds?: string[];
        skippedRunIds?: string[];
        deletedCandidates?: number;
        detail?: string;
      };
      if (!res.ok) {
        setError(body.detail ?? "批量删除批次失败。");
        return;
      }
      const deletedIds = Array.isArray(body.deletedRunIds) ? body.deletedRunIds : [];
      const skippedCount = Array.isArray(body.skippedRunIds) ? body.skippedRunIds.length : 0;
      const deletedCandidates = typeof body.deletedCandidates === "number" ? body.deletedCandidates : 0;
      setSelectedRunIds([]);
      const nextList = await loadRunsPage({ offset: 0, append: false });
      const activeDeleted = Boolean(selectedRunId && deletedIds.includes(selectedRunId));
      const nextRunId = activeDeleted ? (nextList[0]?.runId ?? "") : (selectedRunId || nextList[0]?.runId || "");
      if (activeDeleted || !selectedRunId) {
        setSelectedRunId(nextRunId);
        setRapidIndex(0);
        setSelectedCandidateIds([]);
        setProgressExpandedOverride(null);
        setSourceDetailsOpen(null);
      }
      await loadCandidatesForScope(poolScope, nextRunId || undefined);
      if (deletedIds.length === 0) {
        setNotice(skippedCount > 0 ? `已跳过 ${skippedCount} 个处理中或含待审女鞋的批次。` : "没有符合清理条件的历史批次。");
      } else {
        setNotice(
          `已删除 ${deletedIds.length} 个历史批次（清理 ${deletedCandidates} 条候选记录）${skippedCount > 0 ? `，已跳过 ${skippedCount} 个处理中或含待审女鞋的批次` : ""}。`,
        );
      }
    } finally {
      setBatchDeletingRuns(false);
    }
  }


  return {
    strategyPacks,
    selectedStrategyId,
    setSelectedStrategyId,
    activeStrategyPack,
    channelOptions,
    keywordsOverview,
    setKeywordsOverview,
    runs,
    setRuns,
    selectedRunId,
    setSelectedRunId,
    candidates,
    setCandidates,
    discoveryTrack,
    setDiscoveryTrack,
    selectedChannels,
    setSelectedChannels,
    includeMarketRanking,
    setIncludeMarketRanking,
    showAdvanced,
    setShowAdvanced,
    bypassCache,
    setBypassCache,
    enableVlmReview,
    setEnableVlmReview,
    trendingFetchLimit,
    setTrendingFetchLimit,
    benchmarkPriceUsd,
    setBenchmarkPriceUsd,
    dailyShoes, boards, setBoards, marketMode, setMarketMode, storeMarket, setStoreMarket,
    competitorCsvText,
    setCompetitorCsvText,
    sourceMode,
    setSourceMode,
    selectedStoreId,
    setSelectedStoreId,
    selectedKeywords,
    setSelectedKeywords,
    manualKeywordsText,
    setManualKeywordsText,
    sort,
    setSort,
    minReviewCount,
    setMinReviewCount,
    maxReviewCount,
    setMaxReviewCount,
    minSalesCount,
    setMinSalesCount,
    maxSalesCount,
    setMaxSalesCount,
    maxListingAgeDays,
    setMaxListingAgeDays,
    minPriceUsd,
    setMinPriceUsd,
    maxPriceUsd,
    setMaxPriceUsd,
    maxCompetitors,
    setMaxCompetitors,
    perKeywordLimit,
    setPerKeywordLimit,
    imageSearchLimit,
    setImageSearchLimit,
    maxMoq,
    setMaxMoq,
    forwarderId,
    setForwarderId,
    scheduleEnabled,
    setScheduleEnabled,
    scheduleCron,
    setScheduleCron,
    retryingSourceKey,
    setRetryingSourceKey,
    loadingCandidates,
    setLoadingCandidates,
    refreshingKeywords,
    setRefreshingKeywords,
    startingRun,
    setStartingRun,
    verifyingAuth,
    setVerifyingAuth,
    actingCandidateId,
    setActingCandidateId,
    notice,
    setNotice,
    error,
    setError,
    showLauncher,
    setShowLauncher,
    poolScope,
    setPoolScope: setPoolScopeWrapped,
    progressExpandedOverride,
    setProgressExpandedOverride,
    sourceDetailsOpen,
    setSourceDetailsOpen,
    reviewStatusFilter,
    setReviewStatusFilter: setReviewStatusFilterWrapped,
    gradeFilter,
    setGradeFilter: setGradeFilterWrapped,
    viewMode,
    setViewMode,
    rapidIndex,
    setRapidIndex,
    selectedCandidateIds,
    setSelectedCandidateIds,
    batchActing,
    setBatchActing,
    draftEdits,
    setDraftEdits,
    activeRun,
    activeSnapshot,
    displayedKeywordList,
    loadCandidatesForScope,
    refreshRunsAndCandidates,
    runCandidates,
    poolSummary,
    statusScopedCandidates,
    gradeSummary,
    filteredCandidates,
    pendingFilteredCandidates,
    selectedPendingCandidates,
    allFilteredPendingSelected,
    cleanupPendingCandidates,
    activeStages,
    activeSourceLogs,
    activeWarnings,
    hasSourceIssues,
    effectiveProgressExpanded,
    effectiveShowSourceDetails,
    safeRapidIndex,
    currentRapidCandidate,
    getDraftForCandidate,
    handleStrategyChange,
    reSourceCandidate,
    refreshCandidatePrice,
    retryRunSource,
    updateCandidateField,
    promoteCandidate,
    holdShoe,
    rejectCandidate,
    batchRejectCandidates,
    enrollWatchlist,
    refreshStoreKeywords,
    startAutoRun,
    openAuthVerification,
    resumeRun,
    cancelRun,
    deletingRunId,
    deleteRun,
    sidebarOpen,
    setSidebarOpen,
    runCategoryFilter,
    setRunCategoryFilter,
    runStatusFilter,
    setRunStatusFilter,
    runsTotal,
    runsHasMore,
    loadingMoreRuns,
    loadRunsPage,
    selectedRunIds,
    toggleRunSelected,
    clearSelectedRuns,
    batchDeletingRuns,
    batchDeleteRuns,
  };
}

export type AutoSelectionWorkspaceState = ReturnType<typeof useAutoSelectionWorkspace>;
