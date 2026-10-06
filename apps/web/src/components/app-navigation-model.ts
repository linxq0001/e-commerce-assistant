export interface NavigationItem {
  href: string;
  label: string;
  shortLabel: string;
  matches?: (pathname: string, search: string) => boolean;
}

export interface NavigationGroup {
  label: string;
  items: NavigationItem[];
}

export const navigationGroups: NavigationGroup[] = [
  {
    label: "总览",
    items: [{ href: "/", label: "服务总览", shortLabel: "总" }],
  },
  {
    label: "选品",
    items: [
      { href: "/selection", label: "选品评估", shortLabel: "选" },
      { href: "/selections", label: "已入选商品", shortLabel: "入" },
      { href: "/forwarders", label: "货代报价", shortLabel: "货" },
    ],
  },
  {
    label: "商品",
    items: [
      {
        href: "/collection",
        label: "采集工作台",
        shortLabel: "采",
        matches: (pathname, search) =>
          pathname === "/collection" ||
          (pathname.startsWith("/collection/products/") && !isPlatformProductEditPage(pathname, search)),
      },
      { href: "/shared-products", label: "共享商品池", shortLabel: "享" },
    ],
  },
  {
    label: "发布",
    items: [
      { href: "/publishing", label: "发布调度台", shortLabel: "发" },
      { href: "/publishing/history", label: "发布历史", shortLabel: "历" },
      {
        href: "/publishing/drafts",
        label: "发布草稿",
        shortLabel: "稿",
        matches: (pathname, search) =>
          pathname === "/publishing/drafts" || pathname === "/publishing/platform-products" || isPlatformProductEditPage(pathname, search),
      },
      { href: "/stores", label: "店铺管理", shortLabel: "店" },
      { href: "/maintenance/cn46", label: "补齐 CN46", shortLabel: "码" },
      { href: "/settings", label: "应用设置", shortLabel: "设" },
    ],
  },
  {
    label: "结算",
    items: [{
      href: "/orders",
      label: "订单收益",
      shortLabel: "收",
      matches: (pathname) => pathname === "/orders" || pathname.startsWith("/orders/"),
    }],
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
