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

export function BrandLink({
  collapsed = false,
  onNavigate,
}: {
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href="/"
      {...(onNavigate ? { onClick: onNavigate } : {})}
      title={collapsed ? "电商商品助手" : undefined}
      className="group flex min-w-0 items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)]"
    >
      <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-[var(--accent-primary)] text-xs font-bold text-white shadow-xs transition-transform group-active:scale-95">
        商
      </span>
      {!collapsed ? (
        <div className="min-w-0 leading-tight">
          <span className="block truncate text-sm font-semibold tracking-tight text-[var(--text-primary)]">
            电商商品助手
          </span>
        </div>
      ) : null}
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
    <div className="space-y-4">
      {navigationGroups.map((group, groupIndex) => (
        <section key={group.label} aria-labelledby={`${idPrefix}-navigation-${group.label}`}>
          {collapsed ? (
            groupIndex > 0 ? (
              <div className="mx-2 mb-2 border-t border-[var(--border-default)]" aria-hidden="true" />
            ) : null
          ) : (
            <h2
              id={`${idPrefix}-navigation-${group.label}`}
              className="mb-1.5 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-subtle)]"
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
      className={`group relative flex h-9 items-center rounded-lg text-[14px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)] ${
        collapsed ? "justify-center px-0" : "justify-between px-2.5"
      } ${
        active
          ? "bg-[var(--accent-brand-soft)] font-semibold text-[var(--accent-primary)] shadow-[var(--shadow-nav-active)]"
          : "font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
      }`}
    >
      {active && !collapsed ? (
        <span
          className="absolute inset-y-1.5 left-0 w-[3px] rounded-r-full bg-[var(--accent-primary)]"
          aria-hidden="true"
        />
      ) : null}
      <span className="flex min-w-0 items-center gap-2.5">
        <NavIcon
          name={item.icon}
          className={`size-[16px] shrink-0 transition-colors ${
            active
              ? "text-[var(--accent-primary)]"
              : "text-[var(--text-muted)] group-hover:text-[var(--text-primary)]"
          }`}
        />
        {!collapsed ? <span className="truncate">{item.label}</span> : <span className="sr-only">{item.label}</span>}
      </span>
      <NavigationLinkStatus />
    </Link>
  );
}

function NavigationLinkStatus() {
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
      <span className="sr-only">正在打开工作区</span>
    </span>
  );
}
