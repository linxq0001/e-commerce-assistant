import Link from "next/link";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { DashboardKpi, DashboardSummary } from "@/lib/dashboard-summary-model";

const beijingTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatTimestamp(value: string | null): string {
  if (!value) return "尚无记录";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "尚无记录";
  return beijingTimeFormatter.format(date);
}

function kpiDotClass(tone: DashboardKpi["tone"]): string {
  switch (tone) {
    case "success":
      return "bg-emerald-500";
    case "warning":
      return "bg-amber-500";
    case "danger":
      return "bg-rose-500";
    default:
      return "bg-[var(--accent-primary)]";
  }
}

export function DashboardCockpit({ summary }: { summary: DashboardSummary }) {
  return (
    <div className="space-y-3.5">
      <section aria-label="核心经营指标" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {summary.kpis.map((kpi) => (
          <Link
            key={kpi.id}
            href={kpi.href}
            prefetch={false}
            className="group block rounded-[var(--radius-xl)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)]"
          >
            <Card className="h-full px-4 py-3 transition-colors group-hover:border-[var(--border-strong)]">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-sm font-medium text-[var(--text-secondary)]">
                  <span className={`size-2 rounded-full ${kpiDotClass(kpi.tone)}`} aria-hidden="true" />
                  <span>{kpi.label}</span>
                </span>
                <span className="text-sm text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--accent-primary)]">
                  →
                </span>
              </div>
              <p className="mt-1.5 font-mono text-2xl font-bold tracking-tight text-[var(--text-primary)] tabular-nums">
                {kpi.value}
              </p>
              <p className="mt-1 truncate text-[13px] text-[var(--text-muted)]">{kpi.hint}</p>
            </Card>
          </Link>
        ))}
      </section>

      <section aria-label="待办与任务动态" className="grid gap-3.5 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="px-4 py-3">
            <div>
              <CardTitle className="text-base">需要立即处理</CardTitle>
              <CardDescription className="mt-0.5 text-sm">汇聚登录失效、待确认资料与异常同步提醒。</CardDescription>
            </div>
            <StatusBadge tone={summary.todos.length > 0 ? "warning" : "success"}>
              {summary.todos.length > 0 ? `${summary.todos.length} 项待办` : "全部正常"}
            </StatusBadge>
          </CardHeader>
          <CardContent className="px-4 py-3">
            {summary.todos.length > 0 ? (
              <div className="divide-y divide-[var(--border-default)]">
                {summary.todos.slice(0, 4).map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-col gap-2 py-2.5 first:pt-0.5 last:pb-0.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={item.severity}>{item.badge}</StatusBadge>
                        <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">{item.title}</h3>
                      </div>
                      <p className="mt-1 truncate text-sm text-[var(--text-secondary)]">{item.detail}</p>
                    </div>
                    <Link
                      href={item.href}
                      prefetch={false}
                      className="inline-flex min-h-8 shrink-0 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm font-medium text-[var(--text-primary)] shadow-xs transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
                    >
                      {item.actionLabel}
                    </Link>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-4 text-center">
                <p className="text-sm font-medium text-[var(--text-primary)]">当前没有阻塞项</p>
                <p className="mt-1 text-sm text-[var(--text-muted)]">
                  所有已配置连接态正常，可从左侧导航进入对应工作区开展日常运营。
                </p>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-1">
          <CardHeader className="px-4 py-3">
            <div>
              <CardTitle className="text-base">近期自动任务记录</CardTitle>
              <CardDescription className="mt-0.5 text-sm">各模块最近一次采集与同步状态。</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="px-4 py-3">
            {summary.recentTasks.length > 0 ? (
              <div className="divide-y divide-[var(--border-default)]">
                {summary.recentTasks.slice(0, 4).map((task) => (
                  <Link
                    key={task.id}
                    href={task.href}
                    prefetch={false}
                    className="group flex items-center justify-between gap-2.5 py-2.5 first:pt-0.5 last:pb-0.5"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-semibold text-[var(--text-secondary)]">{task.source}</span>
                        <span className="font-mono text-[13px] text-[var(--text-muted)] tabular-nums">
                          {formatTimestamp(task.timestamp)}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-sm font-medium text-[var(--text-primary)] group-hover:text-[var(--accent-primary)]">
                        {task.title}
                      </p>
                    </div>
                    <StatusBadge tone={task.tone} className="shrink-0">
                      {task.statusLabel}
                    </StatusBadge>
                  </Link>
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-4 text-center">
                <p className="text-xs text-[var(--text-muted)]">尚未产生商品采集、订单同步或采购物流任务记录。</p>
              </div>
            )}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
