"use client";

import { useState } from "react";

import type { PublicationTaskSummary } from "@/lib/publication-console-client";
import { platformLabel } from "./publishing-ui-labels";

export const publicationHistoryRemovalRisks = [
  "将停止本地任务、删除发布记录并允许重新发布。保留发布草稿，不会删除、下架或修改目标平台上的商品。",
  "已提交的请求仍可能成功，重新发布可能在平台产生重复商品。",
] as const;

/**
 * 确认删除前，运营人员要能核对这条记录到底是谁、发到了哪里。
 */
export function publicationHistoryRemovalFields(input: {
  platformLabel: string;
  storeName: string;
  productCode: string;
  platformProductId: string | null;
}) {
  return [
    { label: "平台", value: input.platformLabel },
    { label: "店铺", value: input.storeName },
    { label: "货号", value: input.productCode || "无货号" },
    { label: "平台商品 ID", value: input.platformProductId ?? "无" },
  ];
}

export function PublicationDelete({ task, scope, onDeleted }: {
  task: PublicationTaskSummary;
  scope: "record" | "store" | "product";
  onDeleted: () => void;
}) {
  const [pending, setPending] = useState(false);
  const product = task.productCode || task.title || "无货号";
  const label = scope === "product" ? "删除商品的全部发布记录"
    : scope === "store" ? "删除本店的全部该商品发布记录" : "删除本次发布记录";
  const target = scope === "record"
    ? publicationHistoryRemovalFields({
        platformLabel: platformLabel(task.platform), storeName: task.storeName,
        productCode: task.productCode || "", platformProductId: task.history?.platformProductId ?? null,
      }).map(field => field.label + " " + field.value).join("\n")
    : product + " · " + (scope === "product" ? "所有店铺（含筛选外的店铺）" : task.storeName) + " · 全部历史";

  async function remove() {
    if (!window.confirm(["确定" + label + "？", target, ...publicationHistoryRemovalRisks].join("\n"))) return;
    setPending(true);
    try {
      const response = await fetch(
        `/api/publishing/publication-history/${encodeURIComponent(task.attemptId)}?scope=${scope}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        window.alert(body.detail || "删除失败，请稍后重试。");
        return;
      }
      onDeleted();
    } catch {
      window.alert("发布服务暂不可用，请稍后重试。");
    } finally {
      setPending(false);
    }
  }

  return <button type="button" className="shrink-0 px-2 py-2 text-xs font-medium text-red-800 disabled:opacity-60"
    aria-label={label} disabled={pending} onClick={remove}>{pending ? "删除中…" : "删除"}</button>;
}

export async function deletePublicationHistories(
  targets: Array<{ key: string; attemptId: string; scope: "record" | "product" }>,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  succeededKeys: string[];
  failed: Array<{ key: string; attemptId: string; detail: string }>;
}> {
  const succeededKeys: string[] = [];
  const failed: Array<{ key: string; attemptId: string; detail: string }> = [];
  for (const target of targets) {
    try {
      const response = await fetchImpl(
        `/api/publishing/publication-history/${encodeURIComponent(target.attemptId)}?scope=${target.scope}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { detail?: string };
        failed.push({
          key: target.key,
          attemptId: target.attemptId,
          detail: body.detail || "删除失败，请稍后重试。",
        });
        continue;
      }
      succeededKeys.push(target.key);
    } catch {
      failed.push({
        key: target.key,
        attemptId: target.attemptId,
        detail: "发布服务暂不可用，请稍后重试。",
      });
    }
  }
  return { succeededKeys, failed };
}
