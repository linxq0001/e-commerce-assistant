"use client";

import Link, { useLinkStatus } from "next/link";
import { useEffect } from "react";
import {
  isNavigationItemActive,
  navigationGroups,
  type NavigationItem,
} from "@/components/app-navigation-model";
import { NavIcon } from "@/components/navigation/nav-icons";
import { notifyNavigationPending } from "@/components/route-transition-bar";

export function BrandLink({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Link
      href="/"
      {...(onNavigate ? { onClick: onNavigate } : {})}
      className="group flex items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
    >
      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-[var(--accent-primary)] text-xs font-bold text-white shadow-sm transition-transform group-active:scale-95">
        商
      </span>
      <span className="truncate text-[15px] font-semibold tracking-tight text-white">电商商品助手</span>
    </Link>
  );
}

export function NavigationGroups({
  idPrefix,
  pathname,
  search,
  collapsed = false,
  onNavigate,
}: {
  idPrefix: string;
  pathname: string;
  search: string;
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  return (
    <div className="space-y-3">
      {navigationGroups.map((group) => (
        <section key={group.label} aria-labelledby={`${idPrefix}-navigation-${group.label}`}>
          {collapsed ? (
            <div className="mx-2 mb-1.5 border-t border-[var(--border-default)] first:hidden" aria-hidden="true" />
          ) : (
            <h2
              id={`${idPrefix}-navigation-${group.label}`}
              className="mb-1 px-2.5 text-[13px] font-semibold tracking-wide text-[var(--text-muted)]"
            >
              {group.label}
            </h2>
          )}
          <div className="space-y-0.5">
            {group.items.map((item) => (
              <NavigationLink
                key={item.href}
                item={item}
                active={isNavigationItemActive(item, pathname, search)}
                collapsed={collapsed}
                {...(onNavigate ? { onNavigate } : {})}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function NavigationLink({
  item,
  active,
  collapsed = false,
  onNavigate,
}: {
  item: NavigationItem;
  active: boolean;
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={item.href}
      prefetch={false}
      title={collapsed ? item.label : undefined}
      {...(active ? { "aria-current": "page" as const } : {})}
      {...(onNavigate ? { onClick: onNavigate } : {})}
      className={`group flex h-9.5 items-center rounded-md text-[15px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)] ${
        collapsed ? "justify-center px-0" : "justify-between px-3"
      } ${
        active
          ? "bg-[var(--bg-surface)] font-semibold text-[var(--text-primary)] shadow-[var(--shadow-nav-active)]"
          : "font-medium text-[var(--text-secondary)] hover:bg-black/[0.05] hover:text-[var(--text-primary)]"
      }`}
    >
      <span className="flex min-w-0 items-center gap-3">
        <NavIcon
          name={item.icon}
          className={`size-[18px] shrink-0 ${
            active
              ? "text-[var(--accent-primary)]"
              : "text-[var(--text-muted)] group-hover:text-[var(--text-primary)]"
          }`}
        />
        {!collapsed ? <span className="truncate">{item.label}</span> : <span className="sr-only">{item.label}</span>}
      </span>
      <NavigationLinkStatus active={active && !collapsed} />
    </Link>
  );
}

function NavigationLinkStatus({ active }: { active: boolean }) {
  const { pending } = useLinkStatus();
  useEffect(() => {
    if (!pending) return;
    notifyNavigationPending(1);
    return () => notifyNavigationPending(-1);
  }, [pending]);

  if (pending) {
    return (
      <span role="status" className="shrink-0">
        <span className="size-3 rounded-full border border-current border-r-transparent motion-safe:animate-spin block" aria-hidden="true" />
        <span className="sr-only">正在打开工作区</span>
      </span>
    );
  }
  return active
    ? <span className="size-1.5 shrink-0 rounded-full bg-[var(--accent-primary)]" aria-hidden="true" />
    : null;
}
