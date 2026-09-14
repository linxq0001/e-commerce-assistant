export function statusLabel(status: string) {
  const labels: Record<string, string> = {
    connected: "已连接", needs_login: "需要登录", ready: "可以发布", needs_input: "需要补充",
    awaiting_manual_submit: "等待人工提交",
    platform_processing: "平台处理中", result_unknown: "结果未知", rejected: "审核拒绝",
    published: "已发布", queued: "等待处理", filling: "正在填表",
    awaiting_connection: "等待店铺连接", awaiting_category: "等待选择类目", drafting: "草稿编辑中",
  };
  return labels[status] ?? status.replaceAll("_", " ");
}

// 发布服务和店铺服务只返回稳定的错误码与英文说明，面向运营人员的文案在这一层本地化。
const publicationFailureLabels: Record<string, string> = {
  draft_not_ready: "当前草稿还有待完善或待确认的内容，请完善草稿后重新检查。",
  not_found: "店铺不存在或已被删除，请刷新页面后重试。",
  platform_mismatch: "店铺平台与草稿平台不一致，无法发布。",
  publication_already_active: "该店铺已有进行中的发布，请到发布调度台确认结果后再重试。",
  store_connection_required: "店铺登录态已失效，请到店铺管理重新连接。",
  store_proxy_unavailable: "店铺代理不可用，请检查设备绑定后重试。",
  invalid_connection_status: "店铺连接状态异常，请到店铺管理重新连接。",
  browser_binding_required: "该店铺还没有绑定紫鸟店铺，请先完成绑定。",
  browser_provider_unavailable: "店铺浏览器提供方不可用，请检查店铺管理中的设置。",
  browser_provider_busy: "店铺浏览器正在被其他任务占用，请稍后重试。",
  browser_store_not_found: "紫鸟里找不到绑定的店铺，请重新绑定后再试。",
  browser_action_unavailable: "店铺浏览器暂不支持这个动作，请检查浏览器提供方设置。",
  invalid_browser_provider: "浏览器提供方设置无效，请到应用设置重新选择。",
  ziniao_cli_failed: "紫鸟客户端调用失败，请确认客户端已启动并登录。",
  ziniao_invalid_response: "紫鸟返回的数据无法解析，请重试或更新紫鸟客户端。",
  platform_rules_unrecognized: "无法识别该店铺的 SHEIN 发布页，请确认店铺停留在女鞋或女装发布页后重试。",
  platform_category_catalog_unrecognized: "无法识别该店铺的 SHEIN 类目页，请确认店铺已登录后重试。",
  unsupported_publication_scope: "该店铺的类目不在紫鸟自动发布范围内。",
  platform_rules_not_cached: "这个类目的字段方案还没有本地缓存，请先读取一次平台字段。",
  store_rules_unavailable: "暂时读不到该店铺的最新平台规则，请稍后重试。",
};

/** 未覆盖的错误码退回服务原文，避免把没见过的失败原因隐藏掉。 */
export function publicationFailureLabel(code?: string, detail?: string) {
  return (code ? publicationFailureLabels[code] : undefined) || detail || code || "该店铺未通过检查";
}

// 平台动态字段的缺失原因，与字段中文名拼成「品牌：为必填项」。
const dynamicFieldReasonLabels: Record<string, string> = {
  required: "为必填项",
  option: "不在平台可选范围内",
  "min-length": "内容过短",
  "max-length": "内容过长",
  minimum: "低于最小值",
  maximum: "超过最大值",
  step: "不符合数值步长",
  pattern: "格式不符合要求",
  "pattern-invalid": "平台格式规则无效",
  "maximum-selections": "选择数量超过平台限制",
  "ratio-total": "比例合计不符合平台要求",
  "compliance-source": "必须由来源证据或人工确认",
  "no-brand-required": "必须使用平台无品牌选项",
};

const draftIssueLabels: Record<string, string> = {
  "product-code:required": "商品货号为必填项",
  "title:required": "英文标题为必填项",
  "description:required": "英文描述为必填项",
  "category:required": "平台类目为必填项",
  "skus:incomplete": "至少启用一个已填写店铺 SKU、售价和库存的规格",
  "skus:not-unique": "店铺 SKU 必须唯一",
  "variants:incomplete": "颜色或尺码映射不完整",
  "variants:sku-selections": "SKU 规格组合不完整或重复",
  "defaults:incomplete": "店铺发布默认值不完整",
  "media:required": "商品图片为必填项",
  "media:dimensions": "缺少符合尺寸要求的商品图片",
  "media:maximum-count": "商品图片数量超过平台限制",
  "media:classification-pending": "商品图片分类未完成",
};

/** 草稿未通过预检的原因；未知代码原样透出，避免隐藏没见过的失败原因。 */
export function draftIssueLabel(issue: string, fieldLabels?: Record<string, string | undefined>) {
  const fieldMatch = /^field:([^:]+):(.+)$/.exec(issue);
  if (fieldMatch) {
    const field = fieldLabels?.[fieldMatch[1]!] ?? fieldMatch[1]!;
    return `${field}：${dynamicFieldReasonLabels[fieldMatch[2]!] ?? fieldMatch[2]!}`;
  }
  return draftIssueLabels[issue] ?? issue;
}

/** 店铺未通过预检/发布时的说明：优先列出缺失项，否则退回错误码文案。 */
export function publicationFailureDetail(item: {
  issues?: string[];
  code?: string;
  detail?: string;
  fieldLabels?: Record<string, string>;
}) {
  if (item.issues?.length) {
    const issues = item.issues.map((issue) => draftIssueLabel(issue, item.fieldLabels)).join("、");
    return `有 ${item.issues.length} 项待完善：${issues}`;
  }
  return publicationFailureLabel(item.code, item.detail);
}

// 填表阶段的差异来自店铺页面本身：进程式的失败原因要给出可执行的下一步动作。
const publicationAttemptReasonLabels: Record<string, string> = {
  "category-editor:store-login-required":
    "发布页需要重新登录：请在店铺窗口里点一次「商品发布」进入类目页，或到店铺管理重新连接后再试。",
  "category-editor:category-picker-missing": "发布页的分类面板没有渲染出来，请重试。",
  "category-editor:category-not-selected": "没有选中草稿里的末级类目，请重试。",
  "category-editor:attribute-form-missing": "进入类目后没有看到属性表单，请重试。",
};

/** 发布尝试停在填表阶段时，把差异项换成可读说明；未知项保持原样，避免隐藏真实原因。 */
export function publicationAttemptReasonLabel(reason?: string) {
  if (!reason) return "";
  return reason
    .split(", ")
    .map((item) => publicationAttemptReasonLabels[item] ?? item)
    .join("、");
}

// 排队中的尝试不是卡住，只是还没轮到店铺通道或正在等机器级资源。
const publicationExecutionStateLabels: Record<string, string> = {
  running: "正在执行这一步。",
  waiting_for_store_lane: "同一店铺上一步还没结束，正在排队等待店铺通道。",
  waiting_for_upload_dialog: "本机正在上传或等待上传授权，稍后会自动重试这一步。",
  waiting_for_provider_switch: "浏览器提供方正在切换，稍后会自动重试这一步。",
};

export function publicationExecutionStateLabel(state?: string | null) {
  return state ? publicationExecutionStateLabels[state] ?? "" : "";
}

export function sourceLabel(source?: string) {
  const labels: Record<string, string> = {
    collected_product: "采集商品",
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
