export function statusLabel(status: string) {
  const labels: Record<string, string> = {
    connected: "已连接", needs_login: "需要登录", ready: "可以发布", needs_input: "需要补充",
    source_replaced: "来源已替代", awaiting_manual_submit: "等待人工提交",
    platform_processing: "平台处理中", result_unknown: "结果未知", rejected: "审核拒绝",
    published: "已发布", queued: "等待处理", filling: "正在填表",
    awaiting_connection: "等待店铺连接", awaiting_category: "等待选择类目", drafting: "草稿编辑中",
  };
  return labels[status] ?? status.replaceAll("_", " ");
}

export function sourceLabel(source?: string) {
  const labels: Record<string, string> = {
    snapshot_mapping: "快照映射",
    store_default: "店铺默认",
    platform_rule: "平台规则",
    ai_suggestion: "AI 建议",
    manual: "人工编辑",
    generated: "系统生成",
    unconfirmed: "待确认",
  };
  return source ? labels[source] ?? source : "未知来源";
}

export function platformLabel(platform: string) {
  return platform === "aliexpress-global" ? "AliExpress" : "SHEIN US";
}

export function formatDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).format(new Date(value));
}
