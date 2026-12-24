"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { CollapseIcon, SearchIcon } from "@/components/navigation/nav-icons";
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
                    ? "云端控制面 · Unified API"
                    : "本地部署 · Unified API"}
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
