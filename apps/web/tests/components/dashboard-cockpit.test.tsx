import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ children, href, ...props }: { children: ReactNode; href: string; prefetch?: boolean }) =>
      createElement("a", { href, ...props }, children),
  };
});

import { DashboardCockpit } from "../../src/components/dashboard-cockpit.js";
import { buildDashboardSummary, type DashboardSummaryInput } from "../../src/lib/dashboard-summary-model.js";

function emptyInput(): DashboardSummaryInput {
  return {
    selection: { available: true, total: 0 },
    publishing: { available: true, platformProducts: [], stores: [] },
    stores: { available: true, stores: [] },
    orders: { error: "未同步" },
    orderSync: { available: true, runs: [] },
    collection: { available: true, connections: [], batches: [] },
    logistics: { available: true, connections: [], runs: [] },
  };
}

describe("dashboard summary and cockpit", () => {
  test("aggregates KPIs, actionable todos, and recent tasks cleanly", () => {
    const input = emptyInput();
    input.selection = { available: true, total: 42 };
    input.stores = {
      available: true,
      stores: [
        {
          storeId: "s1",
          name: "鞋05",
          platform: "shein-us-marketplace",
          platformStoreId: "1001",
          connectionStatus: "connected",
          proxyUrl: null,
          createdAt: "2026-12-01T00:00:00Z",
        },
        {
          storeId: "s2",
          name: "鞋04",
          platform: "shein-us-marketplace",
          platformStoreId: "1002",
          connectionStatus: "needs_login",
          proxyUrl: null,
          createdAt: "2026-12-01T00:00:00Z",
        },
      ],
    };
    input.logistics = {
      available: true,
      connections: [{ system: "miaoshou", status: "needs_login", lastVerifiedAt: null }],
      runs: [
        {
          runId: "lr-1",
          trigger: "scheduled",
          status: "completed",
          sourceCount: 5,
          linkedCount: 4,
          updatedCount: 4,
          unchangedCount: 0,
          pendingCount: 1,
          errorCount: 0,
          errorDetail: null,
          createdAt: "2026-12-05T02:00:00Z",
          startedAt: "2026-12-05T02:00:05Z",
          completedAt: "2026-12-05T02:01:00Z",
          updatedAt: "2026-12-05T02:01:00Z",
          items: [],
        },
      ],
    };

    const summary = buildDashboardSummary(input);
    expect(summary.kpis.map((kpi) => kpi.value)).toEqual(["42", "0", "暂不可用", "1 / 2"]);
    expect(summary.todos.map((todo) => todo.badge)).toEqual(["店铺授权", "采购物流"]);
    expect(summary.recentTasks[0]?.source).toBe("采购物流同步");

    const html = renderToStaticMarkup(<DashboardCockpit summary={summary} />);
    expect(html).toContain("需要立即处理");
    expect(html).toContain("店铺「鞋04」登录状态已失效");
    expect(html).toContain("妙手 登录状态失效");
    expect(html).toContain("近期自动任务记录");
  });

  test("renders calm empty states when everything is healthy", () => {
    const summary = buildDashboardSummary(emptyInput());
    const html = renderToStaticMarkup(<DashboardCockpit summary={summary} />);

    expect(html).toContain("全部正常");
    expect(html).toContain("当前没有阻塞项");
    expect(html).toContain("尚未产生商品采集、订单同步或采购物流任务记录。");
    expect(html).not.toContain("CN46");
    expect(html).not.toContain("/maintenance/cn46");
  });

  test("suppresses miaoshou needs_login alert when OpenAPI mode is enabled", () => {
    const input = emptyInput();
    input.logistics = {
      available: true,
      miaoshouSourceMode: "openapi",
      connections: [
        { system: "miaoshou", status: "needs_login", lastVerifiedAt: null },
        { system: "shopmell", status: "connected", lastVerifiedAt: "2026-12-07T07:21:00.000Z" },
      ],
      runs: [],
    };
    const summary = buildDashboardSummary(input);
    expect(summary.todos).toEqual([]);
  });
});
