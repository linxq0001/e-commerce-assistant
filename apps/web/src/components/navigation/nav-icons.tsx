"use client";

import { ChartNoAxesCombined, FileSpreadsheet, PackageSearch, Tag, Wrench } from "lucide-react";
import type { NavigationIconName } from "@/components/app-navigation-model";

export function SearchIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} className={className} aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" />
      <path strokeLinecap="round" d="M10.5 10.5L14 14" />
    </svg>
  );
}

export function CollapseIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} className="size-4" aria-hidden="true">
      {collapsed
        ? <path strokeLinecap="round" strokeLinejoin="round" d="M6 4l4 4-4 4M3 3v10" />
        : <path strokeLinecap="round" strokeLinejoin="round" d="M10 4L6 8l4 4M13 3v10" />}
    </svg>
  );
}

export function NavIcon({ name, className }: { name: NavigationIconName; className?: string }) {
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
      return (
        <svg {...props}>
          <rect x="2" y="2" width="5" height="5" rx="1.2" />
          <rect x="9" y="2" width="5" height="5" rx="1.2" />
          <rect x="2" y="9" width="5" height="5" rx="1.2" />
          <rect x="9" y="9" width="5" height="5" rx="1.2" />
        </svg>
      );
    case "selection":
      return (
        <svg {...props}>
          <circle cx="8" cy="8" r="5.5" />
          <circle cx="8" cy="8" r="2.2" />
          <path d="M8 2.5v2M13.5 8h-2M8 11.5v2M2.5 8h2" />
        </svg>
      );
    case "collect":
      return (
        <svg {...props}>
          <path d="M8 2.5v7m0 0L5.5 7M8 9.5L10.5 7M3 11.5v1.5a1 1 0 001 1h8a1 1 0 001-1v-1.5" />
        </svg>
      );
    case "pool":
      return (
        <svg {...props}>
          <path d="M2.5 4h11v8.5h-11zM2.5 7h11M6.5 7v5.5" />
        </svg>
      );
    case "publishing":
      return (
        <svg {...props}>
          <path d="M2.5 8l11-5-3.5 10.5-2.5-4-5-1.5z" />
        </svg>
      );
    case "marketing":
      return <Tag className={className} strokeWidth={1.85} aria-hidden="true" />;
    case "orders":
      return (
        <svg {...props}>
          <path d="M3 2.5h10v11l-2-1.2-1.5 1.2-1.5-1.2-1.5 1.2-1.5-1.2-2 1.2v-11z" />
          <path d="M5.5 6h5M5.5 8.5h3.5" />
        </svg>
      );
    case "reports":
      return (
        <svg {...props}>
          <path d="M2.5 13.5h11" />
          <rect x="3.5" y="8" width="2" height="5.5" rx="0.4" />
          <rect x="7" y="5" width="2" height="8.5" rx="0.4" />
          <rect x="10.5" y="2.5" width="2" height="11" rx="0.4" />
        </svg>
      );
    case "orderDetails":
      return <FileSpreadsheet className={className} strokeWidth={1.85} aria-hidden="true" />;
    case "analytics":
      return <ChartNoAxesCombined className={className} strokeWidth={1.85} aria-hidden="true" />;
    case "productDaily":
      return <PackageSearch className={className} strokeWidth={1.85} aria-hidden="true" />;
    case "operationsTools":
      return <Wrench className={className} strokeWidth={1.85} aria-hidden="true" />;
    case "logistics":
      return (
        <svg {...props}>
          <path d="M1.5 4h8v6.5h-8zM9.5 6h2.8l2.2 2.2V10.5h-5" />
          <circle cx="4.5" cy="12" r="1.2" />
          <circle cx="11.5" cy="12" r="1.2" />
        </svg>
      );
    case "store":
      return (
        <svg {...props}>
          <path d="M2.5 6.5L3.5 3h9l1 3.5a1.5 1.5 0 01-2.8.5 1.5 1.5 0 01-2.7 0 1.5 1.5 0 01-2.7 0 1.5 1.5 0 01-2.8-.5zM3.5 8v5.5h9V8" />
        </svg>
      );
    case "forwarder":
      return (
        <svg {...props}>
          <path d="M2 5.5L8 2.5l6 3-6 3-6-3zM2 5.5v5l6 3 6-3v-5" />
        </svg>
      );
    case "controlPlane":
      return (
        <svg {...props}>
          <path d="M2.5 9.5h2.5l1.5-4 2.5 6 1.5-3.5h3" />
          <rect x="2" y="2.5" width="12" height="11" rx="1.8" />
        </svg>
      );
    case "settings":
      return (
        <svg {...props}>
          <circle cx="8" cy="8" r="2.2" />
          <path d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M12.1 3.9l-.9.9M4.8 11.2l-.9.9" />
        </svg>
      );
  }
}
