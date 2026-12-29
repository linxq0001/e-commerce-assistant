"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

const defaultPageSizes = [10, 20, 50, 100, 200];

export interface PaginationNavProps {
  ariaLabel: string;
  page: number;
  pageCount?: number;
  pageSize?: number;
  pageSizes?: number[];
  totalCount?: number;
  selectedCount?: number;
  itemUnit?: string;
  variant?: "footer" | "standalone";
  hrefForPage?: (page: number) => string;
  prevHref?: string;
  nextHref?: string;
  formAction?: string;
  sizeSelectId?: string;
  hiddenFields?: Array<{ name: string; value: string }>;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  className?: string;
}

export function buildPageTokens(page: number, pageCount: number): Array<number | "ellipsis"> {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }
  if (page <= 3) {
    return [1, 2, 3, 4, "ellipsis", pageCount];
  }
  if (page >= pageCount - 2) {
    return [1, "ellipsis", pageCount - 3, pageCount - 2, pageCount - 1, pageCount];
  }
  const start = Math.max(2, page - 1);
  const end = Math.min(pageCount - 1, page + 1);
  const tokens: Array<number | "ellipsis"> = [1];
  if (start > 2) tokens.push("ellipsis");
  for (let current = start; current <= end; current += 1) {
    tokens.push(current);
  }
  if (end < pageCount - 1) tokens.push("ellipsis");
  tokens.push(pageCount);
  return tokens;
}

function buildFormPageHref(
  formAction: string,
  hiddenFields: Array<{ name: string; value: string }>,
  pageSize: number | undefined,
  targetPage: number,
): string {
  const params = new URLSearchParams();
  for (const field of hiddenFields) {
    if (field.value) params.set(field.name, field.value);
  }
  if (pageSize !== undefined && pageSize !== 20 && !params.has("limit")) {
    params.set("limit", String(pageSize));
  }
  if (targetPage > 1) params.set("page", String(targetPage));
  const query = params.toString();
  return query ? `${formAction}?${query}` : formAction;
}

export function PaginationNav({
  ariaLabel,
  page,
  pageCount,
  pageSize,
  pageSizes = defaultPageSizes,
  totalCount,
  selectedCount,
  itemUnit = "条",
  variant = "footer",
  hrefForPage,
  prevHref,
  nextHref,
  formAction,
  hiddenFields = [],
  sizeSelectId,
  onPageChange,
  onPageSizeChange,
  className,
}: PaginationNavProps) {
  const isClientMode = Boolean(onPageChange);
  const resolveHref = hrefForPage
    ?? (formAction ? (target: number) => buildFormPageHref(formAction, hiddenFields, pageSize, target) : undefined);
  const hasPrev = page > 1 && (isClientMode || Boolean(resolveHref) || Boolean(prevHref));
  const hasNext =
    (pageCount !== undefined ? page < pageCount : Boolean(nextHref)) &&
    (isClientMode || Boolean(resolveHref) || Boolean(nextHref));
  const showPageNumbers = pageCount !== undefined && pageCount > 1 && (Boolean(resolveHref) || isClientMode);
  const showPageSize = pageSize !== undefined && (Boolean(formAction) || Boolean(onPageSizeChange));

  const containerClassName =
    variant === "standalone"
      ? "flex flex-col gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3 text-xs shadow-[var(--shadow-card)] sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-5"
      : "flex flex-col gap-3 border-t border-[var(--border-default)] bg-[var(--bg-subtle)]/40 px-4 py-3 text-xs sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-5";

  const summaryPageText = pageCount !== undefined ? `第 ${page} / ${pageCount} 页` : `第 ${page} 页`;
  const summaryTotalText = totalCount !== undefined ? `，共 ${totalCount} ${itemUnit}` : "";

  return (
    <nav aria-label={ariaLabel} className={cn(containerClassName, className)}>
      <p className="tabular-nums text-[var(--text-muted)]">
        {selectedCount && selectedCount > 0 ? (
          <>
            <span className="font-medium text-[var(--accent-brand)]">
              已选 {selectedCount} {itemUnit}
            </span>
            {" · "}
          </>
        ) : null}
        {summaryPageText}
        {summaryTotalText}
      </p>

      <div className="flex flex-wrap items-center gap-3">
        {showPageSize && formAction ? (
          <form
            action={formAction}
            method="get"
            className="flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)]"
          >
            <input type="hidden" name="page" value="1" />
            {hiddenFields.map((field) => (
              <input key={field.name} type="hidden" name={field.name} value={field.value} />
            ))}
            <label htmlFor={sizeSelectId} className="shrink-0">
              每页显示
            </label>
            <select
              key={pageSize}
              id={sizeSelectId}
              name="limit"
              aria-label="每页显示"
              defaultValue={String(pageSize)}
              onChange={(event) => event.currentTarget.form?.requestSubmit()}
              className={pageSizeSelectClassName}
            >
              {pageSizes.map((size) => (
                <option key={size} value={size}>
                  {size} 条 / 页
                </option>
              ))}
            </select>
          </form>
        ) : null}

        {showPageSize && !formAction && onPageSizeChange ? (
          <label className="flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)]">
            <span className="shrink-0">每页显示</span>
            <select
              id={sizeSelectId}
              aria-label="每页显示"
              value={pageSize}
              onChange={(event) => onPageSizeChange(Number(event.currentTarget.value))}
              className={pageSizeSelectClassName}
            >
              {pageSizes.map((size) => (
                <option key={size} value={size}>
                  {size} 条 / 页
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <div className="flex items-center gap-1.5">
          {isClientMode ? (
            <button
              type="button"
              disabled={!hasPrev}
              onClick={() => onPageChange?.(page - 1)}
              className={navButtonClassName}
            >
              <ChevronLeft className="size-3.5 shrink-0" aria-hidden="true" />
              <span>上一页</span>
            </button>
          ) : hasPrev ? (
            <Link href={prevHref ?? resolveHref!(page - 1)} className={pageLinkClassName}>
              <ChevronLeft className="size-3.5 shrink-0" aria-hidden="true" />
              <span>上一页</span>
            </Link>
          ) : (
            <span aria-disabled="true" className={disabledPageLinkClassName}>
              <ChevronLeft className="size-3.5 shrink-0" aria-hidden="true" />
              <span>上一页</span>
            </span>
          )}

          {showPageNumbers ? (
            <div className="hidden items-center gap-1 sm:flex">
              {buildPageTokens(page, pageCount).map((token, index) => {
                if (token === "ellipsis") {
                  return (
                    <span
                      key={`ellipsis-${index}`}
                      aria-hidden="true"
                      className="inline-flex h-8 min-w-6 items-center justify-center text-[var(--text-subtle)]"
                    >
                      …
                    </span>
                  );
                }
                if (token === page) {
                  return (
                    <span key={token} aria-current="page" className={activePageNumberClassName}>
                      {token}
                    </span>
                  );
                }
                return isClientMode ? (
                  <button
                    key={token}
                    type="button"
                    onClick={() => onPageChange?.(token)}
                    className={pageNumberClassName}
                  >
                    {token}
                  </button>
                ) : (
                  <Link key={token} href={resolveHref!(token)} className={pageNumberClassName}>
                    {token}
                  </Link>
                );
              })}
            </div>
          ) : null}

          {isClientMode ? (
            <button
              type="button"
              disabled={!hasNext}
              onClick={() => onPageChange?.(page + 1)}
              className={navButtonClassName}
            >
              <span>下一页</span>
              <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
            </button>
          ) : hasNext ? (
            <Link href={nextHref ?? resolveHref!(page + 1)} className={pageLinkClassName}>
              <span>下一页</span>
              <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
            </Link>
          ) : (
            <span aria-disabled="true" className={disabledPageLinkClassName}>
              <span>下一页</span>
              <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
            </span>
          )}
        </div>
      </div>
    </nav>
  );
}

const pageLinkClassName =
  "inline-flex min-h-8 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)]";
const navButtonClassName =
  "inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:border-[var(--border-default)] disabled:bg-[var(--bg-subtle)] disabled:text-[var(--text-subtle)]";
const disabledPageLinkClassName =
  "inline-flex min-h-8 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 text-xs text-[var(--text-subtle)]";
const pageNumberClassName =
  "inline-flex h-8 min-w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 font-mono text-xs font-medium tabular-nums text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)]";
const activePageNumberClassName =
  "inline-flex h-8 min-w-8 items-center justify-center rounded-lg border border-[var(--accent-ink)] bg-[var(--accent-ink)] px-2 font-mono text-xs font-semibold tabular-nums text-white";
const pageSizeSelectClassName =
  "h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 text-xs font-medium text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)] focus:ring-2 focus:ring-[var(--ring-focus)]";
