import { beforeEach, describe, expect, test, vi } from "vitest";

const publishingServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/publishing-service-client", () => ({ publishingServiceFetch }));

import { POST as connectStore } from "../../src/app/api/publishing/stores/[storeId]/connect/route.js";

beforeEach(() => publishingServiceFetch.mockReset());

/**
 * 重新登录只负责启动或复用店铺服务的恢复流程：页面文案不再要求运营人员登录后再
 * 点一次连接，错误说明也不回显服务端英文原文。
 */
describe("store connection recovery route", () => {
  test("tells the operator the login wait continues instead of asking for another click", async () => {
    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({
      code: "store_connection_needs_login", detail: "Complete login in the visible browser.",
    }), { status: 409, headers: { "content-type": "application/json" } }));

    const response = await connect();
    expect(response.status).toBe(303);
    const location = decodeURIComponent(response.headers.get("location")!);
    expect(location).toContain("等待");
    expect(location).toContain("当前步骤继续");
    expect(location).not.toContain("再点一次");
    expect(location).not.toContain("Complete login in the visible browser.");
  });

  test("reports a started recovery as an accepted wait instead of a failed connection", async () => {
    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({
      storeId: "store-1",
      status: "waiting_login",
      recovery: { recoveryId: "recovery-1", status: "waiting_login" },
    }), { status: 202, headers: { "content-type": "application/json" } }));

    const response = await connect();
    expect(response.status).toBe(303);
    const location = decodeURIComponent(response.headers.get("location")!);
    expect(location).toContain("success=");
    expect(location).toContain("等待店铺登录");
    expect(location).not.toContain("error=");
  });

  test("reports a store identity mismatch as another store, not as a login problem", async () => {
    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({
      code: "store_identity_mismatch",
      detail: "The logged-in SHEIN store does not match the configured store ID.",
    }), { status: 409, headers: { "content-type": "application/json" } }));

    const location = decodeURIComponent((await connect()).headers.get("location")!.replaceAll("+", " "));
    expect(location).toContain("另一家 SHEIN 店铺");
    expect(location).not.toContain("The logged-in SHEIN store does not match the configured store ID.");
  });

  test("keeps a reused recovery idempotent and explains a proxy problem in Chinese", async () => {
    // 重复点击重新登录：店铺服务复用同一条恢复，页面仍显示「等待店铺登录」。
    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({
      storeId: "store-1",
      status: "waiting_login",
      recovery: { recoveryId: "recovery-1", status: "waiting_login", reused: true },
    }), { status: 202, headers: { "content-type": "application/json" } }));
    const reused = decodeURIComponent((await connect()).headers.get("location")!);
    expect(reused).toContain("等待店铺登录");

    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({
      code: "store_proxy_unavailable",
      detail: "The store proxy is unavailable.",
    }), { status: 409, headers: { "content-type": "application/problem+json" } }));
    const location = decodeURIComponent((await connect()).headers.get("location")!.replaceAll("+", " "));
    expect(location).toContain("代理");
    expect(location).not.toContain("The store proxy is unavailable.");
  });
});

function connect() {
  return connectStore(
    new Request("http://web.local/api/publishing/stores/store-1/connect", { method: "POST" }),
    { params: Promise.resolve({ storeId: "store-1" }) },
  );
}
