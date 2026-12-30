"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useActiveTaskQuery } from "@/hooks/use-active-task-query";
import type { OrderSyncRun, OrderSyncStatus } from "@/lib/settlement-service-client";

export function OrderSyncPanel({ statuses, runs, notice, error }: {
  statuses: OrderSyncStatus[]; runs: OrderSyncRun[]; notice?: string; error?: string;
}) {
  const router = useRouter();
  const watching = statuses.some(({ status }) => status === "queued" || status === "running");
  useActiveTaskQuery<{ items?: OrderSyncStatus[] }>({
    queryKey: ["settlement", "order-sync-statuses"],
    queryFn: async () => {
      const res = await fetch("/api/settlement/order-sync-statuses", { cache: "no-store" });
      if (!res.ok) return { items: [] };
      return (await res.json()) as { items?: OrderSyncStatus[] };
    },
    enabled: watching,
    intervalMs: 4_000,
    isActive: (data) =>
      data === undefined
        ? watching
        : (data.items ?? []).some(({ status }) => status === "queued" || status === "running"),
    onTerminalTransition: () => {
      router.refresh();
    },
  });

  const latestRuns = new Map<string, OrderSyncRun>();
  for (const run of runs) if (!latestRuns.has(run.storeId)) latestRuns.set(run.storeId, run);
  const attention = statuses.filter(({ status }) => status === "failed" || status === "needs_login").length;
  const active = statuses.filter(({ status }) => status === "queued" || status === "running").length;
  return (
    <details open={Boolean(notice || error)} className="group/sync rounded-[var(--radius-xl)] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)]">
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--radius-xl)] px-4 py-2.5 text-xs text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)] [&::-webkit-details-marker]:hidden">
        <span className="text-sm font-semibold text-[var(--text-primary)]">店铺自动同步</span>
        <span>每天 03:00（北京时间）</span>
        <span>{statuses.length} 家店铺</span>
        {active ? <span>{active} 家同步中</span> : null}
        {attention ? <span className="font-medium text-amber-800">{attention} 家待处理</span> : null}
        {error ? <span className="font-medium text-amber-800">同步提示</span> : null}
        <span className="ml-auto group-open/sync:hidden">展开详情 ▾</span>
        <span className="ml-auto hidden group-open/sync:inline">收起详情 ▴</span>
      </summary>
      <div className="border-t border-stone-200 px-3">
        {notice ? <p role="status" className="py-2 text-sm text-emerald-800">{notice}</p> : null}
        {error ? <p role="alert" className="py-2 text-sm text-amber-900">{error}</p> : null}
        <div className="divide-y divide-stone-200">
          {statuses.map((item) => {
            const busy = item.status === "queued" || item.status === "running";
            return (
            <article key={item.storeId} className="py-2">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <h3 className="text-sm font-semibold">{item.storeName}</h3>
                  <p className="text-xs text-stone-500">{statusLabel(item.status)}</p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    const res = await fetch("/api/settlement/order-sync-runs", {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ storeId: item.storeId }),
                    });
                    if (!res.ok) {
                      const body = await res.json().catch(() => null) as { detail?: string } | null;
                      toast.error(body?.detail ?? "无法创建同步任务。");
                      return;
                    }
                    toast.success("已创建同步任务");
                    router.refresh();
                  }}
                  type="button"
                >
                  {item.status === "queued" ? "已排队" : item.status === "running" ? "同步中" : "立即同步"}
                </Button>
              </div>
              <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-stone-600">
                <div><dt className="inline text-stone-400">最近成功：</dt><dd className="inline">{time(item.lastSuccessAt)}</dd></div>
                <div><dt className="inline text-stone-400">下次定时：</dt><dd className="inline">{time(item.nextSyncAt)}</dd></div>
                {item.status === "needs_login" ? <div><dt className="sr-only">登录说明</dt><dd>请在店铺管理重新连接。如需提前更新，可点击立即同步。</dd></div> : null}
                {item.status === "failed" ? <div><dt className="sr-only">重试说明</dt><dd>可点击立即同步重试。</dd></div> : null}
                {latestRuns.get(item.storeId) ? <div><dt className="inline text-stone-400">{item.status === "running" ? "本轮已读取：" : "最近读取："}</dt><dd className="inline">订单 {latestRuns.get(item.storeId)!.orderCount} 行 · 退货 {latestRuns.get(item.storeId)!.returnCount} 单</dd></div> : null}
              </dl>
              {item.lastError ? <p className="mt-1 break-words text-xs leading-5 text-red-700">{item.lastError}</p> : null}
            </article>
            );
          })}
          {!statuses.length && !error ? <p className="py-2 text-sm text-stone-500">连接 SHEIN 店铺后会自动创建同步状态。</p> : null}
        </div>
      </div>
    </details>
  );
}

function statusLabel(status: string): string {
  return ({ due: "等待首次同步", queued: "已排队", running: "同步中", completed: "正常", needs_login: "需要登录", failed: "失败" } as Record<string, string>)[status] ?? status;
}

const beijingTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short",
});

function time(value: string | null): string {
  return value ? beijingTime.format(new Date(value)) : "尚无";
}
