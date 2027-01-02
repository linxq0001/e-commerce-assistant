"use client";
/* eslint-disable @next/next/no-img-element */

import { useState } from "react";

const SHEIN_DEFAULT_IMAGE_HOST = "img.ltwebstatic.com";

const SHEIN_CDN_SUFFIXES = [
  "ltwebstatic.com",
  "shein.com",
  "sheincorp.com",
  "geiwohuo.com",
];

const PROXYABLE_CDN_SUFFIXES = [
  ...SHEIN_CDN_SUFFIXES,
  "alicdn.com",
];

function matchesHostSuffix(hostname: string, suffixes: readonly string[]): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  return suffixes.some((suffix) => lower === suffix || lower.endsWith(`.${suffix}`));
}

export function normalizeExternalImageUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^\/?(?:images\d*_pi|images\d*\/)/i.test(trimmed)) {
    return `${"https:"}//${SHEIN_DEFAULT_IMAGE_HOST}/${trimmed.replace(/^\/+/, "")}`;
  }
  return trimmed;
}

export function buildSelectionImageProxyUrl(rawUrl: string): string {
  const normalized = normalizeExternalImageUrl(rawUrl);
  if (!normalized) return "";
  return `/api/selection/auto/image-proxy?url=${encodeURIComponent(normalized)}`;
}

export function resolveSelectionImageSources(rawUrl: string): string[] {
  const normalized = normalizeExternalImageUrl(rawUrl);
  if (!normalized) return [];
  if (normalized.startsWith("/")) return [normalized];
  try {
    const parsed = new URL(normalized);
    if (matchesHostSuffix(parsed.hostname, SHEIN_CDN_SUFFIXES)) {
      const httpsDirect = parsed.protocol === "http:"
        ? normalized.replace(/^http:/i, "https:")
        : normalized;
      return [buildSelectionImageProxyUrl(httpsDirect), httpsDirect];
    }
    if (matchesHostSuffix(parsed.hostname, PROXYABLE_CDN_SUFFIXES)) {
      const httpsDirect = parsed.protocol === "http:"
        ? normalized.replace(/^http:/i, "https:")
        : normalized;
      return [httpsDirect, buildSelectionImageProxyUrl(httpsDirect)];
    }
  } catch {
    return [normalized];
  }
  return [normalized];
}

export function SelectionProductImage({
  src,
  alt,
  className,
  emptyLabel = "无主图",
  recoverEarlyFailure = false,
}: {
  src: string | null | undefined;
  alt: string;
  className: string;
  emptyLabel?: string;
  recoverEarlyFailure?: boolean;
}) {
  const sources = resolveSelectionImageSources(src ?? "");
  const sourceKey = sources.join("|");
  const [failedState, setFailedState] = useState<{ key: string; index: number }>({
    key: "",
    index: 0,
  });

  const activeIndex = failedState.key === sourceKey ? failedState.index : 0;
  const activeSrc = sources[activeIndex];

  if (!activeSrc) {
    return (
      <div
        className={`${className} flex items-center justify-center bg-[var(--bg-subtle)] text-[11px] text-[var(--text-secondary)]`}
        title={src ? `图片加载失败：${src}` : emptyLabel}
      >
        {src ? "暂无图" : emptyLabel}
      </div>
    );
  }

  return (
    <img
      key={recoverEarlyFailure ? activeSrc : undefined}
      ref={recoverEarlyFailure ? (image) => {
        // 服务端图片可能在 React 接管前已触发 error。
        if (image?.complete && !image.naturalWidth) setFailedState({ key: sourceKey, index: activeIndex + 1 });
      } : undefined}
      src={activeSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      loading="lazy"
      decoding="async"
      onError={() => {
        setFailedState({ key: sourceKey, index: activeIndex + 1 });
      }}
      className={className}
    />
  );
}
