"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { segmentedGroupClass, segmentedOptionClass } from "@/components/ui/segmented-control";

const items = [
  { href: "/orders", label: "概览" },
  { href: "/orders/official-orders", label: "官方订单" },
  { href: "/orders/returns", label: "售后退货" },
  { href: "/orders/receipts", label: "货代收货" },
  { href: "/orders/invalid", label: "无效订单" },
  { href: "/orders/imports", label: "导入文件" },
];

export function OrderProfitNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="订单收益分页" className={segmentedGroupClass}>
      {items.map((item) => {
        const active = pathname === item.href;
        return (
          <Link
            key={item.href}
            href={item.href}
            prefetch={false}
            aria-current={active ? "page" : undefined}
            className={cn(segmentedOptionClass(active))}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
