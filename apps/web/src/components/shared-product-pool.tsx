"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { ProductSelectionDialog } from "@/components/product-selection-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { checkboxControlClass, compactInputControlClass } from "@/components/ui/form-field";
import { PaginationNav } from "@/components/ui/pagination-nav";
import type { CollectionWorkspaceFilters, SharedProduct } from "@/lib/collection-service-client";
import { isSelectedSharedProduct } from "@/lib/shared-product-selection";

export type PoolFilters = CollectionWorkspaceFilters & { q?: string; stage?: string };
type Item = { id: string; code: string; draft: string | null };
interface SharedProductPoolProps {
  available: boolean;
  products: SharedProduct[];
  filters?: PoolFilters;
  page?: number;
  pageCount?: number;
  pageSize?: number;
  notice?: string;
  error?: string;
  selectedSupplierProductIds?: string[];
  items?: Item[];
  total?: number;
  pending?: number;
  unavailable?: boolean;
}

function queryFor(filters: PoolFilters, page: number, size: number) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) query.set(key, String(value));
  if (page > 1) query.set("page", String(page));
  if (size !== 20) query.set("limit", String(size));
  return query.toString();
}

const link = "text-xs font-medium text-[var(--accent-primary)] hover:underline";
const muted = "text-xs text-[var(--text-subtle)]";
const deleteUrl = "/api/collection/shared-products/delete";

export function SharedProductPool({
  available, products, filters = {}, page = 1, pageCount = 1, pageSize = 20,
  notice, error, items = products.map(p => ({ id: p.sourceProductId, code: p.source.productId, draft: null })),
  total = items.length, pending = total, selectedSupplierProductIds = [], unavailable = false,
}: SharedProductPoolProps) {
  const router = useRouter();
  const confirm = useConfirm();
  const [ids, setIds] = useState<string[]>([]);
  const [evaluating, setEvaluating] = useState<SharedProduct>();
  const [message, setMessage] = useState("");
  const [failures, setFailures] = useState<Array<{ item: Item; detail: string }>>([]);
  const [running, setRunning] = useState(false);
  const selected = new Set(ids);
  const suppliers = new Set(selectedSupplierProductIds);
  const byId = new Map(items.map(item => [item.id, item]));
  const chosen = items.filter(item => selected.has(item.id));
  const ready = chosen.filter(item => !item.draft);
  const visible = new Set(products.map(p => p.sourceProductId));
  const all = products.length > 0 && products.every(p => selected.has(p.sourceProductId));
  const returnSearch = queryFor(filters, page, pageSize);
  const stage = filters.stage ?? (filters.q || unavailable ? "all" : "pending");
  const fields = Object.entries(filters).map(([name, value]) => ({ name, value: String(value) }));
  const pageHref = (n: number) => {
    const query = queryFor(filters, n, pageSize);
    return "/shared-products" + (query ? "?" + query : "");
  };

  async function claim(queue: Item[]) {
    if (running || !queue.length || unavailable) return;
    setRunning(true);
    setFailures([]);
    const failed = [];
    const done = new Set<string>();
    for (const [i, item] of queue.entries()) {
      setMessage(`正在认领 ${i + 1} / ${queue.length} · ${item.code}`);
      try {
        const response = await fetch("/api/publishing/platform-drafts/claims", {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "idempotency-key": crypto.randomUUID(),
          },
          body: JSON.stringify({
            platform: "shein-us-marketplace",
            sourceProductIds: [item.id],
          }),
        });
        const result = await response.json() as {
          draftId?: string;
          detail?: string;
          items?: Array<{ platformProductId?: string; draftId?: string; status?: string; errorDetail?: string }>;
        };
        const first = result.items?.[0];
        const draftId = result.draftId ?? first?.draftId ?? first?.platformProductId;
        if (!response.ok || !draftId) {
          throw new Error(first?.errorDetail || result.detail || "请刷新核对草稿");
        }
        done.add(item.id);
      } catch (cause) {
        failed.push({ item, detail: cause instanceof Error ? cause.message : "认领失败" });
      }
    }
    setIds(current => current.filter(id => !done.has(id)));
    setFailures(failed);
    setMessage(`已认领 ${done.size} 件${failed.length ? "，失败 " + failed.length + " 件" : "，可在发布草稿中查看"}`);
    setRunning(false);
    router.refresh();
  }

  async function removeProducts(targetIds: string[]) {
    if (running || !targetIds.length) return;
    setRunning(true);
    setMessage(`正在删除 ${targetIds.length} 件商品…`);
    try {
      const response = await fetch(deleteUrl, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({ sourceProductIds: targetIds }),
      });
      const result = await response.json().catch(() => ({})) as {
        deletedCount?: number;
        detail?: string;
        message?: string;
      };
      if (!response.ok) {
        setMessage(result.detail || result.message || "删除失败，请稍后重试。");
        return;
      }
      const deleted = new Set(targetIds);
      setIds(current => current.filter(id => !deleted.has(id)));
      const count = typeof result.deletedCount === "number" ? result.deletedCount : targetIds.length;
      setMessage(`已删除 ${count} 件商品。`);
      router.refresh();
    } catch {
      setMessage("删除请求中断，请稍后刷新重试。");
    } finally {
      setRunning(false);
    }
  }

  return <main className="mx-auto max-w-[1340px] px-4 py-5 text-[var(--text-primary)] lg:px-8">
    <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">共享商品池</h1>
      <Link className={link} href="/publishing/drafts">查看发布草稿 ↗</Link>
    </header>
    {(notice || message) && <p role="status" className="mb-3 text-sm">{message || notice}</p>}
    {(error || !available || unavailable) && <p role="alert" className="mb-3 text-sm text-[var(--status-danger-text)]">
      {error} {!available && "采集服务不可用。"} {unavailable && "无法读取认领状态，请稍后刷新。"}
    </p>}
    {failures.length > 0 && <section className="mb-3 rounded-lg bg-[var(--status-danger-bg)] p-3 text-sm">
      {failures.map(({ item, detail }) => <p key={item.id}>{item.code} · {detail}</p>)}
      <Button size="sm" disabled={running || unavailable} onClick={() => claim(failures.map(f => f.item))}>重试失败项</Button>
    </section>}
    {available && <div className="overflow-hidden rounded-xl border border-[var(--border-default)] bg-white shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <nav aria-label="认领状态" className="flex gap-1 text-sm">
          {(["pending", "claimed", "all"] as const).map(key => <Link key={key} prefetch={false}
            href={`/shared-products?${queryFor({ ...filters, stage: key }, 1, pageSize)}`} aria-current={stage === key ? "page" : undefined}
            className="rounded-md px-2 py-2 font-medium text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] aria-[current=page]:bg-[var(--accent-brand-soft)] aria-[current=page]:text-[var(--accent-primary)] sm:px-3">
            {key === "all" ? "全部" : key === "pending" ? "待认领" : "已认领"} <span className="ml-1 text-xs tabular-nums">{key === "all" ? total : unavailable ? "—" : key === "pending" ? pending : total - pending}</span>
          </Link>)}
        </nav>
        <form action="/shared-products" method="get" className="flex w-full items-center gap-2 sm:w-[420px]">
          <input type="search" aria-label="搜索商品" className={compactInputControlClass} name="q" defaultValue={filters.q} placeholder="搜索货号、标题或 1688 链接" />
          <Button size="sm" className="shrink-0" type="submit">搜索</Button>
          {fields.some(f => f.name !== "stage") && <Link className={link + " shrink-0"} href="/shared-products">清空</Link>}
        </form>
      </div>
      {chosen.length > 0 && <form method="post" action={deleteUrl} className="flex flex-wrap items-center gap-3 bg-[var(--bg-subtle)] px-4 py-2 text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await confirm({
            title: `确定永久删除选中的 ${chosen.length} 件商品（含其他页）？`,
            description: "删除后不可恢复。",
            confirmLabel: "确认删除",
            variant: "destructive",
          });
          if (ok) void removeProducts(chosen.map(item => item.id));
        }}>
        <input type="hidden" name="returnSearch" value={returnSearch} />
        {chosen.map(item => <input key={item.id} type="hidden" name="sourceProductId" value={item.id} />)}
        <strong>已选 {chosen.length} 件</strong>
        {chosen.length < items.length && <button type="button" className={link} disabled={running} onClick={() => setIds(items.map(i => i.id))}>全选 {items.length} 件</button>}
        <button type="button" className={muted} disabled={running} onClick={() => setIds([])}>取消选择</button>
        <Button type="submit" variant="danger" size="xs" disabled={running} className="ml-auto">批量删除</Button>
        <Button type="button" size="sm" variant="primary" disabled={running || unavailable || !ready.length} onClick={() => claim(ready)}>批量认领（{ready.length}）</Button>
      </form>}
      {products.length ? <>
        <div key={page} className="max-h-[calc(100dvh-250px)] min-h-72 overflow-auto">
          <table className="w-full text-left">
            <thead className="sticky top-0 z-20 bg-[var(--bg-table-head)]">
              <tr><th className="w-10 px-3 py-3"><input aria-label="全选本页" type="checkbox" className={checkboxControlClass} checked={all}
                onChange={() => setIds(all ? ids.filter(id => !visible.has(id)) : [...new Set([...ids, ...visible])])} disabled={running} /></th>
                <th className="px-3">商品</th><th className="hidden w-48 px-4 sm:table-cell">类目 / 规格</th><th className="w-28 px-2 text-center sm:w-44">操作</th></tr>
            </thead>
            <tbody>{products.map(p => {
              const id = p.sourceProductId;
              const item = byId.get(id)!;
              return <ProductRow key={id} p={p} item={item} selected={selected.has(id)} running={running} unavailable={unavailable}
                alreadySelected={isSelectedSharedProduct(p, suppliers)} returnSearch={returnSearch}
                onToggle={() => setIds(selected.has(id) ? ids.filter(value => value !== id) : [...ids, id])}
                onEvaluate={() => setEvaluating(p)} onClaim={() => claim([item])}
                onDelete={() => void removeProducts([id])} />;
            })}</tbody>
          </table>
        </div>
        <PaginationNav ariaLabel="商品池分页" page={page} pageCount={pageCount} pageSize={pageSize} totalCount={items.length} selectedCount={ids.length} hrefForPage={pageHref}
          formAction="/shared-products" sizeSelectId="shared-pool-page-size" hiddenFields={fields} />
      </> : <div className="border-t border-[var(--border-cell)] p-12 text-center text-sm">{stage === "pending" ? "暂无待认领商品" : "没有符合条件的商品"}　<Link href="/shared-products?stage=all" className={link}>查看全部</Link></div>}
    </div>}
    {evaluating && <ProductSelectionDialog product={evaluating} onClose={() => setEvaluating(undefined)} onSaved={text => { setEvaluating(undefined); setMessage(text); router.refresh(); }} />}
  </main>;
}

function ProductRow({ p, item, selected, running, unavailable, alreadySelected, returnSearch, onToggle, onEvaluate, onClaim, onDelete }: {
  p: SharedProduct; item: Item; selected: boolean; running: boolean; unavailable: boolean; alreadySelected: boolean;
  returnSearch: string; onToggle: () => void; onEvaluate: () => void; onClaim: () => void; onDelete: () => void;
}) {
  const confirm = useConfirm();
  const source = p.source;
  const standard = p.standardCategoryId === "women-shoes"
    ? "女鞋"
    : p.standardCategoryId === "women-apparel"
      ? "女装"
      : p.standardCategoryId === "women-accessories.brooches"
        ? "女士胸针"
        : p.standardCategoryId === "women-accessories"
          ? "女士配饰"
          : p.standardCategoryId;
  const category = source.sourceCategory?.path.join(" / ") || source.sourceCategory?.name || p.standardCategoryLabel || standard || p.attributes?.find(a => a.name === "产品类别")?.value || "—";
  const image = p.media && `/api/collection/shared-products/${encodeURIComponent(item.id)}/assets?ref=${encodeURIComponent(p.media.resourceRef)}&w=128`;
  const detail = `/collection/products/${encodeURIComponent(item.id)}`;
  return <tr className={selected ? "bg-[var(--accent-brand-soft)]" : ""}>
    <td className="px-3"><input type="checkbox" name="sourceProductId" value={item.id} aria-label={`选择 ${p.title.text}`} checked={selected} disabled={running} onChange={onToggle} className={checkboxControlClass} /></td>
    <td className="px-2 py-2 sm:px-3">
      <div className="flex items-center gap-3">
        <div className="hidden shrink-0 overflow-hidden rounded-md border border-[var(--border-cell)] sm:block">
          {image ? <Image unoptimized src={image} alt={p.title.text} width={56} height={56} loading="lazy" decoding="async" fetchPriority="low" className="size-14 cursor-zoom-in object-cover" /> : <span className="grid size-14 place-items-center text-xs">暂无图</span>}
        </div>
        <div className="min-w-0">
          <Link className="line-clamp-2 break-all font-medium hover:text-[var(--accent-primary)] sm:line-clamp-1" title={p.title.text} href={detail}>{p.title.text}</Link>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs">
            {source.canonicalUrl ? <a href={source.canonicalUrl} target="_blank" rel="noreferrer" title="在来源平台查看商品" className={link}>{source.platform} ↗</a> : source.platform}
            <span className="select-all font-mono text-[var(--text-muted)]">{source.productId}</span>
          </div>
        </div>
      </div>
    </td>
    <td className="hidden px-4 sm:table-cell" title={source.sourceCategory ? "来源类目" : undefined}><p>{category}</p><p className={muted + " mt-1"}>{p.skuCount} 个 SKU</p></td>
    <td className="px-2">
      <div className="flex items-center justify-center gap-1 whitespace-nowrap">
        {item.draft ? <Link className={buttonVariants({ size: "sm", variant: "outline", className: "w-20 text-xs" })} href={`/publishing/drafts/${encodeURIComponent(item.draft)}`}>查看草稿</Link> :
          <Button size="sm" variant="primary" className="w-20" disabled={running || unavailable} onClick={onClaim}>认领</Button>}
        <details className="relative" onToggle={e => { if (e.currentTarget.open) e.currentTarget.lastElementChild?.scrollIntoView({ block: "nearest" }); }}
          onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
          <summary className={buttonVariants({ variant: "ghost", size: "icon-sm", className: "list-none" })} aria-label="更多操作">
            <MoreHorizontal className="size-4" aria-hidden="true" />
          </summary>
          <div className="absolute right-0 z-10 grid min-w-28 gap-3 rounded-lg border border-[var(--border-default)] bg-white p-3 text-center shadow-lg">
            <Link className={link} href={detail}>查看详情</Link>
            {source.platform === "1688" && (alreadySelected ? <Link className={link} href={`/selections?productCode=${encodeURIComponent(item.code)}`}>已入选商品</Link> :
              <button className={link} onClick={onEvaluate}>选品评估</button>)}
            <form action={deleteUrl} method="post" onSubmit={async (e) => {
              e.preventDefault();
              const ok = await confirm({
                title: `确定删除“${p.title.text}”吗？`,
                description: "删除后不可恢复。",
                confirmLabel: "确认删除",
                variant: "destructive",
              });
              if (ok) onDelete();
            }}>
              <input type="hidden" name="sourceProductId" value={item.id} /><input type="hidden" name="returnSearch" value={returnSearch} />
              <Button type="submit" variant="danger" size="xs" disabled={running} className="w-full">删除</Button>
            </form>
          </div>
        </details>
      </div>
    </td>
  </tr>;
}
