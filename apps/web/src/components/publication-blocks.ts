import { useEffect, useState } from "react";

const labels = {
  published: "已发布",
  platform_processing: "平台审核中",
  result_unknown: "提交结果待确认",
  publishing: "发布中",
};

type Block = { draftId: string; storeId: string; status: keyof typeof labels };

export function usePublicationBlocks(ids: string[]) {
  const query = new URLSearchParams(ids.map((id) => ["draftId", id])).toString();
  const [data, setData] = useState<{ query: string; items: Block[] | null }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!query || ids.length > 100) return;
    const controller = new AbortController();
    fetch(`/api/publishing/publication-history/blocks?${query}`, {
      cache: "no-store", signal: controller.signal,
    }).then(async (response) => {
      const body = await response.json();
      if (!response.ok || !Array.isArray(body.items)) throw new Error();
      if (!controller.signal.aborted) setData({ query, items: body.items });
    }).catch(() => {
      if (!controller.signal.aborted) setData({ query, items: null });
    });
    return () => controller.abort();
  }, [query, retry, ids.length]);
  const items = data?.query === query ? data.items : undefined;
  const reasons = new Map(items?.map((item) => [item.draftId + "|" + item.storeId, labels[item.status]]));
  return {
    ready: !!items,
    failed: items === null,
    retry: () => { setData(undefined); setRetry((n) => n + 1); },
    reason: (draftId: string, storeId: string) => reasons.get(draftId + "|" + storeId),
  };
}
