import { useCallback, useEffect, useMemo, useState } from "react";

export type StorePublishQuotaItem =
  | {
      storeId: string;
      status: "ok";
      isControlled: boolean;
      totalQuota: number | null;
      availableQuota: number | null;
      limitCount?: number | null;
      usedCount: number | null;
      remainingCount?: number | null;
      quotaDate?: string;
      fetchedAt?: string;
      cached?: boolean;
    }
  | { storeId: string; status: "unsupported" }
  | { storeId: string; status: "error"; detail?: string };

export function formatQuotaUpdatedAt(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));
}

export type StorePublishQuotaLabel = {
  text: string;
  tone: "muted" | "normal" | "danger";
};

export interface DraftSkcContentInput {
  skus?: Array<{
    enabled?: boolean;
    selections?: Array<{ axisCode?: string; valueId?: string }>;
  }>;
  variantAxes?: Array<{
    axisCode?: string;
    sourceName?: string;
    platformAttributeId?: string;
    platformAttributeLabel?: string;
  }>;
  mediaClassification?: { colorAxisCode?: string };
}

/** 计算草稿实际启用规格对应的 SKC（颜色组）数量，用于对比店铺可发布 SKC 额度。 */
export function countDraftSkcs(
  content: DraftSkcContentInput | undefined,
  sourceAxes?: Array<{ code?: string; name?: string }>,
): number {
  const activeSkus = (content?.skus ?? []).filter((sku) => sku.enabled !== false);
  if (!activeSkus.length) return 1;

  const isColorName = (text: string) => /颜色|color|colour/i.test(text);
  const colorAxisCode = content?.mediaClassification?.colorAxisCode
    || content?.variantAxes?.find((axis) =>
      String(axis.platformAttributeId ?? "") === "27"
      || axis.axisCode === "color"
      || isColorName(axis.platformAttributeLabel || axis.sourceName || axis.axisCode || ""))?.axisCode
    || sourceAxes?.find((axis) =>
      axis.code === "color"
      || isColorName(axis.name || axis.code || ""))?.code
    || content?.variantAxes?.[0]?.axisCode
    || sourceAxes?.[0]?.code;

  const skcValues = new Set<string>();
  for (const sku of activeSkus) {
    const selections = sku.selections ?? [];
    const matched = colorAxisCode
      ? selections.find((sel) => sel.axisCode === colorAxisCode)?.valueId
      : selections[0]?.valueId;
    if (matched) skcValues.add(matched);
  }
  return Math.max(1, skcValues.size);
}

export function isStoreQuotaInsufficient(
  item: StorePublishQuotaItem | undefined,
  requiredSkcCount = 1,
): boolean {
  if (!item || item.status !== "ok" || !item.isControlled) return false;
  if (item.availableQuota === null) return false;
  return item.availableQuota < Math.max(1, requiredSkcCount);
}

export function formatStorePublishQuota(
  item: StorePublishQuotaItem | undefined,
  loading: boolean,
  requiredSkcCount = 1,
): StorePublishQuotaLabel | null {
  if (!item) return loading ? { text: "额度查询中…", tone: "muted" } : null;
  if (item.status === "unsupported") return null;
  if (item.status === "error") return { text: "额度读取失败", tone: "muted" };
  if (!item.isControlled) return { text: "可发布额度：不限", tone: "muted" };
  const required = Math.max(1, requiredSkcCount);
  if (item.availableQuota !== null && item.totalQuota !== null) {
    return {
      text: `可发布额度 ${item.availableQuota} / ${item.totalQuota}`,
      tone: item.availableQuota < required ? "danger" : "normal",
    };
  }
  if (item.availableQuota !== null) {
    return {
      text: `可发布额度 ${item.availableQuota}`,
      tone: item.availableQuota < required ? "danger" : "normal",
    };
  }
  return null;
}

export function useStorePublishQuotas(storeIds: string[]) {
  const query = new URLSearchParams(storeIds.map((id) => ["storeId", id])).toString();
  const [data, setData] = useState<{ query: string; items: StorePublishQuotaItem[] | null }>();
  const [refreshing, setRefreshing] = useState(false);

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

  const refresh = useCallback(async () => {
    if (!query) return;
    setRefreshing(true);
    try {
      const response = await fetch(`/api/stores/publish-quotas?${query}&refresh=1`, {
        cache: "no-store",
      });
      const body = await response.json();
      if (!response.ok || !Array.isArray(body.items)) throw new Error();
      setData({ query, items: body.items as StorePublishQuotaItem[] });
    } catch {
      // 保留当前已加载的缓存快照，避免刷新失败导致额度展示闪断。
    } finally {
      setRefreshing(false);
    }
  }, [query]);

  const current = data?.query === query ? data.items : undefined;
  const loading = Boolean(query) && current === undefined;
  const map = new Map(current?.map((item) => [item.storeId, item]));
  const failed = current === null;
  const lastUpdatedAt = useMemo(() => {
    if (!current) return null;
    let latest: string | null = null;
    for (const item of current) {
      if (item.status === "ok" && item.fetchedAt && (!latest || item.fetchedAt > latest)) {
        latest = item.fetchedAt;
      }
    }
    return latest;
  }, [current]);

  return {
    loading,
    refreshing,
    lastUpdatedAt,
    refresh: () => void refresh(),
    get: (storeId: string) => map.get(storeId),
    insufficient: (storeId: string, requiredSkcCount = 1) =>
      isStoreQuotaInsufficient(map.get(storeId), requiredSkcCount),
    label: (storeId: string, requiredSkcCount = 1) => {
      const item = map.get(storeId);
      if (!item && failed) return { text: "额度读取失败", tone: "muted" } as const;
      return formatStorePublishQuota(item, loading, requiredSkcCount);
    },
  };
}
