"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { checkboxControlClass } from "@/components/ui/form-field";
import { publicationFailureDetail } from "@/components/publishing-ui-labels";
import { usePublicationBlocks } from "@/components/publication-blocks";
import { isStoreQuotaInsufficient, useStorePublishQuotas } from "@/components/store-publish-quotas";
import { StorePublishQuotaBar } from "@/components/store-publish-quota-bar";
import { PublicationProgress, usePublicationProgress } from "@/components/publication-progress";
import type { PoolStore, StorePublicationResult } from "./platform-product-pool-types";

export function PublicationResultBanner({
  succeeded,
  attemptId,
  allSubmitted = false,
}: {
  succeeded: number;
  attemptId?: string | undefined;
  allSubmitted?: boolean;
}) {
  if (!succeeded) {
    return (
      <p role="alert" className="mt-4 rounded-lg border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] p-3 text-sm text-[var(--status-warning-text)]">
        未创建发布任务，请根据所选店铺的提示处理后重新发布。
      </p>
    );
  }
  return (
    <p role="status" className="mt-4 rounded-lg border border-[var(--status-success-border)] bg-[var(--status-success-bg)] p-3 text-sm text-[var(--status-success-text)]">
      {allSubmitted
        ? "已全部提交至 SHEIN 平台，正在后台自动跟进核价与上架，可立即关闭弹窗处理下一款。"
        : `已启动 ${succeeded} 个发布任务，可立即关闭弹窗，后台会继续自动提交与核价。`}
      <Link href={attemptId ? `/publishing?attemptId=${encodeURIComponent(attemptId)}` : "/publishing"} className="ml-1 font-medium underline">查看进度</Link>
    </p>
  );
}

export function PlatformProductPublishDialog({
  platformDraftId,
  revisionId,
  title,
  requiredSkcCount = 1,
  stores,
  onClose,
}: {
  platformDraftId: string;
  revisionId: string;
  title: string;
  requiredSkcCount?: number;
  stores: PoolStore[];
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const idempotencyKey = useRef<string | null>(null);
  const [checkedStoreIds, setSelectedStoreIds] = useState<string[]>([]);
  const [immediateByStore, setImmediateByStore] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(stores.map((store) => [store.storeId, store.firstListingImmediate ?? true])),
  );
  const [stage, setStage] = useState<"select" | "done">("select");
  const [results, setResults] = useState<StorePublicationResult[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState("");
  const startedAttemptIds = results.filter((item) => item.ok && item.attemptId).map((item) => item.attemptId!);
  const progress = usePublicationProgress({
    enabled: stage === "done" && startedAttemptIds.length > 0,
    attemptIds: startedAttemptIds,
  });
  const blocks = usePublicationBlocks([platformDraftId]);
  const connectedStoreIds = useMemo(
    () => stores
      .filter((store) => !store.connectionStatus || store.connectionStatus === "connected")
      .map((store) => store.storeId),
    [stores],
  );
  const quotas = useStorePublishQuotas(stage === "select" ? connectedStoreIds : []);
  const neededSkcs = Math.max(1, requiredSkcCount);
  const succeeded = results.filter((item) => item.ok).length;
  const allSubmitted = startedAttemptIds.length > 0 && startedAttemptIds.every((attemptId) => {
    const task = progress.find((entry) => entry.attemptId === attemptId);
    return task && (task.status === "platform_processing" || task.status === "published" || Boolean(task.listingStage));
  });
  const selectableStoreIds = stores
    .filter((store) => {
      const storeDisconnected = Boolean(store.connectionStatus) && store.connectionStatus !== "connected";
      const reason = blocks.reason(platformDraftId, store.storeId);
      const quotaItem = !storeDisconnected ? quotas.get(store.storeId) : undefined;
      const quotaBlocked = !storeDisconnected && (quotas.loading || isStoreQuotaInsufficient(quotaItem, neededSkcs));
      return !reason && blocks.ready && !storeDisconnected && !quotaBlocked;
    })
    .map((store) => store.storeId);
  const selectedStoreIds = checkedStoreIds.filter((id) => selectableStoreIds.includes(id));
  const allSelected = selectableStoreIds.length > 0
    && selectableStoreIds.every((id) => selectedStoreIds.includes(id));
  const storeSelectionReady = blocks.ready && !quotas.loading;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!storeSelectionReady || publishing || !selectedStoreIds.length || stage === "done") return;
    setPublishing(true);
    setError("");
    try {
      if (!idempotencyKey.current) idempotencyKey.current = crypto.randomUUID();
      const response = await fetch(`/api/publishing/platform-drafts/${encodeURIComponent(platformDraftId)}/publish`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "idempotency-key": idempotencyKey.current,
        },
        body: JSON.stringify({
          storeIds: selectedStoreIds,
          immediateListingByStore: Object.fromEntries(
            selectedStoreIds.map((storeId) => {
              const store = stores.find((item) => item.storeId === storeId);
              return [storeId, immediateByStore[storeId] ?? store?.firstListingImmediate ?? true];
            }),
          ),
          confirmed: true,
          revisionId,
          preflightIfNeeded: true,
          idempotencyKey: idempotencyKey.current,
        }),
        signal: AbortSignal.timeout(180_000),
      });
      const body = await response.json().catch(() => null) as {
        detail?: string;
        revisionId?: string;
        items?: StorePublicationResult[];
      } | null;
      if (!response.ok || !body?.items) {
        setError(body?.detail || "发布任务创建失败，请重试。");
        return;
      }
      setResults(body.items);
      setStage("done");
    } catch {
      setError("请求中断，无法确认发布任务是否创建。请到发布管理查看后再重试。");
    } finally {
      setPublishing(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="garden-store-dialog"
      onClose={onClose}
      onCancel={(event) => { if (publishing) event.preventDefault(); }}
    >
      <header className="flex items-start justify-between gap-4 border-b border-[var(--border-default)] px-6 py-4">
        <div className="min-w-0">
          <h2 id={titleId} className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">
            {stage === "select" ? "选择发布店铺" : "发布进度"}
          </h2>
          <p className="mt-1 line-clamp-2 text-xs text-[var(--text-muted)]">{title}</p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          aria-label="关闭确认发布"
          disabled={publishing}
          onClick={() => dialogRef.current?.close()}
          className="h-8 min-h-8 shrink-0 px-2.5"
        >
          ×
        </Button>
      </header>
      <form onSubmit={submit} aria-busy={publishing} className="flex min-h-0 flex-col">
        <div className="min-h-0 overflow-y-auto px-6 py-5">
          {stage === "select" ? <p className="mb-3 text-xs text-[var(--text-secondary)]">SHEIN API 店铺确认后会自动上传并提交审核，无需再次确认。</p> : null}
          {stage === "select" ? (
            <StorePublishQuotaBar
              visible={connectedStoreIds.length > 0}
              lastUpdatedAt={quotas.lastUpdatedAt}
              refreshing={quotas.refreshing}
              loading={quotas.loading}
              disabled={publishing}
              onRefresh={quotas.refresh}
            />
          ) : null}
          {blocks.failed ? <button type="button" onClick={blocks.retry} className="mb-2 text-sm text-red-700 underline">店铺状态读取失败，点击重试</button> : null}
          <fieldset disabled={publishing} className="overflow-hidden rounded-xl border border-[var(--border-default)]">
            <legend className="sr-only">选择要发布的店铺</legend>
            {stage === "select" && stores.length > 0 ? (
              <label className={`flex items-center gap-3 bg-[var(--bg-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] ${selectableStoreIds.length ? "cursor-pointer" : "cursor-not-allowed text-[var(--text-muted)]"}`}>
                <input
                  type="checkbox"
                  aria-label="全选可选店铺"
                  disabled={!selectableStoreIds.length}
                  checked={allSelected}
                  onChange={() => setSelectedStoreIds(allSelected ? [] : selectableStoreIds)}
                  className={checkboxControlClass}
                />
                <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                  <span>{allSelected ? "取消全选" : "全选"}</span>
                  <span className="text-[var(--text-muted)]">
                    {storeSelectionReady ? `可选 ${selectableStoreIds.length} / ${stores.length} 家` : "正在查询…"}
                  </span>
                </span>
              </label>
            ) : null}
            {stores.map((store) => {
              const storeDisconnected = Boolean(store.connectionStatus) && store.connectionStatus !== "connected";
              const reason = blocks.reason(platformDraftId, store.storeId);
              const quotaItem = stage === "select" && !storeDisconnected ? quotas.get(store.storeId) : undefined;
              const quotaInsufficient = !storeDisconnected && isStoreQuotaInsufficient(quotaItem, neededSkcs);
              const quotaBlocked = !storeDisconnected && (quotas.loading || quotaInsufficient);
              const disabled = !!reason || !blocks.ready || storeDisconnected || quotaBlocked;
              const result = results.find((item) => item.storeId === store.storeId);
              if (stage === "done" && !result) return null;
              const task = result?.attemptId ? progress.find((entry) => entry.attemptId === result.attemptId) : undefined;
              const quota = stage === "select" && !storeDisconnected ? quotas.label(store.storeId, neededSkcs) : null;
              const showImmediateToggle = stage === "select"
                && !storeDisconnected
                && store.platform === "shein-us-marketplace"
                && Boolean(store.firstListingEnabled);
              const immediateChecked = immediateByStore[store.storeId] ?? store.firstListingImmediate ?? true;
              const storeSelected = selectedStoreIds.includes(store.storeId);
              return (
                <div
                  key={store.storeId}
                  className={`flex items-center gap-3 border-t border-[var(--border-cell)] px-4 py-2.5 ${stage === "done" ? "first:border-t-0" : disabled ? "bg-[var(--bg-subtle)] text-[var(--text-muted)]" : "hover:bg-[var(--bg-subtle)]"}`}
                >
                  {stage === "select" ? (
                    <label className={`flex min-w-0 flex-1 items-center gap-3 ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}>
                      <input
                        type="checkbox"
                        name="storeId"
                        disabled={disabled}
                        value={store.storeId}
                        checked={storeSelected}
                        onChange={(event) => setSelectedStoreIds((ids) => event.target.checked
                          ? [...ids, store.storeId]
                          : ids.filter((id) => id !== store.storeId))}
                        className={`${checkboxControlClass} mt-0.5`}
                      />
                      <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                        <span className="min-w-0">
                          <span className="block text-sm font-medium">{store.name}</span>
                          {quota ? (
                            <span className={`mt-0.5 block text-xs tabular-nums ${
                              quota.tone === "danger"
                                ? "font-medium text-[var(--status-danger-text)]"
                                : quota.tone === "normal"
                                  ? "text-[var(--text-secondary)]"
                                  : "text-[var(--text-muted)]"
                            }`}>
                              {quota.text}
                            </span>
                          ) : null}
                        </span>
                        {reason ? <span className="text-xs">{reason} · 不可重复发布</span> : storeDisconnected ? (
                          <span className="mt-0.5 block text-xs text-[var(--status-warning-text)]">
                            店铺未连接，请先完成 API 授权或登录。<Link href="/stores" className="font-medium underline underline-offset-2 hover:text-[var(--accent-brand)]">前往店铺管理</Link>
                          </span>
                        ) : quotaInsufficient ? (
                          <span className="mt-0.5 block text-xs font-medium text-[var(--status-danger-text)]">
                            额度不满足发布 SKC 额度（需 {neededSkcs}），不可发布
                          </span>
                        ) : (
                          <span className="mt-0.5 block text-xs text-[var(--text-muted)]">{storeSelectionReady ? "可选择" : blocks.failed ? "状态未知" : "正在查询…"}</span>
                        )}
                      </span>
                    </label>
                  ) : (
                    <span className="min-w-0 flex-1">
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">{store.name}</span>
                      </span>
                      {task ? (
                        <Link href={`/publishing?attemptId=${encodeURIComponent(task.attemptId)}`} className="block">
                          <PublicationProgress task={task} detail />
                          <span className="text-xs underline">查看步骤与处理任务 →</span>
                        </Link>
                      ) : result ? (
                        <span className="mt-0.5 block text-xs text-[var(--text-muted)]">
                          {result.ok ? "已加入发布队列，请在发布任务中查看进度" : publicationFailureDetail(result)}
                        </span>
                      ) : null}
                    </span>
                  )}
                  {showImmediateToggle ? (
                    <label
                      className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-xs ${storeSelected ? "text-[var(--text-primary)]" : "text-[var(--text-muted)] opacity-75"}`}
                      title="取消勾选后，自动完成核价、复色与改价后停在待上架（不写库存），待手动上架"
                    >
                      <input
                        type="checkbox"
                        checked={immediateChecked}
                        onChange={(event) => setImmediateByStore((current) => ({
                          ...current,
                          [store.storeId]: event.target.checked,
                        }))}
                        className={checkboxControlClass}
                      />
                      <span>马上上架</span>
                    </label>
                  ) : null}
                  {result ? (
                    <StatusBadge tone={result.ok && task?.group !== "failed" ? "success" : "warning"} className="shrink-0 text-xs">
                      {!result.ok ? "未启动" : task?.group === "failed" ? "失败" : task?.group === "completed" ? "已完成" : "已启动"}
                    </StatusBadge>
                  ) : null}
                </div>
              );
            })}
            {!stores.length ? (
              <p className="px-4 py-8 text-center text-sm text-[var(--text-muted)]">
                当前平台还没有店铺，请先前往店铺管理添加。
              </p>
            ) : null}
          </fieldset>
          {results.some((item) => !item.ok && item.code === "draft_not_ready") ? (
            <Link
              href={`/publishing/drafts/${encodeURIComponent(platformDraftId)}`}
              className="mt-3 inline-block text-xs font-medium text-[var(--accent-brand)] hover:underline"
            >
              打开草稿，处理待确认项 →
            </Link>
          ) : null}
          {stage === "done" && !results.some((result) => progress.some((task) => task.attemptId === result.attemptId && task.group === "failed"))
            ? <PublicationResultBanner succeeded={succeeded} attemptId={results.find((item) => item.ok)?.attemptId} allSubmitted={allSubmitted} /> : null}
          {error ? (
            <p role="alert" className="mt-4 rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-3 text-sm text-[var(--status-danger-text)]">
              {error}
            </p>
          ) : null}
        </div>
        <footer className="flex items-center justify-between gap-3 border-t border-[var(--border-default)] px-6 py-3.5">
          <p role="status" className="text-xs text-[var(--text-muted)]">
            {stage === "done"
              ? `已启动 ${succeeded} 家，未启动 ${results.length - succeeded} 家`
              : `已选择 ${selectedStoreIds.length} 家店铺`}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" type="button" disabled={publishing} onClick={() => dialogRef.current?.close()}>
              {stage === "done" ? "完成" : "取消"}
            </Button>
            {stage !== "done" ? (
              <Button variant="primary" size="sm" type="submit" disabled={publishing || !selectedStoreIds.length || !revisionId}>
                {publishing ? "正在创建…" : "确认创建发布任务"}
              </Button>
            ) : null}
          </div>
        </footer>
      </form>
    </dialog>
  );
}
