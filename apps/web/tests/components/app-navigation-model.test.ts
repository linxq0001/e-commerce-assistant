import { describe, expect, test } from "vitest";
import {
  isNavigationItemActive,
  navigationGroups,
} from "../../src/components/app-navigation-model.js";

describe("app navigation model", () => {
  test("exposes every top-level workspace in one navigation", () => {
    const hrefs = navigationGroups.flatMap((group) =>
      group.items.map((item) => item.href),
    );

    expect(hrefs).toEqual([
      "/",
      "/selection",
      "/selections",
      "/forwarders",
      "/collection",
      "/shared-products",
    "/publishing",
    "/publishing/history",
      "/publishing/drafts",
      "/stores",
      "/maintenance/cn46",
      "/settings",
      "/orders",
    ]);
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

  test("does not confuse similarly named routes", () => {
    const items = navigationGroups.flatMap((group) => group.items);
    const selection = items.find((item) => item.href === "/selection");
    const publishing = items.find((item) => item.href === "/publishing");

    expect(isNavigationItemActive(selection!, "/selections")).toBe(false);
    expect(isNavigationItemActive(publishing!, "/publishing/platform-products")).toBe(false);
  });
});
