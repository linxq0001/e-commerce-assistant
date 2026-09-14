import Link from "next/link";
import type { PublishingWorkspaceData } from "@/lib/publishing-service-client";
import { PublishingDraftEditor } from "./publishing-draft-editor";
import { PublishingOperationLog } from "./publishing-operation-log";
import {
  formatDate,
  platformLabel,
  publicationAttemptReasonLabel,
  publicationExecutionStateLabel,
  statusLabel,
} from "./publishing-ui-labels";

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
    <main className="garden-page min-h-screen bg-[#f9f0ed] px-4 py-6 text-[#351b35] sm:px-8 sm:py-10">
      <div className="mx-auto max-w-7xl">
        <header className="flex flex-col gap-5 border-b border-[#e2cfd0] pb-7 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-[#835c71]">Publishing dispatch</p>
            <h1 className="mt-2 font-[Iowan_Old_Style,Songti_SC,serif] text-4xl tracking-[-0.05em] sm:text-6xl">发布调度台</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-[#835c71]">从共享商品池认领后立即生成发布草稿，完善统一内容后再选择店铺发布。</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <a href="/api/publishing/backups" className="inline-flex min-h-10 items-center justify-center rounded-full border border-[#cbaeb5] px-4 text-sm font-semibold">下载备份</a>
            <details className="relative">
              <summary className="flex min-h-10 cursor-pointer list-none items-center rounded-full border border-[#cbaeb5] px-4 text-sm font-semibold">恢复</summary>
              <form action="/api/publishing/restores" method="post" encType="multipart/form-data" className="absolute right-0 top-12 z-20 w-72 rounded-2xl border border-[#e2cfd0] bg-white p-4 shadow-xl">
                <label htmlFor="publishing-backup" className="block text-sm font-medium">发布备份 ZIP</label>
                <input id="publishing-backup" name="backup" type="file" accept="application/zip,.zip" required className="mt-2 block w-full text-xs" />
                <button className="mt-3 rounded-full bg-[#351b35] px-4 py-2 text-xs font-semibold text-white">恢复到空数据集</button>
              </form>
            </details>
          </div>
        </header>

        {success ? <p className="mt-6 border-l-4 border-[#c24b61] bg-white px-4 py-3 text-sm">{success}</p> : null}
        {error ? <p className="mt-6 border-l-4 border-[#e47a55] bg-white px-4 py-3 text-sm text-[#7b283a]">{error}</p> : null}

        {!data.available ? (
          <section className="mt-8 border-l-4 border-[#e47a55] bg-white p-6 shadow-sm">
            <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#7b283a]">Publishing offline</p>
            <h2 className="mt-2 text-xl font-semibold">发布工作区暂不可用</h2>
            <p className="mt-2 text-sm text-[#835c71]">启动 publishing-service 后刷新本页。采集工作台仍可独立使用。</p>
            <Link href="/collection" className="mt-5 inline-block text-sm font-semibold text-[#c24b61] underline underline-offset-4">打开采集工作台</Link>
          </section>
        ) : (
          <>
          <section className="mt-8 rounded-[1.75rem] border border-[#e2cfd0] bg-white p-5 sm:p-6">
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#c24b61]">Publishing drafts</p>
            <h2 className="mt-1 text-xl font-semibold">发布草稿</h2>
            <p className="mt-2 text-sm text-[#835c71]">认领共享商品、编辑平台通用内容，并在最终发布时选择对应店铺。</p>
            <Link href="/publishing/drafts" className="mt-4 inline-flex rounded-full bg-[#c24b61] px-4 py-2.5 text-xs font-semibold text-white">打开发布草稿</Link>
          </section>

          <div className="mt-8 grid gap-5 lg:grid-cols-3">
            <Lane title="可发布店铺" count={data.stores.length} empty="先在店铺管理中创建并连接一个店铺。">
              {data.stores.map((store) => (
                <Record key={store.storeId} status={store.connectionStatus} title={store.name}
                  anchorId={`store-${store.storeId}`}
                  meta={`${platformLabel(store.platform)} · ${store.submissionMode === "automatic" ? "自动终点" : "人工终点"}`} />
              ))}
            </Lane>
            <Lane title="历史投放目标" count={data.placementTasks.length} empty="确认发布后，每个草稿 × 店铺组合会独立出现。">
              {data.placementTasks.map((task) => (
              <Record key={task.taskId} status={task.status} title={task.sourceProductId}
                  meta={`${task.storeId} · ${task.categoryId ?? "待选类目"}`} />
              ))}
            </Lane>
            <Lane id="review-products" title="审核商品" count={data.attempts.length} empty="发布确认后，可在这里跟踪平台结果。">
              {data.attempts.map((attempt) => (
                <div key={attempt.attemptId}>
                  <Record status={attempt.status} title={attempt.attemptId}
                    anchorId={`attempt-${attempt.attemptId}`}
                    meta={attempt.lastSyncedAt ? `最近同步 ${formatDate(attempt.lastSyncedAt)}` : "等待首次同步"} />
                  {attempt.executionState && attempt.executionState !== "running" ? <p className="-mt-2 rounded-b-2xl bg-white px-4 pb-4 text-xs leading-5 text-[#5a5a5a]">{publicationExecutionStateLabel(attempt.executionState)}</p> : null}
                  {attempt.platformReason ? <p className="-mt-2 rounded-b-2xl bg-white px-4 pb-4 text-xs leading-5 text-[#7b283a]">{publicationAttemptReasonLabel(attempt.platformReason)}</p> : null}
                  {attempt.status === "awaiting_upload_authorization" && attempt.browserChallenge ? <div className="-mt-2 rounded-b-2xl bg-white px-4 pb-4 pt-3">
                    <p className="text-xs leading-5 text-[#7b283a]">{attempt.browserChallenge.message}</p>
                    {attempt.browserChallenge.screenshotFilePath ? <a href={`/api/publishing/publication-attempts/${encodeURIComponent(attempt.attemptId)}/browser-authorization-screenshot`} target="_blank" className="mt-2 inline-block text-xs font-semibold underline">查看受保护截图</a> : null}
                    <form action={`/api/publishing/publication-attempts/${encodeURIComponent(attempt.attemptId)}/browser-authorization`} method="post" className="mt-3">
                      <input type="hidden" name="challengeId" value={attempt.browserChallenge.challengeId} />
                      <button className="rounded-full bg-[#c24b61] px-3 py-2 text-xs font-semibold text-white">我已确认，使用同一授权重试</button>
                    </form>
                  </div> : null}
                </div>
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

function Lane({ id, title, count, empty, children }: {
  id?: string;
  title: string; count: number; empty: string; children: React.ReactNode;
}) {
  return (
    <section id={id} className="min-w-0 scroll-mt-5 rounded-[1.75rem] border border-[#e2cfd0] bg-[#fff0e7] p-4 sm:p-5">
      <div className="flex items-baseline justify-between border-b border-[#cbaeb5] pb-4">
        <h2 className="text-lg font-semibold">{title}</h2>
        <span className="font-mono text-xs text-[#835c71]">{String(count).padStart(2, "0")}</span>
      </div>
      <div className="mt-4 space-y-3">
        {count ? children : <p className="rounded-2xl bg-white/70 p-4 text-sm leading-6 text-[#835c71]">{empty}</p>}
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
      <p className="mt-1 truncate text-xs text-[#835c71]">{meta}</p>
      <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.14em] text-[#c24b61]">{statusLabel(status)}</p>
    </article>
  );
}


function statusColor(status: string) {
  if (["failed", "rejected", "result_unknown"].includes(status)) return "bg-[#e47a55]";
  if (["published", "ready", "connected"].includes(status)) return "bg-[#c24b61]";
  return "bg-[#d99582]";
}
