export function statusLabel(status: string) {
  const labels: Record<string, string> = {
    connected: "已连接", needs_login: "需要登录", not_connected: "未连接",
    waiting_login: "等待店铺登录", identity_mismatch: "店铺身份不匹配",
    needs_attention: "需要处理", proxy_unavailable: "代理不可用",
    connection_recovery_expired: "登录等待超时",
    ready: "可以发布", needs_input: "需要补充",
    awaiting_manual_submit: "等待人工提交",
    platform_processing: "平台处理中", result_unknown: "结果未知", rejected: "审核拒绝",
    published: "已发布", queued: "等待处理", filling: "正在填表",
    awaiting_connection: "等待店铺连接", awaiting_category: "等待选择类目", drafting: "草稿编辑中",
    cancelled: "已结束", failed: "发布失败",
    awaiting_upload_authorization: "等待上传授权",
  };
  return labels[status] ?? status.replaceAll("_", " ");
}

/**
 * 调度台的任务状态：业务状态、调度等待状态和控制状态合成运营人员看到的一句话。
 * 未知值保留原值并标注“未知状态”，不静默隐藏。
 */
export function publicationTaskStatusLabel(task: {
  status: string;
  controlState: string;
  executionState?: string | null;
}) {
  if (task.controlState === "cancelled" || task.status === "cancelled") return "已结束";
  if (task.controlState === "pause_requested") return "正在安全暂停";
  if (task.controlState === "paused") return "已暂停";
  if (task.controlState === "cancel_requested") return "正在结束";
  if (task.executionState === "waiting_for_store_connection") return "等待店铺登录";
  if (task.executionState === "waiting_for_store_lane") return "排队等待店铺通道";
  if (task.executionState === "waiting_for_upload_dialog") return "等待上传授权";
  if (task.executionState === "waiting_for_provider_switch") return "等待浏览器切换";
  if (task.status === "queued") return "排队中";
  const known = statusLabel(task.status);
  return known === task.status.replaceAll("_", " ") ? `${known}（未知状态）` : known;
}

/** 发布步骤的中文名。界面是唯一定义这些文案的地方，服务端只返回稳定步骤标识。 */
export const publicationStepLabels: Record<string, string> = {
  editor_binding: "浏览器绑定",
  basic_information: "填写基础信息",
  attributes: "填写属性",
  variants: "填写规格",
  sales_package_data: "填写包装数据",
  media_upload: "上传图片",
  sku_verification: "校验 SKU",
  manual_review: "人工复核",
  automatic_submission: "自动提交",
  status_sync: "查询商品审核结果",
  browser_form: "填写发布表单",
};

export function publicationStepLabel(step?: string | null) {
  if (!step) return "尚未开始";
  return publicationStepLabels[step] ?? `${step}（未知步骤）`;
}

/** 服务端只返回稳定错误码；面向运营人员的说明集中在这里。 */
export const publicationEligibilityLabels: Record<string, string> = {
  publication_available: "可发起发布",
  publication_already_active: "发布中",
  history_published: "已发布，不可重复发布",
  publication_result_unknown: "先同步状态",
};

export function publicationEligibilityLabel(code: string) {
  return publicationEligibilityLabels[code] ?? `${code}（未知状态）`;
}

/**
 * 发布结果的色块语气：已发布最强，失败/拒绝用告警色，未定和已结束用中性色。
 * 记录列表靠它提供扫读落点，未知结果退回中性色。
 */
export function publicationResultTone(result: string) {
  if (result === "published") return "bg-emerald-50 text-emerald-800";
  if (result === "rejected" || result === "failed") return "bg-red-50 text-red-800";
  if (result === "result_unknown" || result === "platform_processing") return "bg-orange-50 text-orange-900";
  return "bg-neutral-100 text-neutral-700";
}

const publicationTaskEventLabels: Record<string, string> = {
  first_listing_enrolled: "登记首次上架计划",
  publication_confirmed: "确认发布",
  publication_step_progress: "图片上传进度",
  publication_status_sync_failed: "自动查询审核结果失败",
  publication_step_completed: "完成一个发布步骤",
  publication_step_deferred: "这一步在等待资源，稍后重试",
  publication_step_authorization_required: "需要确认上传授权",
  publication_browser_failed: "浏览器步骤失败",
  publication_form_verified: "填表已核对",
  publication_form_failed: "填表核对未通过",
  publication_identity_mismatch: "浏览器页面属于其他店铺或商品",
  publication_binding_mismatch: "浏览器绑定与这次发布不一致",
  publication_store_connection_recovered: "已检测到店铺登录，正在恢复任务",
  browser_submission_recorded: "记录平台提交结果",
  publication_pause_requested: "收到暂停请求，等当前步骤结束",
  publication_paused: "已暂停",
  publication_resumed: "已继续",
  publication_cancel_requested: "收到结束请求，等当前步骤结束",
  publication_cancelled: "已结束",
  publication_cancel_rejected: "平台已有结果，结束请求未生效",
  publication_status_synced: "同步平台状态",
  publication_history_removed: "从发布历史移除",
  manual_result_recorded: "记录人工提交结果",
  browser_upload_authorized: "确认上传授权",
  publication_identity_mismatch_removed: "浏览器身份不一致已处理",
};

export function publicationTaskEventLabel(action: string) {
  return publicationTaskEventLabels[action] ?? action;
}

// 发布服务和店铺服务只返回稳定的错误码与英文说明，面向运营人员的文案在这一层本地化。
const publicationFailureLabels: Record<string, string> = {
  draft_not_ready: "当前草稿还有待完善或待确认的内容，请完善草稿后重新检查。",
  not_found: "店铺不存在或已被删除，请刷新页面后重试。",
  platform_mismatch: "店铺平台与草稿平台不一致，无法发布。",
  publication_already_active: "该店铺已有进行中的发布，请到发布管理确认结果后再重试。",
  store_connection_required: "店铺登录态已失效，请到店铺管理重新连接。",
  store_profile_busy: "店铺通道正在执行其他任务，请稍后重试。",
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
  preflight_required: "请先对该草稿和店铺完成预检，再确认发布。",
  publish_quota_exceeded: "该店铺今日可发布额度已用完，请刷新额度或明日再试。",
  publication_rejected_requires_revision: "这个修订已被平台审核拒绝，请先修改草稿形成新修订，再重新发布。",
  draft_revision_changed: "草稿在预检后被修改，请刷新后重新预检。",
  media_classification_pending: "商品图片颜色分类还在进行，请稍后重试。",
  store_service_unavailable: "店铺服务暂不可用，请稍后重试。",
};

/** 未覆盖的错误码退回服务原文，避免把没见过的失败原因隐藏掉。 */
export function publicationFailureLabel(code?: string, detail?: string) {
  if (code === "store_quota_insufficient") {
    return detail || "店铺剩余可发布 SKC 额度不足，不可发布。";
  }
  return (code ? publicationFailureLabels[code] : undefined) || detail || code || "该店铺未通过检查";
}

// 平台动态字段的缺失原因，与字段中文名拼成「品牌：为必填项」。
const dynamicFieldReasonLabels: Record<string, string> = {
  "ai-review": "需要人工确认 AI 候选值",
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
  "title:too-long": "英文标题超过 150 个字符",
  "copy:ai-pending": "AI 文案待确认，确认或改写后才能发布",
  "category:ai-review": "末级类目置信度低，需要复核",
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
  // 店铺服务返回的稳定错误码：界面只认码，不解析服务端英文原文。
  store_connection_required: "店铺登录态已失效，正在等待店铺重新登录。",
  store_connection_needs_login: "店铺还在等待登录，登录成功后任务会自动继续。",
  store_identity_mismatch: "当前打开的是另一家 SHEIN 店铺，请切换到本任务对应的店铺。",
  store_proxy_unavailable: "店铺代理不可用，请检查该店铺的设备绑定后重试。",
  store_service_unavailable: "暂时读不到店铺服务，任务保持等待并会自动重试。",
  store_connection_recovery_started: "已打开店铺窗口并开始等待登录。",
  store_connection_recovery_cancelled: "这家店铺的登录恢复已被取消，如需继续请重新发起登录。",
  connection_check_timeout: "店铺登录检查超时，任务保持等待并会自动重试。",
  connection_check_failed: "店铺登录检查暂时失败，任务保持等待并会自动重试。",
  connection_recovery_expired: "店铺登录等待已超时，请重新点击「连接 / 登录」。",
  browser_binding_required: "该店铺还没有绑定紫鸟店铺，请先在店铺管理完成绑定。",
  browser_binding_replaced: "店铺换绑后旧的登录恢复已停止，请重新发起登录。",
  browser_provider_switched: "浏览器提供方已切换，旧的登录等待已停止，请重新连接验证。",
  recovery_cancelled: "已取消本次店铺登录等待。",
  "The SHEIN store session needs login.": "SHEIN 店铺登录已失效，请重新登录。",
  "Reconnect this store first.": "店铺登录态已失效，请重新登录。",
  "The open SHEIN session belongs to a different store.":
    "当前打开的是另一家 SHEIN 店铺，请切换到本任务对应的店铺。",
  "The SHEIN store session could not be revalidated after navigation.":
    "页面跳转后无法确认 SHEIN 店铺登录态，请重新登录。",
  "category-editor:store-login-required":
    "发布页需要重新登录：请在店铺窗口里点一次「商品发布」进入类目页，登录恢复会自动继续。",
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

// 连接店铺失败时说清原因；恢复流程会一直跑，所以不再要求登录后重复点击。
const storeConnectionProblemLabels: Record<string, string> = {
  store_connection_recovery_started:
    "已打开这家店铺的紫鸟窗口并开始等待登录，登录成功后任务会自动从当前步骤继续。",
  store_connection_needs_login:
    "已经在等待这家店铺的 SHEIN 登录：请在店铺窗口里完成登录，登录成功后任务会自动从当前步骤继续。",
  store_identity_mismatch:
    "当前打开的是另一家 SHEIN 店铺：请先在紫鸟里切到本店对应的店铺窗口，系统会自动继续检查。",
  store_proxy_unavailable: "店铺代理暂时不可用，请检查该店铺的设备绑定；恢复流程会继续重试。",
  browser_binding_required: "该店铺还没有绑定紫鸟店铺，请先在店铺管理完成绑定。",
};

/** 连接店铺失败时给出可执行的下一步；未知错误保留服务端原文，避免隐藏真实原因。 */
export function storeConnectionProblemLabel(problem: { code?: string; detail?: string }) {
  const mapped = problem.code ? storeConnectionProblemLabels[problem.code] : undefined;
  if (mapped) return mapped;
  return publicationAttemptReasonLabel(problem.detail) || "发布服务未能完成操作。";
}

const storeManagementProblemLabels: Record<string, string> = {
  platform_store_id_required: "请填写 SHEIN 店铺唯一 ID。",
  platform_store_id_exists: "该 SHEIN 店铺唯一 ID 已存在，无需重复添加。",
  invalid_store_platform: "目前仅支持添加 SHEIN 店铺。",
  invalid_target_platform: "目前仅支持添加 SHEIN 店铺。",
  invalid_store_proxy: "固定美国住宅代理格式不正确，请填写如 http://127.0.0.1:7903 的代理地址。",
  store_proxy_already_bound: "该住宅代理已被其他店铺占用，每家店铺必须使用独立代理端口。",
  store_proxy_unavailable: "店铺代理暂时不可用，请检查代理服务或紫鸟设备绑定后重试。",
  browser_binding_required: "该店铺还没有绑定紫鸟店铺，请先选择紫鸟店铺并点击「绑定」。",
  browser_store_already_bound: "该紫鸟店铺已绑定到另一家目标店铺，请选择对应的紫鸟店铺。",
  browser_store_not_found: "在紫鸟客户端中找不到所选店铺，请刷新页面后重新选择。",
  browser_provider_unavailable: "当前店铺浏览器提供方不可用，请确认客户端已启动或前往应用设置检查。",
  browser_provider_busy: "店铺浏览器正在执行其他任务或切换提供方，请稍后重试。",
  store_has_publishing_history: "该店铺已有发布历史记录，请先到「发布管理」解除对应发布限制后再删除店铺。",
  store_service_unavailable: "店铺服务暂不可用，请确认 store-service 已启动后重试。",
  store_service_rejected: "店铺服务未能接受该请求，请检查店铺参数后重试。",
  store_recovery_rejected: "无法启动店铺登录检查，请确认紫鸟绑定或住宅代理配置无误后重试。",
  invalid_store_defaults: "请至少填写一项有效的店铺发布默认值。",
  not_found: "店铺不存在或已被删除，请刷新页面后重试。",
};

const storesPageConnectionLabels: Record<string, string> = {
  store_connection_recovery_started:
    "已打开店铺窗口并开始等待登录：请在打开的浏览器窗口完成登录，验证成功后状态会自动更新。",
  store_connection_needs_login:
    "正在等待这家店铺的 SHEIN 登录：请在店铺窗口完成登录，验证成功后状态会自动更新。",
  store_identity_mismatch:
    "当前窗口登录的是另一家 SHEIN 店铺：请切换到本店对应的账号或紫鸟窗口，系统会自动继续验证。",
  store_proxy_unavailable:
    "店铺代理暂时不可用，请检查代理或设备绑定；恢复流程会继续自动检查。",
  browser_binding_required: "该店铺还没有绑定紫鸟店铺，请先选择紫鸟店铺并点击「绑定」。",
};

/** 店铺管理页的所有表单动作（创建、连接、代理、绑定、默认值、删除）共用的中文错误映射。 */
export function storeManagementProblemLabel(
  problem: { code?: string; detail?: string },
  options: { fromStoresPage?: boolean } = {},
) {
  if (options.fromStoresPage && problem.code && storesPageConnectionLabels[problem.code]) {
    return storesPageConnectionLabels[problem.code]!;
  }
  if (problem.code && storeManagementProblemLabels[problem.code]) {
    return storeManagementProblemLabels[problem.code]!;
  }
  return storeConnectionProblemLabel(problem);
}

const storeManagementRecoveryDetailLabels: Record<string, string> = {
  store_connection_needs_login: "已打开专属浏览器窗口，正在等待完成 SHEIN 卖家登录；验证成功后本页会自动更新。",
  store_connection_recovery_started: "已打开专属浏览器窗口，正在等待完成 SHEIN 卖家登录；验证成功后本页会自动更新。",
  store_identity_mismatch: "当前窗口登录的是另一家 SHEIN 店铺，请切换到本店对应账号，系统会自动继续验证。",
  store_proxy_unavailable: "店铺代理暂时不可达，请检查固定住宅代理或紫鸟设备绑定。",
  connection_check_timeout: "上次店铺登录检查超时，后台正在自动重试；若窗口已关闭可点击「重新打开登录窗口」。",
  connection_check_failed: "上次店铺登录检查未成功，后台正在自动重试；若窗口已关闭可点击「重新打开登录窗口」。",
  connection_recovery_expired: "店铺登录等待已超过 5 分钟自动停止，如需登录请重新点击「连接 / 登录」。",
  browser_binding_required: "该店铺尚未绑定紫鸟店铺，请先完成下方紫鸟店铺绑定后再发起连接。",
  browser_binding_replaced: "紫鸟店铺绑定已变更，旧的登录等待已停止，请重新点击「连接 / 登录」验证新窗口。",
  browser_provider_switched: "店铺浏览器提供方已切换，请点击「连接 / 登录」在当前提供方中验证登录态。",
};

/** 店铺卡片上的恢复状态提示文案：不借用发布任务语境，也绝不退回未翻译的英文状态名。 */
export function storeRecoveryBannerLabel(recovery?: {
  status: string;
  detailCode?: string | null;
  endedAt?: string | null;
} | null): string {
  if (!recovery || recovery.status === "connected" || recovery.status === "cancelled") return "";
  if (recovery.detailCode && storeManagementRecoveryDetailLabels[recovery.detailCode]) {
    return storeManagementRecoveryDetailLabels[recovery.detailCode]!;
  }
  if (recovery.detailCode) {
    return publicationAttemptReasonLabel(recovery.detailCode);
  }
  if (recovery.status === "waiting_login") {
    return "已打开专属浏览器窗口，正在等待完成 SHEIN 卖家登录；验证成功后本页会自动更新。";
  }
  if (recovery.status === "identity_mismatch") {
    return storeManagementRecoveryDetailLabels.store_identity_mismatch!;
  }
  if (recovery.status === "proxy_unavailable") {
    return storeManagementRecoveryDetailLabels.store_proxy_unavailable!;
  }
  return statusLabel(recovery.status);
}

export function storeConnectionStatusTone(
  connectionStatus: string,
  recovery?: { status: string; endedAt?: string | null } | null,
): "success" | "warning" | "danger" | "info" | "neutral" {
  const activeRecovery = recovery && !recovery.endedAt ? recovery : undefined;
  if (activeRecovery) {
    if (activeRecovery.status === "identity_mismatch" || activeRecovery.status === "proxy_unavailable") {
      return "danger";
    }
    if (activeRecovery.status === "needs_attention") return "warning";
    if (activeRecovery.status === "waiting_login") return "info";
  }
  if (connectionStatus === "connected") return "success";
  if (connectionStatus === "needs_login") return "warning";
  if (connectionStatus === "not_connected") return "neutral";
  return "info";
}

// 排队中的尝试不是卡住，只是还没轮到店铺通道或正在等机器级资源。
const publicationExecutionStateLabels: Record<string, string> = {
  running: "正在执行这一步。",
  waiting_for_store_lane: "同一店铺上一步还没结束，正在排队等待店铺通道。",
  waiting_for_upload_dialog: "本机正在上传或等待上传授权，稍后会自动重试这一步。",
  waiting_for_provider_switch: "浏览器提供方正在切换，稍后会自动重试这一步。",
  waiting_for_store_connection: "正在等待店铺登录，登录成功后会自动从当前步骤继续。",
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
    auto_confirmed: "系统已自动确认",
    manual_confirmed: "人工已确认",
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
