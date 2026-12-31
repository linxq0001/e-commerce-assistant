"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  MarketingDiscountCampaignView,
  MarketingOverviewResponse,
  MarketingPlatformCampaignView,
  MarketingProposalView,
  MarketingStoreSkcView,
} from "@commerce/contracts";
import {
  approveMarketingProposal,
  executeMarketingProposal,
  fetchMarketingOverview,
  fetchMarketingProposals,
  fetchMarketingStoreCampaigns,
  fetchMarketingStoreSkcs,
  patchMarketingProposal,
  rejectMarketingProposal,
  triggerMarketingInspection,
} from "@/lib/marketing-service-client";
import { MarketingCampaignsTab } from "./marketing-campaigns-tab";
import { MarketingProposalsTab } from "./marketing-proposals-tab";
import { MarketingSkcsTab } from "./marketing-skcs-tab";

type WorkspaceTab = "proposals" | "campaigns" | "skcs";

export function MarketingWorkspace() {
  const [overview, setOverview] = useState<MarketingOverviewResponse | null>(null);
  const [selectedStoreId, setSelectedStoreId] = useState<string>("");
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("proposals");
  const [proposals, setProposals] = useState<MarketingProposalView[]>([]);
  const [discountCampaigns, setDiscountCampaigns] = useState<MarketingDiscountCampaignView[]>([]);
  const [platformCampaigns, setPlatformCampaigns] = useState<MarketingPlatformCampaignView[]>([]);
  const [skcs, setSkcs] = useState<MarketingStoreSkcView[]>([]);

  const [loading, setLoading] = useState(true);
  const [inspecting, setInspecting] = useState(false);
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const skipNextEffectStoreIdRef = useRef<string | null>(null);

  const loadAll = useCallback(async (requestedStoreId?: string, silent = false) => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const seq = ++requestSeqRef.current;

    if (!silent) setLoading(true);
    setError(null);
    try {
      const ov = await fetchMarketingOverview(requestedStoreId || undefined, controller.signal);
      if (controller.signal.aborted || seq !== requestSeqRef.current) return;
      setOverview(ov);
      const effectiveStoreId = requestedStoreId || ov.selectedStoreId || "";
      if (effectiveStoreId && effectiveStoreId !== requestedStoreId) {
        skipNextEffectStoreIdRef.current = effectiveStoreId;
        setSelectedStoreId(effectiveStoreId);
      }
      if (!effectiveStoreId) {
        setProposals([]);
        setDiscountCampaigns([]);
        setPlatformCampaigns([]);
        setSkcs([]);
        return;
      }
      const [propRes, campRes, skcRes] = await Promise.all([
        fetchMarketingProposals(effectiveStoreId, undefined, controller.signal),
        fetchMarketingStoreCampaigns(effectiveStoreId, controller.signal),
        fetchMarketingStoreSkcs(effectiveStoreId, {}, controller.signal),
      ]);
      if (controller.signal.aborted || seq !== requestSeqRef.current) return;
      setProposals(propRes.items);
      setDiscountCampaigns(campRes.discountCampaigns);
      setPlatformCampaigns(campRes.platformCampaigns);
      setSkcs(skcRes.items);
    } catch (err) {
      if (controller.signal.aborted || seq !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : "加载营销活动数据失败");
    } finally {
      if (!silent && !controller.signal.aborted && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (skipNextEffectStoreIdRef.current !== null && skipNextEffectStoreIdRef.current === selectedStoreId) {
      skipNextEffectStoreIdRef.current = null;
      return;
    }
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const seq = ++requestSeqRef.current;
    const requestedStoreId = selectedStoreId || undefined;
    void (async () => {
      try {
        const ov = await fetchMarketingOverview(requestedStoreId, controller.signal);
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        setOverview(ov);
        const effectiveStoreId = requestedStoreId || ov.selectedStoreId || "";
        if (effectiveStoreId && effectiveStoreId !== requestedStoreId) {
          skipNextEffectStoreIdRef.current = effectiveStoreId;
          setSelectedStoreId(effectiveStoreId);
        }
        if (!effectiveStoreId) {
          setProposals([]);
          setDiscountCampaigns([]);
          setPlatformCampaigns([]);
          setSkcs([]);
          setError(null);
          return;
        }
        const [propRes, campRes, skcRes] = await Promise.all([
          fetchMarketingProposals(effectiveStoreId, undefined, controller.signal),
          fetchMarketingStoreCampaigns(effectiveStoreId, controller.signal),
          fetchMarketingStoreSkcs(effectiveStoreId, {}, controller.signal),
        ]);
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        setProposals(propRes.items);
        setDiscountCampaigns(campRes.discountCampaigns);
        setPlatformCampaigns(campRes.platformCampaigns);
        setSkcs(skcRes.items);
        setError(null);
      } catch (err) {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        setError(err instanceof Error ? err.message : "加载营销活动数据失败");
      } finally {
        if (!controller.signal.aborted && seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    })();
    return () => {
      controller.abort();
    };
  }, [selectedStoreId]);

  const hasActiveJobs = (overview?.recentJobs ?? []).some(
    (job) => job.status === "queued" || job.status === "running",
  );

  useEffect(() => {
    if (!hasActiveJobs) return;
    const timer = window.setInterval(() => {
      void loadAll(selectedStoreId || undefined, true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [hasActiveJobs, selectedStoreId, loadAll]);

  const handleInspect = async () => {
    if (!selectedStoreId) return;
    setInspecting(true);
    setNotice(null);
    setError(null);
    try {
      const res = await triggerMarketingInspection(selectedStoreId, true);
      setNotice(
        res.reused
          ? `已有只读巡检任务正在运行（Job ${res.jobId.slice(0, 8)}），完成后将自动刷新。`
          : `已派发只读巡检任务（Job ${res.jobId.slice(0, 8)}），请保持紫鸟店铺在线。本巡检不会自动提交折扣。`,
      );
      await loadAll(selectedStoreId, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "派发只读巡检任务失败");
    } finally {
      setInspecting(false);
    }
  };

  const handlePatchProposal = async (
    proposalId: string,
    patch: { targetDropPct?: number; items?: Array<{ skc: string; included: boolean }> },
  ) => {
    setBusyProposalId(proposalId);
    setError(null);
    try {
      await patchMarketingProposal(proposalId, patch);
      await loadAll(selectedStoreId || undefined, true);
      setNotice("提案参数已更新并重新计算利润与风险标记。");
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新提案失败");
    } finally {
      setBusyProposalId(null);
    }
  };

  const handleApproveProposal = async (proposalId: string, dryRun: boolean) => {
    setBusyProposalId(proposalId);
    setError(null);
    setNotice(null);
    try {
      const res = await approveMarketingProposal(proposalId, { dryRun, enqueueExecution: true });
      setNotice(
        dryRun
          ? `提案已批准并派发 Dry Run 预演任务（Job ${res.execution?.jobId.slice(0, 8) ?? "-"}），将在点击提交前停止。`
          : `提案已批准并派发执行任务（Job ${res.execution?.jobId.slice(0, 8) ?? "-"}），完成后将回读详情页核验 Activity ID。`,
      );
      await loadAll(selectedStoreId || undefined, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "批准提案失败");
    } finally {
      setBusyProposalId(null);
    }
  };

  const handleExecuteProposal = async (proposalId: string, dryRun: boolean) => {
    setBusyProposalId(proposalId);
    setError(null);
    setNotice(null);
    try {
      const res = await executeMarketingProposal(proposalId, { dryRun });
      setNotice(
        dryRun
          ? `已派发 Dry Run 预演任务（Job ${res.execution.jobId.slice(0, 8)}），将在点击提交前停止。`
          : `已转为正式执行并派发任务（Job ${res.execution.jobId.slice(0, 8)}），完成后将回读详情页核验 Activity ID。`,
      );
      await loadAll(selectedStoreId || undefined, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "派发执行任务失败");
    } finally {
      setBusyProposalId(null);
    }
  };

  const handleRejectProposal = async (proposalId: string, reason: string) => {
    setBusyProposalId(proposalId);
    setError(null);
    setNotice(null);
    try {
      await rejectMarketingProposal(proposalId, reason);
      setNotice("提案已驳回，不会执行任何提交。");
      await loadAll(selectedStoreId || undefined, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "驳回提案失败");
    } finally {
      setBusyProposalId(null);
    }
  };

  const kpis = overview?.kpis;
  const stores = overview?.stores ?? [];

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            营销活动与限时折扣
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            半自动「先只读巡检 → 人工确认 → 再提交执行」闭环，严禁绕过审批自动提报折扣或平台活动。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="选择店铺"
            value={selectedStoreId}
            onChange={(e) => setSelectedStoreId(e.target.value)}
            className="h-9 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)]"
          >
            {stores.length === 0 ? (
              <option value="">暂无店铺</option>
            ) : (
              stores.map((store) => (
                <option key={store.storeId} value={store.storeId}>
                  {store.name} ({store.platformStoreId})
                  {store.ziniaoReady ? "" : " [未绑紫鸟]"}
                </option>
              ))
            )}
          </select>

          <button
            type="button"
            disabled={!selectedStoreId || inspecting}
            onClick={() => void handleInspect()}
            className="inline-flex h-9 items-center rounded-md bg-[var(--accent-primary)] px-3.5 text-xs font-medium text-white shadow-2xs transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {inspecting ? "派发中…" : "发起只读巡检"}
          </button>
        </div>
      </div>

      {notice ? (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs text-blue-800">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800">
          {error}
        </div>
      ) : null}

      {/* KPI summary strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <KpiCard label="在架 SKC" value={kpis ? String(kpis.onlineSkcCount) : "-"} sub={`有库存 ${kpis?.inStockSkcCount ?? 0}`} />
        <KpiCard
          label="折扣覆盖率"
          value={kpis ? `${kpis.coveragePct.toFixed(1)}%` : "-"}
          sub={`已覆盖 ${kpis?.coveredSkcCount ?? 0} / 未覆盖 ${kpis?.uncoveredInStockCount ?? 0}`}
        />
        <KpiCard
          label="即将到期活动"
          value={kpis ? String(kpis.expiringSoonCampaignCount) : "-"}
          sub="≤7天且未接档"
          tone={kpis && kpis.expiringSoonCampaignCount > 0 ? "warn" : "neutral"}
        />
        <KpiCard
          label="待确认提案"
          value={kpis ? String(kpis.pendingProposalCount) : "-"}
          sub={`已执行 ${kpis?.executedProposalCount ?? 0}`}
          tone={kpis && kpis.pendingProposalCount > 0 ? "warn" : "neutral"}
        />
        <KpiCard
          label="估算亏损预警"
          value={kpis ? String(kpis.lossRiskItemCount) : "-"}
          sub="按主码报价测算"
          tone={kpis && kpis.lossRiskItemCount > 0 ? "danger" : "neutral"}
        />
        <KpiCard
          label="平台托管 / 建议跳过"
          value={kpis ? `${kpis.hostedPlatformCampaignCount} / ${kpis.skipRecommendedCampaignCount}` : "-"}
          sub="100%商家承担叠加券跳过"
          tone={kpis && kpis.skipRecommendedCampaignCount > 0 ? "danger" : "neutral"}
        />
      </div>

      {/* Live job status strip */}
      {overview && overview.recentJobs.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs">
          <span className="font-medium text-[var(--text-secondary)]">最近任务：</span>
          {overview.recentJobs.slice(0, 4).map((job) => (
            <span
              key={job.id}
              className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono text-[11px] ${
                job.status === "succeeded"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : job.status === "running" || job.status === "queued"
                    ? "border-blue-200 bg-blue-50 text-blue-700"
                    : "border-rose-200 bg-rose-50 text-rose-700"
              }`}
            >
              <span>{job.type === "marketing.shein.inspect" ? "巡检" : "执行"}</span>
              <span>{job.status}</span>
              {job.errorCode ? <span>({job.errorCode})</span> : null}
            </span>
          ))}
        </div>
      ) : null}

      {/* Navigation tabs */}
      <div className="flex gap-1 border-b border-[var(--border-default)]">
        {[
          { key: "proposals" as const, label: `待确认执行清单 (${proposals.filter((p) => p.status !== "superseded").length})` },
          { key: "campaigns" as const, label: `在跑折扣与平台活动 (${discountCampaigns.length + platformCampaigns.length})` },
          { key: "skcs" as const, label: `全店 SKC 覆盖明细 (${skcs.length})` },
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            className={`-mb-px border-b-2 px-4 py-2 text-xs font-medium transition-colors ${
              activeTab === tab.key
                ? "border-[var(--accent-primary)] text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-6 py-12 text-center text-xs text-[var(--text-muted)]">
          正在加载营销活动与折扣数据…
        </div>
      ) : activeTab === "proposals" ? (
        <MarketingProposalsTab
          proposals={proposals}
          busyProposalId={busyProposalId}
          onPatchProposal={handlePatchProposal}
          onApproveProposal={handleApproveProposal}
          onExecuteProposal={handleExecuteProposal}
          onRejectProposal={handleRejectProposal}
        />
      ) : activeTab === "campaigns" ? (
        <MarketingCampaignsTab
          discountCampaigns={discountCampaigns}
          platformCampaigns={platformCampaigns}
        />
      ) : (
        <MarketingSkcsTab skcs={skcs} />
      )}
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  tone = "neutral",
}: {
  label: string;
  value: string;
  sub: string;
  tone?: "neutral" | "warn" | "danger";
}) {
  const toneClass =
    tone === "danger"
      ? "text-rose-700"
      : tone === "warn"
        ? "text-amber-700"
        : "text-[var(--text-primary)]";
  return (
    <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-3 shadow-2xs">
      <div className="text-[11px] font-medium text-[var(--text-muted)]">{label}</div>
      <div className={`mt-1 font-mono text-lg font-semibold ${toneClass}`}>{value}</div>
      <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{sub}</div>
    </div>
  );
}
