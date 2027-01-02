export type NavigationIconName =
  | "overview"
  | "selection"
  | "collect"
  | "pool"
  | "publishing"
  | "marketing"
  | "orders"
  | "reports"
  | "orderDetails"
  | "analytics"
  | "productDaily"
  | "operationsTools"
  | "logistics"
  | "store"
  | "forwarder"
  | "controlPlane"
  | "settings";

export interface NavigationSubItem {
  href: string;
  label: string;
  matches?: (pathname: string, search: string) => boolean;
}

export interface NavigationItem {
  href: string;
  label: string;
  shortLabel: string;
  icon: NavigationIconName;
  keywords?: string;
  matches?: (pathname: string, search: string) => boolean;
  subItems?: readonly NavigationSubItem[];
}

export interface NavigationGroup {
  label: string;
  items: NavigationItem[];
}

export interface NavigationBreadcrumb {
  groupLabel: string;
  itemLabel: string;
  itemHref: string;
  subLabel?: string;
}

export interface QuickJumpTarget {
  href: string;
  label: string;
  groupLabel: string;
  parentLabel?: string;
  icon: NavigationIconName;
  keywords?: string;
}

export const selectionCenterTabs: readonly NavigationSubItem[] = [
  { href: "/selection", label: "选品评估" },
  { href: "/selections", label: "已入选商品" },
  { href: "/shoe-performance", label: "经营复盘" },
  { href: "/selection-radar", label: "商机雷达" },
  { href: "/selection/auto", label: "自动选品" },
];

export const publishingCenterTabs: readonly NavigationSubItem[] = [
  {
    href: "/publishing/drafts",
    label: "发布草稿",
    matches: (pathname, search) =>
      pathname === "/publishing/drafts" ||
      pathname.startsWith("/publishing/drafts/") ||
      pathname === "/publishing/platform-products" ||
      isPlatformProductEditPage(pathname, search),
  },
  {
    href: "/publishing",
    label: "发布管理",
    matches: (pathname) => pathname === "/publishing" || pathname === "/publishing/history",
  },
];

export const navigationGroups: NavigationGroup[] = [
  {
    label: "工作台",
    items: [{ href: "/", label: "运营概览", shortLabel: "总", icon: "overview" }],
  },
  {
    label: "选品与采集",
    items: [
      {
        href: "/selection",
        label: "选品中心",
        shortLabel: "选",
        icon: "selection",
        subItems: selectionCenterTabs,
        matches: (pathname) =>
          pathname === "/selection" ||
          pathname === "/selections" ||
          pathname === "/selection-radar" ||
          pathname === "/shoe-performance" ||
          pathname === "/selection/auto",
      },
      {
        href: "/collection",
        label: "采集工作台",
        shortLabel: "采",
        icon: "collect",
        matches: (pathname, search) =>
          pathname === "/collection" ||
          (pathname.startsWith("/collection/products/") && !isPlatformProductEditPage(pathname, search)),
      },
      { href: "/shared-products", label: "共享商品池", shortLabel: "享", icon: "pool" },
    ],
  },
  {
    label: "发布与履约",
    items: [
      {
        href: "/publishing/drafts",
        label: "商品发布",
        shortLabel: "发",
        icon: "publishing",
        subItems: publishingCenterTabs,
        matches: (pathname, search) =>
          pathname === "/publishing" ||
          pathname.startsWith("/publishing/") ||
          isPlatformProductEditPage(pathname, search),
      },
      {
        href: "/marketing",
        label: "营销活动",
        shortLabel: "营",
        icon: "marketing",
        keywords: "营销活动 限时折扣 SHEIN 巡检 续期 优惠券 提案 审批",
        matches: (pathname) => pathname === "/marketing" || pathname.startsWith("/marketing/"),
      },
      {
        href: "/orders",
        label: "订单收益",
        shortLabel: "收",
        icon: "orders",
        matches: (pathname) => pathname === "/orders" || pathname.startsWith("/orders/"),
      },
      { href: "/logistics", label: "采购物流", shortLabel: "运", icon: "logistics" },
    ],
  },
  {
    label: "运营报表",
    items: [
      {
        href: "/reports/order-summary",
        label: "订单汇总",
        shortLabel: "汇",
        icon: "orderDetails",
        keywords: "运营报表 订单汇总 订单明细 售后 导出 CSV",
        matches: (pathname) =>
          pathname === "/reports" ||
          pathname === "/reports/order-summary" ||
          pathname.startsWith("/reports/order-summary/"),
      },
      {
        href: "/reports/analytics",
        label: "运营分析",
        shortLabel: "析",
        icon: "analytics",
        keywords: "运营报表 运营分析 日销趋势 伪爆款 负毛利 跨店扩品 退货归因 毛利",
        matches: (pathname) =>
          pathname === "/reports/analytics" || pathname.startsWith("/reports/analytics/"),
      },
      {
        href: "/reports/product-daily",
        label: "商品每日监控",
        shortLabel: "监",
        icon: "productDaily",
        keywords: "运营报表 商品每日监控 14天动销 T+7 T+14 汰换 断码 流量",
        matches: (pathname) =>
          pathname === "/reports/product-daily" || pathname.startsWith("/reports/product-daily/"),
      },
      {
        href: "/reports/operations-tools",
        label: "运营工具",
        shortLabel: "具",
        icon: "operationsTools",
        keywords: "运营报表 运营工具 批量下架 上架 修改库存 修改标题 修改价格 多店批量",
        matches: (pathname) =>
          pathname === "/reports/operations-tools" || pathname.startsWith("/reports/operations-tools/"),
      },
    ],
  },
  {
    label: "基础与系统",
    items: [
      { href: "/stores", label: "店铺管理", shortLabel: "店", icon: "store" },
      { href: "/forwarders", label: "货代报价", shortLabel: "货", icon: "forwarder" },
      { href: "/control-plane", label: "任务控制面", shortLabel: "控", icon: "controlPlane" },
      { href: "/settings", label: "应用设置", shortLabel: "设", icon: "settings" },
    ],
  },
];

export const quickJumpTargets: QuickJumpTarget[] = navigationGroups.flatMap((group) =>
  group.items.flatMap((item) => {
    if (item.subItems && item.subItems.length > 0) {
      return item.subItems.map((sub) => ({
        href: sub.href,
        label: sub.label,
        groupLabel: `${group.label} · ${item.label}`,
        parentLabel: item.label,
        icon: item.icon,
        keywords:
          sub.href === "/reports/product-daily"
            ? `${item.label} ${sub.label} 14天动销 T+7 T+14 汰换 断码 流量`
            : `${item.label} ${sub.label}`,
      }));
    }
    return [{
      href: item.href,
      label: item.label,
      groupLabel: group.label,
      icon: item.icon,
      ...(item.keywords ? { keywords: item.keywords } : {}),
    }];
  }),
);

export function isNavigationSubItemActive(
  sub: NavigationSubItem,
  pathname: string,
  search = "",
): boolean {
  return sub.matches ? sub.matches(pathname, search) : pathname === sub.href;
}

export function isNavigationItemActive(
  item: NavigationItem,
  pathname: string,
  search = "",
): boolean {
  return item.matches ? item.matches(pathname, search) : pathname === item.href;
}

export function resolveNavigationBreadcrumb(
  pathname: string,
  search = "",
): NavigationBreadcrumb {
  for (const group of navigationGroups) {
    for (const item of group.items) {
      if (!isNavigationItemActive(item, pathname, search)) continue;
      const activeSub = item.subItems?.find((sub) => isNavigationSubItemActive(sub, pathname, search));
      return {
        groupLabel: group.label,
        itemLabel: item.label,
        itemHref: item.href,
        ...(activeSub ? { subLabel: activeSub.label } : {}),
      };
    }
  }
  return {
    groupLabel: "工作台",
    itemLabel: "运营概览",
    itemHref: "/",
  };
}

function isPlatformProductEditPage(pathname: string, search: string): boolean {
  if (!pathname.startsWith("/collection/products/")) return false;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return (params.get("platformProductId") ?? "") !== "";
}
