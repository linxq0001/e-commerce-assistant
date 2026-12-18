import { describe, expect, test } from "vitest";
import {
  draftIssueLabel,
  publicationAttemptReasonLabel,
  publicationFailureDetail,
  publicationFailureLabel,
  publicationExecutionStateLabel,
  publicationEligibilityLabel,
  publicationStepLabel,
  publicationTaskEventLabel,
  publicationTaskStatusLabel,
  statusLabel,
  storeConnectionProblemLabel,
  storeManagementProblemLabel,
  storeRecoveryBannerLabel,
} from "../../src/components/publishing-ui-labels.js";

describe("publication task console labels", () => {
  test("prefers the control state over the business status", () => {
    expect(publicationTaskStatusLabel({ status: "queued", controlState: "paused" })).toBe("已暂停");
    expect(publicationTaskStatusLabel({ status: "queued", controlState: "pause_requested" })).toBe("正在安全暂停");
    expect(publicationTaskStatusLabel({ status: "filling", controlState: "cancel_requested" })).toBe("正在结束");
    expect(publicationTaskStatusLabel({ status: "cancelled", controlState: "cancelled" })).toBe("已结束");
  });

  test("explains scheduling waits and keeps unknown statuses visible", () => {
    expect(publicationTaskStatusLabel({
      status: "queued", controlState: "active", executionState: "waiting_for_store_lane",
    })).toBe("排队等待店铺通道");
    expect(publicationTaskStatusLabel({ status: "queued", controlState: "active" })).toBe("排队中");
    expect(publicationTaskStatusLabel({ status: "awaiting_manual_submit", controlState: "active" }))
      .toBe("等待人工提交");
    expect(publicationTaskStatusLabel({ status: "some_future_state", controlState: "active" }))
      .toBe("some future state（未知状态）");
  });

  test("names every publication step and marks unknown steps", () => {
    expect(publicationStepLabel("editor_binding")).toBe("浏览器绑定");
    expect(publicationStepLabel("sku_verification")).toBe("校验 SKU");
    expect(publicationStepLabel("media_upload")).toBe("上传图片");
    expect(publicationStepLabel("status_sync")).toBe("查询商品审核结果");
    expect(publicationStepLabel("future_step")).toBe("future_step（未知步骤）");
    expect(publicationStepLabel(null)).toBe("尚未开始");
  });

  test("translates eligibility and task events, keeping unknown values visible", () => {
    expect(publicationEligibilityLabel("history_published")).toBe("已发布，不可重复发布");
    expect(publicationEligibilityLabel("publication_result_unknown")).toBe("先同步状态");
    expect(publicationEligibilityLabel("future_code")).toBe("future_code（未知状态）");
    expect(publicationTaskEventLabel("publication_step_completed")).toBe("完成一个发布步骤");
    expect(publicationTaskEventLabel("publication_paused")).toBe("已暂停");
    expect(publicationTaskEventLabel("future_action")).toBe("future_action");
  });
});

describe("publication failure labels", () => {
  test("replaces known service error codes with the operator-facing message", () => {
    expect(publicationFailureLabel(
      "platform_rules_unrecognized",
      "The current SHEIN women-shoes or women-apparel publishing page could not be recognized.",
    )).toBe("无法识别该店铺的 SHEIN 发布页，请确认店铺停留在女鞋或女装发布页后重试。");

    expect(publicationFailureLabel("store_connection_required", "Reconnect this store first."))
      .toBe("店铺登录态已失效，请到店铺管理重新连接。");
  });

  test("keeps the service detail for codes the web layer does not know yet", () => {
    expect(publicationFailureLabel("brand_new_failure", "Something new happened."))
      .toBe("Something new happened.");
    expect(publicationFailureLabel("brand_new_failure")).toBe("brand_new_failure");
    expect(publicationFailureLabel()).toBe("该店铺未通过检查");
  });
});

describe("draft issue labels", () => {
  test("renders platform field issues with the store rule label", () => {
    expect(draftIssueLabel("field:brand:no-brand-required", { brand: "品牌" }))
      .toBe("品牌：必须使用平台无品牌选项");
    expect(draftIssueLabel("field:112:required", { "112": "鞋面材质" })).toBe("鞋面材质：为必填项");
  });

  test("falls back to the raw field id when the store rule label is missing", () => {
    expect(draftIssueLabel("field:material:required")).toBe("material：为必填项");
  });

  test("renders draft level issues and keeps unknown codes visible", () => {
    expect(draftIssueLabel("product-code:required")).toBe("商品货号为必填项");
    expect(draftIssueLabel("title:required")).toBe("英文标题为必填项");
    expect(draftIssueLabel("future:check")).toBe("future:check");
  });
});

describe("publication failure details", () => {
  test("explains why a queued attempt is not running yet", () => {
    expect(publicationExecutionStateLabel("waiting_for_store_lane"))
      .toBe("同一店铺上一步还没结束，正在排队等待店铺通道。");
    expect(publicationExecutionStateLabel("waiting_for_upload_dialog"))
      .toContain("上传");
    expect(publicationExecutionStateLabel("waiting_for_provider_switch"))
      .toContain("切换");
    // 运行中不需要额外文案，未知状态也不编造说明。
    expect(publicationExecutionStateLabel("running")).toBe("正在执行这一步。");
    expect(publicationExecutionStateLabel("some_future_state")).toBe("");
    expect(publicationExecutionStateLabel(null)).toBe("");
  });

  test("lists the missing draft fields instead of raw service codes", () => {
    expect(publicationFailureDetail({
      issues: ["field:brand:no-brand-required", "description:required"],
      fieldLabels: { brand: "品牌" },
    })).toBe("有 2 项待完善：品牌：必须使用平台无品牌选项、英文描述为必填项");
  });

  test("falls back to the failure code message when there are no issues", () => {
    expect(publicationFailureDetail({ code: "store_connection_required", detail: "Reconnect this store." }))
      .toBe("店铺登录态已失效，请到店铺管理重新连接。");
    expect(publicationFailureDetail({ code: "draft_not_ready", detail: "The current draft revision is not ready." }))
      .toBe("当前草稿还有待完善或待确认的内容，请完善草稿后重新检查。");
  });
});

describe("store connection labels", () => {
  test("keeps login recovery and store identity mismatch apart", () => {
    expect(storeConnectionProblemLabel({
      code: "store_connection_needs_login", detail: "Complete login in the visible browser.",
    })).toContain("等待");
    expect(storeConnectionProblemLabel({
      code: "store_identity_mismatch",
      detail: "The logged-in SHEIN store does not match the configured store ID.",
    })).toContain("另一家 SHEIN 店铺");
  });

  test("never asks the operator to click connect or continue again after logging in", () => {
    const copies = [
      storeConnectionProblemLabel({ code: "store_connection_needs_login" }),
      storeConnectionProblemLabel({ code: "store_connection_recovery_started" }),
      storeConnectionProblemLabel({ code: "store_identity_mismatch" }),
      storeConnectionProblemLabel({ code: "store_proxy_unavailable" }),
      publicationAttemptReasonLabel("store_connection_required"),
      publicationAttemptReasonLabel("store_connection_needs_login"),
      publicationExecutionStateLabel("waiting_for_store_connection"),
      publicationTaskEventLabel("publication_store_connection_recovered"),
      publicationTaskStatusLabel({ status: "awaiting_connection", controlState: "active",
        executionState: "waiting_for_store_connection" }),
    ];
    for (const copy of copies) {
      expect(copy).not.toContain("再点一次");
      expect(copy).not.toContain("点击「继续任务」");
    }
    expect(publicationExecutionStateLabel("waiting_for_store_connection")).toContain("登录成功后");
    expect(publicationTaskEventLabel("publication_store_connection_recovered")).toBe(
      "已检测到店铺登录，正在恢复任务",
    );
    expect(publicationTaskStatusLabel({
      status: "awaiting_connection", controlState: "active",
      executionState: "waiting_for_store_connection",
    })).toBe("等待店铺登录");
  });

  test("keeps the service detail for codes the web layer does not know yet", () => {
    expect(storeConnectionProblemLabel({
      code: "some_future_store_problem", detail: "服务端返回了还没有本地化的说明。",
    })).toBe("服务端返回了还没有本地化的说明。");
    expect(storeConnectionProblemLabel({ detail: "The SHEIN store session needs login." }))
      .toBe("SHEIN 店铺登录已失效，请重新登录。");
    expect(storeConnectionProblemLabel({})).toBe("发布服务未能完成操作。");
  });

  test("translates store management statuses, recovery banners, and CRUD error codes to Chinese", () => {
    expect(statusLabel("not_connected")).toBe("未连接");
    expect(statusLabel("waiting_login")).toBe("等待店铺登录");
    expect(storeRecoveryBannerLabel({ status: "waiting_login", detailCode: null })).toContain("等待完成 SHEIN 卖家登录");
    expect(storeRecoveryBannerLabel({ status: "needs_attention", detailCode: "connection_recovery_expired", endedAt: "2026-09-10T00:05:00Z" }))
      .toContain("超过 5 分钟");
    expect(storeManagementProblemLabel({ code: "store_proxy_already_bound", detail: "This proxy is already assigned." }))
      .toContain("已被其他店铺占用");
    expect(storeManagementProblemLabel({ code: "store_has_publishing_history", detail: "Has history." }))
      .toContain("发布历史");
    expect(storeManagementProblemLabel({ code: "store_connection_needs_login" }, { fromStoresPage: true }))
      .not.toContain("当前步骤继续");
  });
});
