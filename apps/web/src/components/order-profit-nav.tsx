"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { notifyNavigationPending } from "@/components/route-transition-bar";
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
            className={cn(segmentedOptionClass(active), "inline-flex items-center gap-1.5")}
          >
            <span>{item.label}</span>
            <OrderTabLinkStatus />
          </Link>
        );
      })}
    </nav>
  );
}

function OrderTabLinkStatus() {
  const { pending } = useLinkStatus();
  useEffect(() => {
    if (!pending) return;
    notifyNavigationPending(1);
    return () => notifyNavigationPending(-1);
  }, [pending]);

  if (!pending) return null;
  return (
    <span role="status" className="shrink-0">
      <span className="block size-3 rounded-full border border-current border-r-transparent motion-safe:animate-spin" aria-hidden="true" />
      <span className="sr-only">正在切换视图</span>
    </span>
  );
}
