"use client";

import { useState } from "react";
import type { MarketingProposalView } from "@commerce/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  actionModeBadgeClass,
  actionModeLabel,
  formatDateTimeCn,
  formatDateTimeLa,
  formatMoneyCny,
  formatMoneyUsd,
  formatPct,
  matchSourceLabel,
  proposalStatusBadgeClass,
  proposalStatusLabel,
  riskFlagBadgeClass,
  riskFlagLabel,
} from "./marketing-helpers";

export interface MarketingProposalsTabProps {
  proposals: MarketingProposalView[];
  busyProposalId: string | null;
  onPatchProposal: (
    proposalId: string,
    patch: { targetDropPct?: number; items?: Array<{ skc: string; included: boolean }> },
  ) => Promise<void>;
  onApproveProposal: (proposalId: string, dryRun: boolean) => Promise<void>;
  onExecuteProposal?: (proposalId: string, dryRun: boolean) => Promise<void>;
  onRejectProposal: (proposalId: string, reason: string) => Promise<void>;
}

export function MarketingProposalsTab({
  proposals,
  busyProposalId,
  onPatchProposal,
  onApproveProposal,
  onExecuteProposal,
  onRejectProposal,
}: MarketingProposalsTabProps) {
  const [dropDrafts, setDropDrafts] = useState<Record<string, string>>({});
  const [dropErrors, setDropErrors] = useState<Record<string, string | null>>({});
  const [dryRunMap, setDryRunMap] = useState<Record<string, boolean>>({});
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [confirmProposal, setConfirmProposal] = useState<MarketingProposalView | null>(null);
  const [executeTarget, setExecuteTarget] = useState<{
    proposal: MarketingProposalView;
    dryRun: boolean;
  } | null>(null);
  const [rejectTarget, setRejectTarget] = useState<MarketingProposalView | null>(null);
  const [rejectReason, setRejectReason] = useState("暂不执行，待重新核价");

  const activeProposals = proposals.filter((p) => p.status !== "superseded");
  const supersededCount = proposals.length - activeProposals.length;

  if (activeProposals.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] px-6 py-12 text-center">
        <p className="text-sm font-medium text-[var(--text-primary)]">暂无待确认或已执行提案</p>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          点击右上角「发起只读巡检」后，系统会基于最新在架 SKC、定价方案与在跑活动生成待审批清单（不会自动提交任何折扣）。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {supersededCount > 0 ? (
        <p className="text-xs text-[var(--text-muted)]">
          已折叠 {supersededCount} 条被最新巡检取代的历史提案。
        </p>
      ) : null}

      {activeProposals.map((proposal) => {
        const isPending = proposal.status === "pending_approval";
        const isAppendExisting = proposal.actionMode === "append_existing";
        const canPromoteDryRun =
          proposal.status === "dry_run_verified" && proposal.dryRun && Boolean(onExecuteProposal);
        const canRunApproved =
          proposal.status === "approved" && !proposal.executionJobId && Boolean(onExecuteProposal);
        const isBusy = busyProposalId === proposal.proposalId;
        const draftDrop = dropDrafts[proposal.proposalId] ?? String(proposal.targetDropPct);
        const hasUnsavedDrop =
          !isAppendExisting
          && dropDrafts[proposal.proposalId] !== undefined
          && dropDrafts[proposal.proposalId] !== String(proposal.targetDropPct);
        const dropError = dropErrors[proposal.proposalId] ?? null;
        const isDryRun = dryRunMap[proposal.proposalId] ?? proposal.dryRun;
        const isExpanded = expandedIds[proposal.proposalId] ?? isPending;
        const detailVerification = (proposal.receipt as {
          detailVerification?: {
            verified?: boolean;
            verifiedSkcCount?: number;
            expectedSkcCount?: number;
            campaignStatus?: string;
            detailUrl?: string;
          };
          submitClickCount?: number;
        } | null)?.detailVerification;

        return (
          <section
            key={proposal.proposalId}
            className="overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xs"
          >
            <div className="flex flex-col gap-3 border-b border-[var(--border-default)] p-4 lg:flex-row lg:items-start lg:justify-between">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${actionModeBadgeClass(proposal.actionMode)}`}
                  >
                    {actionModeLabel(proposal.actionMode)}
                  </span>
                  <span
                    className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${proposalStatusBadgeClass(proposal.status)}`}
                  >
                    {proposalStatusLabel(proposal.status)}
                  </span>
                  <span className="text-sm font-semibold text-[var(--text-primary)]">
                    {proposal.activityName}
                  </span>
                  {proposal.resultActivityId ? (
                    <span className="rounded bg-emerald-50 px-2 py-0.5 font-mono text-xs font-medium text-emerald-700">
                      活动ID: {proposal.resultActivityId}
                    </span>
                  ) : null}
                  {proposal.sourceActivityId ? (
                    <span className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-xs text-[var(--text-secondary)]">
                      接档原活动: {proposal.sourceActivityId}
                    </span>
                  ) : null}
                  {proposal.targetActivityId ? (
                    <span className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-xs text-[var(--text-secondary)]">
                      目标活动: {proposal.targetActivityId}
                    </span>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-muted)]">
                  <span>
                    降幅：<strong className="text-[var(--text-primary)]">{proposal.targetDropPct}%</strong>
                  </span>
                  <span>
                    已勾选：<strong className="text-[var(--text-primary)]">{proposal.summary.includedSkcCount}</strong> / {proposal.summary.totalSkcCount} SKC
                  </span>
                  <span>模式：不限量 / 不限购 · {proposal.durationDays} 天</span>
                  <span>
                    计划开始：{formatDateTimeCn(proposal.plannedStartAt)}（LA {formatDateTimeLa(proposal.plannedStartAt)}）
                  </span>
                  {proposal.summary.avgCostMarginPct !== null ? (
                    <span>
                      均成本毛利率：
                      <strong className={proposal.summary.avgCostMarginPct < 0 ? "text-rose-600" : "text-emerald-700"}>
                        {formatPct(proposal.summary.avgCostMarginPct)}
                      </strong>
                    </span>
                  ) : null}
                </div>

                {proposal.riskFlags.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {proposal.riskFlags.map((flag) => (
                      <span
                        key={flag}
                        className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium ${riskFlagBadgeClass(flag)}`}
                      >
                        {riskFlagLabel(flag)}
                        {flag === "loss_risk" && proposal.summary.lossRiskCount > 0
                          ? ` (${proposal.summary.lossRiskCount})`
                          : ""}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isPending ? (
                  <>
                    {isAppendExisting ? (
                      <span className="rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/60 px-2.5 py-1.5 text-xs text-[var(--text-secondary)]">
                        沿用原活动降幅 {proposal.targetDropPct}%
                      </span>
                    ) : (
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 px-2 py-1">
                          <label htmlFor={`drop-${proposal.proposalId}`} className="text-xs text-[var(--text-muted)]">
                            降幅%
                          </label>
                          <input
                            id={`drop-${proposal.proposalId}`}
                            type="number"
                            min={5}
                            max={90}
                            step={1}
                            value={draftDrop}
                            onChange={(e) => {
                              const next = e.target.value;
                              setDropDrafts((prev) => ({ ...prev, [proposal.proposalId]: next }));
                              setDropErrors((prev) => ({ ...prev, [proposal.proposalId]: null }));
                            }}
                            className="w-14 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-xs text-[var(--text-primary)]"
                          />
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              const parsed = Number(draftDrop);
                              if (!Number.isInteger(parsed) || parsed < 5 || parsed > 90) {
                                setDropErrors((prev) => ({
                                  ...prev,
                                  [proposal.proposalId]: "降幅需为 5–90 的整数",
                                }));
                                return;
                              }
                              setDropErrors((prev) => ({ ...prev, [proposal.proposalId]: null }));
                              void onPatchProposal(proposal.proposalId, { targetDropPct: parsed }).then(() => {
                                setDropDrafts((prev) => {
                                  const next = { ...prev };
                                  delete next[proposal.proposalId];
                                  return next;
                                });
                              });
                            }}
                            className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                          >
                            更新降幅
                          </button>
                        </div>
                        {dropError ? (
                          <span className="text-[11px] text-rose-600">{dropError}</span>
                        ) : hasUnsavedDrop ? (
                          <span className="text-[11px] text-amber-700">有未保存修改，请先点击「更新降幅」</span>
                        ) : null}
                      </div>
                    )}

                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border-default)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={isDryRun}
                        onChange={(e) =>
                          setDryRunMap((prev) => ({
                            ...prev,
                            [proposal.proposalId]: e.target.checked,
                          }))
                        }
                        className="size-3.5 rounded"
                      />
                      Dry Run 预演
                    </label>

                    <button
                      type="button"
                      disabled={isBusy || proposal.summary.includedSkcCount === 0 || hasUnsavedDrop}
                      onClick={() => setConfirmProposal(proposal)}
                      className="rounded-md bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white shadow-2xs transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      {isDryRun ? "批准并预演" : "批准并执行"}
                    </button>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setRejectReason("暂不执行，待重新核价");
                        setRejectTarget(proposal);
                      }}
                      className="rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                    >
                      驳回
                    </button>
                  </>
                ) : canPromoteDryRun ? (
                  <>
                    <button
                      type="button"
                      disabled={isBusy || proposal.summary.includedSkcCount === 0}
                      onClick={() => setExecuteTarget({ proposal, dryRun: false })}
                      className="rounded-md bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white shadow-2xs transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      转为正式提交
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setRejectReason("预演后决定暂不执行");
                        setRejectTarget(proposal);
                      }}
                      className="rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                    >
                      驳回
                    </button>
                  </>
                ) : canRunApproved ? (
                  <>
                    <button
                      type="button"
                      disabled={isBusy || proposal.summary.includedSkcCount === 0}
                      onClick={() => setExecuteTarget({ proposal, dryRun: proposal.dryRun })}
                      className="rounded-md bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white shadow-2xs transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      {proposal.dryRun ? "执行 Dry Run" : "执行提交"}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setRejectReason("暂不执行，待重新核价");
                        setRejectTarget(proposal);
                      }}
                      className="rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                    >
                      驳回
                    </button>
                  </>
                ) : null}

                <button
                  type="button"
                  onClick={() =>
                    setExpandedIds((prev) => ({
                      ...prev,
                      [proposal.proposalId]: !isExpanded,
                    }))
                  }
                  className="rounded-md border border-[var(--border-default)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                >
                  {isExpanded ? "收起明细" : "展开明细"}
                </button>
              </div>
            </div>

            {proposal.status === "blocked_captcha" ? (
              <div className="border-b border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800">
                <strong>需要人工处理：</strong>检测到图形验证码或安全验证，系统已按规则立即停止且未绕过验证。
                {proposal.errorDetail ? `（${proposal.errorDetail}）` : ""}
              </div>
            ) : null}

            {proposal.status === "failed" && proposal.errorDetail ? (
              <div className="border-b border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800">
                执行失败：{proposal.errorDetail}
              </div>
            ) : null}

            {detailVerification ? (
              <div className="border-b border-emerald-200 bg-emerald-50/70 px-4 py-2.5 text-xs text-emerald-900">
                回读核验：{detailVerification.verified ? "通过" : "存在差异"} · SKC{" "}
                {detailVerification.verifiedSkcCount ?? 0}/{detailVerification.expectedSkcCount ?? 0}
                {proposal.resultActivityId ? ` · 活动ID ${proposal.resultActivityId}` : ""}
                {detailVerification.campaignStatus ? ` · 平台状态 ${detailVerification.campaignStatus}` : ""}
              </div>
            ) : null}

            {isExpanded ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[880px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-default)] bg-[var(--bg-subtle)]/60 text-[var(--text-muted)]">
                      <th className="px-3 py-2 font-medium">包含</th>
                      <th className="px-3 py-2 font-medium">SKC / SPU / 货号</th>
                      <th className="px-3 py-2 font-medium">颜色</th>
                      <th className="px-3 py-2 font-medium">主码报价 (PP)</th>
                      <th className="px-3 py-2 font-medium">可用库存 (主/PP)</th>
                      <th className="px-3 py-2 font-medium">目标折后价</th>
                      <th className="px-3 py-2 font-medium">估算利润 / 成本毛利</th>
                      <th className="px-3 py-2 font-medium">匹配方案</th>
                      <th className="px-3 py-2 font-medium">风险备注</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-default)]">
                    {proposal.items.map((item) => (
                      <tr
                        key={item.skc}
                        className={item.included ? "hover:bg-[var(--bg-subtle)]/40" : "bg-[var(--bg-subtle)]/30 opacity-60"}
                      >
                        <td className="px-3 py-2">
                          <input
                            type="checkbox"
                            aria-label={`包含 ${item.skc}`}
                            checked={item.included}
                            disabled={!isPending || isBusy}
                            onChange={(e) =>
                              void onPatchProposal(proposal.proposalId, {
                                items: [{ skc: item.skc, included: e.target.checked }],
                              })
                            }
                            className="size-3.5 rounded"
                          />
                        </td>
                        <td className="px-3 py-2 font-mono">
                          <div className="font-medium text-[var(--text-primary)]">{item.skc}</div>
                          <div className="text-[11px] text-[var(--text-muted)]">
                            {item.spu} · {item.productCode || "-"}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-[var(--text-secondary)]">{item.color || "-"}</td>
                        <td className="px-3 py-2 font-mono">
                          <div>{formatMoneyUsd(item.mainPriceUsd)}</div>
                          {item.ppPriceUsd !== null ? (
                            <div className="text-[11px] text-[var(--text-muted)]">
                              PP {formatMoneyUsd(item.ppPriceUsd)}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 font-mono text-[var(--text-secondary)]">
                          {item.totalInventory} ({item.mainInventory}/{item.ppInventory})
                        </td>
                        <td className="px-3 py-2 font-mono">
                          <div className="font-medium text-[var(--text-primary)]">
                            {formatMoneyUsd(item.estimatedActivityUsd)}
                          </div>
                          {item.estimatedPpActivityUsd !== null ? (
                            <div className="text-[11px] text-[var(--text-muted)]">
                              PP {formatMoneyUsd(item.estimatedPpActivityUsd)}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 font-mono">
                          <div
                            className={
                              item.estimatedProfitCny !== null && item.estimatedProfitCny < 0
                                ? "font-semibold text-rose-600"
                                : "text-emerald-700"
                            }
                          >
                            {formatMoneyCny(item.estimatedProfitCny)}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)]">
                            {formatPct(item.estimatedCostMarginPct)}
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <div className="text-[var(--text-primary)]">
                            {item.matchedPlanName ?? "默认兜底"}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)]">
                            {matchSourceLabel(item.matchSource)}
                          </div>
                        </td>
                        <td className="max-w-[260px] px-3 py-2">
                          <div className="flex flex-wrap gap-1">
                            {item.riskFlags.map((flag) => (
                              <span
                                key={flag}
                                className={`inline-flex rounded border px-1 py-0.5 text-[10px] font-medium ${riskFlagBadgeClass(flag)}`}
                              >
                                {riskFlagLabel(flag)}
                              </span>
                            ))}
                          </div>
                          {item.riskNotes ? (
                            <div className="mt-1 text-[11px] text-[var(--text-muted)]">{item.riskNotes}</div>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        );
      })}

      {/* Explicit approval confirmation dialog */}
      <AlertDialog
        open={confirmProposal !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmProposal(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {(confirmProposal && (dryRunMap[confirmProposal.proposalId] ?? confirmProposal.dryRun))
                ? "确认批准并执行 Dry Run 预演？"
                : "确认批准并提交 SHEIN 限时折扣？"}
            </AlertDialogTitle>
            {confirmProposal ? (
              <AlertDialogDescription asChild>
                <div className="space-y-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                  <p>
                    操作模式：<strong>{actionModeLabel(confirmProposal.actionMode)}</strong>（不限量 / 不限购 ·{" "}
                    {confirmProposal.durationDays} 天）
                  </p>
                  <p>
                    活动名称：<span className="font-mono text-[var(--text-primary)]">{confirmProposal.activityName}</span>
                  </p>
                  <p>
                    目标降幅：<strong>{confirmProposal.targetDropPct}%</strong> · 勾选 SKC：
                    <strong>{confirmProposal.summary.includedSkcCount}</strong> 个
                  </p>
                  {confirmProposal.summary.lossRiskCount > 0 ? (
                    <p className="rounded border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-rose-700">
                      注意：当前包含 <strong>{confirmProposal.summary.lossRiskCount}</strong> 个按主码折后估算亏损的 SKC，请确认是否继续放行。
                    </p>
                  ) : null}
                  {confirmProposal.targetDropPct >= 50 ? (
                    <p className="rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-amber-800">
                      降幅 ≥50%：执行器将在提交前逐条核验平台确认弹窗，任一 SKU 偏离 ±0.5% 将自动取消。
                    </p>
                  ) : null}
                  <p className="text-[var(--text-muted)]">
                    {(dryRunMap[confirmProposal.proposalId] ?? confirmProposal.dryRun)
                      ? "Dry Run 模式下会在点击「提交」前停止，仅返回提交前核验审计。"
                      : "提交后不会自动重试重复点击，系统将强制回读活动详情页核验 Activity ID 与折扣价。"}
                  </p>
                </div>
              </AlertDialogDescription>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!confirmProposal) return;
                const dryRun = dryRunMap[confirmProposal.proposalId] ?? confirmProposal.dryRun;
                const targetId = confirmProposal.proposalId;
                setConfirmProposal(null);
                void onApproveProposal(targetId, dryRun);
              }}
            >
              确认批准
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Promote dry_run_verified / execute approved confirmation dialog */}
      <AlertDialog
        open={executeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setExecuteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {executeTarget?.dryRun
                ? "确认派发 Dry Run 预演？"
                : "确认将提案转为正式提交 SHEIN 限时折扣？"}
            </AlertDialogTitle>
            {executeTarget ? (
              <AlertDialogDescription asChild>
                <div className="space-y-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                  <p>
                    活动名称：<span className="font-mono text-[var(--text-primary)]">{executeTarget.proposal.activityName}</span>
                  </p>
                  <p>
                    目标降幅：<strong>{executeTarget.proposal.targetDropPct}%</strong> · 勾选 SKC：
                    <strong>{executeTarget.proposal.summary.includedSkcCount}</strong> 个
                  </p>
                  <p className="text-[var(--text-muted)]">
                    {executeTarget.dryRun
                      ? "预演会在点击「提交」前停止。"
                      : "本次将实际点击 SellerHub「提交」且仅点击一次，完成后强制回读详情页核验 Activity ID。"}
                  </p>
                </div>
              </AlertDialogDescription>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!executeTarget || !onExecuteProposal) return;
                const { proposal, dryRun } = executeTarget;
                setExecuteTarget(null);
                void onExecuteProposal(proposal.proposalId, dryRun);
              }}
            >
              确认执行
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Reject dialog */}
      <AlertDialog
        open={rejectTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRejectTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>驳回折扣提案</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-xs text-[var(--text-secondary)]">
                <p>提案：{rejectTarget?.activityName}</p>
                <textarea
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  rows={2}
                  placeholder="填写驳回原因（可选）"
                  className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                />
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!rejectTarget) return;
                const id = rejectTarget.proposalId;
                const reason = rejectReason;
                setRejectTarget(null);
                void onRejectProposal(id, reason);
              }}
            >
              确认驳回
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
