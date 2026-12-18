export type BadgeTone = "success" | "warning" | "danger" | "info" | "muted";

export const INTENT_LABELS: Record<string, string> = {
  wide_fit_comfort: "宽脚/舒适脚感",
  wedding_party_occasion: "婚礼/派对场景",
  office_commute: "职场通勤",
  western_y2k_style: "西部风/流行元素",
  winter_warmth: "秋冬保暖",
  summer_vacation: "夏日度假",
};

export interface LifecycleMeta {
  label: string;
  hint: string;
  tone: BadgeTone;
}

export const LIFECYCLE_META: Record<string, LifecycleMeta> = {
  emerging: {
    label: "萌芽期",
    hint: "搜索增速快、体量刚起，适合抢先切入",
    tone: "success",
  },
  rising: {
    label: "爆发期",
    hint: "需求快速上升，建议加快找款上架",
    tone: "success",
  },
  seasonal_upcoming: {
    label: "应季前瞻",
    hint: "即将进入销售旺季，适合提前卡位",
    tone: "warning",
  },
  peak: {
    label: "成熟期",
    hint: "市场需求稳定，但同款竞争通常较激烈",
    tone: "info",
  },
  declining: {
    label: "衰退/单月冲高",
    hint: "热度下滑或仅单月脉冲，谨慎备货",
    tone: "muted",
  },
};

export const ENGINE_LABELS: Record<string, string> = {
  market_pull: "市场热搜找款",
  supplier_push: "1688 货源测款",
  hybrid_verified: "市场+货源双验证",
};

export const DIMENSION_LABELS: Record<string, string> = {
  demand: "需求热度",
  momentum: "增长势头",
  competition: "竞争友好度（越高越蓝海）",
  economics: "利润空间",
  supply: "供应链稳定性",
  fitRisk: "合规与退货安全度",
};

export const MISSING_FIELD_LABELS: Record<string, string> = {
  demandIndex: "需求热度",
  benchmarkPriceUsd: "竞品售价或采购价",
  supplierQuotes: "1688 工厂报价",
  momentumIndex: "增长趋势",
  blueOceanGapScore: "蓝海缺口",
  similarCompetitorCount: "同款竞品数",
  benchmarkRating: "竞品评分",
  weightGrams: "实测包装重量",
  weightedSearchVolume: "月搜索量",
  seasonalityStabilityScore: "全年季节性曲线",
};

export const RISK_STATUS_META: Record<string, { label: string; tone: BadgeTone }> = {
  clear: { label: "可做", tone: "success" },
  warning: { label: "需注意", tone: "warning" },
  blocked_ip: { label: "侵权禁卖", tone: "danger" },
  blocked_brand: { label: "品牌禁卖", tone: "danger" },
};

export const DUPLICATE_STATUS_LABELS: Record<string, string> = {
  exact_match: "店内已有同款",
  visual_similar: "与店内款式相似",
};

export const RULE_TYPE_LABELS: Record<string, string> = {
  trademark_term: "商标侵权词",
  self_brand_term: "平台自营品牌词",
  design_patent_keyword: "外观专利词",
};

export const VERDICT_META: Record<string, { label: string; tone: BadgeTone }> = {
  go: { label: "建议上架", tone: "success" },
  watch: { label: "先观察", tone: "warning" },
  reject: { label: "不建议做", tone: "danger" },
};

export const TIMELINE_SIGNAL_META: Record<string, { label: string; tone: BadgeTone }> = {
  opening_alert: { label: "适合切入", tone: "success" },
  closing_warning: { label: "竞争加剧", tone: "danger" },
  stable: { label: "暂无明显变化", tone: "muted" },
};

export const PROPOSAL_STATUS_LABELS: Record<string, string> = {
  pending: "待应用",
  applied: "已应用",
  rejected: "已忽略",
};

export function formatScoreTier(score: number): { label: string; tone: BadgeTone } {
  if (!Number.isFinite(score) || score < 55) {
    return { label: "一般", tone: "muted" };
  }
  if (score >= 75) {
    return { label: "强烈推荐", tone: "success" };
  }
  return { label: "值得一看", tone: "warning" };
}

export function formatMissing<T>(
  value: T | null | undefined,
  formatter?: (val: T) => string,
): string {
  if (value === null || value === undefined) {
    return "暂无数据";
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    return "暂无数据";
  }
  return formatter ? formatter(value) : String(value);
}

export function formatIntentLabel(key: string): string {
  return INTENT_LABELS[key] ?? key.replace(/_/g, " ");
}

export function formatDimensionLabel(key: string): string {
  return DIMENSION_LABELS[key] ?? key;
}

export function formatMissingField(key: string): string {
  return MISSING_FIELD_LABELS[key] ?? key;
}

export function formatLifecycleMeta(key: string): LifecycleMeta {
  return (
    LIFECYCLE_META[key] ?? {
      label: key || "未知阶段",
      hint: "暂无趋势阶段说明",
      tone: "muted",
    }
  );
}

export function formatRiskStatusMeta(key: string): { label: string; tone: BadgeTone } {
  if (RISK_STATUS_META[key]) {
    return RISK_STATUS_META[key];
  }
  if (key.startsWith("blocked")) {
    return { label: "已拦截禁卖", tone: "danger" };
  }
  return { label: key || "未知状态", tone: "muted" };
}
