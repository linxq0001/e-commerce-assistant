"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface LightboxImageItem {
  src: string;
  alt: string;
  naturalWidth: number;
  naturalHeight: number;
}

const IMAGE_ASSET_PATH_PATTERN = /(?:\/assets(?:$|\?)|\/generated-media(?:$|\?)|\/ai-images\/|\.(?:jpe?g|png|webp|gif|avif|svg)(?:$|\?))/i;
const MIN_SCALE = 0.5;
const MAX_SCALE = 4;
const ZOOM_STEP = 0.25;

export function isImageAssetLink(href: string | null, imgSrc?: string): boolean {
  if (!href) return false;
  if (imgSrc && href === imgSrc) return true;
  return IMAGE_ASSET_PATH_PATTERN.test(href);
}

export function isLightboxEligibleImage(img: HTMLImageElement): boolean {
  if (img.closest("[data-lightbox-root]") || img.closest("[data-no-lightbox]")) return false;
  if (img.closest("label") || img.closest("button")) return false;
  if (img.hidden || img.closest("[hidden]")) return false;
  const anchor = img.closest("a[href]");
  if (anchor && !isImageAssetLink(anchor.getAttribute("href"), img.getAttribute("src") ?? undefined)) {
    return false;
  }
  const src = img.currentSrc || img.getAttribute("src") || "";
  if (!src) return false;
  if (img.complete && img.naturalWidth === 0) return false;
  return true;
}

function collectSiblingImages(clicked: HTMLImageElement): { items: LightboxImageItem[]; index: number } {
  const scope = clicked.closest("dialog[open]") ?? document.getElementById("main-content") ?? document.body;
  const candidates = [...scope.querySelectorAll("img")].filter((node): node is HTMLImageElement => {
    if (!(node instanceof HTMLImageElement)) return false;
    if (!isLightboxEligibleImage(node)) return false;
    return window.getComputedStyle(node).display !== "none";
  });
  const items: LightboxImageItem[] = candidates.map((node) => ({
    src: node.currentSrc || node.getAttribute("src") || "",
    alt: node.alt.trim(),
    naturalWidth: node.naturalWidth,
    naturalHeight: node.naturalHeight,
  }));
  const matchedIndex = candidates.indexOf(clicked);
  if (matchedIndex >= 0) return { items, index: matchedIndex };
  return {
    items: [{
      src: clicked.currentSrc || clicked.getAttribute("src") || "",
      alt: clicked.alt.trim(),
      naturalWidth: clicked.naturalWidth,
      naturalHeight: clicked.naturalHeight,
    }],
    index: 0,
  };
}

export function ImageLightbox() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<LightboxImageItem[]>([]);
  const [index, setIndex] = useState(0);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  const isOpen = items.length > 0;
  const current = isOpen ? items[index] : undefined;

  const close = useCallback(() => {
    setItems([]);
    setIndex(0);
    setScale(1);
    setOffset({ x: 0, y: 0 });
    setDragging(false);
    dragStateRef.current = null;
  }, []);

  const resetZoom = useCallback(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  const adjustScale = useCallback((delta: number) => {
    setScale((prev) => {
      const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number((prev + delta).toFixed(2))));
      if (next <= 1) setOffset({ x: 0, y: 0 });
      return next;
    });
  }, []);

  const step = useCallback((direction: -1 | 1) => {
    if (items.length <= 1) return;
    setIndex((prev) => (prev + direction + items.length) % items.length);
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, [items.length]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) dialog.showModal();
    else if (!isOpen && dialog.open) dialog.close();
  }, [isOpen]);

  useEffect(() => {
    const handleDocumentClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof HTMLImageElement)) return;
      if (!isLightboxEligibleImage(target)) return;
      const anchor = target.closest("a[href]");
      if (anchor) event.preventDefault();
      event.stopPropagation();
      const collected = collectSiblingImages(target);
      setItems(collected.items);
      setIndex(collected.index);
      setScale(1);
      setOffset({ x: 0, y: 0 });
    };
    document.addEventListener("click", handleDocumentClick);
    return () => document.removeEventListener("click", handleDocumentClick);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        step(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        step(1);
      } else if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        adjustScale(ZOOM_STEP);
      } else if (event.key === "-") {
        event.preventDefault();
        adjustScale(-ZOOM_STEP);
      } else if (event.key === "0") {
        event.preventDefault();
        resetZoom();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, step, adjustScale, resetZoom]);

  const handlePointerDown = (event: React.PointerEvent<HTMLImageElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y,
      moved: false,
    };
    if (scale > 1) setDragging(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLImageElement>) => {
    const state = dragStateRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (Math.hypot(dx, dy) >= 5) state.moved = true;
    if (scale > 1 && state.moved) {
      setOffset({ x: state.originX + dx, y: state.originY + dy });
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLImageElement>) => {
    const state = dragStateRef.current;
    dragStateRef.current = null;
    setDragging(false);
    if (!state || state.pointerId !== event.pointerId) return;
    if (!state.moved) {
      if (scale > 1) resetZoom();
      else setScale(2);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      data-lightbox-root="true"
      aria-label="图片放大预览"
      onClose={close}
      onClick={(event) => {
        if (event.target === dialogRef.current) close();
      }}
      className="fixed inset-0 m-0 h-dvh w-screen max-h-none max-w-none border-0 bg-transparent p-0 text-white backdrop:bg-black/80 backdrop:backdrop-blur-[2px]"
    >
      {current ? (
        <div
          className="flex h-full w-full flex-col select-none"
          onClick={(event) => {
            if (event.target === event.currentTarget) close();
          }}
        >
          <header className="flex shrink-0 items-center justify-between gap-3 bg-black/55 px-4 py-2.5 text-xs backdrop-blur-sm">
            <div className="flex min-w-0 items-center gap-2.5">
              {items.length > 1 ? (
                <span className="shrink-0 rounded-full bg-white/15 px-2.5 py-0.5 font-mono tabular-nums">
                  {index + 1} / {items.length}
                </span>
              ) : null}
              {current.naturalWidth > 0 && current.naturalHeight > 0 ? (
                <span className="shrink-0 rounded border border-white/20 px-2 py-0.5 font-mono tabular-nums text-white/80">
                  {current.naturalWidth} × {current.naturalHeight}
                </span>
              ) : null}
              {current.alt ? (
                <span className="truncate text-white/90" title={current.alt}>
                  {current.alt}
                </span>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => adjustScale(-ZOOM_STEP)}
                disabled={scale <= MIN_SCALE}
                aria-label="缩小"
                className="rounded border border-white/20 bg-white/10 px-2.5 py-1 font-mono transition hover:bg-white/20 disabled:opacity-40"
              >
                −
              </button>
              <button
                type="button"
                onClick={resetZoom}
                aria-label="重置缩放"
                title="点击恢复 100%"
                className="min-w-[3.5rem] rounded border border-white/20 bg-white/10 px-2 py-1 text-center font-mono tabular-nums transition hover:bg-white/20"
              >
                {Math.round(scale * 100)}%
              </button>
              <button
                type="button"
                onClick={() => adjustScale(ZOOM_STEP)}
                disabled={scale >= MAX_SCALE}
                aria-label="放大"
                className="rounded border border-white/20 bg-white/10 px-2.5 py-1 font-mono transition hover:bg-white/20 disabled:opacity-40"
              >
                +
              </button>
              <a
                href={current.src}
                target="_blank"
                rel="noreferrer"
                className="ml-1 rounded border border-white/20 bg-white/10 px-2.5 py-1 transition hover:bg-white/20"
              >
                原图 ↗
              </a>
              <button
                type="button"
                onClick={close}
                aria-label="关闭预览"
                className="ml-1 rounded border border-white/20 bg-white/10 px-2.5 py-1 transition hover:bg-white/20"
              >
                关闭
              </button>
            </div>
          </header>

          <div
            className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4 sm:p-8"
            onClick={(event) => {
              if (event.target === event.currentTarget) close();
            }}
            onWheel={(event) => {
              event.preventDefault();
              adjustScale(event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP);
            }}
          >
            {items.length > 1 ? (
              <button
                type="button"
                onClick={() => step(-1)}
                aria-label="上一张"
                className="absolute left-3 top-1/2 z-10 -translate-y-1/2 rounded-full border border-white/20 bg-black/55 px-3 py-2 text-lg leading-none text-white transition hover:bg-black/80 sm:left-5"
              >
                ‹
              </button>
            ) : null}

            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={current.src}
              alt={current.alt || "放大图片预览"}
              referrerPolicy="no-referrer"
              draggable={false}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={() => {
                dragStateRef.current = null;
                setDragging(false);
              }}
              style={{
                transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
              }}
              className={`max-h-[82dvh] max-w-[90vw] rounded-lg bg-white object-contain shadow-2xl ${
                dragging ? "" : "transition-transform duration-150 ease-out"
              } ${scale > 1 ? (dragging ? "cursor-grabbing" : "cursor-grab") : "cursor-zoom-in"}`}
            />

            {items.length > 1 ? (
              <button
                type="button"
                onClick={() => step(1)}
                aria-label="下一张"
                className="absolute right-3 top-1/2 z-10 -translate-y-1/2 rounded-full border border-white/20 bg-black/55 px-3 py-2 text-lg leading-none text-white transition hover:bg-black/80 sm:right-5"
              >
                ›
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
