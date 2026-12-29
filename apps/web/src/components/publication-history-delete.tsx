"use client";

import { useState } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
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
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const product = task.productCode || task.title || "无货号";
  const label = scope === "product" ? "删除商品的全部发布记录"
    : scope === "store" ? "删除本店的全部该商品发布记录" : "删除本次发布记录";
  const fields = scope === "record"
    ? publicationHistoryRemovalFields({
        platformLabel: platformLabel(task.platform), storeName: task.storeName,
        productCode: task.productCode || "", platformProductId: task.history?.platformProductId ?? null,
      })
    : [
        { label: "商品", value: product },
        { label: "范围", value: scope === "product" ? "所有店铺（含筛选外的店铺）· 全部历史" : `${task.storeName} · 全部历史` },
      ];

  async function remove() {
    setPending(true);
    try {
      const response = await fetch(
        `/api/publishing/publication-history/${encodeURIComponent(task.attemptId)}?scope=${scope}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        toast.error(body.detail || "删除失败，请稍后重试。");
        return;
      }
      setOpen(false);
      toast.success("已删除发布记录");
      onDeleted();
    } catch {
      toast.error("发布服务暂不可用，请稍后重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!pending) setOpen(next); }}>
      <AlertDialogTrigger asChild>
        <Button
          type="button"
          variant="danger"
          size="xs"
          className="shrink-0"
          aria-label={label}
          loading={pending}
        >
          {pending ? "删除中…" : "删除"}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>确定{label}？</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-sm text-[var(--text-muted)]">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-2 text-xs">
                {fields.map(field => (
                  <div key={field.label} className="contents">
                    <dt className="text-[var(--text-subtle)]">{field.label}</dt>
                    <dd className="font-medium text-[var(--text-primary)]">{field.value}</dd>
                  </div>
                ))}
              </dl>
              <ul className="list-disc space-y-1 pl-4 text-xs leading-5">
                {publicationHistoryRemovalRisks.map(risk => <li key={risk}>{risk}</li>)}
              </ul>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            onClick={(event) => {
              event.preventDefault();
              void remove();
            }}
          >
            {pending ? "删除中…" : "确认删除"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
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
