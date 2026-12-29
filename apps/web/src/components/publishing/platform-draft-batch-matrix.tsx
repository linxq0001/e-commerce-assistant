"use client";

import { useMemo } from "react";
import Link from "next/link";
import { PublicationProgress, usePublicationProgress } from "@/components/publication-progress";
import { StatusBadge } from "@/components/ui/badge";
import { draftIssueLabel, publicationFailureLabel } from "@/components/publishing-ui-labels";

export type BatchStore = {
  storeId: string;
  name: string;
  platform: string;
  connectionStatus?: string;
  firstListingEnabled?: boolean;
  firstListingImmediate?: boolean;
};

export type BatchDraft = {
  draftId: string;
  revisionId: string;
  productCode: string;
  title: string;
  skcCount?: number;
  status: "ready" | "needs_input";
  validationIssues: string[];
};

export type BatchItem = {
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

export type BatchSummary = { started: number; blocked: number; total: number };

const matrixLinkClass = "text-xs font-medium text-[var(--accent-brand)] hover:underline";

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
  const startedAttemptIds = useMemo(
    () => results.filter((item) => item.ok && item.attemptId).map((item) => item.attemptId!),
    [results],
  );
  const progress = usePublicationProgress({
    enabled: stage === "done" && startedAttemptIds.length > 0,
    attemptIds: startedAttemptIds,
  });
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
