"use client";

import { useState } from "react";
import type { ListingSchedule } from "@/lib/publication-console-client";
import { recheckLabel } from "@/lib/first-listing-progress";
import { formatDate, publicationFailureLabel } from "./publishing-ui-labels";

/**
 * 发布尝试在平台侧的后续动作：
 * - 等待人工提交：商家在平台页面点完提交后，在这里记录「已提交」或「结果未知」；
 * - 平台处理中 / 结果未知 / 审核拒绝：可手动查询平台状态。
 */
type AttemptProps = {
  compact?: boolean;
  stage?: string | undefined;
  action?: string | undefined;
  schedule?: ListingSchedule | undefined;
  openApi?: boolean;
  openApiReview?: boolean;
  attemptId: string;
  status: string;
  onDone?: () => void | Promise<void>;
};

export function PublicationAttemptActions({ attemptId, status, openApiReview, openApi = false, stage, action, schedule, onDone, compact }: AttemptProps) {
  const [pending, setPending] = useState<string | undefined>();
  const [message, setMessage] = useState("");
  const [platformProductId, setPlatformProductId] = useState("");
  const canSync = ["platform_processing", "result_unknown", "rejected"].includes(status);
  const recheck = stage && ["platform_processing", "published", "result_unknown"].includes(status);
  const awaitingManual = status === "awaiting_manual_submit";
  if ((!canSync && !awaitingManual && !recheck) || stage === "listed" || stage === "rejected" || (stage && status === "rejected")) return null;

  async function call(key: string, path: string, body?: unknown) {
    setPending(key);
    setMessage("");
    try {
      const response = await fetch(`/api/publishing/publication-attempts/${encodeURIComponent(attemptId)}/${path}`, {
        method: "POST",
        ...(body === undefined ? {} : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => ({})) as { code?: string; detail?: string };
        setMessage(publicationFailureLabel(problem.code, problem.detail));
        return;
      }
      const result = await response.json().catch(() => ({})) as { reconciliation?: string };
      if (result.reconciliation === "not_found") setMessage("平台列表里暂时没找到这个商品，请稍后再同步。");
      if (onDone) await onDone(); else window.location.reload();
    } catch {
      setMessage("请求中断，请稍后重试。");
    } finally {
      setPending(undefined);
    }
  }

  const actionClass = compact
    ? "rounded-md bg-[var(--accent-primary)] px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap text-white disabled:opacity-60"
    : "mt-3 rounded-full bg-[#c24b61] px-4 py-2 font-semibold text-white disabled:opacity-60";
  return (
    <div className={compact ? "text-xs" : "mt-4 rounded-2xl border border-[#cbaeb5] bg-[#fff0e7] p-4 text-xs text-[#7b283a]"}>
      {awaitingManual && openApiReview ? <>
        <h3 className="text-sm font-semibold">等待确认提交至 SHEIN</h3>
        <p className="mt-2 leading-5">已完成接口校验。确认后将通过 SHEIN API 提交本次草稿快照。</p>
        <button type="button" disabled={Boolean(pending)}
          onClick={() => void call("submit-api", "manual-result", { state: "submit_openapi" })}
          className="mt-3 rounded-full bg-[#c24b61] px-4 py-2 font-semibold text-white disabled:opacity-60"
        >{pending ? "正在确认…" : "确认通过 API 提交"}</button>
      </> : awaitingManual ? <>
        <h3 className="text-sm font-semibold">请在平台页面完成最终提交</h3>
        <p className="mt-2 leading-5">提交后回来记录结果；平台商品 ID 可选。</p>
        <input
          value={platformProductId}
          onChange={(event) => setPlatformProductId(event.target.value)}
          placeholder="平台商品 ID（可选）"
          aria-label="平台商品 ID"
          className="mt-2 block w-full rounded-lg border border-[#e2cfd0] bg-white px-2 py-1"
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button" disabled={Boolean(pending)}
            onClick={() => void call("submitted", "manual-result", { state: "platform_processing", platformProductId })}
            className="rounded-full bg-[#c24b61] px-4 py-2 font-semibold text-white disabled:opacity-60"
          >{pending === "submitted" ? "正在记录…" : "我已在平台提交"}</button>
          <button
            type="button" disabled={Boolean(pending)}
            onClick={() => void call("unknown", "manual-result", { state: "result_unknown", reason: "manual:unsure" })}
            className="rounded-full border border-[#cbaeb5] px-4 py-2 font-semibold text-[#351b35] disabled:opacity-60"
          >{pending === "unknown" ? "正在记录…" : "不确定是否提交成功"}</button>
        </div>
      </> : null}
      {!compact && (recheck || canSync) ? <AttemptInfo {...{ status, openApi, stage, action, schedule }} /> : null}
      {recheck ? <>
        {!schedule?.paused ? <button type="button" disabled={Boolean(pending)}
          onClick={() => void call("recheck", "first-listing/recheck")}
          className={actionClass}>
          {pending ? "正在复核…" : schedule?.manualRequired ? "重新复核并继续" :
            status === "result_unknown" ? "立即复核提交结果" : recheckLabel(stage, action)}
        </button> : null}
      </> : canSync ? <>
        <button
          type="button" disabled={Boolean(pending)}
          onClick={() => void call("sync", "sync")}
          className={actionClass}
        >{pending === "sync" ? "正在查询…" : openApi ? compact ? "查询审核" : "立即查询 SHEIN 审核结果" : "同步平台状态"}</button>
      </> : null}
      {message ? <p role="alert" className="mt-2 leading-5">{message}</p> : null}
    </div>
  );
}

function AttemptInfo({ status, openApi, stage, action, schedule }: Pick<AttemptProps, "status" | "openApi" | "stage" | "action" | "schedule">) {
  const quoteFirst = stage === "awaiting_quote" && !action && status === "platform_processing";
  return stage ? <>
    {schedule ? <div className="space-y-1 tabular-nums">
      {schedule.timedOut ? <strong role="alert">已等待超过 24 小时，请运营关注</strong> : null}
      <p>下一步　{schedule.nextStep}</p>
      <p>上次检查　{schedule.lastCheckedAt ? formatDate(schedule.lastCheckedAt) : "尚未检查"}</p>
      <p>下次检查　{schedule.paused ? "已暂停" : schedule.nextCheckAt ? formatDate(schedule.nextCheckAt) :
        schedule.manualRequired ? "等待人工复核" : "立即"}</p>
      <p>已等待　{schedule.waitingMinutes} 分钟</p>
    </div> : null}
    {quoteFirst ? <p>系统每15分钟优先查询 SHEIN 议价单，无议价单时再查商品发布审核结果。</p> : null}
  </> : (
    <p className="leading-5">{openApi && status !== "rejected"
      ? "系统每15分钟自动查询 SHEIN 审核结果，也可以手动查询。"
      : "可手动查询平台最新状态。"}{status === "result_unknown" ? "提交结果未知，请先同步，避免重复提交。" : ""}</p>
  );
}
