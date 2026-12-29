import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/publishing", useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }));
import PublishingPage from "../../../src/app/publishing/page.js";
import { PublishingWorkspace } from "../../../src/components/publishing-workspace.js";
import {
  PublicationTaskConsole,
  shouldPollPublicationTasks,
} from "../../../src/components/publication-task-console.js";
import { deletePublicationHistories } from "../../../src/components/publication-history-delete.js";
import type { PublicationTaskSummary } from "../../../src/lib/publication-console-client.js";

const originalApiBaseUrl = process.env.API_BASE_URL;

afterEach(() => {
  if (originalApiBaseUrl === undefined) delete process.env.API_BASE_URL;
  else process.env.API_BASE_URL = originalApiBaseUrl;
});

describe("publishing dispatch console", () => {
  test("自动提交结果未知时，后续审核查询不会把提交显示成尚未开始", () => {
    const render = (status: string) => renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      openApi: true, status, currentStep: "status_sync",
      steps: [{ step: "automatic_submission", status: "upcoming", completedAt: null }],
    })]} />);
    expect(render("result_unknown")).toContain("已尝试提交，结果待确认");
    expect(render("result_unknown")).not.toContain("尚未开始");
    expect(render("queued")).toContain("尚未开始");
  });

  test("多条任务默认只展示行内进度，指定任务只展开对应记录", () => {
    const tasks = [task(), task({ attemptId: "attempt-2" })];
    const html = renderToStaticMarkup(<PublicationTaskConsole initialTasks={tasks} />);
    expect(html.match(/role="progressbar"/g)).toHaveLength(2);
    expect(html).not.toContain(">步骤进度</h3>");
    const opened = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-2" initialTasks={tasks} />);
    expect(opened.match(/role="progressbar"/g)).toHaveLength(2);
    expect(opened.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(opened).toContain('value="attempt-2"');
  });

  test("同货号不同草稿聚合，状态变化不拆散同一商品", () => {
    const first = task({ attemptId: "a", storeName: "女鞋-001", status: "platform_processing" });
    const second = task({ attemptId: "b", storeName: "女鞋-002", group: "queued", currentStep: "media_upload",
      mediaUpload: { completed: 14, total: 41, current: "图片" } });
    const other = task({ attemptId: "c", draftId: "draft-2", storeName: "女鞋-002", createdAt: "2026-09-17T01:00:00.000Z" });
    const render = (tasks: PublicationTaskSummary[]) => renderToStaticMarkup(<PublicationTaskConsole initialTasks={tasks} />);
    const before = render([second, other, first]);
    const after = render([first, { ...second, group: "running", executionState: "running" }, other]);
    for (const html of [before, after]) {
      expect(html).toContain("3 家店铺");
      expect(html.match(/id="task-[abc]"/g)).toHaveLength(3);
    }
    expect(before).toContain("女鞋-002 · 排队中");
    expect(before).toContain("图片 14/41");
    expect(before).not.toContain("女鞋-002 · 上传图片");
    expect(after).toContain("女鞋-002 · 上传图片");
    expect(after).not.toContain("排队中");
  });

  test("已拒绝上新显示结束原因，不显示未完成进度", () => {
    const html = renderToStaticMarkup(<PublicationTaskConsole initialTasks={[task({
      status: "platform_processing", listingStage: "rejected", group: "failed", bucket: "ended",
    })]} />);
    expect(html).toContain("已结束 1");
    expect(html).toContain("已拒绝上新");
    expect(html).not.toContain('role="progressbar"');
  });

  test("提交结果未知和平台审核分别统计，不显示成正在执行", () => {
    const html = renderToStaticMarkup(<PublicationTaskConsole initialTasks={[
      task({ status: "result_unknown", attention: true }), task({ attemptId: "review", status: "platform_processing", bucket: "active" }),
    ]} />);
    expect(html).toContain("待处理 1");
    expect(html).toContain("进行中 1");
    expect(html).not.toContain("正在进行");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('aria-expanded="true"');
  });

  test("审核查询显示具体结果，保留首次上架阶段变化", () => {
    const base = { result: "succeeded", occurredAt: "2026-09-16T02:00:00.000Z", step: null, reason: null };
    const html = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      openApi: true, status: "published", listingStage: "stock", events: [
        { ...base, action: "publication_status_synced", status: "platform_processing", count: 6 },
        { ...base, action: "publication_status_synced", status: "published" },
        { ...base, action: "first_listing_price_confirmed", stage: "stock" },
      ],
    })]} />);
    expect(html).toContain("查询 SHEIN 商品审核结果 → 平台审核中（连续 6 次");
    expect(html).toContain("查询 SHEIN 商品审核结果 → 审核通过");
    expect(html).toContain("更新各尺码价格 → 平台已确认 · 写入库存");
  });

  test("失败图片显示真实进度和重试入口，保留单图定位", () => {
    const html = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      group: "failed", status: "failed", currentStep: "media_upload", canRetryUpload: true,
      platformReason: "尺寸不合规", mediaUpload: { total: 13, completed: 7, current: "细节图", resourceId: "image-8" },
    })]} />);
    for (const text of ["上传图片失败", "图片 7/13", "尺寸不合规", "重新上传", "#image-image-8", "删除"]) {
      expect(html).toContain(text);
    }
  });

  test("degrades only the publishing workspace when its service is offline", async () => {
    process.env.API_BASE_URL = `http://${"127.0.0.1"}:1`;

    const html = renderToStaticMarkup(await PublishingPage({}));

    expect(html).toContain("发布工作区暂不可用");
    expect(html).toContain('href="/collection"');
    expect(html).not.toContain("publishing-secret");
  });

  test("groups tasks and shows the product, platform, store and Chinese status", () => {
    const html = renderToStaticMarkup(<PublishingWorkspace data={{
      available: true,
      tasks: [
        task({ attemptId: "attempt-running", group: "running", status: "awaiting_manual_submit", title: "Running necklace" }),
        task({ attemptId: "attempt-queued", draftId: "draft-queued", group: "queued", status: "queued", title: "Queued necklace" }),
        task({ attemptId: "attempt-paused", draftId: "draft-paused", group: "paused", controlState: "paused", title: "Paused necklace" }),
      ],
    }} />);

    expect(html).toContain("进行中");
    expect(html).toContain("排队中");
    expect(html).toContain("已暂停");
    expect(html).toContain("M59-82");
    expect(html).toContain("Running necklace");
    expect(html).toContain("发布管理");
    expect(html).toContain("广州女鞋旗舰店");
    expect(html).toContain("等待人工提交");
    expect(html).toContain("已暂停");
    expect(html).toContain('href="/publishing/history?view=records"');
    expect(html).toContain('href="/publishing/drafts"');
    expect(html).toContain("第 1 / 1 页，共 3 款");
    expect(html).toContain("每页显示");
    expect(html).toContain('name="limit"');
  });

  test("renders the selected task progress window with Chinese steps and copyable ids", () => {
    const html = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      attemptId: "attempt-1",
      group: "running",
      status: "queued",
      currentStep: "attributes",
      nextStep: "variants",
      steps: [
        { step: "editor_binding", status: "completed", completedAt: "2026-09-16T02:00:00.000Z" },
        { step: "basic_information", status: "completed", completedAt: "2026-09-16T02:01:00.000Z" },
        { step: "attributes", status: "current", completedAt: null },
        { step: "variants", status: "upcoming", completedAt: null },
      ],
      events: [
        {
          action: "publication_step_completed", result: "succeeded", step: "editor_binding",
          reason: null, occurredAt: "2026-09-16T02:00:00.000Z",
        },
        {
          action: "publication_step_deferred", result: "succeeded", step: "attributes",
          reason: "店铺正在上传图片。", occurredAt: "2026-09-16T02:01:00.000Z",
        },
      ],
    })]} />);

    expect(html).toContain("步骤进度");
    expect(html).toContain("浏览器绑定");
    expect(html).toContain("填写属性");
    expect(html).toContain("填写规格");
    expect(html).toContain("当前步骤 填写属性");
    expect(html).toContain("下一步 填写规格");
    expect(html).toContain("完成一个发布步骤");
    expect(html).toContain("这一步在等待资源，稍后重试");
    expect(html).toContain("店铺正在上传图片。");
    expect(html).toContain('aria-label="任务 ID"');
    expect(html).toContain('aria-label="草稿 ID"');
    expect(html).toContain(`/publishing/drafts/draft-1`);
    expect(html).toContain("暂停任务");
    expect(html).not.toContain("结束任务");
    expect(html).toContain("删除商品的全部发布记录");
    expect(html).toContain("删除本店的全部该商品发布记录");
    expect(html).toContain("删除本次发布记录");
  });

  test("renders only the control commands the server says are available", () => {
    const paused = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      controlState: "paused", group: "paused", actions: ["resume", "cancel"],
    })]} />);
    expect(paused).toContain(">继续任务<");
    expect(paused).not.toContain(">暂停任务<");

    // 已有平台结果的尝试不能再用“结束任务”伪装成未发布。
    const resolved = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      status: "platform_processing", actions: ["pause"],
    })]} />);
    expect(resolved).not.toContain(">结束任务<");
    expect(resolved).toContain("删除本次发布记录");

    const finished = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      controlState: "cancelled", status: "cancelled", group: "paused", actions: [],
    })]} />);
    expect(finished).toContain("已结束");
    expect(finished).not.toContain(">结束任务<");
  });

  test("asks for the upload authorization instead of letting pause replace it", () => {
    const html = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      status: "awaiting_upload_authorization",
      authorizationChallenge: {
        challengeId: "challenge-1",
        message: "允许本次店铺会话上传商品图片",
        expiresAt: "2099-09-09T12:10:00.000Z",
        hasScreenshot: true,
      },
    })]} />);

    expect(html).toContain("这次发布需要你先确认上传授权");
    expect(html).toContain("允许本次店铺会话上传商品图片");
    expect(html).toContain("查看受保护截图");
    expect(html).toContain("我已确认，使用同一授权继续");
    expect(html).toContain("暂停不会替你确认授权");
  });

  test("offers store login that automatically resumes an awaiting task", () => {
    const html = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      status: "awaiting_connection",
      platformReason: "The SHEIN store session needs login.",
    })]} />);

    expect(html).toContain("SHEIN 店铺登录已失效");
    expect(html).not.toContain("The SHEIN store session needs login.");
    expect(html).not.toContain('action="/api/publishing/stores/store-1/connect"');
    expect(html).toContain("重新登录并自动继续");
    expect(html).toContain("登录验证成功后，这条任务会自动回到队列并从当前步骤继续");
  });

  test.each([
    ["awaiting_quote", "accept_quote", "等待同意议价回执", "只回读议价单"],
    ["awaiting_review", undefined, "等待商品审核", "查询商品发布审核结果"],
    ["checking_recolor", undefined, "检查复色条件", "条件不满足时每15分钟复查"],
    ["awaiting_recolor", undefined, "待复色", "移除垫图并恢复原图"],
    ["recolor_review", "recolor", "复色审核中", "回读各颜色图库"],
    ["pricing", undefined, "待改价", "按锁定方案更新各尺码供货价"],
    ["stock", "stock", "等待库存确认", "回读美东 JFK 仓库存"],
    ["ready_to_list", undefined, "待上架", "提交美国站上架"],
    ["awaiting_listing_quota", undefined, "等待上线额度", "店铺暂无可用上线额度"],
    ["listed", undefined, "已上架", "首次上架流程已完成"],
    ["rejected", undefined, "已拒绝上新", "停止复色、改价和补库存"],
  ] as const)("%s 显示当前商品状态和处理动作", (listingStage, listingPendingAction, label, action) => {
    const html = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      status: listingStage === "awaiting_review" || listingStage === "awaiting_quote" ? "platform_processing" : "published",
      openApi: true, listingStage, ...(listingPendingAction ? { listingPendingAction } : {}), listingQuoteCents: 8811, listingPlanQuoteCents: 8000,
    })]} />);
    expect(html).toContain(label);
    expect(html).toContain(action);
    expect(html.includes("立即复核并复色")).toBe(["checking_recolor", "awaiting_recolor"].includes(listingStage));
  });

  test("awaiting_listing_quota 展示重试按钮、店铺批量重试且不弹 24 小时红警", () => {
    const html = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      status: "published",
      openApi: true,
      storeId: "store-7",
      listingStage: "awaiting_listing_quota",
      listingReason: "当前店铺在售商品数量已达上限",
      listingSchedule: {
        enteredAt: "2026-12-20T00:00:00.000Z",
        lastCheckedAt: "2026-12-25T18:00:00.000Z",
        nextCheckAt: "2026-12-26T00:00:00.000Z",
        waitingMinutes: 2000,
        manualRequired: false,
        paused: false,
        timedOut: false,
        nextStep: "等待上线额度（每 6 小时自动重试）",
      },
    })]} />);
    expect(html).toContain("等待上线额度");
    expect(html).toContain("当前店铺在售商品数量已达上限");
    expect(html).toContain("立即重试上架");
    expect(html).toContain("重试该店全部待额度商品");
    expect(html).not.toContain("已等待超过 24 小时");
  });

  test("单款复核展示等待时长、复查时间和人工处理入口", () => {
    const display = (manualRequired: boolean, nextCheckAt: string | null = manualRequired ? null : "2026-12-14T17:15:00Z") =>
      renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
        status: "published", openApi: true, listingStage: "pricing", listingPendingAction: "price",
        listingSchedule: { enteredAt: "2026-12-13T17:00:00Z", lastCheckedAt: "2026-12-14T17:00:00Z",
          nextCheckAt, manualRequired, paused: false,
          nextStep: "写入库存", waitingMinutes: 1441, timedOut: !manualRequired },
      })]} />);
    const waiting = display(false);
    for (const label of ["立即复核价格", "下次检查", "已等待超过 24 小时", "1441", "写入库存"]) expect(waiting).toContain(label);
    const manualStopped = display(true);
    expect(manualStopped).toContain("重新复核并继续");
    expect(manualStopped).toContain("待人工处理");
    expect(manualStopped).toContain("等待人工复核");
    const manualScheduled = display(true, "2026-12-14T18:00:00Z");
    expect(manualScheduled).toContain("重新复核并继续");
    expect(manualScheduled).not.toContain("等待人工复核");
  });

  test("offers manual submit controls and status sync controls for active attempts", () => {
    const manualHtml = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      status: "awaiting_manual_submit",
    })]} />);
    expect(manualHtml).toContain("我已在平台提交");
    expect(manualHtml).toContain("不确定是否提交成功");

    const apiHtml = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      status: "awaiting_manual_submit", openApiReview: true,
    })]} />);
    expect(apiHtml).toContain("确认通过 API 提交");
    expect(apiHtml).not.toContain("我已在平台提交");

    const waiting = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      status: "platform_processing", openApi: true, listingStage: "awaiting_quote", currentStep: "status_sync",
    })]} />);
    expect(waiting).toContain("等待平台返回议价单");
    const quoted = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      status: "platform_processing", openApi: true, listingStage: "awaiting_quote", listingQuoteCents: 8811, listingPlanQuoteCents: 8000,
      events: [{ action: "first_listing_quote_received", quoteUsd: "88.11", result: "succeeded",
        occurredAt: "2026-12-14T16:15:00Z", step: null, reason: null }],
    })]} />);
    expect(quoted).toContain("平台整款核价 $88.11");
    expect(quoted).toContain("已收到 SHEIN 议价单 · 整款核价 $88.11");
    expect(quoted).toContain("待同意议价");
    expect(quoted).toContain("高于锁定报价则同意，否则拒绝并放弃上新");
    expect(quoted).not.toContain("等待平台审核");
    expect(waiting).toContain("每15分钟优先查询 SHEIN 议价单");
    expect(waiting).toContain("立即查询并核价");
    expect(waiting).not.toContain("已上架");

    const syncHtml = renderToStaticMarkup(<PublicationTaskConsole initialAttemptId="attempt-1" initialTasks={[task({
      status: "platform_processing",
    })]} />);
    expect(syncHtml).toContain("同步平台状态");
  });

  test("页面可见时即使暂时没有任务也能发现新发布", () => {
    expect(shouldPollPublicationTasks({ visible: true, taskCount: 2 })).toBe(true);
    expect(shouldPollPublicationTasks({ visible: false, taskCount: 2 })).toBe(false);
    expect(shouldPollPublicationTasks({ visible: true, taskCount: 0 })).toBe(true);
  });

  test("按商品和按记录视图均展示批量选择复选框与全选控件", () => {
    const productHtml = renderToStaticMarkup(<PublicationTaskConsole initialTasks={[
      task({ attemptId: "a1", productCode: "M59-82" }),
      task({ attemptId: "a2", productCode: "M59-83" }),
    ]} />);
    expect(productHtml).toContain('aria-label="全选当前页商品"');
    expect(productHtml).toContain('aria-label="选择商品 M59-82"');
    expect(productHtml).toContain('aria-label="选择商品 M59-83"');

    const recordHtml = renderToStaticMarkup(<PublicationTaskConsole records initialTasks={[
      task({
        attemptId: "r1",
        productCode: "M59-82",
        history: {
          historyId: "r1",
          sourceProductId: "sp-1",
          imageResourceRef: null,
          sourcePlatform: "1688",
          sourceUrl: null,
          productCode: "M59-82",
          title: "Classic necklace",
          platform: "shein-us-marketplace",
          storeId: "store-1",
          storeName: "广州女鞋旗舰店",
          result: "published",
          failureReason: null,
          platformProductId: "P-1",
          createdAt: "2026-09-16T01:00:00.000Z",
          startedAt: "2026-09-16T01:00:00.000Z",
          finishedAt: "2026-09-16T01:05:00.000Z",
          submittedAt: null,
          lastSyncedAt: null,
          deletable: true,
        },
      }),
    ]} />);
    expect(recordHtml).toContain('aria-label="全选当前页记录"');
    expect(recordHtml).toContain('aria-label="选择记录 M59-82"');
  });

  test("deletePublicationHistories 逐项调用删除接口并汇总成功与失败", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, ...(init?.method ? { method: init.method } : {}) });
      if (url.includes("a-fail")) {
        return new Response(JSON.stringify({ detail: "记录锁定中" }), { status: 409 });
      }
      if (url.includes("a-throw")) {
        throw new Error("network down");
      }
      return new Response(JSON.stringify({ alreadyRemoved: false }), { status: 200 });
    });

    const result = await deletePublicationHistories([
      { key: "code:P1", attemptId: "a-ok", scope: "product" },
      { key: "r-fail", attemptId: "a-fail", scope: "record" },
      { key: "r-throw", attemptId: "a-throw", scope: "record" },
    ], fetchMock as unknown as typeof fetch);

    expect(calls).toEqual([
      { url: "/api/publishing/publication-history/a-ok?scope=product", method: "DELETE" },
      { url: "/api/publishing/publication-history/a-fail?scope=record", method: "DELETE" },
      { url: "/api/publishing/publication-history/a-throw?scope=record", method: "DELETE" },
    ]);
    expect(result.succeededKeys).toEqual(["code:P1"]);
    expect(result.failed).toEqual([
      { key: "r-fail", attemptId: "a-fail", detail: "记录锁定中" },
      { key: "r-throw", attemptId: "a-throw", detail: "发布服务暂不可用，请稍后重试。" },
    ]);
  });
});

function task(overrides: Partial<PublicationTaskSummary> = {}): PublicationTaskSummary {
  return {
    attemptId: "attempt-1",
    draftId: "draft-1",
    revisionId: "revision-1",
    storeId: "store-1",
    productCode: "M59-82",
    title: "Classic necklace",
    platform: "shein-us-marketplace",
    storeName: "广州女鞋旗舰店",
    status: "queued",
    controlState: "active",
    executionState: null,
    group: "running",
    currentStep: null,
    nextStep: "editor_binding",
    platformReason: null,
    createdAt: "2026-09-16T01:00:00.000Z",
    updatedAt: "2026-09-16T01:05:00.000Z",
    actions: ["pause", "cancel"],
    authorizationChallenge: null,
    steps: [{ step: "editor_binding", status: "current", completedAt: null }],
    events: [],
    ...overrides,
  };
}
