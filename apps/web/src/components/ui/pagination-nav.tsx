"use client";

import Link from "next/link";
import { cn } from "@/lib/utils";

const defaultPageSizes = [10, 20, 50, 100, 200];

interface PaginationNavProps {
  ariaLabel: string;
  page: number;
  pageCount: number;
  pageSize: number;
  hrefForPage: (page: number) => string;
  formAction: string;
  sizeSelectId: string;
  pageSizes?: number[];
  hiddenFields?: Array<{ name: string; value: string }>;
  className?: string;
}

export function PaginationNav({
  ariaLabel,
  page,
  pageCount,
  pageSize,
  pageSizes = defaultPageSizes,
  hrefForPage,
  formAction,
  hiddenFields = [],
  sizeSelectId,
  className,
}: PaginationNavProps) {
  return <nav aria-label={ariaLabel} className={cn("flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border-default)] px-5 py-3.5 sm:px-6", className)}>
    <div className="flex items-center gap-2">
      {page > 1 ? <Link href={hrefForPage(page - 1)} className={pageLinkClassName}>上一页</Link> : <span aria-disabled="true" className={disabledPageLinkClassName}>上一页</span>}
      {page < pageCount ? <Link href={hrefForPage(page + 1)} className={pageLinkClassName}>下一页</Link> : <span aria-disabled="true" className={disabledPageLinkClassName}>下一页</span>}
    </div>
    <div className="flex flex-wrap items-center gap-4">
      <form action={formAction} method="get" className="flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)]">
        <input type="hidden" name="page" value="1" />
        {hiddenFields.map((field) => <input key={field.name} type="hidden" name={field.name} value={field.value} />)}
        <label htmlFor={sizeSelectId}>每页显示</label>
        <select key={pageSize} id={sizeSelectId} name="limit" defaultValue={String(pageSize)} onChange={(event) => event.currentTarget.form?.requestSubmit()} className={pageSizeSelectClassName}>
          {pageSizes.map((size) => <option key={size} value={size}>{size} 条</option>)}
        </select>
      </form>
      <p className="font-mono text-xs tabular-nums text-[var(--text-muted)]">第 {page} / {pageCount} 页</p>
    </div>
  </nav>;
}

const pageLinkClassName = "inline-flex min-h-8 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)]";
const disabledPageLinkClassName = "inline-flex min-h-8 items-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 text-xs text-[var(--text-subtle)]";
const pageSizeSelectClassName = "h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 text-xs font-medium text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)] focus:ring-2 focus:ring-[var(--ring-focus)]";
