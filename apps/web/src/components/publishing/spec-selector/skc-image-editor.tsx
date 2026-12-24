"use client";

import { StatusBadge } from "@/components/ui/badge";
import {
  type SkcImageGroup,
  ghostButtonClass,
  imageActionClass,
  secondaryButtonClass,
} from "./spec-selector-helpers";
import { type SkcImageEditorProps, useSkcImageEditor } from "./use-skc-image-editor";

export function SkcImageEditor({
  draftId,
  groups,
  initialAiCandidates,
  isGroupEnabled,
  maxImagesPerSkc,
  usesPadLibrary = false,
  padResourceIds = [],
  onTogglePad,
  onMove,
  onRemove,
  onTrimGroup,
  onUploaded,
  onSwatchUpdated,
}: SkcImageEditorProps) {
  const {
    dragging,
    dropTarget,
    uploadingSkcId,
    uploadErrors,
    aiCandidates,
    aiBusyKey,
    swatchBusySkcId,
    saveSwatchColor,
    requestAiImage,
    actOnCandidate,
    finishDragging,
    startDragging,
    dragOver,
    dropImage,
    uploadFiles,
  } = useSkcImageEditor({
    draftId,
    groups,
    initialAiCandidates,
    maxImagesPerSkc,
    onMove,
    onUploaded,
    onSwatchUpdated,
  });

  const renderGroupBody = (group: SkcImageGroup) => {
    const overLimitCount = maxImagesPerSkc !== undefined && group.images.length > maxImagesPerSkc
      ? group.images.length - maxImagesPerSkc
      : 0;
    const padOriginalLimit = usesPadLibrary && maxImagesPerSkc !== undefined
      ? Math.max(1, maxImagesPerSkc - 3)
      : undefined;
    const overPadLimitCount = padOriginalLimit !== undefined && group.images.length > padOriginalLimit
      ? group.images.length - padOriginalLimit
      : 0;
    return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-cell)] pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="text-sm font-semibold text-[var(--text-primary)]">{group.label}</h4>
          <span className="text-xs tabular-nums text-[var(--text-muted)]">共 {group.images.length} 张</span>
          {overLimitCount > 0 ? (
            <StatusBadge tone="danger" className="text-[11px]">
              超出 {maxImagesPerSkc} 张上限（多 {overLimitCount} 张，无法发布）
            </StatusBadge>
          ) : overPadLimitCount > 0 && padOriginalLimit !== undefined ? (
            <StatusBadge tone="warning" className="text-[11px]">
              含 3 张垫图后超出 {maxImagesPerSkc} 张（首次上架会裁掉后 {overPadLimitCount} 张，建议保留前 {padOriginalLimit} 张）
            </StatusBadge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {overPadLimitCount > 0 && padOriginalLimit !== undefined && onTrimGroup ? (
            <button
              type="button"
              onClick={() => onTrimGroup(group.skcId, padOriginalLimit)}
              className="inline-flex items-center rounded-lg border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--status-warning-text)] transition-colors hover:opacity-90"
            >
              保留前 {padOriginalLimit} 张（含 3 垫图）
            </button>
          ) : null}
          {overLimitCount > 0 && maxImagesPerSkc !== undefined && onTrimGroup ? (
            <button
              type="button"
              onClick={() => onTrimGroup(group.skcId, maxImagesPerSkc)}
              className="inline-flex items-center rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--status-danger-text)] transition-colors hover:opacity-90"
            >
              保留前 {maxImagesPerSkc} 张
            </button>
          ) : null}
          {group.generatedSquareSrc || group.generatedSwatchSrc ? (
            <div className="flex items-center gap-2.5 text-xs text-[var(--text-muted)]">
              {group.generatedSquareSrc ? (
                <span className="inline-flex items-center gap-1.5">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={group.generatedSquareSrc} alt={`${group.label} 自动方形图`} className="size-7 rounded border border-[var(--border-default)] object-cover" />
                  <span>方形图</span>
                </span>
              ) : null}
              {group.generatedSwatchSrc ? (
                <span className="inline-flex items-center gap-1.5">
                  <label className="relative inline-flex cursor-pointer items-center gap-1.5" title="点击修改色块颜色">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={group.generatedSwatchSrc} alt={`${group.label} 自动色块图`} className="size-7 rounded border border-[var(--border-default)] object-cover" />
                    <input
                      type="color"
                      aria-label={`调整 ${group.label} 色块颜色`}
                      disabled={swatchBusySkcId === group.skcId}
                      value={group.generatedSwatchColor && /^#[0-9a-fA-F]{6}$/.test(group.generatedSwatchColor) ? group.generatedSwatchColor : "#000000"}
                      onChange={(event) => void saveSwatchColor(group.skcId, { color: event.target.value })}
                      className="sr-only"
                    />
                    <span>色块{group.generatedSwatchColor ? ` (${group.generatedSwatchColor})` : ""}</span>
                  </label>
                  <button
                    type="button"
                    disabled={swatchBusySkcId === group.skcId}
                    onClick={() => void saveSwatchColor(group.skcId, { regenerate: true })}
                    className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-45"
                  >
                    {swatchBusySkcId === group.skcId ? "取色中…" : "重取"}
                  </button>
                </span>
              ) : null}
            </div>
          ) : null}

          <button
            type="button"
            disabled={Boolean(aiBusyKey)}
            onClick={() => void requestAiImage(group.skcId, "studio_cleanup", "square")}
            className={ghostButtonClass}
          >
            {aiBusyKey === `${group.skcId}:studio_cleanup` ? "排队中…" : "AI 去字棚拍"}
          </button>
          <button
            type="button"
            disabled={Boolean(aiBusyKey)}
            onClick={() => void requestAiImage(group.skcId, "model_wear", "detail")}
            className={ghostButtonClass}
          >
            {aiBusyKey === `${group.skcId}:model_wear` ? "排队中…" : "AI 模特穿戴"}
          </button>
          <label className={`${secondaryButtonClass} cursor-pointer ${uploadingSkcId && uploadingSkcId !== group.skcId ? "pointer-events-none opacity-45" : ""}`}>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              disabled={Boolean(uploadingSkcId)}
              aria-label={`为 ${group.label} 上传详情图`}
              className="sr-only"
              onChange={(event) => {
                const selected = event.target.files;
                void uploadFiles(group.skcId, selected).finally(() => {
                  event.target.value = "";
                });
              }}
            />
            {uploadingSkcId === group.skcId ? "上传中…" : "上传详情图"}
          </label>
        </div>
      </div>

      {uploadErrors[group.skcId] ? (
        <p role="alert" className="mt-2.5 rounded-lg border-l-4 border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger-text)]">
          {uploadErrors[group.skcId]}
        </p>
      ) : null}

      {group.images.length ? (
        <div className="mt-3 grid grid-cols-3 gap-2.5 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {group.images.map((image, index) => {
            const isDragging = dragging?.skcId === group.skcId && dragging.index === index;
            const isDropTarget = dropTarget?.skcId === group.skcId && dropTarget.index === index;
            const padIndex = padResourceIds.indexOf(image.sourceResourceId);
            return (
              <figure
                key={image.sourceResourceId}
                draggable
                data-skc-id={group.skcId}
                data-image-index={index}
                id={`image-${image.sourceResourceId}`}
                data-source-resource-id={image.sourceResourceId}
                onDragStart={(event) => startDragging(event, group.skcId, index)}
                onDragOver={(event) => dragOver(event, group.skcId, index)}
                onDrop={(event) => dropImage(event, group.skcId, index)}
                onDragEnd={finishDragging}
                className={`relative min-w-0 scroll-mt-32 target:ring-2 target:ring-red-500 cursor-grab overflow-hidden rounded-xl border bg-[var(--bg-surface)] transition active:cursor-grabbing ${
                  isDropTarget ? "border-[var(--accent-brand)] outline outline-2 outline-offset-2 outline-[var(--accent-brand)]" : "border-[var(--border-default)]"
                } ${isDragging ? "scale-[0.98] opacity-45" : "opacity-100"}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={image.src} alt={`${group.label} SKC 图片 ${index + 1}`} className="aspect-square w-full object-cover" />
                <span className={`absolute left-1.5 top-1.5 rounded-full px-2 py-0.5 text-[10px] font-medium text-white ${
                  index === 0 ? "bg-[var(--accent-brand)]/90" : "bg-[var(--accent-ink)]/75"
                }`}>
                  {index === 0 ? "主规格图 · 1" : `细节图 · ${index + 1}`}
                </span>
                {image.isManual ? (
                  <span className="absolute right-1.5 top-1.5 rounded-full bg-[var(--status-success-text)]/90 px-2 py-0.5 text-[10px] font-medium text-white">
                    本地上传
                  </span>
                ) : image.isAiGenerated ? (
                  <span className="absolute right-1.5 top-1.5 rounded-full bg-[var(--accent-brand)]/90 px-2 py-0.5 text-[10px] font-medium text-white">
                    AI 生成
                  </span>
                ) : null}
                <figcaption className="flex items-center justify-between gap-1 border-t border-[var(--border-cell)] bg-[var(--bg-subtle)]/50 px-2 py-1">
                  {onTogglePad && (image.isDetail || image.isManual) && !image.isAiGenerated ? <button
                    type="button"
                    aria-pressed={padIndex >= 0}
                    disabled={padIndex < 0 && padResourceIds.length === 3}
                    onClick={() => onTogglePad(image.sourceResourceId)}
                    className={imageActionClass}
                  >{padIndex >= 0 ? `垫图 ${padIndex + 1}` : "选作垫图"}</button>
                    : <span className="select-none text-[11px] text-[var(--text-muted)]" aria-hidden="true">⠿ 按住拖动</span>}
                  <label className={`${imageActionClass} cursor-pointer`}>
                    替换
                    <input type="file" className="sr-only" accept="image/jpeg,image/png,image/webp"
                      aria-label={`替换 ${group.label} 图片 ${index + 1}`} disabled={!!uploadingSkcId}
                      onChange={(event) => {
                        const input = event.currentTarget;
                        void uploadFiles(group.skcId, input.files, image.sourceResourceId).finally(() => { input.value = ""; });
                      }} />
                  </label>
                  <button
                    type="button"
                    aria-label={`移除 ${group.label} 图片 ${index + 1}`}
                    disabled={group.images.length === 1}
                    onClick={() => onRemove(group.skcId, image.sourceResourceId)}
                    className={imageActionClass}
                  >
                    移除
                  </button>
                </figcaption>
              </figure>
            );
          })}
        </div>
      ) : (
        <p className="mt-3 text-xs text-[var(--text-muted)]">当前颜色暂无详情图，可点击右上角“上传详情图”添加本地图片。</p>
      )}
      {(() => {
        const groupCandidates = aiCandidates.filter(
          (candidate) => candidate.colorValueId === group.skcId && candidate.status !== "discarded",
        );
        if (!groupCandidates.length) return null;
        return (
          <div className="mt-3 space-y-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
            <div className="text-xs font-medium text-[var(--text-secondary)]">
              AI 商品图候选（对比原图后确认应用）
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {groupCandidates.map((candidate) => {
                const sourceImg = group.images.find((img) => img.sourceResourceId === candidate.sourceResourceId);
                const templateLabel = candidate.template === "model_wear" ? "欧美模特穿戴" : "去字棚拍精修";
                return (
                  <div
                    key={candidate.candidateId}
                    className="flex flex-col gap-2 rounded-lg border border-[var(--border-cell)] bg-[var(--bg-subtle)]/50 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--text-primary)]">{templateLabel}</span>
                      <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                        {candidate.status === "queued" || candidate.status === "running"
                          ? "生成中…"
                          : candidate.status === "pending_review"
                            ? "待审核"
                            : candidate.status === "applied"
                              ? "已应用"
                              : `失败 (${candidate.reason ?? "unknown"})`}
                      </span>
                    </div>
                    {candidate.status === "pending_review" || candidate.status === "applied" ? (
                      <>
                        <div className="grid grid-cols-2 gap-1.5">
                          {sourceImg ? (
                            <div className="space-y-1">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={sourceImg.src} alt="原图" className="aspect-square w-full rounded border border-[var(--border-default)] object-cover" />
                              <div className="text-center text-[10px] text-[var(--text-muted)]">原图</div>
                            </div>
                          ) : null}
                          <div className="space-y-1">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={`/api/publishing/platform-drafts/${encodeURIComponent(draftId)}/ai-images/${encodeURIComponent(candidate.candidateId)}`}
                              alt={`AI 候选 ${templateLabel}`}
                              className="aspect-square w-full rounded border border-[var(--accent-brand)] object-cover"
                            />
                            <div className="text-center text-[10px] text-[var(--accent-brand)]">AI 候选</div>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            disabled={Boolean(aiBusyKey)}
                            onClick={() => void actOnCandidate(group.skcId, candidate.candidateId, "apply", { targetSlot: "square" })}
                            className="inline-flex h-7 items-center rounded border border-[var(--accent-brand)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--accent-brand)] hover:bg-[var(--accent-brand-soft)] disabled:opacity-50"
                          >
                            应用为方形图
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(aiBusyKey)}
                            onClick={() => void actOnCandidate(group.skcId, candidate.candidateId, "apply", { targetSlot: "detail", position: "first" })}
                            className="inline-flex h-7 items-center rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                          >
                            设为主细节图
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(aiBusyKey)}
                            onClick={() => void actOnCandidate(group.skcId, candidate.candidateId, "discard")}
                            className="inline-flex h-7 items-center rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-muted)] hover:text-[var(--status-danger-text)] disabled:opacity-50"
                          >
                            丢弃
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center justify-end">
                        <button
                          type="button"
                          disabled={Boolean(aiBusyKey)}
                          onClick={() => void actOnCandidate(group.skcId, candidate.candidateId, "discard")}
                          className="text-[11px] text-[var(--text-muted)] underline hover:text-[var(--status-danger-text)]"
                        >
                          移除记录
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}
    </>
    );
  };

  return (
    <div className="space-y-3.5">
      {groups.map((group) => {
        const enabled = isGroupEnabled(group.skcId);
        if (!enabled) {
          return (
            <details key={group.skcId} className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)]/70 p-3.5">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-[var(--text-muted)]">
                <span>{group.label}（已停用，不参与上传）</span>
                <span>共 {group.images.length} 张 · 展开查看</span>
              </summary>
              <div className="mt-3">{renderGroupBody(group)}</div>
            </details>
          );
        }
        return (
          <article key={group.skcId} className="rounded-xl border border-[var(--border-cell)] bg-[var(--bg-subtle)]/35 p-4">
            {renderGroupBody(group)}
          </article>
        );
      })}
    </div>
  );
}
