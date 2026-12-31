import { describe, expect, test } from "vitest";
import {
  buildProductDailyQueryString,
  formatCny,
  formatCtrPct,
  formatIntMetric,
  getSopBadgeClass,
  getTrafficStatusDisplay,
} from "../../src/components/reports/product-daily-helpers.js";

describe("product daily UI helpers", () => {
  test("formats metrics safely", () => {
    expect(formatCtrPct(null)).toBe("—");
    expect(formatCtrPct(3.96)).toBe("3.96%");
    expect(formatIntMetric(null)).toBe("—");
    expect(formatIntMetric(1250)).toBe("1,250");
    expect(formatCny(null)).toBe("—");
    expect(formatCny(45.2)).toBe("¥45.20");
    expect(formatCny(-12.5)).toBe("-¥12.50");
  });

  test("builds query strings omitting default view and page 1", () => {
    expect(buildProductDailyQueryString({ view: "all", page: 1 })).toBe("");
    expect(
      buildProductDailyQueryString({
        dateUs: "2026-12-28",
        storeId: "s1",
        view: "t7_rescue",
        q: "PA-001",
        page: 2,
        pageSize: 50,
      }),
    ).toBe("dateUs=2026-12-28&storeId=s1&view=t7_rescue&q=PA-001&page=2&pageSize=50");
  });

  test("preserves the selected action list, date, store and keyword on CSV export", () => {
    for (const view of ["t7_rescue", "t14_delist", "size_stockout", "t14_watch", "pending"] as const) {
      const query = buildProductDailyQueryString({ view, dateUs: "2026-12-29", storeId: "s1", q: "A & B" });
      expect(Object.fromEntries(new URLSearchParams(query))).toEqual({ view, dateUs: "2026-12-29", storeId: "s1", q: "A & B" });
    }
  });

  test("returns badge styles for SOP tags and traffic job statuses", () => {
    expect(getSopBadgeClass("t14_delist")).toContain("rose");
    expect(getSopBadgeClass("t7_rescue")).toContain("amber");
    expect(getSopBadgeClass("potential")).toContain("emerald");
    expect(getTrafficStatusDisplay("paused_auth").label).toBe("需登录验证");
    expect(getTrafficStatusDisplay("succeeded").label).toBe("已完成");
  });
});
