import type { ReactNode } from "react";

export function money(value: number): string {
  return `¥${value.toFixed(2)}`;
}

export function usd(value: number): string {
  return `$${value.toFixed(2)}`;
}

export function profitNode(value: number | null): ReactNode {
  if (value === null) return <span className="text-amber-700">—</span>;
  return <span className={value < 0 ? "text-rose-700" : "text-emerald-800"}>{money(value)}</span>;
}

export function shortProductName(productName: string, productCode: string): string {
  const trimmed = productName.trim();
  if (!trimmed) return productCode;
  return trimmed.length > 52 ? `${trimmed.slice(0, 52)}…` : trimmed;
}

export function specSummary(spec: string, size: string): string {
  return [spec.trim(), size.trim()].filter(Boolean).join(" · ");
}
