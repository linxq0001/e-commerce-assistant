"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { SlideOverDrawer } from "./ui/slide-over-drawer";

export type DraftChecklistItem = {
  id: string;
  label: string;
  sectionId: string;
};

export type DraftReferenceEvidence = {
  productCode: string;
  sourceTitle?: string;
  canonicalUrl?: string;
  categoryLabel?: string;
  purchasePrice?: { amount: string; currency: string } | null;
  attributes: Array<{ name: string; value: string }>;
};

export type DraftReferencePackage = {
  weightGrams?: number;
  dimensionsCm?: { length: number; width: number; height: number };
};

/**
 * 1688 来源对照抽屉：不占据页面横向排版宽度，点击顶部“1688 对照”按钮按需从右侧滑出，
 * 展示 1688 原标题、货源价、采集包装参考及可搜索过滤的全部来源参数。
 */
export function PlatformDraftReferenceDrawer({
  open,
  onClose,
  sourceEvidence,
  sourcePackage,
}: {
  open: boolean;
  onClose: () => void;
  sourceEvidence?: DraftReferenceEvidence | undefined;
  sourcePackage?: DraftReferencePackage | undefined;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const attributes = useMemo(
    () => (sourceEvidence?.attributes ?? []).filter((item) => item.name !== "货号"),
    [sourceEvidence?.attributes],
  );
  const filteredAttributes = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return attributes;
    return attributes.filter((item) =>
      `${item.name} ${item.value}`.toLowerCase().includes(keyword));
  }, [attributes, query]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    dialog.addEventListener("cancel", handleCancel);
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
    return () => {
      dialog.removeEventListener("cancel", handleCancel);
    };
  }, [open, onClose]);

  const subtitle = sourceEvidence?.productCode
    ? `来源货号 ${sourceEvidence.productCode}`
    : undefined;

  return (
    <SlideOverDrawer
      dialogRef={dialogRef}
      ariaLabel="1688 来源对照"
      title="1688 来源对照"
      {...(subtitle ? { subtitle } : {})}
      onClose={onClose}
    >
      {sourceEvidence ? (
        <>
          <section className="space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[var(--text-primary)]">来源商品摘要</h3>
              {sourceEvidence.canonicalUrl ? (
                <a
                  href={sourceEvidence.canonicalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-[var(--accent-brand)] hover:underline"
                >
                  打开 1688 原链接 ↗
                </a>
              ) : null}
            </div>

            {sourceEvidence.sourceTitle ? (
              <div>
                <p className="font-medium text-[var(--text-muted)]">1688 原标题</p>
                <p className="mt-1 rounded-lg bg-[var(--bg-subtle)] px-3 py-2 leading-5 text-[var(--text-primary)]">
                  {sourceEvidence.sourceTitle}
                </p>
              </div>
            ) : null}

            <dl className="grid grid-cols-2 gap-2.5 rounded-lg border border-[var(--border-cell)] bg-[var(--bg-subtle)] p-3">
              <div>
                <dt className="text-[11px] text-[var(--text-muted)]">货源价</dt>
                <dd className="mt-0.5 font-semibold tabular-nums text-[var(--text-primary)]">
                  {sourceEvidence.purchasePrice
                    ? `${sourceEvidence.purchasePrice.currency} ${sourceEvidence.purchasePrice.amount}`
                    : "未采集"}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-[var(--text-muted)]">采集重量</dt>
                <dd className="mt-0.5 font-semibold tabular-nums text-[var(--text-primary)]">
                  {sourcePackage?.weightGrams !== undefined ? `${sourcePackage.weightGrams} g` : "默认 500 g"}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-[11px] text-[var(--text-muted)]">1688 来源类目</dt>
                <dd className="mt-0.5 text-[var(--text-primary)]">
                  {sourceEvidence.categoryLabel ?? "未识别"}
                </dd>
              </div>
            </dl>
          </section>

          <section className="space-y-2.5 text-xs">
            <p className="font-semibold text-[var(--text-primary)]">1688 来源参数（{attributes.length}）</p>
            {attributes.length ? (
              <>
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索参数名或值（如：材质、跟高）"
                  aria-label="筛选 1688 来源参数"
                  className="block h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                />
                <dl className="divide-y divide-[var(--border-cell)] rounded-lg border border-[var(--border-cell)]">
                  {filteredAttributes.length ? filteredAttributes.map((attribute, index) => (
                    <div key={`${attribute.name}:${index}`} className="flex justify-between gap-3 px-3 py-2">
                      <dt className="shrink-0 text-[var(--text-muted)]">{attribute.name}</dt>
                      <dd className="min-w-0 break-words text-right font-medium text-[var(--text-primary)]">{attribute.value}</dd>
                    </div>
                  )) : (
                    <p className="px-3 py-2.5 text-[var(--text-muted)]">没有匹配的来源参数</p>
                  )}
                </dl>
              </>
            ) : (
              <p className="text-[var(--text-muted)]">暂无 1688 采集参数</p>
            )}
          </section>
        </>
      ) : (
        <section>
          <p className="text-xs text-[var(--text-muted)]">暂无来源商品对照信息。</p>
        </section>
      )}
    </SlideOverDrawer>
  );
}
