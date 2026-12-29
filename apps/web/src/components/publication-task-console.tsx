"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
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
import { TaskProgressWindow } from "@/components/publishing/publication-task-progress-window";
import {
  formatDate, statusLabel, publicationResultTone, publicationTaskStatusLabel,
  platformLabel,
  publicationFailureLabel,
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
  const confirm = useConfirm();
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [batchListing, setBatchListing] = useState(false);
  const [listingAttemptId, setListingAttemptId] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [pendingCommand, setPendingCommand] = useState<string | undefined>();
  const selected = data?.selected ?? tasks.find(task => task.attemptId === initialAttemptId);
  const productGroups = useMemo(
    () => (records ? [] : Array.from(groupByProduct(tasks))),
    [records, tasks],
  );
  const selectableKeys = records ? tasks.map(task => task.attemptId) : productGroups.map(([key]) => key);
  const activeSelectedKeys = selectedKeys.filter(key => selectableKeys.includes(key));
  const listableAttemptIds = useMemo(() => {
    if (records) {
      return tasks
        .filter(task => activeSelectedKeys.includes(task.attemptId) && task.history?.firstListing?.canList)
        .map(task => task.attemptId);
    }
    return productGroups
      .filter(([key]) => activeSelectedKeys.includes(key))
      .flatMap(([, group]) => group.filter(task => task.history?.firstListing?.canList).map(task => task.attemptId));
  }, [activeSelectedKeys, productGroups, records, tasks]);
  const allSelected = selectableKeys.length > 0 && activeSelectedKeys.length === selectableKeys.length;
  const refresh = useCallback(async () => router.refresh(), [router]);
  const triggerFirstListing = useCallback(async (attemptId: string) => {
    if (listingAttemptId) return;
    setListingAttemptId(attemptId);
    setError(undefined);
    try {
      const response = await fetch(
        `/api/publishing/publication-attempts/${encodeURIComponent(attemptId)}/first-listing/list`,
        { method: "POST" },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          detail?: unknown;
          title?: unknown;
        } | null;
        setError(
          typeof body?.detail === "string" && body.detail.trim()
            ? body.detail
            : typeof body?.title === "string" && body.title.trim()
              ? body.title
              : "提交上架失败",
        );
        return;
      }
      await refresh();
    } catch {
      setError("上架请求失败，请检查网络连接后重试。");
    } finally {
      setListingAttemptId(undefined);
    }
  }, [listingAttemptId, refresh]);
  const toggleSelect = useCallback((key: string) => {
    setSelectedKeys(prev => (prev.includes(key) ? prev.filter(item => item !== key) : [...prev, key]));
  }, []);
  const toggleSelectAll = useCallback(() => {
    setSelectedKeys(allSelected ? [] : selectableKeys);
  }, [allSelected, selectableKeys]);
  const batchList = useCallback(async () => {
    if (!listableAttemptIds.length || batchListing) return;
    const ok = await confirm({
      title: `确定批量上架选中的 ${listableAttemptIds.length} 条记录？`,
      description: "将按店铺依次写入库存（如尚未写入）并提交 SHEIN 上架。",
      confirmLabel: "确认上架",
    });
    if (!ok) return;
    setBatchListing(true);
    setError(undefined);
    try {
      const response = await fetch("/api/publishing/publication-attempts/first-listing/batch-list", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attemptIds: listableAttemptIds }),
      });
      const body = (await response.json().catch(() => null)) as {
        items?: Array<{ attemptId: string; ok: boolean; detail?: string }>;
        summary?: { succeeded: number; failed: number; total: number };
        detail?: string;
        title?: string;
      } | null;
      if (!response.ok || !body?.summary) {
        toast.error(body?.detail || body?.title || "批量上架失败，请稍后重试。");
        return;
      }
      if (body.summary.failed === 0) {
        toast.success(`已提交 ${body.summary.succeeded} 条上架任务`);
      } else {
        const firstErr = body.items?.find(item => !item.ok)?.detail;
        toast.error(`成功 ${body.summary.succeeded} 条，失败 ${body.summary.failed} 条${firstErr ? `：${firstErr}` : ""}`);
      }
      await refresh();
    } catch {
      toast.error("批量上架请求失败，请检查网络连接后重试。");
    } finally {
      setBatchListing(false);
    }
  }, [batchListing, confirm, listableAttemptIds, refresh]);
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
    const ok = await confirm({
      title: `确定批量删除${targetSummary}？`,
      description: (
        <ul className="list-disc space-y-1 pl-4 text-xs leading-5">
          {publicationHistoryRemovalRisks.map(risk => <li key={risk}>{risk}</li>)}
        </ul>
      ),
      confirmLabel: "确认删除",
      variant: "destructive",
    });
    if (!ok) return;
    setBatchDeleting(true);
    try {
      const result = await deletePublicationHistories(targets);
      if (result.succeededKeys.length > 0) {
        const succeeded = new Set(result.succeededKeys);
        setSelectedKeys(prev => prev.filter(key => !succeeded.has(key)));
        if (result.failed.length === 0) {
          toast.success(`已批量删除 ${result.succeededKeys.length} 项记录`);
        }
      }
      if (result.failed.length > 0) {
        toast.error(`${result.failed.length} 项删除失败：${result.failed[0]!.detail}`);
      }
      await refresh();
    } finally {
      setBatchDeleting(false);
    }
  }, [activeSelectedKeys, confirm, productGroups, records, refresh]);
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
          {record?.firstListing?.canList ? (
            <button
              type="button"
              data-action="first-listing-list"
              disabled={listingAttemptId === task.attemptId}
              title={record.firstListing.stage === "stock" ? "将写入库存并提交 SHEIN 上架" : "提交 SHEIN 上架"}
              onClick={() => void triggerFirstListing(task.attemptId)}
              className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 font-medium text-[var(--text-primary)] shadow-xs hover:bg-[var(--bg-subtle)] active:bg-[var(--bg-muted)] disabled:opacity-50"
            >
              {listingAttemptId === task.attemptId ? "提交中..." : "上架"}
            </button>
          ) : null}
          <PublicationDelete task={task} scope={records ? "record" : "store"} onDeleted={refresh} />
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-expanded={initialAttemptId === task.attemptId}
            onClick={() => focus(task.attemptId)}
            className="border-[var(--border-default)] font-semibold text-[var(--accent-brand)] hover:border-[var(--accent-brand)] hover:bg-[var(--accent-brand-soft)]"
          >
            详情 ›
          </Button>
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
              {listableAttemptIds.length > 0 ? (
                <Button
                  type="button"
                  variant="primary"
                  size="xs"
                  loading={batchListing}
                  onClick={batchList}
                >
                  {batchListing ? "批量上架中…" : `批量上架 (${listableAttemptIds.length})`}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="danger"
                size="xs"
                loading={batchDeleting}
                onClick={batchDelete}
              >
                {batchDeleting ? "批量删除中…" : `批量删除 (${activeSelectedKeys.length})`}
              </Button>
            </>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              void refresh();
              toast.success("已刷新发布记录");
            }}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            刷新
          </Button>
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
          <Button type="button" variant="outline" size="xs" className="shrink-0 gap-1" onClick={() => focus()}>
            关闭
            <X className="size-3.5" aria-hidden="true" />
          </Button>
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
              onClick={() => focus(item.id)} className="block rounded px-2 py-1 text-left underline hover:bg-[var(--bg-subtle)] active:bg-[var(--bg-muted)] disabled:font-bold disabled:no-underline">
              {formatDate(item.created)} · {stages.find(([id]) => id === item.stage)?.[1] ?? statusLabel(item.status)}
            </button>)}
          </details> : null}
          <TaskProgressWindow task={selected} pendingCommand={pendingCommand} onCommand={runCommand} onAuthorize={confirmAuthorization} onRefresh={refresh} />
          <div className="border-t border-[var(--border-cell)] px-4 py-3">
            <PublicationDelete task={selected} scope="record" onDeleted={() => { focus(); void refresh(); }} />
          </div>
        </div> : <p className="p-4">该发布记录已移除或不存在。</p>}
      </dialog> : null}
    </div>
  );
}

const recordGrid = "grid-cols-2 [&>*:first-child]:col-span-full [&>*:last-child]:col-span-full lg:[&>*:first-child]:col-span-1 lg:[&>*:last-child]:col-span-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(8rem,1fr)_9rem_10rem]";
