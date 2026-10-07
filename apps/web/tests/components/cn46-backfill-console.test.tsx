import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import {
  Cn46BackfillConsole,
  createCn46BackfillTask,
  readCn46BackfillTask,
  stopCn46BackfillTask,
  type BackfillTask,
} from "../../src/components/cn46-backfill-console.js";

describe("CN46 backfill console", () => {
  test("requires an explicit confirmation and shows the exact batch rules before starting", () => {
    const html = renderToStaticMarkup(<Cn46BackfillConsole />);

    expect(html).toContain("鞋05、鞋04、鞋03、鞋02、鞋01");
    expect(html).toContain("复制同颜色 CN32");
    expect(html).toContain("复制含包装重量和长宽高");
    expect(html).toContain("CN32 库存最多仓，并列取首个");
    expect(html).toContain("允许系统逐款提交符合条件的 CN46");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>开始补码<\/button>/);
  });

  test("offers an explicit resume action for a task waiting on the store connection", () => {
    const html = renderToStaticMarkup(<Cn46BackfillConsole initialTask={taskFixture("waiting_connection")} />);

    expect(html).toContain("继续任务");
  });

  test("starts the five stores in order with one idempotency key and reads later progress", async () => {
    const task = taskFixture("queued");
    const request = vi.fn(async () => ({ ok: true, json: async () => ({ task }) }));

    await expect(createCn46BackfillTask(request, "cn46-once")).resolves.toEqual(task);
    expect(request).toHaveBeenNthCalledWith(1, "/api/maintenance/cn46-backfills", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "cn46-once" },
      body: JSON.stringify({ storeNames: ["鞋05", "鞋04", "鞋03", "鞋02", "鞋01"] }),
    });

    await expect(readCn46BackfillTask(request, "task/with spaces")).resolves.toEqual(task);
    expect(request).toHaveBeenNthCalledWith(2, "/api/maintenance/cn46-backfills/task%2Fwith%20spaces");

    await expect(stopCn46BackfillTask(request, "task/with spaces")).resolves.toEqual(task);
    expect(request).toHaveBeenNthCalledWith(
      3,
      "/api/maintenance/cn46-backfills/task%2Fwith%20spaces/stop",
      { method: "POST" },
    );
  });

  test("surfaces the maintenance service error instead of pretending the task started", async () => {
    const request = vi.fn(async () => ({
      ok: false,
      json: async () => ({ detail: "鞋05连接已断开。" }),
    }));

    await expect(createCn46BackfillTask(request, "cn46-failed"))
      .rejects.toThrow("鞋05连接已断开。");
  });
});

function taskFixture(status: string): BackfillTask {
  const totals = {
    total: 0, succeeded: 0, reviewing: 0, skipped: 0, failed: 0,
    resultUnknown: 0, stopped: 0, pending: 0,
  };
  return {
    taskId: "task-1",
    status,
    createdAt: "2026-10-07T00:00:00.000Z",
    updatedAt: "2026-10-07T00:00:00.000Z",
    totals,
    stores: [],
    products: [],
  };
}
