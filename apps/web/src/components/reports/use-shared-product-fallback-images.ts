"use client";

import { useEffect, useRef, useState } from "react";

export function useSharedProductFallbackImages(
  sourceProductIds: readonly string[],
): Record<string, string> {
  const [fallbackImageMap, setFallbackImageMap] = useState<Record<string, string>>({});
  const fetchedFallbackIdsRef = useRef<Set<string>>(new Set());

  const idsKey = [...new Set(sourceProductIds.filter((id): id is string => Boolean(id)))]
    .sort()
    .join("\n");

  useEffect(() => {
    if (!idsKey) return;
    const candidateIds = idsKey.split("\n");
    const missingIds = candidateIds.filter((id) => !fetchedFallbackIdsRef.current.has(id));
    if (missingIds.length === 0) return;

    let cancelled = false;
    for (const id of missingIds) fetchedFallbackIdsRef.current.add(id);

    void fetch("/api/collection/shared-products/summaries", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceProductIds: missingIds }),
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as {
          items?: Array<{ sourceProductId: string; mainImageResourceRef?: string | null }>;
        };
      })
      .then((body) => {
        if (cancelled || !body?.items?.length) return;
        const next: Record<string, string> = {};
        for (const item of body.items) {
          if (item.sourceProductId && item.mainImageResourceRef) {
            next[item.sourceProductId] =
              `/api/collection/shared-products/${encodeURIComponent(item.sourceProductId)}/assets?ref=${encodeURIComponent(item.mainImageResourceRef)}&w=192`;
          }
        }
        if (Object.keys(next).length > 0) {
          setFallbackImageMap((prev) => ({ ...prev, ...next }));
        }
      })
      .catch(() => {
        // 允许后续重试
        for (const id of missingIds) fetchedFallbackIdsRef.current.delete(id);
      });

    return () => {
      cancelled = true;
    };
  }, [idsKey]);

  return fallbackImageMap;
}
