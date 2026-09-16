import { describe, expect, test } from "vitest";
import {
  draftIssueLabel,
  publicationFailureDetail,
  publicationFailureLabel,
  publicationExecutionStateLabel,
  publicationEligibilityLabel,
  publicationStepLabel,
  publicationTaskEventLabel,
  publicationTaskStatusLabel,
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
    expect(publicationStepLabel("status_sync")).toBe("状态同步");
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
