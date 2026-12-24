"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ManagedStore } from "@/lib/store-service-client";
import type {
  CalibrationProposalItem,
  CandidateItem,
  NicheItem,
  RiskRuleItem,
  StrategyPackItem,
  SupplierWatchItem,
  TimelineCandidate,
  VisualComboItem,
} from "./radar-types";
import { radarApi, type TabId } from "./radar-api";

export function useRadarWorkbench(stores: ManagedStore[]) {
  const [activeTab, setActiveTab] = useState<TabId>("niches");
  const [packs, setPacks] = useState<StrategyPackItem[]>([]);
  const [packId, setPackId] = useState("shein-us-women-shoes");
  const [niches, setNiches] = useState<NicheItem[]>([]);
  const [combos, setCombos] = useState<VisualComboItem[]>([]);
  const [candidates, setCandidates] = useState<CandidateItem[]>([]);
  const [timeline, setTimeline] = useState<TimelineCandidate[]>([]);
  const [riskRules, setRiskRules] = useState<RiskRuleItem[]>([]);
  const [supplierWatchlist, setSupplierWatchlist] = useState<SupplierWatchItem[]>([]);
  const [proposals, setProposals] = useState<CalibrationProposalItem[]>([]);

  const [verdictFilter, setVerdictFilter] = useState<string>("");
  const [engineFilter, setEngineFilter] = useState<string>("");
  const [nicheKeyword, setNicheKeyword] = useState<string>("");
  const [nicheLifecycleFilter, setNicheLifecycleFilter] = useState<string>("");
  const [hideBlocked, setHideBlocked] = useState<boolean>(true);
  const [showImportPanel, setShowImportPanel] = useState<boolean>(false);
  const [showExperimentalTabs, setShowExperimentalTabs] = useState<boolean>(false);
  const [selectedNicheIds, setSelectedNicheIds] = useState<Record<string, boolean>>({});
  const [lastDispatchedRunId, setLastDispatchedRunId] = useState<string | null>(null);
  const [expandedCandidateIds, setExpandedCandidateIds] = useState<Record<string, boolean>>({});

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [onlyDelta, setOnlyDelta] = useState<boolean>(false);
  const [refreshSource, setRefreshSource] = useState<"local_csv" | "live_store" | "external_google_trends">("local_csv");
  const defaultStoreId = useMemo(
    () => stores.find((s) => s.connectionStatus === "connected")?.storeId ?? stores[0]?.storeId ?? "",
    [stores],
  );
  const [refreshStoreId, setRefreshStoreId] = useState<string>(defaultStoreId);
  const [showCreatePack, setShowCreatePack] = useState<boolean>(false);

  const fetchRadarData = useCallback(async (selectedPackId: string) => {
    const [packsRes, nichesRes, combosRes, candsRes, timelineRes, rulesRes, watchRes, propRes] = await Promise.all([
      radarApi<{ items: StrategyPackItem[] }>("strategy-packs"),
      radarApi<{ items: NicheItem[] }>(`niches?strategyPackId=${encodeURIComponent(selectedPackId)}&limit=120`),
      radarApi<{ items: VisualComboItem[] }>(`visual-combos?strategyPackId=${encodeURIComponent(selectedPackId)}&limit=30`),
      radarApi<{ items: CandidateItem[] }>(
        `candidates?strategyPackId=${encodeURIComponent(selectedPackId)}${verdictFilter ? `&verdict=${verdictFilter}` : ""}${engineFilter ? `&engineOrigin=${engineFilter}` : ""}`,
      ),
      radarApi<{ items: TimelineCandidate[] }>(`watchlist/timeline?strategyPackId=${encodeURIComponent(selectedPackId)}`),
      radarApi<{ items: RiskRuleItem[] }>(`risk-rules?strategyPackId=${encodeURIComponent(selectedPackId)}`),
      radarApi<{ items: SupplierWatchItem[] }>(`supplier-watchlist?strategyPackId=${encodeURIComponent(selectedPackId)}`),
      radarApi<{ items: CalibrationProposalItem[] }>(`calibration/proposals?strategyPackId=${encodeURIComponent(selectedPackId)}`),
    ]);
    return { packsRes, nichesRes, combosRes, candsRes, timelineRes, rulesRes, watchRes, propRes };
  }, [verdictFilter, engineFilter]);

  const loadAll = useCallback(async (selectedPackId: string) => {
    setBusy(true);
    setError(null);
    try {
      const data = await fetchRadarData(selectedPackId);
      setPacks(data.packsRes.items);
      setNiches(data.nichesRes.items);
      setCombos(data.combosRes.items);
      setCandidates(data.candsRes.items);
      setTimeline(data.timelineRes.items);
      setRiskRules(data.rulesRes.items);
      setSupplierWatchlist(data.watchRes.items);
      setProposals(data.propRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载选品数据失败");
    } finally {
      setBusy(false);
    }
  }, [fetchRadarData]);

  useEffect(() => {
    let active = true;
    fetchRadarData(packId)
      .then((data) => {
        if (!active) return;
        setPacks(data.packsRes.items);
        setNiches(data.nichesRes.items);
        setCombos(data.combosRes.items);
        setCandidates(data.candsRes.items);
        setTimeline(data.timelineRes.items);
        setRiskRules(data.rulesRes.items);
        setSupplierWatchlist(data.watchRes.items);
        setProposals(data.propRes.items);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "加载选品数据失败");
      });
    return () => {
      active = false;
    };
  }, [packId, fetchRadarData]);

  const runAction = useCallback(async (label: string, fn: () => Promise<string | void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const customNotice = await fn();
      setNotice(typeof customNotice === "string" && customNotice ? customNotice : label);
      await loadAll(packId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }, [loadAll, packId]);

  const activePack = packs.find((p) => p.id === packId);
  const clearNiches = useMemo(() => niches.filter((n) => !n.riskStatus.startsWith("blocked")), [niches]);
  const blockedNiches = useMemo(() => niches.filter((n) => n.riskStatus.startsWith("blocked")), [niches]);
  const filteredNiches = useMemo(() => {
    const kw = nicheKeyword.trim().toLowerCase();
    return niches.filter((n) => {
      if (hideBlocked && n.riskStatus.startsWith("blocked")) return false;
      if (onlyDelta && n.deltaStatus !== "new_entry" && n.deltaStatus !== "surging") return false;
      if (nicheLifecycleFilter && n.lifecycleStage !== nicheLifecycleFilter) return false;
      if (kw) {
        const hay = [n.displayName, ...n.canonicalKeywords].join(" ").toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [niches, hideBlocked, onlyDelta, nicheLifecycleFilter, nicheKeyword]);

  const selectableFilteredNiches = useMemo(
    () => filteredNiches.filter((n) => !n.riskStatus.startsWith("blocked")),
    [filteredNiches],
  );
  const selectedNicheIdList = useMemo(
    () => Object.entries(selectedNicheIds).filter(([, checked]) => checked).map(([id]) => id),
    [selectedNicheIds],
  );
  const allFilteredSelected =
    selectableFilteredNiches.length > 0 &&
    selectableFilteredNiches.every((n) => Boolean(selectedNicheIds[n.id]));

  const dispatchNichesToAutoSelection = useCallback(async (nicheIds: string[], labelPrefix?: string) => {
    if (nicheIds.length === 0) return;
    await runAction("已下发至自动选品执行队列。", async () => {
      const res = await radarApi<{
        run?: { runId: string };
        dispatchedNiches?: Array<{ id: string; displayName: string }>;
        keywordCount?: number;
      }>("niches/dispatch", {
        method: "POST",
        body: JSON.stringify({
          strategyPackId: packId,
          nicheIds,
          keywordsPerNiche: 1,
          perKeywordLimit: 30,
          maxCompetitors: Math.min(60, Math.max(20, nicheIds.length * 10)),
          enableVlmReview: true,
        }),
      });
      setLastDispatchedRunId(res.run?.runId ?? null);
      setSelectedNicheIds({});
      const nicheCount = res.dispatchedNiches?.length ?? nicheIds.length;
      const kwCount = res.keywordCount ?? nicheCount;
      return `${labelPrefix ?? `已下发 ${nicheCount} 个选品方向`}（共 ${kwCount} 个核心搜索词）至自动选品后台任务，完成后可在自动选品审核池极速审图。`;
    });
  }, [packId, runAction]);

  const goCount = useMemo(() => candidates.filter((c) => c.verdict === "go").length, [candidates]);
  const watchCount = useMemo(() => candidates.filter((c) => c.verdict === "watch").length, [candidates]);

  const toggleCandidateExpanded = (id: string) => {
    setExpandedCandidateIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return {
    activeTab, setActiveTab,
    packs, packId, setPackId, activePack,
    niches, combos, candidates, timeline, riskRules, supplierWatchlist, proposals,
    verdictFilter, setVerdictFilter, engineFilter, setEngineFilter,
    nicheKeyword, setNicheKeyword, nicheLifecycleFilter, setNicheLifecycleFilter,
    hideBlocked, setHideBlocked, onlyDelta, setOnlyDelta,
    showImportPanel, setShowImportPanel,
    showExperimentalTabs, setShowExperimentalTabs,
    selectedNicheIds, setSelectedNicheIds,
    lastDispatchedRunId, expandedCandidateIds, toggleCandidateExpanded,
    busy, notice, error,
    refreshSource, setRefreshSource, refreshStoreId, setRefreshStoreId, defaultStoreId,
    showCreatePack, setShowCreatePack,
    clearNiches, blockedNiches, filteredNiches, selectableFilteredNiches,
    selectedNicheIdList, allFilteredSelected,
    goCount, watchCount,
    loadAll, runAction, dispatchNichesToAutoSelection,
  };
}
