"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  isNavigationItemActive,
  navigationGroups,
  type NavigationIconName,
  type NavigationItem,
} from "@/components/app-navigation-model";
import { notifyNavigationPending, RouteTransitionBar } from "@/components/route-transition-bar";

const sidebarStorageKey = "commerce-assistant:sidebar-collapsed";
let memoryCollapsed: boolean | null = null;
const sidebarListeners = new Set<() => void>();

function readSidebarCollapsed(): boolean {
  if (memoryCollapsed !== null) return memoryCollapsed;
  try {
    memoryCollapsed = window.localStorage.getItem(sidebarStorageKey) === "1";
  } catch {
    memoryCollapsed = false;
  }
  return memoryCollapsed;
}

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

function useSidebarCollapsed(): [boolean, () => void] {
  const collapsed = useSyncExternalStore(
    (onStoreChange) => {
      sidebarListeners.add(onStoreChange);
      const handleStorage = (event: StorageEvent) => {
        if (event.key === null || event.key === sidebarStorageKey) {
          memoryCollapsed = event.newValue === "1";
          onStoreChange();
        }
      };
      window.addEventListener("storage", handleStorage);
      return () => {
        sidebarListeners.delete(onStoreChange);
        window.removeEventListener("storage", handleStorage);
      };
    },
    readSidebarCollapsed,
    () => false,
  );

  useEffect(() => {
    document.documentElement.style.setProperty("--app-sidebar-width", collapsed ? "4.5rem" : "15.5rem");
  }, [collapsed]);

  const toggle = () => {
    const next = !readSidebarCollapsed();
    memoryCollapsed = next;
    try {
      window.localStorage.setItem(sidebarStorageKey, next ? "1" : "0");
    } catch {
      // Ignore storage failures and rely on in-memory state.
    }
    for (const listener of sidebarListeners) {
      listener();
    }
  };

  return [collapsed, toggle];
}

export function AppNavigation() {
  const pathname = usePathname();
  const search = useLocationSearch();
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setMenuOpen(false);
        setPaletteOpen((open) => !open);
      } else if (event.key === "Escape") {
        setMenuOpen(false);
        setPaletteOpen(false);
      }
    };
    document.addEventListener("keydown", handleGlobalKeyDown);
    return () => document.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  useEffect(() => {
    if (!menuOpen && !paletteOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [menuOpen, paletteOpen]);

  return (
    <>
      <a
        href="#main-content"
        className="fixed left-3 top-3 z-50 -translate-y-20 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white shadow-md focus:translate-y-0"
      >
        跳到页面内容
      </a>

      <header className="fixed inset-x-0 top-0 z-40 flex h-12 items-center justify-between gap-3 border-b border-[var(--border-topbar)] bg-[var(--bg-topbar)] px-3 text-white sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={collapsed ? "展开侧边栏" : "收起侧边栏"}
            title={collapsed ? "展开侧边栏" : "收起侧边栏"}
            aria-expanded={!collapsed}
            className="hidden h-8 w-8 items-center justify-center rounded-md border border-white/15 bg-[var(--bg-topbar-elevated)] text-white/80 transition-colors hover:border-white/25 hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 xl:inline-flex"
          >
            <CollapseIcon collapsed={collapsed} />
          </button>
          <button
            type="button"
            aria-expanded={menuOpen}
            aria-controls="mobile-navigation"
            onClick={() => {
              setPaletteOpen(false);
              setMenuOpen((open) => !open);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/15 bg-[var(--bg-topbar-elevated)] px-2.5 text-xs font-medium text-white/90 transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 xl:hidden"
          >
            {menuOpen ? "关闭" : "菜单"}
          </button>
          <BrandLink onNavigate={() => setMenuOpen(false)} />
          <span className="hidden rounded border border-white/10 bg-[var(--bg-topbar-elevated)] px-1.5 py-0.5 text-[11px] font-medium text-white/70 sm:inline-flex">
            SHEIN US
          </span>
        </div>

        <button
          type="button"
          onClick={() => {
            setMenuOpen(false);
            setPaletteOpen(true);
          }}
          className="hidden h-8 w-full max-w-md items-center justify-between rounded-md border border-white/12 bg-[var(--bg-topbar-elevated)] px-3 text-xs text-white/60 transition-colors hover:border-white/25 hover:text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 md:flex"
        >
          <span className="flex items-center gap-2 truncate">
            <SearchIcon className="size-3.5 shrink-0 text-white/50" />
            <span className="truncate">搜索工作区、或输入商品货号快速跳转…</span>
          </span>
          <kbd className="rounded border border-white/15 bg-black/25 px-1.5 py-0.5 font-mono text-[10px] text-white/60">
            ⌘K
          </kbd>
        </button>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            aria-label="打开全局快速搜索"
            onClick={() => {
              setMenuOpen(false);
              setPaletteOpen(true);
            }}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-white/12 bg-[var(--bg-topbar-elevated)] text-white/75 hover:bg-white/15 md:hidden"
          >
            <SearchIcon className="size-3.5" />
          </button>
          <Link
            href="/"
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/15 bg-[var(--bg-topbar-elevated)] px-2.5 text-[13px] font-medium text-white/90 transition-colors hover:border-white/30 hover:bg-white/10"
          >
            <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
            <span className="hidden sm:inline">运营驾驶舱</span>
            <span className="sm:hidden">总览</span>
          </Link>
          <Link
            href="/settings"
            prefetch={false}
            title="运行设置与外部服务状态"
            className="hidden h-8 items-center rounded-md px-2.5 text-[13px] font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white sm:inline-flex"
          >
            设置
          </Link>
        </div>
      </header>

      {menuOpen ? (
        <div className="fixed inset-0 z-30 bg-black/35 pt-12 backdrop-blur-[1px] xl:hidden">
          <button
            type="button"
            aria-label="关闭导航"
            className="absolute inset-0 cursor-default"
            onClick={() => setMenuOpen(false)}
          />
          <nav
            id="mobile-navigation"
            aria-label="主导航"
            className="relative max-h-[calc(100dvh-3rem)] overflow-y-auto border-b border-[var(--border-default)] bg-[var(--bg-sidebar)] px-3 py-4 shadow-[var(--shadow-panel)]"
          >
            <NavigationGroups
              idPrefix="mobile"
              pathname={pathname}
              search={search}
              onNavigate={() => setMenuOpen(false)}
            />
          </nav>
        </div>
      ) : null}

      <aside
        className={`fixed bottom-0 left-0 top-12 z-30 hidden flex-col border-r border-[var(--border-default)] bg-[var(--bg-sidebar)] transition-[width] duration-200 xl:flex ${
          collapsed ? "w-[4.5rem]" : "w-[15.5rem]"
        }`}
      >
        <nav aria-label="主导航" className="flex-1 overflow-y-auto px-3 py-3">
          <NavigationGroups
            idPrefix="desktop"
            pathname={pathname}
            search={search}
            collapsed={collapsed}
          />
        </nav>
        <div className="border-t border-[var(--border-default)] px-2.5 py-2.5">
          {collapsed ? (
            <button
              type="button"
              onClick={toggleCollapsed}
              aria-label="展开侧边栏"
              title="展开侧边栏"
              className="mx-auto grid size-8 place-items-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-black/[0.04] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)]"
            >
              <CollapseIcon collapsed />
            </button>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5 text-[11px] leading-4 text-[var(--text-muted)]">
                <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
                <span className="truncate">
                  {process.env.NEXT_PUBLIC_DEPLOYMENT_MODE === "cloud"
                    ? "云端控制面 · Supabase"
                    : "私有部署 · 127.0.0.1"}
                </span>
              </div>
              <button
                type="button"
                onClick={toggleCollapsed}
                aria-label="收起侧边栏"
                title="收起侧边栏"
                className="grid size-7 shrink-0 place-items-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-black/[0.04] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)]"
              >
                <CollapseIcon collapsed={false} />
              </button>
            </div>
          )}
        </div>
      </aside>

      {paletteOpen ? <QuickJumpPalette onClose={() => setPaletteOpen(false)} /> : null}
      <RouteTransitionBar />
    </>
  );
}

function QuickJumpPalette({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const normalized = query.trim().toLowerCase();
  const allItems = navigationGroups.flatMap((group) =>
    group.items.map((item) => ({ ...item, groupLabel: group.label })),
  );
  const matchedItems = normalized
    ? allItems.filter(
        (item) =>
          item.label.toLowerCase().includes(normalized) ||
          item.groupLabel.toLowerCase().includes(normalized) ||
          item.href.toLowerCase().includes(normalized),
      )
    : allItems;

  const trimmed = query.trim();

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="快速跳转工作区或按货号搜索"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-16 backdrop-blur-[1px]"
    >
      <button type="button" aria-label="关闭快速跳转" className="absolute inset-0 cursor-default" onClick={onClose} />
      <div className="relative w-full max-w-lg overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-panel)]">
        <div className="flex items-center gap-2.5 border-b border-[var(--border-default)] px-3.5 py-2.5">
          <SearchIcon className="size-4 shrink-0 text-[var(--text-muted)]" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="输入工作区名称（如 选品、订单、物流）或商品货号…"
            className="h-7 w-full bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-subtle)] focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            ESC
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2">
          {trimmed ? (
            <div className="mb-2 border-b border-[var(--border-default)] pb-2">
              <p className="px-2.5 pb-1 text-[11px] font-medium text-[var(--text-subtle)]">按货号直达</p>
              <Link
                href={`/selections?query=${encodeURIComponent(trimmed)}`}
                prefetch={false}
                onClick={onClose}
                className="flex items-center justify-between rounded-lg px-2.5 py-2 text-xs text-[var(--text-primary)] hover:bg-[var(--accent-brand-soft)] hover:text-[var(--accent-primary)]"
              >
                <span>在「已入选商品」中搜索货号 “{trimmed}”</span>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">/selections</span>
              </Link>
              <Link
                href={`/publishing/history?productCode=${encodeURIComponent(trimmed)}`}
                prefetch={false}
                onClick={onClose}
                className="flex items-center justify-between rounded-lg px-2.5 py-2 text-xs text-[var(--text-primary)] hover:bg-[var(--accent-brand-soft)] hover:text-[var(--accent-primary)]"
              >
                <span>在「发布管理」中搜索货号 “{trimmed}”</span>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">/publishing/history</span>
              </Link>
            </div>
          ) : null}

          <p className="px-2.5 pb-1 text-[11px] font-medium text-[var(--text-subtle)]">
            {trimmed ? `匹配工作区（${matchedItems.length}）` : "全部工作区"}
          </p>
          {matchedItems.length > 0 ? (
            <div className="space-y-0.5">
              {matchedItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  {...(item.href === "/" ? {} : { prefetch: false })}
                  onClick={onClose}
                  className="flex items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
                >
                  <span className="flex items-center gap-2.5">
                    <NavIcon name={item.icon} className="size-4 text-[var(--accent-primary)]" />
                    <span>{item.label}</span>
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">{item.groupLabel}</span>
                </Link>
              ))}
            </div>
          ) : (
            <p className="px-2.5 py-4 text-center text-xs text-[var(--text-muted)]">
              没有匹配的工作区，可直接点击上方按货号直达。
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function BrandLink({ onNavigate }: { onNavigate?: () => void }) {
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

function NavigationGroups({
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

function SearchIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} className={className} aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" />
      <path strokeLinecap="round" d="M10.5 10.5L14 14" />
    </svg>
  );
}

function CollapseIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} className="size-4" aria-hidden="true">
      {collapsed
        ? <path strokeLinecap="round" strokeLinejoin="round" d="M6 4l4 4-4 4M3 3v10" />
        : <path strokeLinecap="round" strokeLinejoin="round" d="M10 4L6 8l4 4M13 3v10" />}
    </svg>
  );
}

function NavIcon({ name, className }: { name: NavigationIconName; className?: string }) {
  const props = {
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className,
    "aria-hidden": true as const,
  };
  switch (name) {
    case "overview":
      return <svg {...props}><rect x="2" y="2" width="5" height="5" rx="1" /><rect x="9" y="2" width="5" height="5" rx="1" /><rect x="2" y="9" width="5" height="5" rx="1" /><rect x="9" y="9" width="5" height="5" rx="1" /></svg>;
    case "evaluate":
      return <svg {...props}><path d="M8 2v12M3 6h10M4.5 11l3.5-3.5L11.5 11" /></svg>;
    case "selected":
      return <svg {...props}><path d="M3 4.5h10M3 8h6M3 11.5h5M10.5 11l1.5 1.5 2.5-3" /></svg>;
    case "forwarder":
      return <svg {...props}><path d="M2 5.5L8 2.5l6 3-6 3-6-3zM2 5.5v5l6 3 6-3v-5" /></svg>;
    case "collect":
      return <svg {...props}><path d="M8 2.5v7m0 0L5.5 7M8 9.5L10.5 7M3 11.5v1.5a1 1 0 001 1h8a1 1 0 001-1v-1.5" /></svg>;
    case "pool":
      return <svg {...props}><path d="M2.5 4h11v8.5h-11zM2.5 7h11M6 7v5.5" /></svg>;
    case "draft":
      return <svg {...props}><path d="M9.5 2.5H4a1 1 0 00-1 1v9a1 1 0 001 1h8a1 1 0 001-1V6L9.5 2.5z" /><path d="M9.5 2.5V6H13M5.5 9h5M5.5 11.5h3" /></svg>;
    case "dispatch":
      return <svg {...props}><path d="M2.5 8l11-5-3.5 10.5-2.5-4-5-1.5z" /></svg>;
    case "store":
      return <svg {...props}><path d="M2.5 6.5L3.5 3h9l1 3.5a1.5 1.5 0 01-2.8.5 1.5 1.5 0 01-2.7 0 1.5 1.5 0 01-2.7 0 1.5 1.5 0 01-2.8-.5zM3.5 8v5.5h9V8" /></svg>;
    case "orders":
      return <svg {...props}><path d="M3 3h10v10.5l-2-1.2-1.5 1.2-1.5-1.2-1.5 1.2-1.5-1.2-2 1.2V3z" /><path d="M5.5 6h5M5.5 8.5h3.5" /></svg>;
    case "logistics":
      return <svg {...props}><path d="M1.5 4h8v6.5h-8zM9.5 6h2.8l2.2 2.2V10.5h-5" /><circle cx="4.5" cy="12" r="1.2" /><circle cx="11.5" cy="12" r="1.2" /></svg>;
    case "maintenance":
      return <svg {...props}><path d="M10.8 2.8a3 3 0 00-3.7 3.7L3 10.6a1.1 1.1 0 001.5 1.5l4.1-4.1a3 3 0 003.7-3.7l-1.5 1.5-1.5-1.5 1.5-1.5z" /></svg>;
    case "settings":
      return <svg {...props}><circle cx="8" cy="8" r="2.2" /><path d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M12.1 3.9l-.9.9M4.8 11.2l-.9.9" /></svg>;
  }
}
