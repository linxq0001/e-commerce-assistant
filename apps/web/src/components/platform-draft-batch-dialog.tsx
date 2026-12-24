"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePublicationBlocks } from "./publication-blocks";
import { isStoreQuotaInsufficient, useStorePublishQuotas } from "./store-publish-quotas";
import { StorePublishQuotaBar } from "./store-publish-quota-bar";
import { PublicationProgress, usePublicationProgress } from "./publication-progress";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { checkboxControlClass } from "@/components/ui/form-field";
import { draftIssueLabel, publicationFailureLabel } from "@/components/publishing-ui-labels";

export const batchPublishLimits = { maxDrafts: 100, maxStores: 20, maxCombinations: 1_000 };

type BatchStore = { storeId: string; name: string; platform: string; connectionStatus?: string };
export type BatchDraft = {
  draftId: string;
  revisionId: string;
  productCode: string;
  title: string;
  skcCount?: number;
  status: "ready" | "needs_input";
  validationIssues: string[];
};
type BatchItem = {
  draftId: string;
  revisionId: string;
  storeId: string;
  ok: boolean;
  code?: string;
  detail?: string;
  issues: string[];
  fieldLabels?: Record<string, string>;
  attemptId?: string;
};

type BatchSummary = { started: number; blocked: number; total: number };

export type ParsedBatchPublishResponse =
  | { kind: "queued"; jobId: string }
  | { kind: "done"; items: BatchItem[]; summary: BatchSummary }
  | { kind: "error"; message: string };

export function parseBatchPublishResponse(ok: boolean, body: unknown): ParsedBatchPublishResponse {
  const result = body && typeof body === "object" && !Array.isArray(body)
    ? body as {
        queued?: unknown;
        jobId?: unknown;
        items?: BatchItem[];
        summary?: BatchSummary;
        code?: string;
        detail?: string;
      }
    : {};
  if (ok && result.queued === true) {
    return { kind: "queued", jobId: typeof result.jobId === "string" && result.jobId ? result.jobId : "queued" };
  }
  if (ok && Array.isArray(result.items) && result.summary) {
    return { kind: "done", items: result.items, summary: result.summary };
  }
  return { kind: "error", message: publicationFailureLabel(result.code, result.detail) };
}

/**
 * 批量发布四阶段：复核商品与选店铺 → 批量预检 → 明确确认 → 逐组合结果。
 * 预检不会创建任何任务，只有点“确认批量发布”才构成发布授权。
 */
export function PlatformDraftBatchDialog({
  platform,
  drafts: initialDrafts,
  stores,
  onClose,
}: {
  platform: string;
  drafts: BatchDraft[];
  stores: BatchStore[];
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const idempotencyKey = useRef<string | null>(null);
  const [drafts, setDrafts] = useState(initialDrafts);
  // 不默认勾选任何店铺：确认按钮必须建立在运营人员自己选出来的组合上。
  const [checkedIds, setSelectedStoreIds] = useState<string[]>([]);
  const [stage, setStage] = useState<"review" | "preflight" | "done">("review");
  const [results, setResults] = useState<BatchItem[]>([]);
  const [summary, setSummary] = useState<BatchSummary | null>(null);
  const [queuedJobId, setQueuedJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const blocks = usePublicationBlocks(drafts.map((draft) => draft.draftId));
  const connectedStoreIds = useMemo(
    () => stores
      .filter((store) => !store.connectionStatus || store.connectionStatus === "connected")
      .map((store) => store.storeId),
    [stores],
  );
  const quotas = useStorePublishQuotas(stage === "review" ? connectedStoreIds : []);
  const choices = stores.map((store) => {
    const disconnected = !!store.connectionStatus && store.connectionStatus !== "connected";
    const activeDrafts = drafts.filter((draft) => !blocks.reason(draft.draftId, store.storeId));
    const skipped = drafts.length - activeDrafts.length;
    const neededSkcCount = activeDrafts.reduce((sum, draft) => sum + Math.max(1, draft.skcCount ?? 1), 0);
    const quotaItem = !disconnected ? quotas.get(store.storeId) : undefined;
    const insufficientQuota = !disconnected && activeDrafts.length > 0 && isStoreQuotaInsufficient(quotaItem, neededSkcCount);
    const disabled = !blocks.ready || disconnected || skipped === drafts.length || (!disconnected && quotas.loading) || insufficientQuota;
    return { store, disabled, disconnected, skipped, neededSkcCount, insufficientQuota };
  });
  const available = choices.filter((choice) => !choice.disabled).map(({ store }) => store.storeId);
  const selectedStoreIds = checkedIds.filter((id) => available.includes(id));
  const skippedCount = choices.reduce((n, choice) => n + (selectedStoreIds.includes(choice.store.storeId) ? choice.skipped : 0), 0);
  const combinationCount = drafts.length * selectedStoreIds.length;
  const overLimit = drafts.length > batchPublishLimits.maxDrafts
    || selectedStoreIds.length > batchPublishLimits.maxStores
    || combinationCount > batchPublishLimits.maxCombinations;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  async function callBatch(path: string, withKey: boolean) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (withKey) {
      if (!idempotencyKey.current) idempotencyKey.current = crypto.randomUUID();
      headers["idempotency-key"] = idempotencyKey.current;
    }
    return await fetch(path, {
      method: "POST",
      headers,
      body: JSON.stringify({
        platform,
        drafts: drafts.map((draft) => ({ draftId: draft.draftId, revisionId: draft.revisionId })),
        storeIds: selectedStoreIds,
        ...(withKey ? { confirmed: true } : {}),
      }),
      signal: AbortSignal.timeout(300_000),
    });
  }

  async function preflight() {
    if (busy || !combinationCount || overLimit) return;
    setBusy(true);
    setError("");
    try {
      const response = await callBatch("/api/publishing/platform-drafts/batch-preflight", false);
      const result = await response.json() as { items?: BatchItem[]; detail?: string; code?: string };
      if (!response.ok || !result.items) {
        setError(publicationFailureLabel(result.code, result.detail));
        return;
      }
      setResults(result.items);
      setStage("preflight");
    } catch {
      setError("请求中断，预检没有完成。请重试。");
    } finally {
      setBusy(false);
    }
  }

  async function confirmPublish() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await callBatch("/api/publishing/platform-drafts/batch-publish", true);
      const rawBody = await response.json().catch(() => ({}));
      const parsed = parseBatchPublishResponse(response.ok, rawBody);
      if (parsed.kind === "queued") {
        setQueuedJobId(parsed.jobId);
        setSummary(null);
        setStage("done");
        return;
      }
      if (parsed.kind === "done") {
        setResults(parsed.items);
        setSummary(parsed.summary);
        setQueuedJobId(null);
        setStage("done");
        return;
      }
      setError(parsed.message);
    } catch {
      setError("请求中断，无法确认是否已创建任务。请到发布管理查看，再用同一批请求重试。");
    } finally {
      setBusy(false);
    }
  }

  const readyCombinations = results.filter((item) => item.ok).length;

  return <dialog
    ref={dialogRef}
    aria-labelledby={titleId}
    className="garden-store-dialog"
    style={{ width: "min(64rem, 100vw - 2rem)" }}
    onClose={onClose}
    onCancel={(event) => { if (busy) event.preventDefault(); }}
  >
    <header className="flex items-start justify-between gap-4 border-b border-[var(--border-default)] px-6 py-4">
      <div className="min-w-0">
        <h2 id={titleId} className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">
          {stage === "review" ? "批量发布" : stage === "preflight" ? "批量预检" : "批量结果"}
        </h2>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          已选 {drafts.length} 件商品 · {selectedStoreIds.length} 家店铺 · {skippedCount ? `共 ${combinationCount} 个组合 · 跳过 ${skippedCount} 个重复组合 · 剩余 ${combinationCount - skippedCount} 个` : `将产生 ${combinationCount} 个“商品 × 店铺”组合`}
        </p>
      </div>
      <Button variant="ghost" size="sm" type="button" aria-label="关闭批量发布" disabled={busy} onClick={() => dialogRef.current?.close()} className="h-8 min-h-8 shrink-0 px-2.5">×</Button>
    </header>

    <div className="flex min-h-0 flex-col">
      <div className="min-h-0 overflow-y-auto px-6 py-5">
        {stage === "review" ? <>
          {blocks.failed ? <button type="button" onClick={blocks.retry} className="mb-2 text-sm text-red-700 underline">店铺状态读取失败，点击重试</button> : null}
          <div className="grid gap-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <fieldset disabled={busy} className="min-w-0 overflow-hidden rounded-xl border border-[var(--border-default)]">
            <legend className="sr-only">复核已选商品</legend>
            <div className="flex items-center justify-between bg-[var(--bg-subtle)] px-4 py-2.5 text-xs font-medium text-[var(--text-muted)]">
              <span>已选商品</span>
              <span className="tabular-nums">{drafts.length} 件</span>
            </div>
            <div className="max-h-[27dvh] overflow-y-auto md:max-h-[45dvh]">
            {drafts.map((draft) => <div key={draft.draftId} className="flex items-center gap-2 border-t border-[var(--border-cell)] px-3 py-1.5">
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="max-w-[48%] shrink-0 truncate text-sm font-medium tabular-nums" title={draft.productCode}>{draft.productCode || "无货号"}</span>
                  <span title={draft.title} className="truncate text-xs text-[var(--text-muted)]">{draft.title}</span>
                </span>
                {draft.validationIssues.length ? (
                  <span className="mt-1 block text-xs text-[var(--status-warning-text)]">
                    待完善：{draft.validationIssues.slice(0, 3).map((issue) => draftIssueLabel(issue)).join("、")}
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                onClick={() => setDrafts((current) => current.filter((item) => item.draftId !== draft.draftId))}
                className="shrink-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              >移除</button>
            </div>)}
            </div>
          </fieldset>

          <fieldset disabled={busy} className="min-w-0 overflow-hidden rounded-xl border border-[var(--border-default)]">
            <legend className="sr-only">选择目标店铺</legend>
            {connectedStoreIds.length > 0 ? (
              <div className="border-b border-[var(--border-cell)] bg-[var(--bg-surface)] px-4 pt-2">
                <StorePublishQuotaBar
                  visible={connectedStoreIds.length > 0}
                  lastUpdatedAt={quotas.lastUpdatedAt}
                  refreshing={quotas.refreshing}
                  loading={quotas.loading}
                  disabled={busy}
                  onRefresh={quotas.refresh}
                />
              </div>
            ) : null}
            <label className="flex min-h-11 cursor-pointer items-center gap-3 bg-[var(--bg-subtle)] px-4 py-2.5">
              <input
                type="checkbox"
                checked={selectedStoreIds.length > 0 && selectedStoreIds.length === available.length}
                disabled={!available.length}
                onChange={(event) => setSelectedStoreIds(event.target.checked ? available : [])}
                className={checkboxControlClass}
              />
              <span className="text-sm font-medium text-[var(--text-primary)]">全选可用店铺</span>
              <span className="ml-auto text-xs tabular-nums text-[var(--text-muted)]">{available.length} 家</span>
            </label>
            <div className="max-h-[32dvh] overflow-y-auto md:max-h-[45dvh]">
            {choices.map(({ store, disabled, disconnected, skipped, neededSkcCount, insufficientQuota }) => {
              return <label key={store.storeId} className={`flex min-h-11 items-center gap-2 border-t border-[var(--border-cell)] px-3 py-2 ${disabled ? "cursor-not-allowed bg-[var(--bg-subtle)] text-[var(--text-muted)]" : "cursor-pointer hover:bg-[var(--bg-subtle)]"}`}>
                <input
                  type="checkbox"
                  value={store.storeId}
                  disabled={disabled}
                  checked={selectedStoreIds.includes(store.storeId)}
                  onChange={(event) => setSelectedStoreIds((ids) => event.target.checked
                    ? [...ids, store.storeId]
                    : ids.filter((id) => id !== store.storeId))}
                  className={checkboxControlClass}
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-[var(--text-primary)]">{store.name}</span>
                  {disconnected ? <span className="mt-0.5 block text-xs text-[var(--status-warning-text)]">
                    店铺未连接：<Link href="/stores" className="font-medium underline underline-offset-2 hover:text-[var(--accent-brand)]">前往店铺管理</Link>
                  </span> : (() => {
                    const quota = quotas.label(store.storeId, Math.max(1, neededSkcCount));
                    if (!quota) return null;
                    return (
                      <span className={`mt-0.5 block text-xs tabular-nums ${
                        quota.tone === "danger"
                          ? "font-medium text-[var(--status-danger-text)]"
                          : quota.tone === "normal"
                            ? "text-[var(--text-secondary)]"
                            : "text-[var(--text-muted)]"
                      }`}>
                        {quota.text}
                      </span>
                    );
                  })()}
                </span>
                {!disconnected ? <span className={`text-xs tabular-nums ${insufficientQuota ? "font-medium text-[var(--status-danger-text)]" : "text-[var(--text-muted)]"}`}>
                  {drafts.length > batchPublishLimits.maxDrafts ? "请减少商品" : !drafts.length ? "未选商品" : !blocks.ready || quotas.loading ? (blocks.failed ? "状态未知" : "正在查询…") : skipped === drafts.length ? (drafts.length === 1 ? blocks.reason(drafts[0]!.draftId, store.storeId) : "全部已发布或处理中")
                    : insufficientQuota ? `额度不满足发布 SKC 额度（需 ${neededSkcCount}），不可发布`
                    : `可选 ${drafts.length - skipped} 件${skipped ? " · 跳过 " + skipped + " 件" : ""}`}
                </span> : null}
              </label>;
            })}
            </div>
            {!stores.length ? <p className="px-4 py-8 text-center text-sm text-[var(--text-muted)]">当前平台还没有店铺，请先前往店铺管理添加。</p> : null}
          </fieldset>
          </div>
          <p className="mt-3 text-xs text-[var(--text-muted)]">
            单次批量最多 {batchPublishLimits.maxDrafts} 件商品、{batchPublishLimits.maxStores} 家店铺、合计 {batchPublishLimits.maxCombinations} 个组合。
            预检不会创建任务，也不会立即上架。
          </p>
          {overLimit ? <p role="alert" className="mt-3 rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-3 text-xs text-[var(--status-danger-text)]">
            超出单次批量上限，请减少商品或店铺后重试。
          </p> : null}
        </> : null}

        {stage !== "review" ? <BatchMatrix
          drafts={drafts}
          stores={stores.filter((store) => selectedStoreIds.includes(store.storeId))}
          results={results}
          stage={stage === "done" ? "done" : "preflight"}
        /> : null}

        {stage === "done" && queuedJobId ? <p role="status" className="mt-4 rounded-lg border border-[var(--status-success-border)] bg-[var(--status-success-bg)] p-3 text-sm text-[var(--status-success-text)]">
          已提交批量发布队列（共 {readyCombinations} 个可发布组合），后台正在创建并执行发布任务，可立即关闭弹窗。
          <Link href="/publishing" className="ml-2 font-medium underline">到发布管理查看进度</Link>
        </p> : stage === "done" && summary?.started === 0 ? <p role="alert" className="mt-4 text-sm text-red-700">没有创建发布任务，请检查各店铺的失败提示。</p>
          : stage === "done" && summary ? <p role="status" className="mt-4 rounded-lg border border-[var(--status-success-border)] bg-[var(--status-success-bg)] p-3 text-sm text-[var(--status-success-text)]">
          已启动 {summary.started} 个发布任务，未启动 {summary.blocked} 个。提交至平台后将自动转入后台核价与上架，可立即关闭弹窗继续处理下一批。
          <Link href="/publishing" className="ml-2 font-medium underline">到发布管理查看进度</Link>
        </p> : null}
        {error ? <p role="alert" className="mt-4 rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-3 text-sm text-[var(--status-danger-text)]">{error}</p> : null}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-default)] px-6 py-3.5">
        <p role="status" className="text-xs text-[var(--text-muted)]">
          {stage === "review"
            ? "预检通过后才能确认发布"
            : stage === "preflight"
              ? `预检通过 ${readyCombinations} / ${results.length} 个组合`
              : queuedJobId
                ? `已加入后台发布队列（${readyCombinations} 个组合）`
                : summary ? `已启动 ${summary.started}，未启动 ${summary.blocked}，共 ${summary.total} 个组合` : ""}
        </p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" type="button" disabled={busy} onClick={() => dialogRef.current?.close()}>
            {stage === "done" ? "完成" : "取消"}
          </Button>
          {stage === "review" ? <Button
            variant="primary"
            size="sm"
            type="button"
            disabled={busy || !combinationCount || overLimit}
            onClick={preflight}
          >{busy ? "正在预检…" : "批量预检"}</Button> : null}
          {stage === "preflight" ? <Button
            variant="primary"
            size="sm"
            type="button"
            disabled={busy || !readyCombinations}
            onClick={confirmPublish}
          >{busy ? "正在创建任务…" : `确认批量发布（${readyCombinations} 个组合）`}</Button> : null}
        </div>
      </footer>
    </div>
  </dialog>;
}

/** 预检与结果共用同一张矩阵：按商品分行、按店铺分列，失败单元格直接给出原因和去处。 */
export function BatchMatrix({
  drafts,
  stores,
  results,
  stage = "preflight",
}: {
  drafts: BatchDraft[];
  stores: BatchStore[];
  results: BatchItem[];
  /** done 表示这次调用已经过了明确确认，单元格可以直接给出发布尝试标识。 */
  stage?: "preflight" | "done";
}) {
  const progress = usePublicationProgress(stage === "done");
  const byCombination = useMemo(
    () => new Map(results.map((item) => [`${item.draftId}|${item.storeId}`, item])),
    [results],
  );
  return (
    <div className="selection-table-scroll max-h-[55dvh] overflow-auto rounded-xl border border-[var(--border-default)]">
      <table aria-label="批量预检结果" className="w-full min-w-[720px] border-collapse text-left text-sm text-[var(--text-primary)]">
        <thead className="sticky top-0 z-10 bg-[var(--bg-table-head)] text-xs font-semibold text-[var(--text-primary)]">
          <tr>
            <th scope="col" className="min-w-[200px] px-3.5 py-2.5">商品</th>
            {stores.map((store) => <th key={store.storeId} scope="col" className="min-w-[180px] px-3.5 py-2.5">{store.name}</th>)}
          </tr>
        </thead>
        <tbody>
          {drafts.map((draft) => <tr key={draft.draftId} className="border-t border-[var(--border-default)] align-top">
            <th scope="row" className="sticky left-0 bg-[var(--bg-surface)] px-3.5 py-3 text-left font-normal">
              <span className="block text-sm font-medium tabular-nums text-[var(--text-primary)]">{draft.productCode || "无货号"}</span>
              <span title={draft.title} className="mt-0.5 block max-w-48 truncate text-xs text-[var(--text-muted)]">{draft.title}</span>
            </th>
            {stores.map((store) => {
              const item = byCombination.get(`${draft.draftId}|${store.storeId}`);
              const task = item?.attemptId ? progress.find((entry) => entry.attemptId === item.attemptId) : undefined;
              return <td key={store.storeId} className="px-3.5 py-3">
                {task ? <Link href={`/publishing?attemptId=${encodeURIComponent(task.attemptId)}`}>
                  <PublicationProgress task={task} detail />
                  <span className={matrixLinkClass}>查看任务</span>
                </Link> : !item ? <span className="text-xs text-[var(--text-muted)]">未检查</span> : item.ok ? (
                  <span className="block">
                    <StatusBadge tone="success" className="text-xs">
                      {stage === "done" && item.attemptId ? "已启动" : "可发布"}
                    </StatusBadge>
                    {/* 发布尝试是“已启动”的唯一凭据：没有任务标识就不宣称启动成功。 */}
                    {stage === "done" && item.attemptId ? <span className="mt-1.5 flex flex-col gap-0.5">
                      <span className="block font-mono text-xs text-[var(--text-muted)]">{item.attemptId}</span>
                      <Link href="/publishing" className={matrixLinkClass}>发布管理</Link>
                    </span> : null}
                  </span>
                ) : item.code && ["history_published", "publication_already_active", "publication_result_unknown"].includes(item.code) ? (
                  <span className="text-xs text-[var(--text-muted)]">已跳过 · {item.code === "history_published" ? "已发布" : item.code === "publication_already_active" ? "发布中" : "等待平台结果"}</span>
                ) : <span className="block">
                  <StatusBadge tone="warning" className="text-xs">
                    {publicationFailureLabel(item.code)}
                  </StatusBadge>
                  {item.issues.length ? <span className="mt-1 block text-xs leading-5 text-[var(--text-muted)]">
                    {item.issues.slice(0, 2).map((issue) => draftIssueLabel(issue, item.fieldLabels)).join("、")}
                  </span> : null}
                  <span className="mt-1 flex gap-2.5">
                    <Link href={`/publishing/drafts/${encodeURIComponent(draft.draftId)}`} className={matrixLinkClass}>完善草稿</Link>
                    <Link href="/stores" className={matrixLinkClass}>店铺管理</Link>
                  </span>
                </span>}
              </td>;
            })}
          </tr>)}
        </tbody>
      </table>
    </div>
  );
}

const matrixLinkClass = "text-xs font-medium text-[var(--accent-brand)] hover:underline";
