"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  isNavigationItemActive,
  navigationGroups,
  type NavigationItem,
} from "@/components/app-navigation-model";

function useLocationSearch(): string {
  return useSyncExternalStore(
    () => () => {},
    () => window.location.search,
    () => "",
  );
}

export function AppNavigation() {
  const pathname = usePathname();
  const search = useLocationSearch();
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (!menuOpen) return;

    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };

    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [menuOpen]);

  return (
    <>
      <a
        href="#main-content"
        className="fixed left-3 top-3 z-50 -translate-y-20 rounded-xl bg-[#351b35] px-4 py-2 text-sm font-semibold text-[#fffaf7] focus:translate-y-0"
      >
        跳到页面内容
      </a>

      <header className="fixed inset-x-0 top-0 z-40 flex h-16 items-center justify-between border-b border-[#e2cfd0] bg-[#fffaf7]/95 px-4 backdrop-blur xl:hidden">
        <BrandLink onNavigate={() => setMenuOpen(false)} />
        <button
          type="button"
          aria-expanded={menuOpen}
          aria-controls="mobile-navigation"
          onClick={() => setMenuOpen((open) => !open)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setMenuOpen(false);
          }}
          className="inline-flex min-h-10 items-center rounded-xl border border-[#cbaeb5] bg-white px-3.5 text-sm font-semibold text-[#351b35] transition-colors hover:bg-[#fff0e7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c24b61] focus-visible:ring-offset-2 active:translate-y-px"
        >
          {menuOpen ? "关闭" : "菜单"}
        </button>
      </header>

      {menuOpen ? (
        <div
          className="fixed inset-0 z-30 bg-[#351b35]/30 pt-16 backdrop-blur-[2px] xl:hidden"
          onKeyDown={(event) => {
            if (event.key === "Escape") setMenuOpen(false);
          }}
        >
          <button
            type="button"
            aria-label="关闭导航"
            className="absolute inset-0 cursor-default"
            onClick={() => setMenuOpen(false)}
          />
          <nav
            id="mobile-navigation"
            aria-label="主导航"
            className="relative max-h-[calc(100dvh-4rem)] overflow-y-auto border-b border-[#e2cfd0] bg-[#fffaf7] px-4 py-5 shadow-[0_18px_40px_rgba(53,27,53,0.18)]"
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

      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-[#e2cfd0] bg-[#fffaf7] xl:flex">
        <div className="flex h-20 items-center border-b border-[#e2cfd0] px-6">
          <BrandLink />
        </div>
        <nav aria-label="主导航" className="flex-1 overflow-y-auto px-4 py-5">
          <NavigationGroups idPrefix="desktop" pathname={pathname} search={search} />
        </nav>
        <p className="border-t border-[#e2cfd0] px-6 py-5 text-xs leading-5 text-[#835c71]">
          本地私有部署
          <br />
          服务仅监听 127.0.0.1
        </p>
      </aside>
    </>
  );
}

function BrandLink({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Link
      href="/"
      {...(onNavigate ? { onClick: onNavigate } : {})}
      className="group flex items-center gap-3"
    >
      <span className="grid size-10 place-items-center rounded-xl bg-[#c24b61] text-base font-semibold text-white transition-transform group-active:scale-95">
        商
      </span>
      <span>
        <span className="block text-sm font-semibold tracking-[-0.02em] text-[#351b35]">
          电商商品助手
        </span>
        <span className="mt-0.5 block text-xs text-[#835c71]">商品花园</span>
      </span>
    </Link>
  );
}

function NavigationGroups({
  idPrefix,
  pathname,
  search,
  onNavigate,
}: {
  idPrefix: string;
  pathname: string;
  search: string;
  onNavigate?: () => void;
}) {
  return (
    <div className="space-y-5">
      {navigationGroups.map((group) => (
        <section
          key={group.label}
          aria-labelledby={`${idPrefix}-navigation-${group.label}`}
        >
          <h2
            id={`${idPrefix}-navigation-${group.label}`}
            className="mb-1.5 px-3 text-xs font-medium text-[#835c71]"
          >
            {group.label}
          </h2>
          <div className="space-y-1">
            {group.items.map((item) => (
              <NavigationLink
                key={item.href}
                item={item}
                active={isNavigationItemActive(item, pathname, search)}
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
  onNavigate,
}: {
  item: NavigationItem;
  active: boolean;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={item.href}
      {...(active ? { "aria-current": "page" as const } : {})}
      {...(onNavigate ? { onClick: onNavigate } : {})}
      className={`group flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c24b61] focus-visible:ring-offset-2 active:translate-y-px ${
        active
          ? "bg-[#351b35] text-[#fffaf7]"
          : "text-[#5d3a5a] hover:bg-[#fff0e7] hover:text-[#351b35]"
      }`}
    >
      <span
        aria-hidden="true"
        className={`grid size-7 shrink-0 place-items-center rounded-lg text-xs font-semibold ${
          active
            ? "bg-[#fffaf7]/12 text-[#ffc8b4]"
            : "bg-[#efd6d5] text-[#7b283a] group-hover:bg-[#ffc8b4]"
        }`}
      >
        {item.shortLabel}
      </span>
      <span>{item.label}</span>
    </Link>
  );
}
