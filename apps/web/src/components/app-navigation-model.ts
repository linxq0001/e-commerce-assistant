export type NavigationIconName =
  | "overview"
  | "evaluate"
  | "selected"
  | "forwarder"
  | "collect"
  | "pool"
  | "draft"
  | "dispatch"
  | "store"
  | "orders"
  | "logistics"
  | "maintenance"
  | "settings";

export interface NavigationItem {
  href: string;
  label: string;
  shortLabel: string;
  icon: NavigationIconName;
  matches?: (pathname: string, search: string) => boolean;
}

export interface NavigationGroup {
  label: string;
  items: NavigationItem[];
}

export const navigationGroups: NavigationGroup[] = [
  {
    label: "总览",
    items: [{ href: "/", label: "运营概览", shortLabel: "总", icon: "overview" }],
  },
  {
    label: "选品与供货",
    items: [
      { href: "/selection-radar", label: "商机选品雷达", shortLabel: "雷", icon: "evaluate" },
      { href: "/selection", label: "选品评估", shortLabel: "选", icon: "evaluate" },
      { href: "/selection/auto", label: "自动选品", shortLabel: "智", icon: "evaluate" },
      { href: "/selections", label: "已入选商品", shortLabel: "入", icon: "selected" },
      { href: "/forwarders", label: "货代报价", shortLabel: "货", icon: "forwarder" },
    ],
  },
  {
    label: "采集与商品池",
    items: [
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
    label: "发布与店铺",
    items: [
      {
        href: "/publishing/drafts",
        label: "发布草稿",
        shortLabel: "稿",
        icon: "draft",
        matches: (pathname, search) =>
          pathname === "/publishing/drafts" ||
          pathname.startsWith("/publishing/drafts/") ||
          pathname === "/publishing/platform-products" ||
          isPlatformProductEditPage(pathname, search),
      },
      { href: "/publishing", label: "发布管理", shortLabel: "发", icon: "dispatch",
        matches: (path) => path === "/publishing" || path === "/publishing/history" },
      { href: "/stores", label: "店铺管理", shortLabel: "店", icon: "store" },
    ],
  },
  {
    label: "售后与履约",
    items: [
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
    label: "系统",
    items: [
      { href: "/control-plane", label: "任务控制面", shortLabel: "控", icon: "maintenance" },
      { href: "/settings", label: "应用设置", shortLabel: "设", icon: "settings" },
    ],
  },
];

export function isNavigationItemActive(
  item: NavigationItem,
  pathname: string,
  search = "",
): boolean {
  return item.matches ? item.matches(pathname, search) : pathname === item.href;
}

function isPlatformProductEditPage(pathname: string, search: string): boolean {
  if (!pathname.startsWith("/collection/products/")) return false;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return (params.get("platformProductId") ?? "") !== "";
}
