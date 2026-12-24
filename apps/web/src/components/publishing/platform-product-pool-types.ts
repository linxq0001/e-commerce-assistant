import { draftIssueLabel } from "@/components/publishing-ui-labels";

export type PlatformProduct = {
  platformProductId: string;
  revisionId?: string;
  sourceProductId: string;
  platform: string;
  version: number;
  createdAt?: string;
  revisionCreatedAt?: string;
  status?: "ready" | "needs_input";
  validationIssues?: string[];
  fieldLabels?: Record<string, string>;
  copyGeneration?: {
    status: "queued" | "running" | "pending_confirmation" | "confirmed" | "auto_confirmed" | "manual_confirmed" | "failed" | "stale";
    provider?: string;
    model?: string;
    reason?: string;
  };
  sourceSummary?: {
    source: { platform: string; productId: string; canonicalUrl?: string; sourceCategory?: { name: string; path: string[] } };
    purchasePrice?: { money: { amount: string; currency: string } } | null;
  };
  placements?: Array<{
    storeId: string;
    categoryId: string | null;
    draft?: {
      draftId: string;
      status?: string;
      validationIssues?: string[];
      content: {
        defaults?: Record<string, unknown>;
        skus?: Array<{ enabled?: boolean; inventory?: number; price?: { amount?: string; confirmed?: boolean } | null }>;
      };
    };
  }>;
  content: {
    sourceTitle?: string;
    productCode?: { value?: string };
    title?: { value?: string; source?: string };
    description?: { value?: string; source?: string };
    copyGeneration?: {
      status: "queued" | "running" | "pending_confirmation" | "confirmed" | "auto_confirmed" | "manual_confirmed" | "failed" | "stale";
      provider?: string;
      model?: string;
      reason?: string;
    };
    categoryId?: string;
    dynamicFields?: Record<string, { value?: unknown; source?: string }>;
    defaults?: {
      shipFrom?: string;
      warehouse?: string;
      currency?: string;
      logisticsTemplate?: string;
      serviceTemplate?: string;
    };
    skus?: Array<{
      sourceSkuId: string;
      name?: string;
      enabled?: boolean;
      inventory?: number;
      price?: { amount?: string; confirmed?: boolean } | null;
      selections?: Array<{ axisCode?: string; valueId?: string }>;
    }>;
    variantAxes?: Array<{
      axisCode?: string;
      sourceName?: string;
      platformAttributeId?: string;
      platformAttributeLabel?: string;
    }>;
    mediaClassification?: { colorAxisCode?: string };
    media?: Array<{ sourceAssetRef?: string }>;
  };
  sourceProduct?: {
    title: { text: string };
    source: {
      platform: string;
      productId: string;
      canonicalUrl?: string;
      sourceCategory?: { name: string; path: string[] };
    };
    purchasePrice: { money: { amount: string; currency: string } } | null;
    resources: Array<{
      kind: "image" | "video";
      resourceRef: string;
      role: "main" | "gallery" | "sku" | "detail" | null;
    }>;
    variants: {
      axes: Array<{
        code: string;
        name?: string;
        values: Array<{ valueId: string; label: string }>;
      }>;
      skus: Array<{
        sourceSkuId: string;
        selections: Array<{ axisCode: string; valueId: string }>;
      }>;
    };
  };
};

export type ClaimProduct = {
  sourceProductId: string;
  sourcePlatform: string;
  sourceProductCode: string;
  title: string;
  imageResourceRef?: string;
};

export type PoolStore = {
  storeId: string;
  name: string;
  platform: string;
  connectionStatus?: string;
};

export type DraftFilter = "all" | "ready" | "needs_input";

export type StorePublicationResult = {
  storeId: string;
  ok: boolean;
  code?: string;
  detail?: string;
  issues?: string[];
  fieldLabels?: Record<string, string>;
  attemptId?: string;
};

export const draftColumns = [
  ["商品", "w-full min-w-[375px]"],
  ["草稿状态", "min-w-[200px]"],
  ["平台类目", "min-w-[140px]"],
  ["售价 / 库存", "min-w-[110px]"],
  ["操作", "min-w-[200px]"],
] as const;

const draftIssueLabels: Record<string, string> = {
  "product-code:required": "货号",
  "title:required": "标题",
  "title:too-long": "标题超长",
  "description:required": "描述",
  "category:required": "类目",
  "skus:incomplete": "售价/库存",
  "media:required": "图片",
  "media:maximum-count": "图片超限",
  "media:classification-pending": "图片分类",
  "copy:ai-pending": "AI 文案待确认",
};

export function draftMissingLabels(product: PlatformProduct): string[] {
  return (product.validationIssues ?? []).map((issue) => draftIssueLabels[issue] ?? draftIssueLabel(issue, product.fieldLabels));
}

export function isDraftReady(product: PlatformProduct): boolean {
  return draftMissingLabels(product).length === 0;
}

export async function deleteFromPool(url: string, values: Record<string, string>): Promise<void> {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  const response = await fetch(url, { method: "POST", body: form, headers: { Accept: "application/json" } });
  if (response.ok) return;
  const body = await response.json().catch(() => null) as { detail?: unknown } | null;
  throw new Error(typeof body?.detail === "string" ? body.detail : "删除失败，请重试。");
}

export function draftPrice(content: PlatformProduct["content"]): string {
  const skus = content.skus?.filter((sku) => sku.enabled) ?? [];
  if (!skus.length || skus.some((sku) =>
    !sku.price?.confirmed || !sku.price.amount?.trim() || !Number.isFinite(Number(sku.price.amount)))) return "待设置";
  const currency = typeof content.defaults?.currency === "string" ? content.defaults.currency.trim() : "";
  const prices = skus.map((sku) => Number(sku.price!.amount));
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  return `${currency ? `${currency} ` : ""}${min.toFixed(2)}${max !== min ? `–${max.toFixed(2)}` : ""}`;
}

export function draftInventory(content: PlatformProduct["content"]): string {
  const skus = content.skus?.filter((sku) => sku.enabled) ?? [];
  if (!skus.length || skus.some((sku) => !Number.isInteger(sku.inventory) || Number(sku.inventory) < 0)) return "待设置";
  return String(skus.reduce((sum, sku) => sum + sku.inventory!, 0));
}

export function displayMoney(amount: string, currency: string): string {
  return amount.trim() && Number.isFinite(Number(amount)) ? `${currency} ${Number(amount).toFixed(2)}` : "—";
}

export function claimTime(value?: string): string {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai", hourCycle: "h23",
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date(value));
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

export function assetUrl(sourceProductId: string, resourceRef: string) {
  return `/api/collection/shared-products/${encodeURIComponent(sourceProductId)}/assets?ref=${encodeURIComponent(resourceRef)}`;
}

export function platformLabel(platform: string) {
  return platform === "shein-us-marketplace" ? "SHEIN US Marketplace" : platform;
}
