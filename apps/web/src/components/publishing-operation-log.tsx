import type { PublishingOperation } from "@/lib/publishing-service-client";
import { formatDate } from "./publishing-ui-labels";

/**
 * 原始操作记录的审计视图。发布历史页只把它当作只读证据，因此隐藏筛选表单，
 * 避免和发布历史自己的筛选参数互相覆盖。
 */
export function PublishingOperationLog({ operations, showFilters = true }: {
  operations: PublishingOperation[];
  showFilters?: boolean;
}) {
  return (
    <section className="mt-5 rounded-[1.75rem] border border-[#e2cfd0] bg-[#351b35] p-5 text-white sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div><p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#f0c3c7]">Audit trail</p><h2 className="mt-1 text-lg font-semibold">发布操作记录</h2></div>
        {showFilters ? <form method="get" action="/publishing" className="grid gap-2 sm:grid-cols-6">
          <select name="service" defaultValue="publishing" className={filterClass}>
            <option value="publishing">发布服务</option><option value="collection">采集服务</option>
          </select>
          <input name="action" placeholder="按操作类型筛选" className={`${filterClass} bg-white/10 placeholder:text-white/50`} />
          <input name="from" type="datetime-local" aria-label="开始时间" className={filterClass} />
          <input name="to" type="datetime-local" aria-label="结束时间" className={filterClass} />
          <select name="result" defaultValue="" className={filterClass}>
            <option value="">全部结果</option><option value="succeeded">成功</option><option value="failed">失败</option><option value="pending">发送时待确认</option>
          </select>
          <button className="rounded-full bg-white px-3 py-2 text-xs font-semibold text-[#351b35]">筛选</button>
        </form> : null}
      </div>
      <div className="mt-4 divide-y divide-white/10">
        {operations.length ? operations.map((operation) => {
          const href = operationLink(operation.targetType, operation.targetId);
          return (
            <div key={operation.operationId} className="grid gap-1 py-3 text-xs sm:grid-cols-[12rem_1fr_auto] sm:items-center sm:gap-4">
              <span className="font-mono text-[#f0c3c7]">{operation.action}</span>
              <span className="truncate text-white/80">
                {href ? <a className="underline underline-offset-4" href={href}>{operation.targetType} · {operation.targetId}</a> : `${operation.targetType} · ${operation.targetId}`}
                <span className="ml-2 text-white/45">{operation.service} · {operation.result === "pending" ? "发送时待确认" : operation.result}</span>
              </span>
              <time className="text-white/50">{formatDate(operation.occurredAt)}</time>
            </div>
          );
        }) : <p className="py-5 text-sm text-white/60">还没有符合条件的操作记录。</p>}
      </div>
    </section>
  );
}

const filterClass = "rounded-full border border-white/25 bg-[#4b2c4b] px-3 py-2 text-xs text-white outline-none focus:border-[#f0c3c7]";

function operationLink(targetType: string, targetId: string) {
  if (targetType === "draft") return `#draft-${targetId}`;
  if (targetType === "target_store") return `#store-${targetId}`;
  if (targetType === "publication_attempt") return `#attempt-${targetId}`;
  if (targetType === "source_product") return `/collection/products/${encodeURIComponent(targetId)}`;
  return undefined;
}
