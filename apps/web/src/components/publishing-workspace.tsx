import Link from "next/link";
import type { PublicationConsoleData } from "@/lib/publication-console-client";
import { PublicationTaskConsole } from "./publication-task-console";

/**
 * 发布调度台：只回答“系统此刻在发布什么”。草稿编辑、历史投放目标和原始操作记录
 * 都在各自独立的页面里，不占用这个视图。
 */
export function PublishingWorkspace({
  data,
  success,
  error,
}: {
  data: PublicationConsoleData;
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
            <p className="mt-3 max-w-2xl text-sm leading-6 text-[#835c71]">
              正在进行、排队中和已暂停的发布任务，都可以在这里暂停、继续和结束。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/publishing/drafts" className="inline-flex min-h-10 items-center justify-center rounded-full bg-[#c24b61] px-4 text-sm font-semibold text-white">
              发布草稿
            </Link>
            <Link href="/publishing/history" className="inline-flex min-h-10 items-center justify-center rounded-full border border-[#cbaeb5] px-4 text-sm font-semibold">
              发布历史
            </Link>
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
          <PublicationTaskConsole initialTasks={data.tasks} />
        )}
      </div>
    </main>
  );
}
