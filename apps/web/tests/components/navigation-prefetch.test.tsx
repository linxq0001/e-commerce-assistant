import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

const renderedLinks = vi.hoisted(() => [] as Array<{ href: string; prefetch: boolean | undefined }>);
const linkStatus = vi.hoisted(() => ({ pending: false }));

vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    useLinkStatus: () => linkStatus,
    default: ({
      children,
      href,
      prefetch,
      ...props
    }: {
      children: ReactNode;
      href: string;
      prefetch?: boolean;
    }) => {
      renderedLinks.push({ href, prefetch });
      return createElement("a", { href, ...props }, children);
    },
  };
});

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

import { QueryProvider } from "../../src/components/providers/query-provider.js";
import { AppNavigation } from "../../src/components/app-navigation.js";
import {
  PublishingCenterSubnav,
  SelectionCenterSubnav,
} from "../../src/components/navigation/domain-subnav.js";
import { OrderProfitNav } from "../../src/components/order-profit-nav.js";

describe("navigation prefetch", () => {
  beforeEach(() => {
    renderedLinks.length = 0;
    linkStatus.pending = false;
  });

  test("does not prefetch every module from the global navigation", () => {
    renderToStaticMarkup(
      <QueryProvider>
        <AppNavigation />
      </QueryProvider>,
    );

    const moduleLinks = renderedLinks.filter(({ href }) => href !== "/");
    expect(moduleLinks.length).toBeGreaterThan(0);
    expect(moduleLinks.every(({ prefetch }) => prefetch === false)).toBe(true);
  });

  test("does not prefetch selection center or publishing center domain subnav tabs", () => {
    renderToStaticMarkup(
      <>
        <SelectionCenterSubnav />
        <PublishingCenterSubnav />
      </>,
    );

    expect(renderedLinks.map(({ href }) => href)).toEqual([
      "/selection",
      "/selections",
      "/shoe-performance",
      "/selection-radar",
      "/selection/auto",
      "/publishing/drafts",
      "/publishing",
    ]);
    expect(renderedLinks.every(({ prefetch }) => prefetch === false)).toBe(true);
  });

  test("does not prefetch all order report tabs", () => {
    renderToStaticMarkup(<OrderProfitNav />);

    expect(renderedLinks.map(({ href }) => href)).toEqual([
      "/orders",
      "/orders/official-orders",
      "/orders/returns",
      "/orders/receipts",
      "/orders/invalid",
      "/orders/imports",
    ]);
    expect(renderedLinks.every(({ prefetch }) => prefetch === false)).toBe(true);
  });

  test("shows navigation feedback while the destination is loading", () => {
    linkStatus.pending = true;
    expect(
      renderToStaticMarkup(
        <QueryProvider>
          <AppNavigation />
        </QueryProvider>,
      ),
    ).toContain("正在打开工作区");
  });
});
