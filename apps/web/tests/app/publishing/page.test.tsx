import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";
import PublishingPage from "../../../src/app/publishing/page.js";
import { PublishingWorkspace } from "../../../src/components/publishing-workspace.js";
import {
  PublicationTaskConsole,
  shouldPollPublicationTasks,
} from "../../../src/components/publication-task-console.js";
import type { PublicationTaskSummary } from "../../../src/lib/publication-console-client.js";

const originalPublishingServiceUrl = process.env.PUBLISHING_SERVICE_URL;

afterEach(() => {
  if (originalPublishingServiceUrl === undefined) delete process.env.PUBLISHING_SERVICE_URL;
  else process.env.PUBLISHING_SERVICE_URL = originalPublishingServiceUrl;
});

describe("publishing dispatch console", () => {
  test("degrades only the publishing workspace when its service is offline", async () => {
    process.env.PUBLISHING_SERVICE_URL = "http://127.0.0.1:1";

    const html = renderToStaticMarkup(await PublishingPage());

    expect(html).toContain("发布工作区暂不可用");
    expect(html).toContain('href="/collection"');
    expect(html).not.toContain("publishing-secret");
  });

  test("groups tasks and shows the product, platform, store and Chinese status", () => {
    const html = renderToStaticMarkup(<PublishingWorkspace data={{
      available: true,
      tasks: [
        task({ attemptId: "attempt-running", group: "running", status: "awaiting_manual_submit", title: "Running necklace" }),
        task({ attemptId: "attempt-queued", group: "queued", status: "queued", title: "Queued necklace" }),
        task({ attemptId: "attempt-paused", group: "paused", controlState: "paused", title: "Paused necklace" }),
      ],
    }} />);

    expect(html).toContain("正在进行");
    expect(html).toContain("排队中");
    expect(html).toContain("已暂停");
    expect(html).toContain("M59-82");
    expect(html).toContain("Running necklace");
    expect(html).toContain("SHEIN US");
    expect(html).toContain("广州女鞋旗舰店");
    expect(html).toContain("等待人工提交");
    expect(html).toContain("已暂停");
    expect(html).toContain('href="/publishing/history"');
    expect(html).toContain('href="/publishing/drafts"');
  });

  test("renders the selected task progress window with Chinese steps and copyable ids", () => {
    const html = renderToStaticMarkup(<PublicationTaskConsole initialTasks={[task({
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
    expect(html).toContain("结束任务");
  });

  test("renders only the control commands the server says are available", () => {
    const paused = renderToStaticMarkup(<PublicationTaskConsole initialTasks={[task({
      controlState: "paused", group: "paused", actions: ["resume", "cancel"],
    })]} />);
    expect(paused).toContain(">继续任务<");
    expect(paused).not.toContain(">暂停任务<");

    // 已有平台结果的尝试不能再用“结束任务”伪装成未发布。
    const resolved = renderToStaticMarkup(<PublicationTaskConsole initialTasks={[task({
      status: "platform_processing", actions: ["pause"],
    })]} />);
    expect(resolved).not.toContain(">结束任务<");
    expect(resolved).toContain("已经有平台结果");

    const finished = renderToStaticMarkup(<PublicationTaskConsole initialTasks={[task({
      controlState: "cancelled", status: "cancelled", group: "paused", actions: [],
    })]} />);
    expect(finished).toContain("已结束");
    expect(finished).not.toContain(">结束任务<");
  });

  test("asks for the upload authorization instead of letting pause replace it", () => {
    const html = renderToStaticMarkup(<PublicationTaskConsole initialTasks={[task({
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
    const html = renderToStaticMarkup(<PublicationTaskConsole initialTasks={[task({
      status: "awaiting_connection",
      platformReason: "The SHEIN store session needs login.",
    })]} />);

    expect(html).toContain("SHEIN 店铺登录已失效");
    expect(html).not.toContain("The SHEIN store session needs login.");
    expect(html).toContain('action="/api/publishing/stores/store-1/connect"');
    expect(html).toContain("重新登录并自动继续");
    expect(html).toContain("登录验证成功后，这条任务会自动回到队列并从当前步骤继续");
  });

  test("polls only while the page is visible and unfinished tasks remain", () => {
    expect(shouldPollPublicationTasks({ visible: true, taskCount: 2 })).toBe(true);
    expect(shouldPollPublicationTasks({ visible: false, taskCount: 2 })).toBe(false);
    expect(shouldPollPublicationTasks({ visible: true, taskCount: 0 })).toBe(false);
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
