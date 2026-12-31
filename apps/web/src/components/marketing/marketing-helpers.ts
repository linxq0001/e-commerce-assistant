import type {
  MarketingActionMode,
  MarketingCampaignStatus,
  MarketingMatchSource,
  MarketingProposalStatus,
  MarketingRiskFlag,
  MarketingStockMode,
  PlatformCampaignRecommendation,
} from "@commerce/contracts";

export function actionModeLabel(mode: MarketingActionMode): string {
  switch (mode) {
    case "create_new":
      return "新建不限量活动";
    case "append_existing":
      return "追加至在跑活动";
    case "seamless_renewal":
      return "无缝接档续期";
  }
}

export function actionModeBadgeClass(mode: MarketingActionMode): string {
  switch (mode) {
    case "create_new":
      return "border-blue-200 bg-blue-50 text-blue-700";
    case "append_existing":
      return "border-emerald-200 bg-emerald-50 text-emerald-700";
    case "seamless_renewal":
      return "border-violet-200 bg-violet-50 text-violet-700";
  }
}

export function proposalStatusLabel(status: MarketingProposalStatus): string {
  switch (status) {
    case "pending_approval":
      return "待人工审批";
    case "approved":
      return "已批准待执行";
    case "executing":
      return "执行中";
    case "executed":
      return "已执行并核验";
    case "dry_run_verified":
      return "预演通过(未提交)";
    case "rejected":
      return "已驳回";
    case "failed":
      return "执行失败";
    case "blocked_captcha":
      return "需人工过验证";
    case "superseded":
      return "已由新巡检取代";
  }
}

export function proposalStatusBadgeClass(status: MarketingProposalStatus): string {
  switch (status) {
    case "pending_approval":
      return "border-amber-200 bg-amber-50 text-amber-800";
    case "approved":
    case "executing":
      return "border-blue-200 bg-blue-50 text-blue-700";
    case "executed":
      return "border-emerald-200 bg-emerald-50 text-emerald-700";
    case "dry_run_verified":
      return "border-cyan-200 bg-cyan-50 text-cyan-700";
    case "blocked_captcha":
    case "failed":
      return "border-rose-200 bg-rose-50 text-rose-700";
    default:
      return "border-slate-200 bg-slate-100 text-slate-600";
  }
}

export function riskFlagLabel(flag: MarketingRiskFlag): string {
  switch (flag) {
    case "loss_risk":
      return "估算亏损";
    case "legacy_plan_mismatch":
      return "报价/方案漂移";
    case "limited_stock_existing":
      return "现有活动为限量";
    case "unmatched_plan":
      return "未匹配方案";
    case "skip_recommended":
      return "建议跳过";
    case "missing_main_price":
      return "缺主码报价";
    case "high_drop_confirmation_required":
      return "≥50% 需弹窗核验";
  }
}

export function riskFlagBadgeClass(flag: MarketingRiskFlag): string {
  switch (flag) {
    case "loss_risk":
    case "skip_recommended":
      return "border-rose-200 bg-rose-50 text-rose-700";
    case "legacy_plan_mismatch":
    case "high_drop_confirmation_required":
    case "limited_stock_existing":
      return "border-amber-200 bg-amber-50 text-amber-800";
    default:
      return "border-slate-200 bg-slate-100 text-slate-700";
  }
}

export function matchSourceLabel(source: MarketingMatchSource): string {
  switch (source) {
    case "first_listing":
      return "首次上架快照";
    case "publication_attempt":
      return "常规发布链路";
    case "product_code_fallback":
      return "货号反查";
    case "unmatched":
      return "未匹配";
  }
}

export function campaignStatusLabel(status: MarketingCampaignStatus): string {
  switch (status) {
    case "active":
      return "开启";
    case "pending":
      return "待生效";
    case "ended":
      return "已结束";
    case "terminated":
      return "已终止";
    default:
      return "未知";
  }
}

export function stockModeLabel(mode: MarketingStockMode): string {
  switch (mode) {
    case "unlimited":
      return "不限量";
    case "limited":
      return "限量";
    default:
      return "未知";
  }
}

export function platformRecommendationLabel(rec: PlatformCampaignRecommendation): string {
  switch (rec) {
    case "hosted_ok":
      return "已托管运行";
    case "eligible":
      return "可评估报名";
    case "skip_recommended":
      return "建议跳过(高叠加风险)";
    case "review":
      return "需人工核对";
  }
}

export function formatMoneyUsd(val: number | null | undefined): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "-";
  return `$${val.toFixed(2)}`;
}

export function formatMoneyCny(val: number | null | undefined): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "-";
  return `¥${val.toFixed(2)}`;
}

export function formatPct(val: number | null | undefined): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "-";
  return `${val.toFixed(1)}%`;
}

export function formatDateTimeCn(iso: string | null | undefined): string {
  if (!iso) return "-";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(ms));
}

export function formatDateTimeLa(iso: string | null | undefined): string {
  if (!iso) return "-";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(new Date(ms));
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  const rawHour = pick("hour");
  const hour = rawHour === "24" ? "00" : rawHour;
  return `${pick("year")}/${pick("month")}/${pick("day")} ${hour}:${pick("minute")}:${pick("second")}`;
}
