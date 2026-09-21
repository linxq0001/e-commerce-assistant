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
  return <nav aria-label={ariaLabel} className={cn("flex flex-wrap items-center justify-between gap-4 border-t border-stone-200 px-5 py-4 sm:px-6", className)}>
    <div className="flex items-center gap-2">
      {page > 1 ? <Link href={hrefForPage(page - 1)} className={pageLinkClassName}>上一页</Link> : <span className={disabledPageLinkClassName}>上一页</span>}
      {page < pageCount ? <Link href={hrefForPage(page + 1)} className={pageLinkClassName}>下一页</Link> : <span className={disabledPageLinkClassName}>下一页</span>}
    </div>
    <div className="flex flex-wrap items-center gap-4">
      <form action={formAction} method="get" className="flex items-center gap-2 text-xs font-medium text-stone-600">
        <input type="hidden" name="page" value="1" />
        {hiddenFields.map((field) => <input key={field.name} type="hidden" name={field.name} value={field.value} />)}
        <label htmlFor={sizeSelectId}>每页显示</label>
        <select id={sizeSelectId} name="limit" defaultValue={String(pageSize)} onChange={(event) => event.currentTarget.form?.requestSubmit()} className={pageSizeSelectClassName}>
          {pageSizes.map((size) => <option key={size} value={size}>{size} 条</option>)}
        </select>
      </form>
      <p className="font-mono text-xs text-stone-500">第 {page} / {pageCount} 页</p>
    </div>
  </nav>;
}

const pageLinkClassName = "inline-flex min-h-9 items-center rounded-md border border-stone-300 px-3 text-sm font-medium text-stone-800 hover:border-amber-500 hover:bg-amber-50";
const disabledPageLinkClassName = "inline-flex min-h-9 items-center rounded-md border border-stone-200 px-3 text-sm text-stone-400";
const pageSizeSelectClassName = "h-9 rounded-md border border-[#cbaeb5] bg-white px-2 text-xs font-semibold text-[#351b35] outline-none focus:border-[#c24b61] focus:ring-2 focus:ring-[#ffc8b4]/60";
