import type { CSSProperties } from "react";
import type { BadgeTone } from "./radar-labels";

export type TabId = "niches" | "watchlist" | "guardrails" | "candidates" | "push_timeline";

export const REJECT_REASONS = [
  { code: "ip_risk", label: "商标/外观侵权风险" },
  { code: "low_margin", label: "净毛利偏低" },
  { code: "outdated_style", label: "款式过时/审美不符" },
  { code: "bad_supply", label: "货源不稳定/断码" },
  { code: "wrong_season", label: "季节窗口不匹配" },
  { code: "high_return_risk", label: "高退货风险" },
  { code: "incomplete_data", label: "关键数据缺失" },
] as const;

export function toneStyle(tone: BadgeTone): CSSProperties {
  switch (tone) {
    case "success":
      return { background: "var(--status-success-bg)", color: "var(--status-success-text)" };
    case "warning":
      return { background: "var(--status-warning-bg)", color: "var(--status-warning-text)" };
    case "danger":
      return { background: "var(--status-danger-bg)", color: "var(--status-danger-text)" };
    case "info":
      return { background: "var(--status-info-bg)", color: "var(--status-info-text)" };
    case "muted":
    default:
      return { background: "var(--bg-subtle)", color: "var(--text-muted)" };
  }
}

export async function radarApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/selection/radar/${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
    cache: "no-store",
  });
  const data = (await response.json().catch(() => ({}))) as T & { detail?: string };
  if (!response.ok) {
    throw new Error(data.detail ?? `请求失败 (HTTP ${response.status})`);
  }
  return data;
}
