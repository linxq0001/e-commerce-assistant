"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { draftIssueLabel, publicationFailureLabel } from "@/components/publishing-ui-labels";

export const batchPublishLimits = { maxDrafts: 100, maxStores: 20, maxCombinations: 1_000 };

type BatchStore = { storeId: string; name: string; platform: string; connectionStatus?: string };
export type BatchDraft = {
  draftId: string;
  revisionId: string;
  productCode: string;
  title: string;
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
  const [selectedStoreIds, setSelectedStoreIds] = useState<string[]>([]);
  const [stage, setStage] = useState<"review" | "preflight" | "done">("review");
  const [results, setResults] = useState<BatchItem[]>([]);
  const [summary, setSummary] = useState<{ started: number; blocked: number; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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
      signal: AbortSignal.timeout(60_000),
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
      const result = await response.json() as {
        items?: BatchItem[];
        summary?: { started: number; blocked: number; total: number };
        code?: string;
        detail?: string;
      };
      if (!response.ok || !result.items || !result.summary) {
        setError(publicationFailureLabel(result.code, result.detail));
        return;
      }
      setResults(result.items);
      setSummary(result.summary);
      setStage("done");
    } catch {
      setError("请求中断，无法确认是否已创建任务。请到发布调度台查看，再用同一批请求重试。");
    } finally {
      setBusy(false);
    }
  }

  const readyCombinations = results.filter((item) => item.ok).length;

  return <dialog
    ref={dialogRef}
    aria-labelledby={titleId}
    className="garden-store-dialog"
    onClose={onClose}
    onCancel={(event) => { if (busy) event.preventDefault(); }}
  >
    <header className="flex items-start justify-between gap-4 border-b border-[var(--garden-border)] px-6 py-5">
      <div className="min-w-0">
        <h2 id={titleId} className="garden-heading text-3xl font-semibold">
          {stage === "review" ? "批量发布" : stage === "preflight" ? "批量预检" : "批量结果"}
        </h2>
        <p className="mt-2 text-sm text-[var(--garden-muted)]">
          已选 {drafts.length} 件商品 · {selectedStoreIds.length} 家店铺 · 将产生 {combinationCount} 个“商品 × 店铺”组合
        </p>
      </div>
      <Button variant="outline" type="button" aria-label="关闭批量发布" disabled={busy} onClick={() => dialogRef.current?.close()} className="shrink-0 px-3">×</Button>
    </header>

    <div className="flex min-h-0 flex-col">
      <div className="min-h-0 overflow-y-auto px-6 py-5">
        {stage === "review" ? <>
          <fieldset disabled={busy} className="overflow-hidden rounded-xl border border-[var(--garden-border)]">
            <legend className="sr-only">复核已选商品</legend>
            <div className="flex items-center justify-between bg-[var(--garden-cream)] px-4 py-3">
              <span className="garden-caption text-[var(--garden-muted)]">已选商品</span>
              <span className="garden-caption text-[var(--garden-muted)]">{drafts.length} 件</span>
            </div>
            {drafts.map((draft) => <div key={draft.draftId} className="flex items-start gap-3 border-t border-[var(--garden-border)] px-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium tabular-nums">{draft.productCode || "无货号"}</span>
                <span className="garden-caption mt-1 line-clamp-1 block text-[var(--garden-muted)]">{draft.title}</span>
                {draft.validationIssues.length ? (
                  <span className="garden-caption mt-1 block text-[var(--garden-plum)]">
                    待完善：{draft.validationIssues.slice(0, 3).map((issue) => draftIssueLabel(issue)).join("、")}
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                onClick={() => setDrafts((current) => current.filter((item) => item.draftId !== draft.draftId))}
                className="garden-caption shrink-0 rounded-full border border-[var(--garden-border-strong)] px-3 py-1 text-[var(--garden-muted)] hover:text-[var(--garden-plum)]"
              >移除</button>
            </div>)}
          </fieldset>

          <fieldset disabled={busy} className="mt-5 overflow-hidden rounded-xl border border-[var(--garden-border)]">
            <legend className="sr-only">选择目标店铺</legend>
            <label className="flex min-h-12 items-center gap-3 bg-[var(--garden-cream)] px-4 py-3">
              <input
                type="checkbox"
                checked={selectedStoreIds.length > 0 && selectedStoreIds.length === stores.length}
                onChange={(event) => setSelectedStoreIds(event.target.checked ? stores.map((store) => store.storeId) : [])}
                className={rowCheckboxClass}
              />
              <span className="text-sm font-medium">全选可用店铺</span>
              <span className="garden-caption ml-auto text-[var(--garden-muted)]">{stores.length} 家</span>
            </label>
            {stores.map((store) => {
              const disconnected = Boolean(store.connectionStatus) && store.connectionStatus !== "connected";
              return <label key={store.storeId} className="flex min-h-14 items-center gap-3 border-t border-[var(--garden-border)] px-4 py-3 hover:bg-[var(--garden-cream)]/40">
                <input
                  type="checkbox"
                  value={store.storeId}
                  checked={selectedStoreIds.includes(store.storeId)}
                  onChange={(event) => setSelectedStoreIds((ids) => event.target.checked
                    ? [...ids, store.storeId]
                    : ids.filter((id) => id !== store.storeId))}
                  className={rowCheckboxClass}
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{store.name}</span>
                  {disconnected ? <span className="garden-caption mt-1 block text-[var(--garden-muted)]">
                    店铺未连接：<Link href="/stores" className="underline decoration-[var(--garden-border-strong)] underline-offset-2 hover:text-[var(--garden-rose)]">前往店铺管理</Link>
                  </span> : null}
                </span>
              </label>;
            })}
            {!stores.length ? <p className="px-4 py-8 text-center text-sm text-[var(--garden-muted)]">当前平台还没有店铺，请先前往店铺管理添加。</p> : null}
          </fieldset>
          <p className="garden-caption mt-3 text-[var(--garden-muted)]">
            单次批量最多 {batchPublishLimits.maxDrafts} 件商品、{batchPublishLimits.maxStores} 家店铺、合计 {batchPublishLimits.maxCombinations} 个组合。
            预检不会创建任务，也不会立即上架。
          </p>
          {overLimit ? <p role="alert" className="mt-3 rounded-xl bg-[var(--garden-cream)] p-3 text-sm text-[var(--garden-plum)]">
            超出单次批量上限，请减少商品或店铺后重试。
          </p> : null}
        </> : null}

        {stage !== "review" ? <BatchMatrix
          drafts={drafts}
          stores={stores}
          results={results}
          stage={stage === "done" ? "done" : "preflight"}
        /> : null}

        {stage === "done" && summary ? <p role="status" className="mt-4 rounded-xl bg-[var(--garden-leaf)]/25 p-3 text-sm text-[var(--garden-leaf-ink)]">
          已启动 {summary.started} 个发布任务，未启动 {summary.blocked} 个。
          <Link href="/publishing" className="ml-2 underline">到发布调度台查看进度</Link>
        </p> : null}
        {error ? <p role="alert" className="mt-4 rounded-xl bg-[var(--garden-cream)] p-3 text-sm text-[var(--garden-plum)]">{error}</p> : null}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--garden-border)] px-6 py-4">
        <p role="status" className="garden-caption text-[var(--garden-muted)]">
          {stage === "review"
            ? "预检通过后才能确认发布"
            : stage === "preflight"
              ? `预检通过 ${readyCombinations} / ${results.length} 个组合`
              : summary ? `已启动 ${summary.started}，未启动 ${summary.blocked}，共 ${summary.total} 个组合` : ""}
        </p>
        <div className="flex gap-2">
          <Button variant="outline" type="button" disabled={busy} onClick={() => dialogRef.current?.close()}>
            {stage === "done" ? "完成" : "取消"}
          </Button>
          {stage === "review" ? <Button
            variant="primary"
            type="button"
            disabled={busy || !combinationCount || overLimit}
            onClick={preflight}
          >{busy ? "正在预检…" : "批量预检"}</Button> : null}
          {stage === "preflight" ? <Button
            variant="primary"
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
  const byCombination = useMemo(
    () => new Map(results.map((item) => [`${item.draftId}|${item.storeId}`, item])),
    [results],
  );
  return (
    <div className="selection-table-scroll overflow-x-auto">
      <table aria-label="批量预检结果" className="w-full min-w-[720px] border-collapse text-left text-sm text-[var(--garden-plum)]">
        <thead className="garden-caption bg-[var(--garden-cream)] text-[var(--garden-muted)]">
          <tr>
            <th scope="col" className="min-w-[200px] px-3 py-3 font-medium">商品</th>
            {stores.map((store) => <th key={store.storeId} scope="col" className="min-w-[180px] px-3 py-3 font-medium">{store.name}</th>)}
          </tr>
        </thead>
        <tbody>
          {drafts.map((draft) => <tr key={draft.draftId} className="border-t border-[var(--garden-border)] align-top">
            <th scope="row" className="px-3 py-3 text-left font-normal">
              <span className="block text-sm font-medium tabular-nums">{draft.productCode || "无货号"}</span>
              <span className="garden-caption mt-1 line-clamp-1 block text-[var(--garden-muted)]">{draft.title}</span>
            </th>
            {stores.map((store) => {
              const item = byCombination.get(`${draft.draftId}|${store.storeId}`);
              return <td key={store.storeId} className="px-3 py-3">
                {!item ? <span className="garden-caption text-[var(--garden-muted)]">未检查</span> : item.ok ? (
                  <span className="block">
                    <span className="garden-caption rounded-full bg-[var(--garden-leaf)]/25 px-2.5 py-1 text-[var(--garden-leaf-ink)]">
                      {stage === "done" && item.attemptId ? "已启动" : "可发布"}
                    </span>
                    {/* 发布尝试是“已启动”的唯一凭据：没有任务标识就不宣称启动成功。 */}
                    {stage === "done" && item.attemptId ? <span className="mt-1 flex flex-col gap-1">
                      <span className="garden-caption block font-mono text-[var(--garden-muted)]">{item.attemptId}</span>
                      <Link href="/publishing" className={matrixLinkClass}>发布调度台</Link>
                    </span> : null}
                  </span>
                ) : <span className="block">
                  <span className="garden-caption rounded-full bg-[var(--garden-lilac)] px-2.5 py-1 text-[var(--garden-muted)]">
                    {publicationFailureLabel(item.code)}
                  </span>
                  {item.issues.length ? <span className="garden-caption mt-1 block leading-5 text-[var(--garden-muted)]">
                    {item.issues.slice(0, 2).map((issue) => draftIssueLabel(issue, item.fieldLabels)).join("、")}
                  </span> : null}
                  <span className="mt-1 flex gap-2">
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

const rowCheckboxClass = "size-4 shrink-0 accent-[var(--garden-rose)]";
const matrixLinkClass = "garden-caption text-[var(--garden-muted)] underline decoration-[var(--garden-border-strong)] underline-offset-2 hover:text-[var(--garden-rose)]";
