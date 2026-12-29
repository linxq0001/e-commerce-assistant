"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { checkboxControlClass } from "@/components/ui/form-field";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import {
  assetUrl,
  platformLabel,
  type ClaimProduct,
} from "./platform-product-pool-types";

export function ImagePlaceholder({ compact = false, large = false }: { compact?: boolean; large?: boolean }) {
  const size = compact ? "size-11" : large ? "size-20" : "size-14";
  return (
    <span
      aria-label="暂无商品图"
      className={`grid ${size} shrink-0 place-items-center rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-subtle)]`}
    >
      暂无图
    </span>
  );
}

export function ProductImage({ src, alt, compact = false, large = false }: { src: string; alt: string; compact?: boolean; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <ImagePlaceholder compact={compact} large={large} />;
  const size = compact ? "size-11" : large ? "size-20" : "size-14";
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={`${size} shrink-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] object-cover`}
    />
  );
}

export function PlatformProductClaimForm({
  products,
  selectedPlatform,
  inDrawer = false,
}: {
  products: ClaimProduct[];
  selectedPlatform: string;
  inDrawer?: boolean;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const selectedIds = useMemo(() => new Set(selected), [selected]);

  const formContent = (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        if (!selected.length || submitting) return;
        setSubmitting(true);
        try {
          const res = await fetch("/api/publishing/platform-products/claims", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "idempotency-key": crypto.randomUUID(),
            },
            body: JSON.stringify({
              platform: selectedPlatform,
              sourceProductIds: selected,
            }),
          });
          if (!res.ok) {
            const body = await res.json().catch(() => null) as { detail?: string } | null;
            toast.error(body?.detail ?? "领取商品失败。");
            return;
          }
          setSelected([]);
          window.location.reload();
        } finally {
          setSubmitting(false);
        }
      }}
      className={inDrawer ? "space-y-4" : "p-5"}
    >
      <input type="hidden" name="platform" value={selectedPlatform} />
      <input type="hidden" name="returnPlatform" value={selectedPlatform} />
      {!inDrawer ? (
        <div className="mb-4 flex items-baseline justify-between gap-3 border-b border-[var(--border-cell)] pb-3">
          <div>
            <h3 className="text-base font-semibold text-[var(--text-primary)]">领取新商品</h3>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              {products.length
                ? `${products.length} 件采集商品可生成 ${platformLabel(selectedPlatform)} 发布草稿`
                : "当前平台没有待领取的采集商品"}
            </p>
          </div>
        </div>
      ) : null}

      {products.length ? (
        <fieldset>
          <legend className="text-xs font-medium text-[var(--text-muted)]">
            选择要生成 {platformLabel(selectedPlatform)} 发布草稿的采集商品
          </legend>
          <div className={inDrawer ? "mt-2.5 grid gap-2" : "mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3"}>
            {products.map((product) => {
              const imageUrl = product.imageResourceRef
                ? assetUrl(product.sourceProductId, product.imageResourceRef)
                : null;
              const picked = selectedIds.has(product.sourceProductId);
              return (
                <label
                  key={product.sourceProductId}
                  className={`flex cursor-pointer items-center gap-3 rounded-lg border p-2.5 transition-colors ${
                    picked
                      ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)]/70"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)]/50"
                  }`}
                >
                  <input
                    type="checkbox"
                    name="sourceProductId"
                    value={product.sourceProductId}
                    checked={picked}
                    onChange={() => setSelected((current) => current.includes(product.sourceProductId)
                      ? current.filter((id) => id !== product.sourceProductId)
                      : [...current, product.sourceProductId])}
                    className={checkboxControlClass}
                  />
                  {imageUrl ? <ProductImage src={imageUrl} alt="" compact /> : <ImagePlaceholder compact />}
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-1 block text-sm font-medium text-[var(--text-primary)]">{product.title}</span>
                    <span className="mt-0.5 block truncate font-mono text-xs text-[var(--text-muted)]">
                      {product.sourcePlatform} · {product.sourceProductCode}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : (
        <p className="rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-6 text-center text-xs text-[var(--text-muted)]">
          当前平台没有新的可领取采集商品。可先前往采集工作台补充商品。
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-default)] pt-4">
        <p className="text-xs text-[var(--text-muted)]">
          已选择 <span className="font-semibold tabular-nums text-[var(--text-primary)]">{selected.length}</span> 件
        </p>
        <div className="flex items-center gap-2">
          {products.length > 0 ? (
            <button
              type="button"
              onClick={() => setSelected(selected.length === products.length ? [] : products.map((item) => item.sourceProductId))}
              className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
            >
              {selected.length === products.length ? "取消全选" : "全选"}
            </button>
          ) : null}
          <Button type="submit" variant="primary" size="sm" disabled={!selected.length}>
            确认领取
          </Button>
        </div>
      </div>
    </form>
  );

  if (inDrawer) return formContent;
  return <Card className="overflow-hidden">{formContent}</Card>;
}

export function PlatformProductClaimDrawer({
  open,
  onClose,
  products,
  selectedPlatform,
}: {
  open: boolean;
  onClose: () => void;
  products: ClaimProduct[];
  selectedPlatform: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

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
    return () => dialog.removeEventListener("cancel", handleCancel);
  }, [open, onClose]);

  return (
    <SlideOverDrawer
      dialogRef={dialogRef}
      ariaLabel="领取新商品"
      title="领取新商品"
      subtitle={products.length ? `共 ${products.length} 件待领取采集商品` : "暂无待领取商品"}
      onClose={onClose}
    >
      <PlatformProductClaimForm products={products} selectedPlatform={selectedPlatform} inDrawer />
    </SlideOverDrawer>
  );
}

export function PlatformProductClaimTrigger({
  products,
  selectedPlatform,
}: {
  products: ClaimProduct[];
  selectedPlatform: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        type="button"
        variant={products.length ? "primary" : "outline"}
        size="sm"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <span>领取新商品</span>
        <span
          className={`rounded-full px-1.5 py-0.5 font-mono text-xs tabular-nums ${
            products.length
              ? "bg-white/20 text-white"
              : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
          }`}
        >
          {products.length}
        </span>
      </Button>
      {open ? (
        <PlatformProductClaimDrawer
          open={open}
          onClose={() => setOpen(false)}
          products={products}
          selectedPlatform={selectedPlatform}
        />
      ) : null}
    </>
  );
}
