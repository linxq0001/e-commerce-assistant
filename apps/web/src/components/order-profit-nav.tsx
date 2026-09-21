"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const items = [
  { href: "/orders", label: "概览" },
  { href: "/orders/official-orders", label: "官方订单" },
  { href: "/orders/receipts", label: "货代收货" },
  { href: "/orders/invalid", label: "无效订单" },
  { href: "/orders/imports", label: "导入文件" },
];

export function OrderProfitNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="订单收益分页" className="flex flex-wrap gap-2">
      {items.map((item) => {
        const active = pathname === item.href;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "inline-flex min-h-9 items-center rounded-md border px-3 text-sm font-medium transition-colors",
              active
                ? "border-stone-900 bg-stone-900 text-stone-50"
                : "border-stone-300 bg-white/70 text-stone-700 hover:bg-white",
            )}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
