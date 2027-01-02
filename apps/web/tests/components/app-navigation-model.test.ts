import { describe, expect, test } from "vitest";
import {
  isNavigationItemActive,
  isNavigationSubItemActive,
  navigationGroups,
  publishingCenterTabs,
  quickJumpTargets,
  resolveNavigationBreadcrumb,
  selectionCenterTabs,
} from "../../src/components/app-navigation-model.js";

describe("app navigation model", () => {
  test("organizes workspaces into 5 business groups with 3 independent report items", () => {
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
      "/marketing",
      "/orders",
      "/logistics",
      "/reports/order-summary",
      "/reports/analytics",
      "/reports/product-daily",
      "/reports/operations-tools",
      "/stores",
      "/forwarders",
      "/control-plane",
      "/settings",
    ]);
    expect(hrefs).not.toContain("/maintenance/cn46");
  });

  test("运营报表 exposes independent 订单汇总, 运营分析, and 商品每日监控 sidebar items with distinct icons", () => {
    const reportsGroup = navigationGroups.find((group) => group.label === "运营报表")!;
    expect(reportsGroup.items.map((item) => ({
      href: item.href,
      label: item.label,
      icon: item.icon,
    }))).toEqual([
      { href: "/reports/order-summary", label: "订单汇总", icon: "orderDetails" },
      { href: "/reports/analytics", label: "运营分析", icon: "analytics" },
      { href: "/reports/product-daily", label: "商品每日监控", icon: "productDaily" },
      { href: "/reports/operations-tools", label: "运营工具", icon: "operationsTools" },
    ]);

    const [orderDetailsItem, analyticsItem, productDailyItem, operationsToolsItem] = reportsGroup.items;
    expect(orderDetailsItem?.shortLabel).toBe("汇");
    expect(orderDetailsItem?.subItems).toBeUndefined();
    expect(isNavigationItemActive(orderDetailsItem!, "/reports")).toBe(true);
    expect(isNavigationItemActive(orderDetailsItem!, "/reports/order-summary")).toBe(true);
    expect(isNavigationItemActive(orderDetailsItem!, "/reports/analytics")).toBe(false);
    expect(isNavigationItemActive(orderDetailsItem!, "/reports/product-daily")).toBe(false);

    expect(isNavigationItemActive(analyticsItem!, "/reports/analytics")).toBe(true);
    expect(isNavigationItemActive(analyticsItem!, "/reports/order-summary")).toBe(false);
    expect(isNavigationItemActive(analyticsItem!, "/reports")).toBe(false);
    expect(isNavigationItemActive(analyticsItem!, "/reports/product-daily")).toBe(false);

    expect(isNavigationItemActive(productDailyItem!, "/reports/product-daily")).toBe(true);
    expect(isNavigationItemActive(productDailyItem!, "/reports/order-summary")).toBe(false);
    expect(isNavigationItemActive(productDailyItem!, "/reports/analytics")).toBe(false);
    expect(isNavigationItemActive(productDailyItem!, "/reports")).toBe(false);
    expect(isNavigationItemActive(productDailyItem!, "/reports/operations-tools")).toBe(false);

    expect(isNavigationItemActive(operationsToolsItem!, "/reports/operations-tools")).toBe(true);
    expect(isNavigationItemActive(operationsToolsItem!, "/reports/product-daily")).toBe(false);
    expect(operationsToolsItem?.shortLabel).toBe("具");
  });

  test("选品中心 matches all 4 selection sub-routes and keeps default entry at /selection", () => {
    const selectionCenter = navigationGroups
      .flatMap((group) => group.items)
      .find((entry) => entry.label === "选品中心")!;

    expect(selectionCenter.href).toBe("/selection");
    expect(selectionCenterTabs.map((tab) => tab.href)).toEqual([
      "/selection",
      "/selections",
      "/shoe-performance",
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
    expect(resolveNavigationBreadcrumb("/marketing")).toEqual({
      groupLabel: "发布与履约",
      itemLabel: "营销活动",
      itemHref: "/marketing",
    });
    expect(resolveNavigationBreadcrumb("/reports")).toEqual({
      groupLabel: "运营报表",
      itemLabel: "订单汇总",
      itemHref: "/reports/order-summary",
    });
    expect(resolveNavigationBreadcrumb("/reports/order-summary")).toEqual({
      groupLabel: "运营报表",
      itemLabel: "订单汇总",
      itemHref: "/reports/order-summary",
    });
    expect(resolveNavigationBreadcrumb("/reports/analytics")).toEqual({
      groupLabel: "运营报表",
      itemLabel: "运营分析",
      itemHref: "/reports/analytics",
    });
    expect(resolveNavigationBreadcrumb("/reports/product-daily")).toEqual({
      groupLabel: "运营报表",
      itemLabel: "商品每日监控",
      itemHref: "/reports/product-daily",
    });
    expect(resolveNavigationBreadcrumb("/reports/operations-tools")).toEqual({
      groupLabel: "运营报表",
      itemLabel: "运营工具",
      itemHref: "/reports/operations-tools",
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
    expect(targetHrefs).toContain("/marketing");
    expect(targetHrefs).toContain("/reports/order-summary");
    expect(targetHrefs).toContain("/reports/analytics");
    expect(targetHrefs).toContain("/reports/product-daily");
    expect(targetHrefs).toContain("/reports/operations-tools");

    const orderDetailsTarget = quickJumpTargets.find(
      (item) => item.href === "/reports/order-summary",
    );
    const analyticsTarget = quickJumpTargets.find(
      (item) => item.href === "/reports/analytics",
    );
    const productDailyTarget = quickJumpTargets.find(
      (item) => item.href === "/reports/product-daily",
    );
    expect(orderDetailsTarget).toMatchObject({
      label: "订单汇总",
      groupLabel: "运营报表",
      icon: "orderDetails",
    });
    expect(orderDetailsTarget?.keywords).toContain("订单明细");
    expect(analyticsTarget).toMatchObject({
      label: "运营分析",
      groupLabel: "运营报表",
      icon: "analytics",
    });
    expect(analyticsTarget?.keywords).toContain("伪爆款");
    expect(productDailyTarget).toMatchObject({
      label: "商品每日监控",
      groupLabel: "运营报表",
      icon: "productDaily",
    });
    expect(productDailyTarget?.keywords).toContain("14天动销");
    const operationsToolsTarget = quickJumpTargets.find(
      (item) => item.href === "/reports/operations-tools",
    );
    expect(operationsToolsTarget).toMatchObject({
      label: "运营工具",
      groupLabel: "运营报表",
      icon: "operationsTools",
    });
    expect(operationsToolsTarget?.keywords).toContain("批量下架");
  });
});
