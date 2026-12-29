"use client";

import { DomainSubnav } from "@/components/navigation/domain-subnav";
import type { NavigationSubItem } from "@/components/app-navigation-model";

const items: readonly NavigationSubItem[] = [
  { href: "/orders", label: "概览" },
  { href: "/orders/official-orders", label: "官方订单" },
  { href: "/orders/returns", label: "售后退货" },
  { href: "/orders/receipts", label: "货代收货" },
  { href: "/orders/invalid", label: "无效订单" },
  { href: "/orders/imports", label: "导入文件" },
];

export function OrderProfitNav() {
  return <DomainSubnav ariaLabel="订单收益分页" items={items} />;
}
