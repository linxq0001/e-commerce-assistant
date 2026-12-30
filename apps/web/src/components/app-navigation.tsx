"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { resolveNavigationBreadcrumb } from "@/components/app-navigation-model";
import { CollapseIcon, SearchIcon } from "@/components/navigation/nav-icons";
import { GlobalAgentStatusPill } from "@/components/control-plane/global-agent-status-pill";
import { BrandLink, NavigationGroups } from "@/components/navigation/navigation-groups";
import { QuickJumpPalette } from "@/components/navigation/quick-jump-palette";
import { RouteTransitionBar } from "@/components/route-transition-bar";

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
    document.documentElement.style.setProperty("--app-sidebar-width", collapsed ? "4.25rem" : "15rem");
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
  const breadcrumb = resolveNavigationBreadcrumb(pathname, search);
  const deploymentLabel =
    process.env.NEXT_PUBLIC_DEPLOYMENT_MODE === "cloud" ? "云端控制面" : "本地部署";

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

  if (pathname === "/login") {
    return null;
  }

  return (
    <>
      <a
        href="#main-content"
        className="fixed left-3 top-3 z-50 -translate-y-20 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white shadow-md focus:translate-y-0"
      >
        跳到页面内容
      </a>

      {/* Left full-height sidebar (desktop) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 hidden flex-col border-r border-[var(--border-default)] bg-[var(--bg-sidebar)] transition-[width] duration-200 xl:flex ${
          collapsed ? "w-[4.25rem]" : "w-[15rem]"
        }`}
      >
        <div
          className={`flex h-13 shrink-0 items-center border-b border-[var(--border-default)] ${
            collapsed ? "justify-center px-2" : "justify-between px-3.5"
          }`}
        >
          <BrandLink collapsed={collapsed} />
          {!collapsed ? (
            <button
              type="button"
              onClick={toggleCollapsed}
              aria-label="收起侧边栏"
              title="收起侧边栏"
              aria-expanded={true}
              className="grid size-7 shrink-0 place-items-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)]"
            >
              <CollapseIcon collapsed={false} />
            </button>
          ) : null}
        </div>

        <nav aria-label="主导航" className="flex-1 overflow-y-auto px-2.5 py-3.5">
          <NavigationGroups
            idPrefix="desktop"
            pathname={pathname}
            search={search}
            collapsed={collapsed}
          />
        </nav>

        <div className="border-t border-[var(--border-default)] px-3 py-2.5">
          {collapsed ? (
            <button
              type="button"
              onClick={toggleCollapsed}
              aria-label="展开侧边栏"
              title="展开侧边栏"
              aria-expanded={false}
              className="mx-auto grid size-8 place-items-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)]"
            >
              <CollapseIcon collapsed />
            </button>
          ) : (
            <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
              <div className="flex min-w-0 items-center gap-2">
                <span className="size-2 shrink-0 rounded-full bg-emerald-500 ring-2 ring-emerald-500/20" aria-hidden="true" />
                <span className="truncate font-medium text-[var(--text-secondary)]">{deploymentLabel}</span>
              </div>
              <span className="shrink-0 rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                API
              </span>
            </div>
          )}
        </div>
      </aside>

      {/* Right sticky contextual topbar */}
      <header
        className={`fixed inset-x-0 top-0 z-30 flex h-13 items-center justify-between gap-3 border-b border-[var(--border-topbar)] bg-[var(--bg-topbar)] px-4 backdrop-blur-md transition-[left] duration-200 sm:px-6 ${
          collapsed ? "xl:left-[4.25rem]" : "xl:left-[15rem]"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            aria-expanded={menuOpen}
            aria-controls="mobile-navigation"
            onClick={() => {
              setPaletteOpen(false);
              setMenuOpen((open) => !open);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] shadow-2xs transition-colors hover:bg-[var(--bg-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)] xl:hidden"
          >
            {menuOpen ? "关闭" : "菜单"}
          </button>

          <div className="xl:hidden">
            <BrandLink onNavigate={() => setMenuOpen(false)} />
          </div>

          <nav aria-label="当前位置" className="hidden min-w-0 items-center gap-1.5 text-xs sm:flex">
            <span className="truncate text-[var(--text-muted)]">{breadcrumb.groupLabel}</span>
            <span className="text-[var(--text-subtle)]" aria-hidden="true">/</span>
            {breadcrumb.subLabel ? (
              <>
                <Link
                  href={breadcrumb.itemHref}
                  prefetch={false}
                  className="truncate text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                >
                  {breadcrumb.itemLabel}
                </Link>
                <span className="text-[var(--text-subtle)]" aria-hidden="true">/</span>
                <span className="truncate font-semibold text-[var(--text-primary)]">{breadcrumb.subLabel}</span>
              </>
            ) : (
              <span className="truncate font-semibold text-[var(--text-primary)]">{breadcrumb.itemLabel}</span>
            )}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              setPaletteOpen(true);
            }}
            className="hidden h-8 w-64 items-center justify-between rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/70 px-2.5 text-xs text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)] md:flex lg:w-72"
          >
            <span className="flex items-center gap-2 truncate">
              <SearchIcon className="size-3.5 shrink-0 text-[var(--text-subtle)]" />
              <span className="truncate">搜索工作区或商品货号…</span>
            </span>
            <kbd className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
              ⌘K
            </kbd>
          </button>

          <button
            type="button"
            aria-label="打开全局快速搜索"
            onClick={() => {
              setMenuOpen(false);
              setPaletteOpen(true);
            }}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] md:hidden"
          >
            <SearchIcon className="size-3.5" />
          </button>

          <GlobalAgentStatusPill />

          <span className="hidden items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] sm:inline-flex">
            <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
            <span>SHEIN US</span>
          </span>
        </div>
      </header>

      {/* Mobile navigation drawer */}
      {menuOpen ? (
        <div className="fixed inset-0 z-30 bg-slate-900/30 pt-13 backdrop-blur-[1px] xl:hidden">
          <button
            type="button"
            aria-label="关闭导航"
            className="absolute inset-0 cursor-default"
            onClick={() => setMenuOpen(false)}
          />
          <nav
            id="mobile-navigation"
            aria-label="主导航"
            className="relative max-h-[calc(100dvh-3.25rem)] overflow-y-auto border-b border-[var(--border-default)] bg-[var(--bg-sidebar)] px-3 py-4 shadow-[var(--shadow-panel)]"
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

      {paletteOpen ? <QuickJumpPalette onClose={() => setPaletteOpen(false)} /> : null}
      <RouteTransitionBar />
    </>
  );
}
