import { describe, expect, test } from "vitest";
import {
  isNavigationItemActive,
  isNavigationSubItemActive,
  navigationGroups,
  operationReportsTabs,
  publishingCenterTabs,
  quickJumpTargets,
  resolveNavigationBreadcrumb,
  selectionCenterTabs,
} from "../../src/components/app-navigation-model.js";

describe("app navigation model", () => {
  test("organizes workspaces into 5 business groups including 运营报表", () => {
    expect(navigationGroups.map((group) => group.label)).toEqual([
      "工作台",
      "选品与采集",
      "发布与履约",
      "运营报表",
      "基础与系统",
    ]);

    const hrefs = navigationGroups.flatMap((group) =>
      group.items.map((item) => item.href),
    );
    expect(hrefs).toEqual([
      "/",
      "/selection",
      "/collection",
      "/shared-products",
      "/publishing/drafts",
      "/orders",
      "/logistics",
      "/reports/order-summary",
      "/stores",
      "/forwarders",
      "/control-plane",
      "/settings",
    ]);
    expect(hrefs).not.toContain("/maintenance/cn46");
    expect(operationReportsTabs.map((tab) => tab.href)).toEqual([
      "/reports/order-summary",
      "/reports/product-daily",
    ]);
  });

  test("选品中心 matches all 4 selection sub-routes and keeps default entry at /selection", () => {
    const selectionCenter = navigationGroups
      .flatMap((group) => group.items)
      .find((entry) => entry.label === "选品中心")!;

    expect(selectionCenter.href).toBe("/selection");
    expect(selectionCenterTabs.map((tab) => tab.href)).toEqual([
      "/selection",
      "/selections",
      "/selection-radar",
      "/selection/auto",
    ]);

    for (const path of ["/selection-radar", "/selection", "/selection/auto", "/selections"]) {
      expect(isNavigationItemActive(selectionCenter, path)).toBe(true);
    }
    expect(isNavigationItemActive(selectionCenter, "/collection")).toBe(false);
  });

  test("商品发布 matches drafts, platform-products, publishing tasks, history, and claimed edits", () => {
    const publishingItem = navigationGroups
      .flatMap((group) => group.items)
      .find((entry) => entry.label === "商品发布")!;
    const [draftsTab, managementTab] = publishingCenterTabs;

    expect(publishingItem.href).toBe("/publishing/drafts");
    expect(isNavigationItemActive(publishingItem, "/publishing/drafts")).toBe(true);
    expect(isNavigationItemActive(publishingItem, "/publishing/drafts/draft-123")).toBe(true);
    expect(isNavigationItemActive(publishingItem, "/publishing/platform-products")).toBe(true);
    expect(isNavigationItemActive(publishingItem, "/publishing")).toBe(true);
    expect(isNavigationItemActive(publishingItem, "/publishing/history")).toBe(true);

    expect(isNavigationSubItemActive(draftsTab!, "/publishing/drafts/draft-123")).toBe(true);
    expect(isNavigationSubItemActive(draftsTab!, "/publishing/platform-products")).toBe(true);
    expect(isNavigationSubItemActive(draftsTab!, "/publishing")).toBe(false);

    expect(isNavigationSubItemActive(managementTab!, "/publishing")).toBe(true);
    expect(isNavigationSubItemActive(managementTab!, "/publishing/history")).toBe(true);
    expect(isNavigationSubItemActive(managementTab!, "/publishing/drafts")).toBe(false);
  });

  test("marks plain collection product details as collection and claimed product edits as publishing", () => {
    const items = navigationGroups.flatMap((group) => group.items);
    const collection = items.find((item) => item.href === "/collection")!;
    const publishing = items.find((item) => item.label === "商品发布")!;
    const pathname = "/collection/products/1688-123";
    const claimedSearch = "platformProductId=pp-shein-1&platform=shein-us-marketplace";

    expect(isNavigationItemActive(collection, pathname)).toBe(true);
    expect(isNavigationItemActive(publishing, pathname)).toBe(false);
    expect(isNavigationItemActive(publishing, pathname, "platformProductId=")).toBe(false);

    expect(isNavigationItemActive(publishing, pathname, claimedSearch)).toBe(true);
    expect(isNavigationItemActive(collection, pathname, claimedSearch)).toBe(false);
  });

  test("resolves breadcrumb accurately for primary and sub-tab routes", () => {
    expect(resolveNavigationBreadcrumb("/")).toEqual({
      groupLabel: "工作台",
      itemLabel: "运营概览",
      itemHref: "/",
    });
    expect(resolveNavigationBreadcrumb("/selection/auto")).toEqual({
      groupLabel: "选品与采集",
      itemLabel: "选品中心",
      itemHref: "/selection",
      subLabel: "自动选品",
    });
    expect(resolveNavigationBreadcrumb("/publishing/history")).toEqual({
      groupLabel: "发布与履约",
      itemLabel: "商品发布",
      itemHref: "/publishing/drafts",
      subLabel: "发布管理",
    });
    expect(resolveNavigationBreadcrumb("/reports/product-daily")).toEqual({
      groupLabel: "运营报表",
      itemLabel: "运营报表",
      itemHref: "/reports/order-summary",
      subLabel: "商品每日监控",
    });
  });

  test("exposes all sub-views inside quickJumpTargets for Cmd+K search", () => {
    const targetHrefs = quickJumpTargets.map((item) => item.href);
    expect(targetHrefs).toContain("/selection-radar");
    expect(targetHrefs).toContain("/selection");
    expect(targetHrefs).toContain("/selection/auto");
    expect(targetHrefs).toContain("/selections");
    expect(targetHrefs).toContain("/publishing/drafts");
    expect(targetHrefs).toContain("/publishing");
    expect(targetHrefs).toContain("/reports/order-summary");
    expect(targetHrefs).toContain("/reports/product-daily");
  });
});
