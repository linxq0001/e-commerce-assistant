import { describe, expect, test } from "vitest";
import {
  isNavigationItemActive,
  navigationGroups,
} from "../../src/components/app-navigation-model.js";

describe("app navigation model", () => {
  test("发布管理同时匹配原调度台和历史地址", () => {
    const item = navigationGroups.flatMap(group => group.items).find(entry => entry.href === "/publishing")!;
    expect(item.label).toBe("发布管理");
    expect(isNavigationItemActive(item, "/publishing")).toBe(true);
    expect(isNavigationItemActive(item, "/publishing/history")).toBe(true);
    expect(isNavigationItemActive(item, "/publishing/drafts")).toBe(false);
  });

  test("exposes every top-level workspace in one navigation", () => {
    const hrefs = navigationGroups.flatMap((group) =>
      group.items.map((item) => item.href),
    );

    expect(hrefs).toEqual([
      "/",
      "/selection-radar",
      "/selection",
      "/selection/auto",
      "/selections",
      "/forwarders",
      "/collection",
      "/shared-products",
      "/publishing/drafts",
      "/publishing",
      "/stores",
      "/orders",
      "/logistics",
      "/control-plane",
      "/settings",
    ]);
    expect(hrefs).not.toContain("/maintenance/cn46");
  });

  test("marks plain collection product details as part of the collection workspace", () => {
    const collection = navigationGroups
      .flatMap((group) => group.items)
      .find((item) => item.href === "/collection");

    expect(collection).toBeDefined();
    expect(isNavigationItemActive(collection!, "/collection/products/1688-123")).toBe(true);
    expect(isNavigationItemActive(collection!, "/shared-products")).toBe(false);
  });

  test("treats a claimed platform product edit as publishing drafts", () => {
    const items = navigationGroups.flatMap((group) => group.items);
    const collection = items.find((item) => item.href === "/collection");
    const platformPool = items.find((item) => item.href === "/publishing/drafts");
    const pathname = "/collection/products/1688-123";
    const search = "platformProductId=pp-shein-1&platform=shein-us-marketplace";

    expect(platformPool).toBeDefined();
    expect(isNavigationItemActive(platformPool!, pathname, search)).toBe(true);
    expect(isNavigationItemActive(collection!, pathname, search)).toBe(false);
  });

  test("keeps a plain product detail out of publishing drafts", () => {
    const platformPool = navigationGroups
      .flatMap((group) => group.items)
      .find((item) => item.href === "/publishing/drafts");

    expect(platformPool).toBeDefined();
    expect(isNavigationItemActive(platformPool!, "/collection/products/1688-123")).toBe(false);
    expect(isNavigationItemActive(platformPool!, "/collection/products/1688-123", "platformProductId=")).toBe(false);
  });

  test("marks draft detail edit routes under publishing drafts", () => {
    const draftItem = navigationGroups
      .flatMap((group) => group.items)
      .find((item) => item.href === "/publishing/drafts");

    expect(draftItem).toBeDefined();
    expect(isNavigationItemActive(draftItem!, "/publishing/drafts/draft-123")).toBe(true);
  });

  test("does not confuse similarly named routes", () => {
    const items = navigationGroups.flatMap((group) => group.items);
    const selection = items.find((item) => item.href === "/selection");
    const publishing = items.find((item) => item.href === "/publishing");

    expect(isNavigationItemActive(selection!, "/selections")).toBe(false);
    expect(isNavigationItemActive(publishing!, "/publishing/platform-products")).toBe(false);
  });
});
