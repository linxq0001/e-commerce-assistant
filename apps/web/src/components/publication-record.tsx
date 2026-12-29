import Image from "next/image";
import type { PublicationHistoryRecord } from "@/lib/publication-console-client";

export function ProductThumbnail({ record }: { record: PublicationHistoryRecord }) {
  if (!record.imageResourceRef) {
    return (
      <span className="grid size-14 shrink-0 place-items-center rounded-xl border border-dashed border-[#cbaeb5] bg-[#fffaf7] text-[11px] text-[#835c71]">
        暂无图
      </span>
    );
  }
  const [folder, draftId, file] = record.imageResourceRef.split("/");
  const resourceId = folder === "platform-draft-media" && file
    ? `manual-detail:${file.replace(/\.[^.]+$/, "")}`
    : folder === "ai-generated-media" && file ? `ai-gen:${file}` : null;
  const src = draftId && resourceId
    ? `/api/publishing/platform-drafts/${encodeURIComponent(draftId)}/media/${encodeURIComponent(resourceId)}`
    : `/api/collection/shared-products/${encodeURIComponent(record.sourceProductId)}/assets?ref=${encodeURIComponent(record.imageResourceRef)}&w=128`;
  return (
    <Image
      src={src}
      alt={record.title ? `${record.title} 商品图` : "商品图"}
      width={56}
      height={56}
      unoptimized
      loading="lazy"
      decoding="async"
      fetchPriority="low"
      className="size-14 shrink-0 rounded-xl border border-[#e2cfd0] bg-[#fffaf7] object-cover"
    />
  );
}

export function sourcePlatformShortLabel(platform: string | null) {
  const labels: Record<string, string> = {
    "1688": "1688",
    shein: "SHEIN",
    aliexpress: "AE",
  };
  return platform ? labels[platform] ?? platform.toUpperCase() : "来源";
}

export function FailureReason({ reason }: { reason: string | null }) {
  const fallback = "未记录失败原因，请查看下方状态流转。";
  if (!reason) {
    return (
      <div className="rounded-xl border border-[#f0c3c7] bg-[#fff0e7] px-4 py-3 text-sm leading-6 text-[#7b283a] lg:col-span-full">
        <span className="font-semibold">失败原因</span>
        <span className="ml-2">{fallback}</span>
      </div>
    );
  }
  const entries = reason.split(",").map((entry) => entry.trim()).filter(Boolean);
  const isTechnicalValidationList = entries.length > 1 && entries.every((entry) =>
    /^(field|variant-(?:value|option)|sku[-:]|media:)/.test(entry));
  return (
    <div className="rounded-xl border border-[#f0c3c7] bg-[#fff0e7] px-4 py-3 text-sm leading-6 text-[#7b283a] lg:col-span-full">
      <span className="font-semibold">失败原因</span>
      <span className="ml-2">
        {isTechnicalValidationList ? `平台字段或规格校验未通过，共 ${entries.length} 项。` : reason}
      </span>
      {isTechnicalValidationList ? (
        <details className="mt-2 text-xs text-[#835c71]">
          <summary className="w-fit cursor-pointer font-semibold text-[#7b283a]">查看详细原因</summary>
          <p className="mt-2 break-all font-mono leading-5">{reason}</p>
        </details>
      ) : null}
    </div>
  );
}
