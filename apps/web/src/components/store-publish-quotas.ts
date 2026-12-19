import { useEffect, useState } from "react";

export type StorePublishQuotaItem =
  | {
      storeId: string;
      status: "ok";
      isControlled: boolean;
      totalQuota: number | null;
      availableQuota: number | null;
      usedCount: number | null;
    }
  | { storeId: string; status: "unsupported" }
  | { storeId: string; status: "error"; detail?: string };

export type StorePublishQuotaLabel = {
  text: string;
  tone: "muted" | "normal" | "danger";
};

export function formatStorePublishQuota(
  item: StorePublishQuotaItem | undefined,
  loading: boolean,
): StorePublishQuotaLabel | null {
  if (!item) return loading ? { text: "额度查询中…", tone: "muted" } : null;
  if (item.status === "unsupported") return null;
  if (item.status === "error") return { text: "额度读取失败", tone: "muted" };
  if (!item.isControlled) return { text: "可发布额度：不限", tone: "muted" };
  if (item.availableQuota !== null && item.totalQuota !== null) {
    return {
      text: `可发布额度 ${item.availableQuota} / ${item.totalQuota}`,
      tone: item.availableQuota <= 0 ? "danger" : "normal",
    };
  }
  if (item.availableQuota !== null) {
    return {
      text: `可发布额度 ${item.availableQuota}`,
      tone: item.availableQuota <= 0 ? "danger" : "normal",
    };
  }
  return null;
}

export function useStorePublishQuotas(storeIds: string[]) {
  const query = new URLSearchParams(storeIds.map((id) => ["storeId", id])).toString();
  const [data, setData] = useState<{ query: string; items: StorePublishQuotaItem[] | null }>();

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    fetch(`/api/stores/publish-quotas?${query}`, {
      cache: "no-store",
      signal: controller.signal,
    }).then(async (response) => {
      const body = await response.json();
      if (!response.ok || !Array.isArray(body.items)) throw new Error();
      if (!controller.signal.aborted) setData({ query, items: body.items as StorePublishQuotaItem[] });
    }).catch(() => {
      if (!controller.signal.aborted) setData({ query, items: null });
    });
    return () => controller.abort();
  }, [query]);

  const current = data?.query === query ? data.items : undefined;
  const loading = Boolean(query) && current === undefined;
  const map = new Map(current?.map((item) => [item.storeId, item]));
  const failed = current === null;

  return {
    loading,
    get: (storeId: string) => map.get(storeId),
    label: (storeId: string) => {
      const item = map.get(storeId);
      if (!item && failed) return { text: "额度读取失败", tone: "muted" } as const;
      return formatStorePublishQuota(item, loading);
    },
  };
}
