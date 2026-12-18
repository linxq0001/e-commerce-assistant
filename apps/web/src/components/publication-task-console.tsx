"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FailureReason, ProductThumbnail, sourcePlatformShortLabel } from "./publication-record";
import {
  deletePublicationHistories,
  PublicationDelete,
  publicationHistoryRemovalRisks,
} from "./publication-history-delete";
import type { PublicationConsoleData, PublicationTaskSummary } from "@/lib/publication-console-client";
import { listingProgress, stages } from "@/lib/first-listing-progress";
import { PublicationProgress } from "./publication-progress";
import { PublicationAttemptActions } from "./publication-attempt-actions";
import {
  formatDate, statusLabel, publicationResultTone, publicationTaskStatusLabel,
  platformLabel,
  publicationAttemptReasonLabel,
  publicationFailureLabel,
  publicationStepLabel,
  publicationTaskEventLabel,
} from "./publishing-ui-labels";

function groupByProduct(tasks: PublicationTaskSummary[]) {
  const groups = new Map<string, PublicationTaskSummary[]>();
  for (const task of tasks) {
    const key = task.productCode ? "code:" + task.productCode : "draft:" + task.draftId;
    const group = groups.get(key) ?? [];
    group.push(task);
    groups.set(key, group);
  }
  return groups;
}

export function shouldPollPublicationTasks(options: { visible: boolean; taskCount: number }): boolean {
  return options.visible;
}

export function PublicationTaskConsole({ initialTasks: tasks, initialAttemptId, records, data }: {
  initialTasks: PublicationTaskSummary[];
  initialAttemptId?: string | undefined;
  records?: boolean;
  data?: Pick<PublicationConsoleData, "selected" | "timeline">;
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [pendingCommand, setPendingCommand] = useState<string | undefined>();
  const selected = data?.selected ?? tasks.find(task => task.attemptId === initialAttemptId);
  const productGroups = useMemo(
    () => (records ? [] : Array.from(groupByProduct(tasks))),
    [records, tasks],
  );
  const selectableKeys = records ? tasks.map(task => task.attemptId) : productGroups.map(([key]) => key);
  const activeSelectedKeys = selectedKeys.filter(key => selectableKeys.includes(key));
  const allSelected = selectableKeys.length > 0 && activeSelectedKeys.length === selectableKeys.length;
  const refresh = useCallback(async () => router.refresh(), [router]);
  const toggleSelect = useCallback((key: string) => {
    setSelectedKeys(prev => (prev.includes(key) ? prev.filter(item => item !== key) : [...prev, key]));
  }, []);
  const toggleSelectAll = useCallback(() => {
    setSelectedKeys(allSelected ? [] : selectableKeys);
  }, [allSelected, selectableKeys]);
  const batchDelete = useCallback(async () => {
    const targets = records
      ? activeSelectedKeys.map(attemptId => ({ key: attemptId, attemptId, scope: "record" as const }))
      : productGroups
          .filter(([key]) => activeSelectedKeys.includes(key))
          .map(([key, group]) => ({ key, attemptId: group[0]!.attemptId, scope: "product" as const }));
    if (!targets.length) return;
    const targetSummary = records
      ? `已选中的 ${targets.length} 条发布记录`
      : `已选中的 ${targets.length} 款商品（所有店铺，含筛选外的店铺）的全部历史`;
    if (!window.confirm([`确定批量删除${targetSummary}？`, ...publicationHistoryRemovalRisks].join("\n"))) return;
    setBatchDeleting(true);
    try {
      const result = await deletePublicationHistories(targets);
      if (result.succeededKeys.length > 0) {
        const succeeded = new Set(result.succeededKeys);
        setSelectedKeys(prev => prev.filter(key => !succeeded.has(key)));
      }
      if (result.failed.length > 0) {
        window.alert(`${result.failed.length} 项删除失败：${result.failed[0]!.detail}`);
      }
      await refresh();
    } finally {
      setBatchDeleting(false);
    }
  }, [activeSelectedKeys, productGroups, records, refresh]);
  const focus = useCallback((id?: string) => {
    setError(undefined);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("attemptId", id);
    else url.searchParams.delete("attemptId");
    router.replace(url.pathname + url.search, { scroll: false });
  }, [router]);

  useEffect(() => {
    const update = () => {
      if (shouldPollPublicationTasks({ visible: !document.hidden, taskCount: tasks.length })) void refresh();
    };
    const timer = setInterval(update, 15_000);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [refresh, tasks.length]);

  useEffect(() => {
    if (initialAttemptId) dialog.current?.showModal();
  }, [initialAttemptId]);

  const runCommand = useCallback(async (
    attemptId: string,
    command: "pause" | "resume" | "retry-upload",
  ) => {
    setPendingCommand(`${attemptId}:${command}`);
    setError(undefined);
    try {
      const response = await fetch(
        `/api/publishing/publication-tasks/${encodeURIComponent(attemptId)}/${command}`,
        { method: "POST" },
      );
      const body = await response.json().catch(() => ({})) as {
        code?: string; detail?: string;
      };
      if (!response.ok) {
        setError(publicationFailureLabel(body.code, body.detail));
        await refresh();
        return;
      }
      await refresh();
    } catch {
      setError("发布服务暂不可用，请稍后重试。");
    } finally {
      setPendingCommand(undefined);
    }
  }, [refresh]);

  const confirmAuthorization = useCallback(async (attemptId: string, challengeId: string) => {
    setPendingCommand(`${attemptId}:authorize`);
    setError(undefined);
    try {
      const response = await fetch(
        `/api/publishing/publication-attempts/${encodeURIComponent(attemptId)}/browser-authorization`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ challengeId, confirmed: true }),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { code?: string; detail?: string };
        setError(publicationFailureLabel(body.code, body.detail));
      }
    } catch {
      setError("发布服务暂不可用，请稍后重试。");
    } finally {
      setPendingCommand(undefined);
      await refresh();
    }
  }, [refresh]);

  function row(task: PublicationTaskSummary) {
    const record = task.history;
    const label = listingProgress(task)?.label ?? publicationTaskStatusLabel(task);
    const reason = task.status === "result_unknown" ? "先同步，勿重复提交" : task.listingReason || record?.failureReason;
    return (
      <li key={task.attemptId} id={`task-${task.attemptId}`} className={`grid min-w-0 items-center gap-2 border-t border-[var(--border-cell)] px-3 py-2 text-sm ${records ? recordGrid : "lg:grid-cols-[minmax(0,1fr)_7rem_13rem]"}`}>
        {records && record ? <>
          <div className="flex min-w-0 items-center gap-2">
            <input
              type="checkbox"
              aria-label={`选择记录 ${record.productCode || record.title || task.attemptId}`}
              checked={activeSelectedKeys.includes(task.attemptId)}
              onChange={() => toggleSelect(task.attemptId)}
              className="h-3.5 w-3.5 shrink-0 accent-[var(--accent-brand)]"
            />
            <ProductThumbnail record={record} />
            <div className="min-w-0">
              <p className="truncate font-mono font-semibold">{record.productCode || "无货号"}</p>
              <p className="truncate" title={record.title ?? ""}>{record.title || "无标题"}</p>
            </div>
          </div>
          <div className="min-w-0 text-xs">
            {record.sourceUrl ? <a href={record.sourceUrl} rel="noreferrer" target="_blank" className="font-semibold text-[var(--accent-brand)] underline">{sourcePlatformShortLabel(record.sourcePlatform)} ↗</a> : record.sourcePlatform || "来源不可用"}
            <p className="wrap-anywhere lg:truncate" title={task.storeName}>{platformLabel(task.platform)} · {task.storeName}</p>
          </div>
          <div className="min-w-0 text-xs">
            <span className={`inline-block max-w-full truncate rounded-md px-2 py-1 font-semibold ${publicationResultTone(task.group === "failed" ? "failed" : task.bucket === "active" || task.attention ? "platform_processing" : task.status)}`}>{label}</span>
            {reason ? <p className="line-clamp-2 wrap-anywhere lg:block lg:truncate" title={reason}>{reason}</p> : null}
          </div>
          <div className="col-span-full font-mono text-xs leading-5 lg:col-span-1">
            <span className="lg:block">开始 {formatDate(record.startedAt)} </span>
            <span>结束 {record.finishedAt ? formatDate(record.finishedAt) : "—"}</span>
          </div>
        </> : <>
          {task.status === "cancelled" || task.listingStage === "rejected"
            ? <span>{task.storeName} · {label}</span>
            : <PublicationProgress task={task} />}
          <time className="text-xs tabular-nums">{formatDate(task.updatedAt)}</time>
        </>}
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 text-xs wrap-anywhere">
          {task.archived ? <span>已归档</span> : null}
          {["result_unknown", "platform_processing", "rejected"].includes(task.status) && !task.listingStage ?
            <PublicationAttemptActions compact status={task.status} attemptId={task.attemptId} openApi={!!task.openApi} onDone={refresh} /> : null}
          {record?.firstListing?.canList ? <form method="post" action={`/api/publishing/publication-attempts/${encodeURIComponent(task.attemptId)}/first-listing`}>
            <button className="rounded-md border px-3 py-1.5" type="submit">上架</button>
          </form> : null}
          <PublicationDelete task={task} scope={records ? "record" : "store"} onDeleted={refresh} />
          <button type="button" aria-expanded={initialAttemptId === task.attemptId} onClick={() => focus(task.attemptId)}
            className="py-2 font-semibold text-[var(--accent-brand)]">详情 ›</button>
        </div>
      </li>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
        <div className="flex flex-wrap items-center gap-3">
          {tasks.length ? (
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-[var(--text-primary)]">
              <input
                type="checkbox"
                aria-label={records ? "全选当前页记录" : "全选当前页商品"}
                checked={allSelected}
                onChange={toggleSelectAll}
                className="h-3.5 w-3.5 accent-[var(--accent-brand)]"
              />
              <span>全选</span>
            </label>
          ) : null}
          <span>{records ? "每次发布单独记录" : "每店显示最新一次发布"} · 待处理优先</span>
        </div>
        <div className="flex items-center gap-3">
          {activeSelectedKeys.length > 0 ? (
            <>
              <span>已选 {activeSelectedKeys.length} {records ? "条记录" : "款商品"}</span>
              <button
                type="button"
                disabled={batchDeleting}
                onClick={batchDelete}
                className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1 font-semibold text-red-800 hover:bg-red-100 disabled:opacity-60"
              >
                {batchDeleting ? "批量删除中…" : `批量删除 (${activeSelectedKeys.length})`}
              </button>
            </>
          ) : null}
          <button type="button" onClick={refresh} className="font-semibold underline">刷新</button>
        </div>
      </div>
      {!tasks.length ? <p className="rounded-lg bg-white p-6 text-sm">没有符合条件的发布记录。</p> : null}
      {records && tasks.length ? <section className="rounded-lg border border-[var(--border-default)] bg-white">
        <div className={`hidden items-center gap-2 px-3 py-2 text-xs text-[var(--text-muted)] lg:grid ${recordGrid}`}>
          <span>商品信息</span><span>来源 / 店铺</span><span>发布状态</span><span>开始 / 结束</span><span className="text-right">操作</span>
        </div>
        <ul>{tasks.map(row)}</ul>
      </section> : null}
      {!records ? productGroups.map(([key, group]) => {
        const first = group[0]!;
        const open = expanded[key] ?? false;
        return <section key={key} className="rounded-lg border border-[var(--border-default)] bg-white">
          <div className="flex items-center pl-3 pr-2">
            <input
              type="checkbox"
              aria-label={`选择商品 ${first.productCode || first.title || "无货号"}`}
              checked={activeSelectedKeys.includes(key)}
              onChange={() => toggleSelect(key)}
              className="mr-2 h-3.5 w-3.5 shrink-0 accent-[var(--accent-brand)]"
            />
            <button type="button" aria-expanded={open} onClick={() => setExpanded(prev => ({ ...prev, [key]: !open }))}
              className="flex min-w-0 flex-1 flex-wrap items-center gap-3 px-2 py-2 text-left text-sm hover:bg-[var(--bg-subtle)]">
              <span aria-hidden="true">{open ? "▾" : "▸"}</span>
              {first.history ? <ProductThumbnail record={first.history} /> : null}
              <span className="min-w-32 flex-1 truncate"><strong className="block">{first.productCode || "无货号"}</strong>{first.title || "无标题"}</span>
              <span>{group.length} 家店铺</span>
              {Object.entries({ attention: "待处理", active: "进行中", done: "已完成", ended: "已结束" }).map(([bucket, label]) => {
                const count = group.filter(t => t.attention ? bucket === "attention" : t.bucket === bucket).length;
                return count ? <span key={bucket} className={`text-xs ${bucket === "attention" ? "font-semibold text-red-800" : ""}`}>{label} {count}</span> : null;
              })}
            </button>
            <PublicationDelete task={first} scope="product" onDeleted={refresh} />
          </div>
          <ul hidden={!open}>{group.map(row)}</ul>
        </section>;
      }) : null}
      {initialAttemptId ? <dialog ref={dialog} aria-label="发布详情" onCancel={e => { e.preventDefault(); focus(); }}
        className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-full max-w-3xl overflow-y-auto overscroll-contain bg-white text-sm wrap-anywhere backdrop:bg-black/30">
        <header className="sticky top-0 z-10 flex items-center justify-between border-b bg-white p-4">
          <h2 className="font-semibold">{selected?.productCode} · {selected?.storeName} · 发布详情</h2>
          <button type="button" className="shrink-0 px-3 py-1" onClick={() => focus()}>关闭 ✕</button>
        </header>
        {error ? <p role="alert" className="p-4 text-red-800">{error}</p> : null}
        {selected ? <div key={selected.attemptId}>
          {selected.history ? <div className="space-y-2 p-4">
            <p>{listingProgress(selected)?.label ?? publicationTaskStatusLabel(selected)} · {platformLabel(selected.platform)} · 平台商品 ID · {selected.history.platformProductId || "—"}</p>
            {selected.history.sourceUrl ? <a className="underline" target="_blank" rel="noreferrer" href={selected.history.sourceUrl}>查看来源商品 ↗</a> : null}
            {selected.group === "failed" && (selected.status === "failed" || selected.history.failureReason) ? <FailureReason reason={selected.history.failureReason} /> : null}
          </div> : null}
          {data?.timeline?.length ? <details className="px-4 pb-3">
            <summary className="cursor-pointer">本店历次发布（{data.timeline.length}）</summary>
            {data.timeline.map(item => <button key={item.id} type="button" disabled={item.id === initialAttemptId}
              onClick={() => focus(item.id)} className="block py-1 underline disabled:font-bold disabled:no-underline">
              {formatDate(item.created)} · {stages.find(([id]) => id === item.stage)?.[1] ?? statusLabel(item.status)}
            </button>)}
          </details> : null}
          <TaskProgressWindow task={selected} pendingCommand={pendingCommand} onCommand={runCommand} onAuthorize={confirmAuthorization} onRefresh={refresh} />
          <PublicationDelete task={selected} scope="record" onDeleted={() => { focus(); void refresh(); }} />
        </div> : <p className="p-4">该发布记录已移除或不存在。</p>}
      </dialog> : null}
    </div>
  );
}

const recordGrid = "grid-cols-2 [&>*:first-child]:col-span-full [&>*:last-child]:col-span-full lg:[&>*:first-child]:col-span-1 lg:[&>*:last-child]:col-span-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(8rem,1fr)_9rem_10rem]";

const listingActions: Record<string, string> = {
  accept_quote: "接受核价", reject_quote: "拒绝核价", recolor: "提交复色图片", price: "更新各尺码价格",
  stock: "写入仓库库存", list: "上架商品", hold_listing: "暂缓上架",
};

function describeEvent(event: PublicationTaskSummary["events"][number], task: PublicationTaskSummary) {
  const results: Record<string, string> = {
    platform_processing: "平台审核中", result_unknown: "提交结果待确认", not_found: "暂未查到商品",
    published: "审核通过", rejected: "审核未通过", provider_busy: "平台繁忙", failed: "发布失败",
  };
  const result = results[event.status ?? ""] ?? "未记录平台结果";
  const platform = task.openApi ? "SHEIN" : platformLabel(task.platform);
  if (event.action === "first_listing_quote_received") return `已收到 SHEIN 议价单 · 整款核价 $${event.quoteUsd}`;
  if (event.action === "first_listing_quote_sync_failed") return "查询 SHEIN 议价单失败";
  if (event.action === "publication_status_synced") {
    return `${event.step === "status_sync" ? "自动" : ""}查询 ${platform} 商品审核结果 → ${result}${event.count ? "（连续 " + event.count + " 次，显示最近时间）" : ""}`;
  }
  if (event.action === "publication_status_sync_failed") return `查询 ${platform} 商品审核结果失败`;
  if (event.action === "manual_result_recorded" && event.status === "queued") return "已确认提交 → 等待执行";
  if (event.action === "browser_submission_recorded" || event.action === "manual_result_recorded") {
    return `记录 ${platform} 商品提交结果 → ${result}`;
  }
  const stage = event.stage === "rejected" ? "核价未通过" : stages.find(([id]) => id === event.stage)?.[1];
  if (event.action === "first_listing_stock_resumed") return "已核对首次发布零库存记录 → 自动恢复库存复核";
  if (event.action === "first_listing_checked") return `${event.step ?? ""}复核 · ${stage ?? "平台结果"}${event.count ? "（连续 " + event.count + " 次）" : ""}`;
  if (event.action === "first_listing_advanced") return `核对平台商品信息 → ${stage}`;
  const action = event.action.startsWith("first_listing_") && listingActions[event.action.slice("first_listing_".length).replace(/_confirmed$/, "")];
  if (action) {
    const outcome = event.action.endsWith("_confirmed") ? "平台已确认" : event.result === "failed" ? "未执行" : "等待平台确认";
    return `${event.step === "手动" || event.step === "自动" ? event.step : ""}${action} → ${outcome}${stage ? " · " + stage : ""}`;
  }
  const label = task.openApi && event.action === "publication_browser_failed" ? "API 步骤失败" : publicationTaskEventLabel(event.action);
  return event.step ? `${label} · ${task.openApi && event.step === "editor_binding" ? "确认 API 授权" : publicationStepLabel(event.step)}` : label;
}

function TaskProgressWindow({
  task,
  pendingCommand,
  onCommand,
  onAuthorize,
  onRefresh,
}: {
  task: PublicationTaskSummary;
  pendingCommand: string | undefined;
  onCommand: (attemptId: string, command: "pause" | "resume" | "retry-upload") => void;
  onAuthorize: (attemptId: string, challengeId: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const listing = listingProgress(task);
  const completed = task.steps.filter((step) => step.status === "completed" && step.step !== "status_sync");
  const terminal = ["published", "failed", "rejected", "cancelled"].includes(task.status);
  const busy = (command: string) => pendingCommand === `${task.attemptId}:${command}`;
  const can = (command: PublicationTaskSummary["actions"][number]) => task.actions.includes(command);
  return (
    <section className="border-t border-[var(--border-cell)] px-4 py-3">
      {task.group === "failed" && !task.history ? <FailureReason reason={task.platformReason} /> : null}
      <p className="text-xs text-[var(--text-muted)]">创建于 {formatDate(task.createdAt)} · {task.title}</p>
      {task.group === "failed" || task.group === "completed" ? (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          {task.canRetryUpload ? <button type="button" disabled={!!pendingCommand}
            onClick={() => onCommand(task.attemptId, "retry-upload")}
            className="rounded-full bg-[#c24b61] px-4 py-2 text-white">{busy("retry-upload") ? "正在排队…" : "重新上传"}</button> : null}
          {task.group === "failed" ? <Link className="font-medium underline"
            href={`/publishing/drafts/${encodeURIComponent(task.draftId)}${task.mediaUpload?.resourceId ? "#image-" + encodeURIComponent(task.mediaUpload.resourceId) : ""}`}>
            {task.currentStep === "media_upload" ? "修改草稿并替换图片" : "修改草稿"}
          </Link> : null}
        </div>
      ) : null}

      <div className="mt-3 grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">步骤进度</h3>
        <ol className="mt-2 space-y-1.5">
          {task.steps.filter((step) => step.step !== "status_sync").map((step) => {
            const unconfirmed = step.step === "automatic_submission" && task.status === "result_unknown"
              && step.status !== "completed";
            return (
              <li key={step.step} className={`flex flex-wrap items-baseline justify-between gap-2 text-sm ${task.group === "failed" && task.currentStep === step.step ? "rounded bg-red-50 font-semibold text-red-700" : ""}`}>
                <span className={step.status === "upcoming" && !unconfirmed ? "text-[#a9999f]" : "text-[#351b35]"}>
                  {task.group === "failed" && task.currentStep === step.step ? "✕ " : step.status === "completed" ? "✓ " : unconfirmed ? "？ " : step.status === "current" ? "▶ " : "· "}
                  {task.openApi && step.step === "editor_binding" ? "确认 API 授权" : publicationStepLabel(step.step)}
                </span>
                <span className="text-xs text-[#835c71]">
                  {step.completedAt
                    ? `完成于 ${formatDate(step.completedAt)}`
                    : unconfirmed ? "已尝试提交，结果待确认"
                    : task.group === "failed" && step.step === task.currentStep ? "失败" : step.status === "current" ? "进行中或等待中" : "尚未开始"}
                </span>
              </li>
            );
          })}
        </ol>
        {listing ? (
          <section aria-label="首次上架进度" className="mt-4 border-t border-[#e2cfd0] pt-3 text-sm">
            <h4 className="font-semibold">{listing.label}</h4>
            <p className="mt-1 text-[#5d3a5a]">{listing.action}</p>
            {task.listingReason ? <p className="mt-1 text-[#972a43]">{task.listingReason}</p> : null}
            {task.listingQuoteCents === undefined && task.listingPlanQuoteCents !== undefined ? <p>锁定报价 ${(task.listingPlanQuoteCents / 100).toFixed(2)}</p> : null}
            {task.listingQuoteCents !== undefined ? <p className="mt-2 tabular-nums">
              平台整款核价 ${(task.listingQuoteCents / 100).toFixed(2)}
              {task.listingPlanQuoteCents !== undefined ? ` · 锁定报价 $${(task.listingPlanQuoteCents / 100).toFixed(2)}` : null}
            </p> : null}
            {task.listingStage !== "rejected" && task.listingStage !== "listed" ? (
              <ol className="mt-3 flex flex-wrap gap-x-2 gap-y-1 text-xs" aria-label="首次上架流程">
                {stages.map(([id, label], index) => (
                  <li key={id} aria-current={index === listing.index ? "step" : undefined}
                    className={index === listing.index ? "font-semibold text-[#972a43]" : "text-[#835c71]"}>
                    {index > 0 ? "› " : ""}{id === "listed" ? "确认上架" : label}
                  </li>
                ))}
              </ol>
            ) : null}
          </section>
        ) : (
          <p className="pt-2 text-sm text-[#835c71]">
            {task.status === "result_unknown" ? "平台暂未确认提交结果，请查询商品审核结果，避免重复提交。"
              : task.status === "rejected" ? "商品审核未通过，请根据平台反馈修改草稿。"
              : task.status === "platform_processing" ? "商品已提交，等待平台审核。"
              : task.status === "published" ? "商品审核已通过。"
              : <>已完成 {completed.length} 步 · 当前步骤 {publicationStepLabel(task.currentStep)} · 下一步{" "}
                {task.nextStep ? publicationStepLabel(task.nextStep) : terminal ? "无（任务已结束）" : "无"}</>}
          </p>
        )}
        {task.platformReason && task.group !== "failed" ? (
          <p className="mt-2 border-l-4 border-[#e47a55] bg-[#fff0e7] px-3 py-2 text-xs leading-5 text-[#7b283a]">
            {publicationAttemptReasonLabel(task.platformReason)}
          </p>
        ) : null}
      </div>

      <div className="min-w-0">
        <h3 className="text-sm font-semibold">状态流转 · 最新在前</h3>
        <ul className="mt-2 max-h-72 divide-y divide-[#e2cfd0] overflow-y-auto break-words">
          {task.events.length ? [...task.events].reverse().map((event, index) => (
            <li key={`${event.action}-${event.occurredAt}-${index}`} className="grid gap-1 py-2 text-xs sm:grid-cols-[1fr_auto] sm:items-baseline">
              <span className="text-[#351b35]">
                {describeEvent(event, task)}
              </span>
              <time className="text-[#835c71]">{formatDate(event.occurredAt)}:{String(new Date(event.occurredAt).getSeconds()).padStart(2, "0")}</time>
              {event.reason ? (
                <span className="text-[#7b283a] sm:col-span-2">
                  {publicationAttemptReasonLabel(event.reason)}
                </span>
              ) : null}
            </li>
          )) : <li className="py-2 text-xs text-[#835c71]">还没有任务事件。</li>}
        </ul>
      </div>

      </div>
      {task.status === "awaiting_connection" ? (
        <div className="mt-5 rounded-2xl border border-[#cbaeb5] bg-[#fff0e7] p-4">
          <h3 className="text-sm font-semibold">需要重新登录店铺</h3>
          <p className="mt-2 text-xs leading-5 text-[#7b283a]">
            点击后会打开这家店铺的可见浏览器窗口。登录验证成功后，这条任务会自动回到队列并从当前步骤继续，无需再点“继续任务”。
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <form action={`/api/publishing/stores/${encodeURIComponent(task.storeId)}/connect`} method="post">
              <button
                type="submit"
                className="rounded-full bg-[#c24b61] px-4 py-2 text-xs font-semibold text-white"
              >
                重新登录并自动继续
              </button>
            </form>
            <Link
              href="/stores"
              className="text-xs font-semibold text-[#7b283a] underline underline-offset-4"
            >
              打开店铺管理
            </Link>
          </div>
        </div>
      ) : null}

      <details className="mt-3 space-y-1 text-xs text-[#835c71]">
        <summary className="cursor-pointer">内部标识</summary>
        <CopyableId label="任务 ID" value={task.attemptId} />
        <CopyableId label="草稿 ID" value={task.draftId} />
        <CopyableId label="店铺 ID" value={task.storeId} />
      </details>
      <Link href={`/publishing/drafts/${encodeURIComponent(task.draftId)}`}
        className="mt-1 inline-block text-xs font-semibold text-[#c24b61] underline underline-offset-4">
        打开发布草稿
      </Link>

      {task.authorizationChallenge ? (
        <div className="mt-5 rounded-2xl border border-[#cbaeb5] bg-[#fff0e7] p-4">
          <h3 className="text-sm font-semibold">这次发布需要你先确认上传授权</h3>
          {task.authorizationChallenge.message ? (
            <p className="mt-2 text-xs leading-5 text-[#7b283a]">{task.authorizationChallenge.message}</p>
          ) : null}
          {task.authorizationChallenge.hasScreenshot ? (
            <a
              href={`/api/publishing/publication-attempts/${encodeURIComponent(task.attemptId)}/browser-authorization-screenshot`}
              target="_blank"
              className="mt-2 inline-block text-xs font-semibold text-[#c24b61] underline underline-offset-4"
            >
              查看受保护截图
            </a>
          ) : null}
          <p className="mt-2 text-xs leading-5 text-[#835c71]">
            暂停不会替你确认授权，也不会自动恢复店铺登录态。确认后会从当前步骤继续。
          </p>
          <button
            type="button"
            disabled={busy("authorize")}
            onClick={() => onAuthorize(task.attemptId, task.authorizationChallenge!.challengeId)}
            className="mt-3 rounded-full bg-[#c24b61] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"
          >
            {busy("authorize") ? "正在确认…" : "我已确认，使用同一授权继续"}
          </button>
        </div>
      ) : null}

      {task.openApi && task.listingStage === "awaiting_quote" && task.status === "platform_processing" ? (
        <p className="mt-3 text-sm">启用自动核价时，查询到有效议价单后，系统将复核并自动提交。高于锁定报价则同意，否则拒绝并放弃上新。</p>
      ) : null}
      {task.listingStage !== "rejected" ? <PublicationAttemptActions stage={task.listingStage} action={task.listingPendingAction} schedule={task.listingSchedule} openApi={task.openApi === true} openApiReview={task.openApiReview === true} attemptId={task.attemptId} status={task.status} onDone={onRefresh} /> : null}

      {!terminal && task.actions.length ? (
        <div className="mt-5 flex flex-wrap gap-2 border-t border-[#e2cfd0] pt-4">
          {can("resume") ? (
            <button
              type="button"
              disabled={busy("resume")}
              onClick={() => onCommand(task.attemptId, "resume")}
              className="rounded-full bg-[#c24b61] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"
            >
              {busy("resume") ? "正在继续…" : "继续任务"}
            </button>
          ) : null}
          {can("pause") ? (
            <button
              type="button"
              disabled={busy("pause")}
              onClick={() => onCommand(task.attemptId, "pause")}
              className="rounded-full border border-[#cbaeb5] px-4 py-2 text-xs font-semibold text-[#351b35] disabled:opacity-60"
            >
              {busy("pause") ? "正在暂停…" : "暂停任务"}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function CopyableId({ label, value }: { label: string; value: string }) {
  return (
    <p className="flex items-baseline gap-2">
      <span className="shrink-0">{label}</span>
      <input
        readOnly
        value={value}
        aria-label={label}
        onFocus={(event) => event.currentTarget.select()}
        className="min-w-0 flex-1 rounded-lg border border-[#e2cfd0] bg-[#fffaf7] px-2 py-1 font-mono text-[11px] text-[#351b35]"
      />
    </p>
  );
}
