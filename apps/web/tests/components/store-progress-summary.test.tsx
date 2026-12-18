import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { StoreProgressSummary } from "../../src/components/store-progress-summary.js";
import type { PublicationTaskSummary } from "../../src/lib/publication-console-client.js";

function task(id: number, overrides: Partial<PublicationTaskSummary> = {}): PublicationTaskSummary {
  return {
    storeId: String(id), storeName: `女鞋-${id}`, attemptId: `attempt-${id}`,
    draftId: "draft", revisionId: "revision", productCode: null, title: "鞋", platform: "shein",
    status: "platform_processing", controlState: "active", executionState: null, group: "running",
    currentStep: null, nextStep: null, platformReason: null, authorizationChallenge: null,
    createdAt: "", updatedAt: "", actions: [], steps: [], events: [], ...overrides,
  };
}

function render(tasks: PublicationTaskSummary[]) {
  return renderToStaticMarkup(<StoreProgressSummary tasks={tasks} title="鞋" />);
}

test("无任务时不显示入口", () => {
  expect(render([])).toBe("");
});

test.each([1, 7, 20])("%i 家店只显示一条汇总，逐店进度留在抽屉", (count) => {
  const [button, drawer] = render(Array.from({ length: count }, (_, i) => task(i))).split("<dialog");
  expect(button).toContain(`${count} 店待审核`);
  expect(button).toContain('aria-haspopup="dialog"');
  expect(button).not.toContain("progressbar");
  expect(drawer?.match(/role="progressbar"/g)).toHaveLength(count);
});

test("同店只取第一条任务，失败店铺置顶并链接到对应尝试", () => {
  const html = render([task(1), task(2, { group: "failed", status: "failed", platformReason: "图片无效" }),
    task(2, { attemptId: "older" })]);
  expect(html).toContain("1 店失败 · 1 店待审核");
  expect(html).not.toContain("older");
  expect(html).toContain("图片无效");
  expect(html).toContain("/publishing?attemptId=attempt-2");
  expect(html.indexOf("女鞋-2")).toBeLessThan(html.indexOf("女鞋-1"));
});

test("多种状态汇总待处理数量，包含拒绝和人工确认", () => {
  expect(render([task(1), task(2, { listingStage: "rejected" }), task(3, { status: "awaiting_manual_submit" })]))
    .toContain("2 店待处理 · 共 3 店");
});
