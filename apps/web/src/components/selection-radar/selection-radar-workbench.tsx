"use client";

import type { ManagedStore } from "@/lib/store-service-client";
import { SelectionCenterSubnav } from "@/components/navigation/domain-subnav";
import type { TabId } from "./radar-api";
import { useRadarWorkbench } from "./use-radar-workbench";
import { RadarHeaderAndSummary } from "./radar-header-and-create-pack";
import { RadarNichesTab } from "./radar-niches-tab";
import { RadarCandidatesTab } from "./radar-candidates-tab";
import { RadarPushTimelineTab, RadarWatchlistTab } from "./radar-push-and-watchlist-tabs";
import { RadarGuardrailsTab } from "./radar-guardrails-tab";

export function SelectionRadarWorkbench({ stores = [] }: { stores?: ManagedStore[] }) {
  const wb = useRadarWorkbench(stores);

  return (
    <main className="mx-auto max-w-[1440px] space-y-5 px-4 py-4 sm:px-6 sm:py-5 lg:px-7">
      <SelectionCenterSubnav />
      <RadarHeaderAndSummary
        stores={stores}
        packs={wb.packs}
        packId={wb.packId}
        setPackId={wb.setPackId}
        refreshSource={wb.refreshSource}
        setRefreshSource={wb.setRefreshSource}
        refreshStoreId={wb.refreshStoreId}
        setRefreshStoreId={wb.setRefreshStoreId}
        defaultStoreId={wb.defaultStoreId}
        showCreatePack={wb.showCreatePack}
        setShowCreatePack={wb.setShowCreatePack}
        showImportPanel={wb.showImportPanel}
        setShowImportPanel={wb.setShowImportPanel}
        setActiveTab={wb.setActiveTab}
        setHideBlocked={wb.setHideBlocked}
        setVerdictFilter={wb.setVerdictFilter}
        clearNichesCount={wb.clearNiches.length}
        blockedNichesCount={wb.blockedNiches.length}
        goCount={wb.goCount}
        watchCount={wb.watchCount}
        timelineCount={wb.timeline.length}
        busy={wb.busy}
        notice={wb.notice}
        error={wb.error}
        lastDispatchedRunId={wb.lastDispatchedRunId}
        loadAll={wb.loadAll}
        runAction={wb.runAction}
      />

      <nav className="flex flex-wrap items-center justify-between gap-2 border-b pb-2" style={{ borderColor: "var(--border-default)" }}>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ["niches", `① 商机异动与下发 (${wb.clearNiches.length})`],
              ["watchlist", `② 盯盘预警 (${wb.timeline.length})`],
              ["guardrails", `③ 规则、防跑偏与自动化 (${wb.riskRules.length})`],
              ...(wb.showExperimentalTabs
                ? ([
                    ["candidates", `实验区：雷达选品单 (${wb.candidates.length})`],
                    ["push_timeline", `实验区：1688 测款 (${wb.supplierWatchlist.length})`],
                  ] as Array<[TabId, string]>)
                : []),
            ] as Array<[TabId, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => wb.setActiveTab(id)}
              className="rounded-lg px-4 py-2 text-sm font-semibold transition"
              style={
                wb.activeTab === id
                  ? { background: "var(--accent-ink)", color: "#ffffff" }
                  : { background: "var(--bg-surface)", color: "var(--text-secondary)", border: "1px solid var(--border-default)" }
              }
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => {
            wb.setShowExperimentalTabs((prev) => {
              const next = !prev;
              if (!next && (wb.activeTab === "candidates" || wb.activeTab === "push_timeline")) {
                wb.setActiveTab("niches");
              }
              return next;
            });
          }}
          className="rounded-lg border px-3 py-1.5 text-xs font-medium"
          style={{ background: "var(--bg-subtle)", borderColor: "var(--border-default)", color: "var(--text-muted)" }}
        >
          {wb.showExperimentalTabs ? "收起实验区工具" : "展开实验区（1688 测款 / 雷达单）"}
        </button>
      </nav>

      {wb.activeTab === "niches" && (
        <RadarNichesTab
          packId={wb.packId}
          busy={wb.busy}
          showImportPanel={wb.showImportPanel}
          setShowImportPanel={wb.setShowImportPanel}
          showExperimentalTabs={wb.showExperimentalTabs}
          combos={wb.combos}
          niches={wb.niches}
          blockedNichesCount={wb.blockedNiches.length}
          filteredNiches={wb.filteredNiches}
          selectableFilteredNiches={wb.selectableFilteredNiches}
          nicheKeyword={wb.nicheKeyword}
          setNicheKeyword={wb.setNicheKeyword}
          nicheLifecycleFilter={wb.nicheLifecycleFilter}
          setNicheLifecycleFilter={wb.setNicheLifecycleFilter}
          onlyDelta={wb.onlyDelta}
          setOnlyDelta={wb.setOnlyDelta}
          hideBlocked={wb.hideBlocked}
          setHideBlocked={wb.setHideBlocked}
          selectedNicheIds={wb.selectedNicheIds}
          setSelectedNicheIds={wb.setSelectedNicheIds}
          selectedNicheIdList={wb.selectedNicheIdList}
          allFilteredSelected={wb.allFilteredSelected}
          runAction={wb.runAction}
          dispatchNichesToAutoSelection={wb.dispatchNichesToAutoSelection}
        />
      )}

      {wb.activeTab === "candidates" && (
        <RadarCandidatesTab
          busy={wb.busy}
          candidates={wb.candidates}
          verdictFilter={wb.verdictFilter}
          setVerdictFilter={wb.setVerdictFilter}
          engineFilter={wb.engineFilter}
          setEngineFilter={wb.setEngineFilter}
          expandedCandidateIds={wb.expandedCandidateIds}
          toggleCandidateExpanded={wb.toggleCandidateExpanded}
          runAction={wb.runAction}
        />
      )}

      {wb.activeTab === "push_timeline" && (
        <RadarPushTimelineTab
          packId={wb.packId}
          busy={wb.busy}
          supplierWatchlist={wb.supplierWatchlist}
          timeline={wb.timeline}
          setActiveTab={wb.setActiveTab}
          runAction={wb.runAction}
        />
      )}

      {wb.activeTab === "watchlist" && (
        <RadarWatchlistTab
          packId={wb.packId}
          busy={wb.busy}
          timeline={wb.timeline}
          runAction={wb.runAction}
        />
      )}

      {wb.activeTab === "guardrails" && (
        <RadarGuardrailsTab
          packId={wb.packId}
          activePack={wb.activePack}
          stores={stores}
          riskRules={wb.riskRules}
          proposals={wb.proposals}
          busy={wb.busy}
          runAction={wb.runAction}
        />
      )}
    </main>
  );
}
