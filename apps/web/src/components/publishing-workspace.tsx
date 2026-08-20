import Link from "next/link";
import type { PublishingWorkspaceData } from "@/lib/publishing-service-client";
import { ClaimMatrixForm } from "./claim-matrix-form";
import { PublishingDraftEditor } from "./publishing-draft-editor";
import { PublishingOperationLog } from "./publishing-operation-log";
import { PublishingStorePanel } from "./publishing-store-panel";
import { formatDate, platformLabel, statusLabel } from "./publishing-ui-labels";

export function PublishingWorkspace({
  data,
  success,
  error,
}: {
  data: PublishingWorkspaceData;
  success?: string;
  error?: string;
}) {
  return (
    <main className="min-h-screen bg-[#f5f7f3] px-4 py-6 text-[#16252b] sm:px-8 sm:py-10">
      <div className="mx-auto max-w-7xl">
        <header className="flex flex-col gap-5 border-b border-[#b8cfca] pb-7 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <Link href="/" className="font-mono text-[10px] uppercase tracking-[0.22em] text-[#0c7c78]">← 服务总览</Link>
            <p className="mt-5 font-mono text-[11px] uppercase tracking-[0.22em] text-[#5e7773]">Publishing dispatch</p>
            <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em] sm:text-6xl">发布调度台</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-[#536966]">按店铺追踪草稿、人工终点和平台审核。采集服务离线不会影响这里已有的商品副本。</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <a href="/api/publishing/backups" className="inline-flex min-h-10 items-center justify-center rounded-full border border-[#789b96] px-4 text-sm font-semibold">下载备份</a>
            <details className="relative">
              <summary className="flex min-h-10 cursor-pointer list-none items-center rounded-full border border-[#789b96] px-4 text-sm font-semibold">恢复</summary>
              <form action="/api/publishing/restores" method="post" encType="multipart/form-data" className="absolute right-0 top-12 z-20 w-72 rounded-2xl border border-[#b8cfca] bg-white p-4 shadow-xl">
                <label htmlFor="publishing-backup" className="block text-sm font-medium">发布备份 ZIP</label>
                <input id="publishing-backup" name="backup" type="file" accept="application/zip,.zip" required className="mt-2 block w-full text-xs" />
                <button className="mt-3 rounded-full bg-[#16252b] px-4 py-2 text-xs font-semibold text-white">恢复到空数据集</button>
              </form>
            </details>
            <Link href="/imports" className="inline-flex min-h-10 items-center justify-center rounded-full bg-[#0c7c78] px-5 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2">导入商品快照</Link>
          </div>
        </header>

        {success ? <p className="mt-6 border-l-4 border-[#0c7c78] bg-white px-4 py-3 text-sm">{success}</p> : null}
        {error ? <p className="mt-6 border-l-4 border-[#e2695b] bg-white px-4 py-3 text-sm text-[#883d34]">{error}</p> : null}

        {!data.available ? (
          <section className="mt-8 border-l-4 border-[#e2695b] bg-white p-6 shadow-sm">
            <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#883d34]">Publishing offline</p>
            <h2 className="mt-2 text-xl font-semibold">发布工作区暂不可用</h2>
            <p className="mt-2 text-sm text-[#536966]">启动 publishing-service 后刷新本页。采集工作台仍可独立使用。</p>
            <Link href="/collection" className="mt-5 inline-block text-sm font-semibold text-[#0c7c78] underline underline-offset-4">打开采集工作台</Link>
          </section>
        ) : (
          <>
          <section className="mt-8 grid overflow-hidden rounded-[1.75rem] border border-[#b8cfca] bg-white lg:grid-cols-3">
            <form action="/api/publishing/stores" method="post" className="p-5 sm:p-6">
              <ActionHeading eyebrow="01 · Connection" title="创建目标店铺" />
              <input name="name" required placeholder="店铺名称" className={inputClass} />
              <select name="platform" className={inputClass} defaultValue="aliexpress-global">
                <option value="aliexpress-global">AliExpress Global</option>
                <option value="shein-us-marketplace">SHEIN US Marketplace</option>
              </select>
              <ActionButton>创建店铺</ActionButton>
            </form>
            <form action="/api/publishing/imports/collection-snapshot" method="post" className="border-t border-[#b8cfca] p-5 sm:p-6 lg:border-l lg:border-t-0">
              <ActionHeading eyebrow="02 · Import" title="从采集服务导入" />
              <input name="snapshotId" required placeholder="Snapshot ID" className={inputClass} />
              <p className="mt-2 text-xs leading-5 text-[#5e7773]">只会访问服务端预先配置的采集服务地址。</p>
              <ActionButton>导入快照</ActionButton>
            </form>
            <ClaimMatrixForm
              products={data.products.map((product) => ({
                importedProductId: product.importedProductId,
                label: product.source.productId,
                platform: product.source.platform,
              }))}
              stores={data.stores.map((store) => ({
                storeId: store.storeId,
                label: store.name,
                platform: store.platform,
              }))}
            />
          </section>

          <PublishingStorePanel stores={data.stores} />

          <div className="mt-8 grid gap-5 lg:grid-cols-3">
            <Lane title="目标店铺" count={data.stores.length} empty="先创建并连接一个目标店铺。">
              {data.stores.map((store) => (
                <Record key={store.storeId} status={store.connectionStatus} title={store.name}
                  anchorId={`store-${store.storeId}`}
                  meta={`${platformLabel(store.platform)} · ${store.submissionMode === "automatic" ? "自动终点" : "人工终点"}`} />
              ))}
            </Lane>
            <Lane title="投放目标" count={data.placementTasks.length} empty="认领商品后，每个商品 × 店铺组合会独立出现。">
              {data.placementTasks.map((task) => (
                <Record key={task.taskId} status={task.status} title={task.importedProductId}
                  meta={`${task.storeId} · ${task.categoryId ?? "待选类目"}`} />
              ))}
            </Lane>
            <Lane title="审核商品" count={data.attempts.length} empty="发布确认后，可在这里跟踪平台结果。">
              {data.attempts.map((attempt) => (
                <Record key={attempt.attemptId} status={attempt.status} title={attempt.attemptId}
                  anchorId={`attempt-${attempt.attemptId}`}
                  meta={attempt.lastSyncedAt ? `最近同步 ${formatDate(attempt.lastSyncedAt)}` : "等待首次同步"} />
              ))}
            </Lane>
          </div>

          <PublishingDraftEditor drafts={data.drafts} stores={data.stores} />
          <PublishingOperationLog operations={data.operations} />
          </>
        )}
      </div>
    </main>
  );
}

const inputClass = "mt-3 block w-full rounded-xl border border-[#b8cfca] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#0c7c78] focus:ring-2 focus:ring-[#0c7c78]/15";

function ActionHeading({ eyebrow, title }: { eyebrow: string; title: string }) {
  return <><p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#0c7c78]">{eyebrow}</p><h2 className="mt-1 text-lg font-semibold">{title}</h2></>;
}

function ActionButton({ children }: { children: React.ReactNode }) {
  return <button className="mt-4 rounded-full bg-[#0c7c78] px-4 py-2.5 text-xs font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2">{children}</button>;
}

function Lane({ title, count, empty, children }: {
  title: string; count: number; empty: string; children: React.ReactNode;
}) {
  return (
    <section className="min-w-0 rounded-[1.75rem] border border-[#b8cfca] bg-[#dceae6] p-4 sm:p-5">
      <div className="flex items-baseline justify-between border-b border-[#9db8b3] pb-4">
        <h2 className="text-lg font-semibold">{title}</h2>
        <span className="font-mono text-xs text-[#5e7773]">{String(count).padStart(2, "0")}</span>
      </div>
      <div className="mt-4 space-y-3">
        {count ? children : <p className="rounded-2xl bg-white/70 p-4 text-sm leading-6 text-[#536966]">{empty}</p>}
      </div>
    </section>
  );
}

function Record({ status, title, meta, anchorId }: {
  status: string; title: string; meta: string; anchorId?: string;
}) {
  return (
    <article id={anchorId} className="relative scroll-mt-6 overflow-hidden rounded-2xl bg-white py-4 pl-6 pr-4 shadow-sm">
      <span className={`absolute inset-y-0 left-0 w-1.5 ${statusColor(status)}`} aria-hidden="true" />
      <p className="truncate font-medium">{title}</p>
      <p className="mt-1 truncate text-xs text-[#5e7773]">{meta}</p>
      <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.14em] text-[#0c7c78]">{statusLabel(status)}</p>
    </article>
  );
}


function statusColor(status: string) {
  if (["failed", "rejected", "result_unknown", "source_replaced"].includes(status)) return "bg-[#e2695b]";
  if (["published", "ready", "connected"].includes(status)) return "bg-[#0c7c78]";
  return "bg-[#d5a940]";
}
