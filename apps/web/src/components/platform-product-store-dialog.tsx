"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useStorePublishQuotas } from "./store-publish-quotas";
import { StorePublishQuotaBar } from "./store-publish-quota-bar";

type Store = { storeId: string; name: string; platform: string };

export function PlatformProductStoreDialog({ platformProductId, title, stores, existingStoreIds, onClose }: {
  platformProductId: string;
  title: string;
  stores: Store[];
  existingStoreIds: string[];
  onClose: () => void;
}) {
  const router = useRouter();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const allRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [completedIds, setCompletedIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [resultUnknown, setResultUnknown] = useState(false);
  const storeIds = useMemo(() => stores.map((store) => store.storeId), [stores]);
  const quotas = useStorePublishQuotas(storeIds);
  const lockedIds = new Set([...existingStoreIds, ...completedIds]);
  const visibleStores = stores.filter((store) => store.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const selectableIds = visibleStores.filter((store) => !lockedIds.has(store.storeId)).map((store) => store.storeId);
  const pendingIds = selectedIds.filter((id) => !lockedIds.has(id));
  const visibleSelectedCount = selectableIds.filter((id) => selectedIds.includes(id)).length;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    searchRef.current?.focus();
  }, []);

  useEffect(() => {
    if (allRef.current) allRef.current.indeterminate = visibleSelectedCount > 0 && visibleSelectedCount < selectableIds.length;
  }, [visibleSelectedCount, selectableIds.length]);

  function dismiss() {
    if (completedIds.length || resultUnknown) router.refresh();
    onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !pendingIds.length || resultUnknown) return;
    submitting.current = true;
    setSaving(true);
    setError("");
    const categoryId = String(new FormData(event.currentTarget).get("categoryId") ?? "").trim();
    try {
      for (const storeId of pendingIds) {
        const form = new FormData();
        form.set("storeId", storeId);
        if (categoryId) form.set("categoryId", categoryId);
        const response = await fetch(`/api/publishing/platform-products/${encodeURIComponent(platformProductId)}/placements`, {
          method: "POST", headers: { accept: "application/json" }, body: form,
          signal: AbortSignal.timeout(30_000),
        });
        const result = await response.json() as { ok?: boolean; detail?: string; resultUnknown?: boolean };
        if (!response.ok || result.ok !== true) {
          setResultUnknown(result.resultUnknown === true);
          setError(`${stores.find((store) => store.storeId === storeId)?.name ?? storeId}：${result.detail || "添加失败，请稍后重试。"}`);
          return;
        }
        setCompletedIds((ids) => [...ids, storeId]);
      }
      router.refresh();
      dialogRef.current?.close();
    } catch {
      setResultUnknown(true);
      setError("请求中断，部分店铺可能已添加。请关闭弹窗并刷新列表确认结果后再操作。");
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return <dialog ref={dialogRef} aria-labelledby={titleId} className="garden-store-dialog" onClose={dismiss} onCancel={(event) => { if (submitting.current) event.preventDefault(); }}>
    <header className="flex items-start justify-between gap-4 border-b border-[var(--garden-border)] px-6 py-5">
      <div className="min-w-0">
        <h2 id={titleId} className="garden-heading text-3xl font-semibold">选择店铺</h2>
        <p className="mt-2 line-clamp-2 text-sm text-[var(--garden-muted)]">{title}</p>
      </div>
      <Button variant="outline" type="button" aria-label="关闭选择店铺" disabled={saving} onClick={() => dialogRef.current?.close()} className="shrink-0 px-3">×</Button>
    </header>
    <form onSubmit={submit} aria-busy={saving} className="flex min-h-0 flex-col">
      <div className="min-h-0 overflow-y-auto px-6 py-5">
        <label className="garden-caption block text-[var(--garden-muted)]">搜索店铺
          <input ref={searchRef} type="search" placeholder="输入店铺名称" value={query} onChange={(event) => setQuery(event.target.value)} className={fieldClass} />
        </label>
        <div className="mt-4">
          <StorePublishQuotaBar
            visible={storeIds.length > 0}
            lastUpdatedAt={quotas.lastUpdatedAt}
            refreshing={quotas.refreshing}
            loading={quotas.loading}
            disabled={saving || resultUnknown}
            onRefresh={quotas.refresh}
          />
        </div>
        <fieldset disabled={saving || resultUnknown} className="mt-2 overflow-hidden rounded-xl border border-[var(--garden-border)]">
          <legend className="sr-only">预发布店铺</legend>
          <label className="flex min-h-12 items-center gap-3 bg-[var(--garden-cream)] px-4 py-3">
            <input ref={allRef} type="checkbox" checked={selectableIds.length > 0 && visibleSelectedCount === selectableIds.length} disabled={!selectableIds.length} onChange={(event) => setSelectedIds((ids) => event.target.checked ? [...new Set([...ids, ...selectableIds])] : ids.filter((id) => !selectableIds.includes(id)))} className={checkboxClass} />
            <span className="text-sm font-medium">全选{query.trim() ? "搜索结果" : "可选店铺"}</span>
            <span className="garden-caption ml-auto text-[var(--garden-muted)]">{visibleStores.length} 家</span>
          </label>
          <div className="max-h-64 overflow-y-auto">
            {visibleStores.map((store) => {
              const quota = quotas.label(store.storeId);
              return <label key={store.storeId} className="flex min-h-14 items-center gap-3 border-t border-[var(--garden-border)] px-4 py-3 hover:bg-[var(--garden-cream)]/40">
              <input type="checkbox" value={store.storeId} checked={lockedIds.has(store.storeId) || selectedIds.includes(store.storeId)} disabled={lockedIds.has(store.storeId)} onChange={(event) => setSelectedIds((ids) => event.target.checked ? [...ids, store.storeId] : ids.filter((id) => id !== store.storeId))} className={checkboxClass} />
              <span className="min-w-0 flex-1 break-words text-sm font-medium">
                <span className="block">{store.name}</span>
                {quota ? <span className={`mt-0.5 block text-xs tabular-nums ${quota.tone === "danger" ? "font-medium text-red-700" : "text-[var(--garden-muted)]"}`}>{quota.text}</span> : null}
              </span>
              {lockedIds.has(store.storeId) ? <span className="garden-caption shrink-0 rounded-full bg-[var(--garden-lilac)] px-2.5 py-1 text-[var(--garden-muted)]">已添加</span> : null}
            </label>;
            })}
            {!visibleStores.length ? <p className="px-4 py-8 text-center text-sm text-[var(--garden-muted)]">{stores.length ? "没有匹配的店铺，请换个名称搜索。" : <>当前平台还没有店铺。<Link href="/stores" className="text-[var(--garden-rose)] underline">去店铺管理添加</Link></>}</p> : null}
          </div>
        </fieldset>
        <p className="garden-caption mt-3 text-[var(--garden-muted)]">已添加店铺保持不变，不覆盖现有草稿。确认仅添加预发布店铺，不会立即上架商品。</p>
        <details className="mt-4 border-t border-[var(--garden-border)] pt-4">
          <summary className="garden-caption cursor-pointer text-[var(--garden-muted)]">类目设置（可选）</summary>
          <label className="garden-caption mt-3 block text-[var(--garden-muted)]">末级类目 ID
            <input name="categoryId" disabled={saving || resultUnknown} placeholder="已有店铺类目映射可留空" className={fieldClass} />
          </label>
        </details>
        {error ? <p role="alert" className="mt-4 rounded-xl bg-[var(--garden-cream)] p-3 text-sm text-[var(--garden-plum)]">{error}</p> : null}
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--garden-border)] px-6 py-4">
        <p role="status" className="garden-caption text-[var(--garden-muted)]">{saving ? "正在添加店铺，请稍候…" : `新增选择 ${pendingIds.length} 家店铺`}</p>
        <div className="flex gap-2">
          <Button variant="outline" type="button" disabled={saving} onClick={() => dialogRef.current?.close()}>取消</Button>
          <Button variant="primary" type="submit" disabled={saving || resultUnknown || !pendingIds.length}>确定</Button>
        </div>
      </footer>
    </form>
  </dialog>;
}

const fieldClass = "mt-2 block min-h-10 w-full rounded-xl border border-[var(--garden-border-strong)] bg-[var(--garden-surface)] px-3 py-2.5 font-sans text-sm text-[var(--garden-plum)] outline-none focus:border-[var(--garden-rose)] focus:ring-2 focus:ring-[var(--garden-rose)]/20";
const checkboxClass = "size-4 shrink-0 accent-[var(--garden-rose)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--garden-rose)] disabled:cursor-not-allowed";
