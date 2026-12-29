"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { countDraftSkcs } from "@/components/store-publish-quotas";
import type { PublicationTaskSummary } from "@/lib/publication-console-client";
import {
  isDraftPublished,
  isDraftReady,
  type DraftFilter,
  type PlatformProduct,
} from "./platform-product-pool-types";

export function usePlatformProductPool(
  products: PlatformProduct[],
  selectedPlatform: string,
  progress: PublicationTaskSummary[] = [],
  initialFilter: DraftFilter = "ready",
) {
  const router = useRouter();
  const confirm = useConfirm();
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const currentProducts = products.filter((product) => !deletedIds.includes(product.platformProductId));
  const [query, setQuery] = useState("");
  const [draftFilter, setDraftFilter] = useState<DraftFilter>(initialFilter);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selection, setSelection] = useState<{ platform: string; ids: string[] }>({
    platform: selectedPlatform,
    ids: [],
  });
  const selectedIds = selection.platform === selectedPlatform ? selection.ids : [];
  const setSelectedIds = (update: string[] | ((current: string[]) => string[])) => {
    setSelection((current) => {
      const ids = current.platform === selectedPlatform ? current.ids : [];
      return { platform: selectedPlatform, ids: typeof update === "function" ? update(ids) : update };
    });
  };
  const [batchActionPending, setBatchActionPending] = useState<"confirm-copy" | "ai-images" | "delete" | null>(null);
  const [batchActionNotice, setBatchActionNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const generatingIdsKey = currentProducts
    .filter((product) => {
      const status = (product.copyGeneration ?? product.content.copyGeneration)?.status;
      return status === "queued" || status === "running";
    })
    .map((product) => product.platformProductId)
    .join(",");

  useEffect(() => {
    if (!generatingIdsKey) return;
    const ids = generatingIdsKey.split(",").filter(Boolean);
    let cancelled = false;
    let ticks = 0;
    const interval = setInterval(async () => {
      if (cancelled || ticks >= 25) return;
      ticks += 1;
      for (const id of ids) {
        try {
          const response = await fetch(`/api/publishing/platform-drafts/${encodeURIComponent(id)}`, {
            signal: AbortSignal.timeout(8_000),
          });
          if (!response.ok || cancelled) continue;
          const body = await response.json() as {
            copyGeneration?: { status?: string };
            content?: { copyGeneration?: { status?: string } };
          };
          const status = body.copyGeneration?.status ?? body.content?.copyGeneration?.status;
          if (status && status !== "queued" && status !== "running") {
            router.refresh();
            return;
          }
        } catch {
          // 忽略单次轮询失败，下个周期继续查。
        }
      }
    }, 3_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [generatingIdsKey, router]);

  const tasksByDraftId = new Map<string, PublicationTaskSummary[]>();
  for (const task of progress) {
    const existing = tasksByDraftId.get(task.draftId);
    if (existing) existing.push(task);
    else tasksByDraftId.set(task.draftId, [task]);
  }
  const publishedFor = (product: PlatformProduct) =>
    isDraftPublished(product, tasksByDraftId.get(product.platformProductId));
  const publishedCount = currentProducts.filter(publishedFor).length;
  const readyCount = currentProducts.filter((product) => !publishedFor(product) && isDraftReady(product)).length;
  const needsInputCount = currentProducts.filter((product) => !publishedFor(product) && !isDraftReady(product)).length;
  const draftFilters: Array<{ value: DraftFilter; label: string; count: number }> = [
    { value: "all", label: "全部草稿", count: currentProducts.length },
    { value: "ready", label: "待发布", count: readyCount },
    { value: "published", label: "已发布", count: publishedCount },
    { value: "needs_input", label: "仅看需人工处理", count: needsInputCount },
  ];
  const visibleProducts = currentProducts.filter((product) => {
    const published = publishedFor(product);
    if (draftFilter === "ready" && (published || !isDraftReady(product))) return false;
    if (draftFilter === "published" && !published) return false;
    if (draftFilter === "needs_input" && (published || isDraftReady(product))) return false;
    const haystack = [
      product.content.title?.value,
      product.content.productCode?.value,
      product.content.sourceTitle,
      product.sourceProductId,
      product.sourceSummary?.source.productId,
    ].join(" ").toLocaleLowerCase();
    return haystack.includes(query.trim().toLocaleLowerCase());
  });
  const pageCount = Math.max(1, Math.ceil(visibleProducts.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageProducts = visibleProducts.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const selectedOnPage = pageProducts.filter((product) => selectedIds.includes(product.platformProductId)).length;
  const selectedDrafts = currentProducts
    .filter((product) => selectedIds.includes(product.platformProductId))
    .map((product) => ({
      draftId: product.platformProductId,
      revisionId: product.revisionId ?? "",
      productCode: product.content.productCode?.value ?? "",
      title: product.content.title?.value || product.content.sourceTitle || product.sourceProductId,
      skcCount: product.skcCount ?? countDraftSkcs(product.content, product.sourceProduct?.variants.axes),
      status: isDraftReady(product) ? "ready" as const : "needs_input" as const,
      validationIssues: product.validationIssues ?? [],
    }));

  async function deleteDrafts(ids: string[], label: string) {
    if (!ids.length || batchActionPending) return;
    const ok = await confirm({
      title: `确定删除${label}？`,
      description: "将同时清理未发布的店铺草稿，已有发布任务仍会继续，平台商品不受影响。",
      confirmLabel: "确认删除",
      variant: "destructive",
    });
    if (!ok) return;
    setBatchActionPending("delete");
    setBatchActionNotice(null);
    const deleted: string[] = [];
    let reason = "";
    for (const id of ids) {
      try {
        const response = await fetch(`/api/publishing/platform-products/${encodeURIComponent(id)}`, {
          method: "DELETE",
          headers: { Accept: "application/json" },
        });
        if (!response.ok) {
          const body = await response.json().catch(() => null) as { detail?: unknown } | null;
          throw new Error(typeof body?.detail === "string" ? body.detail : "删除失败，请重试。");
        }
        deleted.push(id);
      } catch (error) {
        reason ||= error instanceof Error ? error.message : "删除失败，请重试。";
      }
    }
    setDeletedIds((current) => [...current, ...deleted]);
    setSelectedIds((current) => current.filter((id) => !deleted.includes(id)));
    const failed = ids.length - deleted.length;
    setBatchActionNotice({
      tone: failed ? "error" : "ok",
      text: `已删除 ${deleted.length} 件发布草稿。` + (failed ? `${failed} 件删除失败，${reason}` : ""),
    });
    setBatchActionPending(null);
    router.refresh();
  }

  async function runBatchConfirmCopy() {
    if (!selectedDrafts.length || batchActionPending) return;
    setBatchActionPending("confirm-copy");
    setBatchActionNotice(null);
    try {
      const response = await fetch("/api/publishing/platform-drafts/batch-confirm-copy", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draftIds: selectedDrafts.map((draft) => draft.draftId), includeAttributes: true }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = await response.json().catch(() => null) as {
        detail?: string;
        summary?: { confirmed: number; skipped: number; total: number };
        items?: Array<{ ok: boolean; detail?: string }>;
      } | null;
      if (!response.ok || !body?.summary) {
        setBatchActionNotice({ tone: "error", text: body?.detail ?? "批量采纳 AI 文案与属性失败。" });
        return;
      }
      setBatchActionNotice({
        tone: body.summary.skipped ? "error" : "ok",
        text: `已采纳 ${body.summary.confirmed} 个草稿的 AI 建议${body.summary.skipped ? `，跳过 ${body.summary.skipped} 个` : ""}。`
          + (body.items?.find((item) => !item.ok)?.detail ?? ""),
      });
      router.refresh();
    } catch {
      setBatchActionNotice({ tone: "error", text: "批量采纳 AI 文案与属性超时或网络异常。" });
    } finally {
      setBatchActionPending(null);
    }
  }

  async function runBatchAiImages() {
    if (!selectedDrafts.length || batchActionPending) return;
    setBatchActionPending("ai-images");
    setBatchActionNotice(null);
    try {
      const response = await fetch("/api/publishing/platform-drafts/batch-ai-images", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          draftIds: selectedDrafts.map((draft) => draft.draftId),
          template: "studio_cleanup",
          targetSlot: "square",
        }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = await response.json().catch(() => null) as {
        detail?: string;
        items?: Array<{ ok: boolean }>;
      } | null;
      if (!response.ok || !Array.isArray(body?.items)) {
        setBatchActionNotice({ tone: "error", text: body?.detail ?? "批量排队 AI 棚拍图失败。" });
        return;
      }
      const queued = body.items.filter((item) => item.ok).length;
      setBatchActionNotice({
        tone: "ok",
        text: `已为 ${queued} 个草稿排队 AI 棚拍精修图，请在草稿页审核并应用。`,
      });
      router.refresh();
    } catch {
      setBatchActionNotice({ tone: "error", text: "批量排队 AI 生图超时或网络异常。" });
    } finally {
      setBatchActionPending(null);
    }
  }

  return {
    currentProducts,
    query,
    setQuery,
    draftFilter,
    setDraftFilter,
    draftFilters,
    page,
    setPage,
    pageSize,
    setPageSize,
    pageCount,
    currentPage,
    visibleProducts,
    pageProducts,
    selectedIds,
    setSelectedIds,
    selectedOnPage,
    selectedDrafts,
    batchActionPending,
    batchActionNotice,
    deleteDrafts,
    runBatchConfirmCopy,
    runBatchAiImages,
  };
}
