"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import {
  isNavigationSubItemActive,
  publishingCenterTabs,
  selectionCenterTabs,
  type NavigationSubItem,
} from "@/components/app-navigation-model";
import { notifyNavigationPending } from "@/components/route-transition-bar";
import { cn } from "@/lib/utils";

function useLocationSearch(): string {
  return useSyncExternalStore(
    (onStoreChange) => {
      window.addEventListener("popstate", onStoreChange);
      return () => window.removeEventListener("popstate", onStoreChange);
    },
    () => window.location.search,
    () => "",
  );
}

export function DomainSubnav({
  ariaLabel,
  items,
  className,
}: {
  ariaLabel: string;
  items: readonly NavigationSubItem[];
  className?: string;
}) {
  const pathname = usePathname() ?? "";
  const search = useLocationSearch();

  return (
    <nav
      aria-label={ariaLabel}
      className={cn(
        "flex items-center gap-1 overflow-x-auto border-b border-[var(--border-default)]",
        className,
      )}
    >
      {items.map((item) => {
        const active = isNavigationSubItemActive(item, pathname, search);
        return (
          <Link
            key={item.href}
            href={item.href}
            prefetch={false}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative -mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)]",
              active
                ? "border-[var(--accent-primary)] font-semibold text-[var(--accent-primary)]"
                : "border-transparent text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]",
            )}
          >
            <span>{item.label}</span>
            <SubnavLinkStatus />
          </Link>
        );
      })}
    </nav>
  );
}

function SubnavLinkStatus() {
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

export function SelectionCenterSubnav({ className }: { className?: string }) {
  return (
    <DomainSubnav
      ariaLabel="选品中心子导航"
      items={selectionCenterTabs}
      {...(className ? { className } : {})}
    />
  );
}

export function PublishingCenterSubnav({ className }: { className?: string }) {
  return (
    <DomainSubnav
      ariaLabel="商品发布子导航"
      items={publishingCenterTabs}
      {...(className ? { className } : {})}
    />
  );
}
