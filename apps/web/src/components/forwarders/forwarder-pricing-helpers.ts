import type { ForwarderDirectory } from "@/lib/product-selection-types";

export type ForwarderItem = ForwarderDirectory["items"][number];

export interface ForwarderQuoteValues {
  internationalFreightCnyPerKg: number;
  packingFeeCny: number;
  operationFeeCny: number;
  lastMileFeeCny: number;
}

export const PRESET_WEIGHTS_KG = [0.3, 0.5, 0.8, 1.0] as const;

export const DEFAULT_PREVIEW_WEIGHT_KG = 0.5;

export function fixedFeeTotalCny(quote: ForwarderQuoteValues): number {
  return quote.packingFeeCny + quote.operationFeeCny + quote.lastMileFeeCny;
}

export function estimateShipmentCostCny(quote: ForwarderQuoteValues, weightKg: number): number {
  const safeWeight = Number.isFinite(weightKg) && weightKg > 0 ? weightKg : DEFAULT_PREVIEW_WEIGHT_KG;
  return quote.internationalFreightCnyPerKg * safeWeight + fixedFeeTotalCny(quote);
}

export function formatCny(amount: number): string {
  if (!Number.isFinite(amount)) return "—";
  return `¥${amount.toFixed(2)}`;
}

export function formatSignedCnyDelta(delta: number): string {
  if (!Number.isFinite(delta) || Math.abs(delta) < 0.005) return "¥0.00";
  const sign = delta > 0 ? "+" : "-";
  return `${sign}¥${Math.abs(delta).toFixed(2)}`;
}

export function formatForwarderTimestamp(iso: string | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function sortForwardersForComparison(items: ForwarderItem[], weightKg: number): ForwarderItem[] {
  return [...items].sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    const costDiff = estimateShipmentCostCny(a, weightKg) - estimateShipmentCostCny(b, weightKg);
    if (Math.abs(costDiff) > 0.0001) return costDiff;
    return a.name.localeCompare(b.name, "zh-CN");
  });
}
