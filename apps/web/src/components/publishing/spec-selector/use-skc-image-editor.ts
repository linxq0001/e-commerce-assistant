"use client";

import { type DragEvent, useEffect, useState } from "react";
import type { AiGeneratedMediaCandidate, SkcImageGroup } from "./spec-selector-helpers";

export type SkcImageEditorProps = {
  draftId: string;
  groups: SkcImageGroup[];
  initialAiCandidates: AiGeneratedMediaCandidate[];
  isGroupEnabled: (skcId: string) => boolean;
  maxImagesPerSkc?: number | undefined;
  usesPadLibrary?: boolean | undefined;
  padResourceIds?: string[] | undefined;
  onTogglePad?: ((id: string) => void) | undefined;
  onMove: (skcId: string, fromIndex: number, toIndex: number) => void;
  onRemove: (skcId: string, sourceResourceId: string) => void;
  onTrimGroup?: ((skcId: string, maxCount: number) => void) | undefined;
  onUploaded: (skcId: string, image: SkcImageGroup["images"][number], replaceId?: string) => void;
  onSwatchUpdated?: ((skcId: string, color?: string, revisionId?: string) => void) | undefined;
};

export function useSkcImageEditor({
  draftId,
  groups,
  initialAiCandidates,
  maxImagesPerSkc,
  onMove,
  onUploaded,
  onSwatchUpdated,
}: Pick<
  SkcImageEditorProps,
  "draftId" | "groups" | "initialAiCandidates" | "maxImagesPerSkc" | "onMove" | "onUploaded" | "onSwatchUpdated"
>) {
  const [dragging, setDragging] = useState<{ skcId: string; index: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<{ skcId: string; index: number } | null>(null);
  const [uploadingSkcId, setUploadingSkcId] = useState<string | null>(null);
  const [uploadErrors, setUploadErrors] = useState<Record<string, string>>({});
  const [aiCandidates, setAiCandidates] = useState<AiGeneratedMediaCandidate[]>(initialAiCandidates);
  const [aiBusyKey, setAiBusyKey] = useState<string | null>(null);
  const [swatchBusySkcId, setSwatchBusySkcId] = useState<string | null>(null);

  async function saveSwatchColor(skcId: string, payload: { color?: string; regenerate?: boolean }) {
    setSwatchBusySkcId(skcId);
    setUploadErrors((current) => ({ ...current, [skcId]: "" }));
    try {
      const response = await fetch(
        `/api/publishing/platform-drafts/${encodeURIComponent(draftId)}/generated-media/swatch`,
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ colorValueId: skcId, ...payload }),
          signal: AbortSignal.timeout(15_000),
        },
      );
      const body = await response.json().catch(() => null) as {
        detail?: string;
        swatch?: { color?: string };
        draft?: { revisionId?: string };
      } | null;
      if (!response.ok) {
        setUploadErrors((current) => ({
          ...current,
          [skcId]: body?.detail ?? "色块更新失败，请稍后重试。",
        }));
        return;
      }
      onSwatchUpdated?.(skcId, body?.swatch?.color ?? payload.color, body?.draft?.revisionId);
    } catch {
      setUploadErrors((current) => ({
        ...current,
        [skcId]: "色块更新请求中断，请重试。",
      }));
    } finally {
      setSwatchBusySkcId(null);
    }
  }

  const hasActiveAiJob = aiCandidates.some((item) => item.status === "queued" || item.status === "running");
  useEffect(() => {
    if (!hasActiveAiJob) return;
    let cancelled = false;
    let ticks = 0;
    const poll = async () => {
      if (cancelled || ticks >= 40) return;
      ticks += 1;
      try {
        const response = await fetch(`/api/publishing/platform-drafts/${encodeURIComponent(draftId)}`, {
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok || cancelled) return;
        const body = await response.json() as { aiGeneratedMedia?: AiGeneratedMediaCandidate[] };
        if (Array.isArray(body.aiGeneratedMedia)) {
          setAiCandidates(body.aiGeneratedMedia);
        }
      } catch {
        // 忽略单次轮询异常。
      }
    };
    const interval = setInterval(() => void poll(), 2_500);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [hasActiveAiJob, draftId]);

  async function requestAiImage(
    skcId: string,
    template: "studio_cleanup" | "model_wear",
    targetSlot: "detail" | "square",
  ) {
    setAiBusyKey(`${skcId}:${template}`);
    setUploadErrors((current) => ({ ...current, [skcId]: "" }));
    try {
      const response = await fetch(
        `/api/publishing/platform-drafts/${encodeURIComponent(draftId)}/ai-images`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ colorValueId: skcId, template, targetSlot }),
          signal: AbortSignal.timeout(30_000),
        },
      );
      const body = await response.json().catch(() => null) as {
        detail?: string;
        draft?: { aiGeneratedMedia?: AiGeneratedMediaCandidate[] };
      } | null;
      if (!response.ok) {
        setUploadErrors((current) => ({
          ...current,
          [skcId]: body?.detail ?? "AI 生图排队失败，请检查配置后重试。",
        }));
        return;
      }
      if (body?.draft?.aiGeneratedMedia) {
        setAiCandidates(body.draft.aiGeneratedMedia);
      }
    } catch {
      setUploadErrors((current) => ({
        ...current,
        [skcId]: "AI 生图请求超时或网络异常。",
      }));
    } finally {
      setAiBusyKey(null);
    }
  }

  async function actOnCandidate(
    skcId: string,
    candidateId: string,
    action: "apply" | "discard",
    payload?: { targetSlot?: "detail" | "square"; position?: "first" | "append" },
  ) {
    setAiBusyKey(`${candidateId}:${action}`);
    setUploadErrors((current) => ({ ...current, [skcId]: "" }));
    try {
      const response = await fetch(
        `/api/publishing/platform-drafts/${encodeURIComponent(draftId)}/ai-images/${encodeURIComponent(candidateId)}/${action}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload ?? {}),
          signal: AbortSignal.timeout(30_000),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { detail?: string };
        setUploadErrors((current) => ({
          ...current,
          [skcId]: body.detail ?? "操作失败，请稍后重试。",
        }));
        return;
      }
      window.location.reload();
    } catch {
      setUploadErrors((current) => ({
        ...current,
        [skcId]: "操作请求中断，请重试。",
      }));
    } finally {
      setAiBusyKey(null);
    }
  }
  const finishDragging = () => {
    setDragging(null);
    setDropTarget(null);
  };
  const startDragging = (event: DragEvent<HTMLElement>, skcId: string, index: number) => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", `${skcId}:${index}`);
    setDragging({ skcId, index });
  };
  const dragOver = (event: DragEvent<HTMLElement>, skcId: string, index: number) => {
    if (dragging?.skcId !== skcId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropTarget({ skcId, index });
  };
  const dropImage = (event: DragEvent<HTMLElement>, skcId: string, index: number) => {
    event.preventDefault();
    if (dragging?.skcId === skcId && dragging.index !== index) {
      onMove(skcId, dragging.index, index);
    }
    finishDragging();
  };

  async function uploadFiles(skcId: string, files: FileList | null, replaceId?: string) {
    if (!files?.length || uploadingSkcId) return;
    setUploadingSkcId(skcId);
    setUploadErrors((current) => ({ ...current, [skcId]: "" }));
    const initialCount = groups.find((group) => group.skcId === skcId)?.images.length ?? 0;
    let uploadedCount = 0;
    try {
      for (const file of Array.from(files)) {
        if (!replaceId && maxImagesPerSkc !== undefined && initialCount + uploadedCount >= maxImagesPerSkc) {
          setUploadErrors((current) => ({
            ...current,
            [skcId]: `每个颜色最多保留 ${maxImagesPerSkc} 张主/细节图，请先移除多余图片或使用「替换」。`,
          }));
          break;
        }
        const body = new FormData();
        body.set("file", file);
        body.set("colorValueId", skcId);
        const response = await fetch(`/api/publishing/platform-drafts/${encodeURIComponent(draftId)}/media`, {
          method: "POST",
          body,
          signal: AbortSignal.timeout(30_000),
        });
        const payload = await response.json().catch(() => null) as {
          detail?: string;
          media?: { sourceResourceId?: string; src?: string };
        } | null;
        if (!response.ok || !payload?.media?.sourceResourceId || !payload.media.src) {
          setUploadErrors((current) => ({
            ...current,
            [skcId]: payload?.detail ?? "本地详情图上传失败，请检查格式和大小后重试。",
          }));
          break;
        }
        uploadedCount += 1;
        onUploaded(skcId, {
          sourceResourceId: payload.media.sourceResourceId,
          src: payload.media.src,
          isManual: true,
        }, replaceId);
      }
    } catch {
      setUploadErrors((current) => ({
        ...current,
        [skcId]: "本地详情图上传超时或网络异常，请重试。",
      }));
    } finally {
      setUploadingSkcId(null);
    }
  }

  return {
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
  };
}
