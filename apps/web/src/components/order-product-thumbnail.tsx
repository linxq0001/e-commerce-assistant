"use client";

import { useEffect, useState } from "react";

export interface OrderProfitImage {
  sourceProductId: string;
  resourceRef: string;
  alt: string;
}

const placeholderClassName = "flex h-10 w-10 shrink-0 items-center justify-center rounded border text-[10px]";

const imageClassName = "h-10 w-10 max-w-none shrink-0 rounded border border-stone-200 object-cover";

/**
 * 商品图缩略图。没有图时点击会调用采集接口重新采集这一件入选商品，
 * 采集中每 2 秒查询一次状态，成功后直接用返回的图片替换占位。
 */
export function OrderProductThumbnail({ image, selectionId }: {
  image?: OrderProfitImage | undefined;
  selectionId: string;
}) {
  const [collecting, setCollecting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [completedWithoutImage, setCompletedWithoutImage] = useState(false);
  const [error, setError] = useState("");
  const [collected, setCollected] = useState<OrderProfitImage | null>(null);

  useEffect(() => {
    if (!collecting || !selectionId) return;
    let cancelled = false;
    let timeout: number | undefined;
    const poll = async () => {
      try {
        const response = await fetch(`/api/collection/product-selections/${encodeURIComponent(selectionId)}/collect`);
        if (!response.ok) throw new Error("无法查询采集状态");
        const item = await response.json() as {
          image?: OrderProfitImage | null;
          collection?: { sourceProductId?: string | null; itemStatus?: string | null; batchStatus?: string | null; errorDetail?: string | null };
        };
        if (cancelled) return;
        if (item.image?.sourceProductId) {
          setCollected(item.image);
          setCollecting(false);
          return;
        }
        const status = item.collection?.itemStatus ?? item.collection?.batchStatus ?? "";
        if (item.collection?.sourceProductId || status === "succeeded" || status === "duplicate") {
          setCollecting(false);
          setCompletedWithoutImage(true);
          return;
        }
        if (["failed", "cancelled", "completed_with_errors", "needs_login", "interrupted"].includes(status)) {
          setCollecting(false);
          setError(
            status === "needs_login"
              ? "请先在采集工作台重新连接来源账号。"
              : item.collection?.errorDetail || "采集失败，点击重试。",
          );
          return;
        }
      } catch {
        if (!cancelled) {
          setCollecting(false);
          setError("无法查询采集状态，点击重试。");
          return;
        }
      }
      timeout = window.setTimeout(poll, 2_000);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timeout) window.clearTimeout(timeout);
    };
  }, [collecting, selectionId]);

  async function collect() {
    if (!selectionId || collecting || submitting) return;
    setError("");
    setCompletedWithoutImage(false);
    setSubmitting(true);
    try {
      const response = await fetch(`/api/collection/product-selections/${encodeURIComponent(selectionId)}/collect`, {
        method: "POST",
        headers: { accept: "application/json" },
      });
      if (response.ok) setCollecting(true);
      else setError("无法提交采集，请稍后重试。");
    } catch {
      setError("无法提交采集，请稍后重试。");
    } finally {
      setSubmitting(false);
    }
  }

  const displayed = collected ?? image;
  if (displayed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- 本地鉴权媒体走资源查询串，不能用 next/image。
      <img
        src={`/api/collection/shared-products/${encodeURIComponent(displayed.sourceProductId)}/assets?ref=${encodeURIComponent(displayed.resourceRef)}`}
        alt={displayed.alt}
        loading="lazy"
        decoding="async"
        className={imageClassName}
      />
    );
  }
  if (!selectionId) {
    return (
      <span className={`${placeholderClassName} border-dashed border-stone-300 bg-stone-50 text-stone-400`}>无图</span>
    );
  }
  const label = submitting ? "提交中" : collecting ? "采集中" : error ? "采集失败" : completedWithoutImage ? "暂无图片" : "点击采集";
  return (
    <button
      type="button"
      onClick={() => void collect()}
      disabled={collecting || submitting}
      title={error || "点击采集商品图"}
      aria-label={collecting ? "正在采集商品图" : "采集商品图"}
      className="shrink-0 rounded outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-wait"
    >
      <span className={`${placeholderClassName} ${error ? "border-rose-300 bg-rose-50 text-rose-700" : "border-dashed border-stone-300 bg-stone-50 text-stone-600"}`}>
        {label}
      </span>
    </button>
  );
}
