import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { ServiceAvailability } from "@/lib/service-statuses";

interface ServiceOverviewProps {
  collection: ServiceAvailability;
  selection?: ServiceAvailability;
  publishing: ServiceAvailability;
  store?: ServiceAvailability;
  settlement?: ServiceAvailability;
  maintenance?: ServiceAvailability;
  logistics?: ServiceAvailability;
}

const serviceDefinitions = [
  {
    key: "selection-service",
    title: "选品服务",
    availableLabel: "选品服务可用",
    unavailableLabel: "选品服务不可用",
    description: "管理商品评估、货代报价和选品记录。",
    workspaces: [
      { label: "选品评估", href: "/selection" },
      { label: "自动选品", href: "/selection/auto" },
      { label: "已入选商品", href: "/selections" },
      { label: "货代报价", href: "/forwarders" },
    ],
  },
  {
    key: "collection-service",
    title: "采集服务",
    availableLabel: "采集服务可用",
    unavailableLabel: "采集服务不可用",
    description: "管理授权来源、采集任务和共享商品池。",
    workspaces: [
      { label: "采集任务", href: "/collection#collection-tasks" },
      { label: "共享商品池", href: "/shared-products" },
    ],
  },
  {
    key: "publishing-service",
    title: "发布服务",
    availableLabel: "发布服务可用",
    unavailableLabel: "发布服务不可用",
    description: "管理商品认领、发布草稿和发布状态。",
    workspaces: [
      { label: "发布管理", href: "/publishing" },
      { label: "发布草稿", href: "/publishing/drafts" },
    ],
  },
  {
    key: "store-service",
    title: "店铺服务",
    availableLabel: "店铺服务可用",
    unavailableLabel: "店铺服务不可用",
    description: "管理目标店铺、浏览器提供方与持久登录连接。",
    workspaces: [
      { label: "店铺管理", href: "/stores" },
      { label: "应用设置", href: "/settings" },
    ],
  },
  {
    key: "settlement-service",
    title: "结算服务",
    availableLabel: "结算服务可用",
    unavailableLabel: "结算服务不可用",
    description: "同步官方订单与售后退货，归集货代台账与收益。",
    workspaces: [
      { label: "订单收益", href: "/orders" },
      { label: "导入台账", href: "/orders/imports" },
    ],
  },
  {
    key: "maintenance-service",
    title: "平台商品维护服务",
    availableLabel: "平台商品维护服务可用",
    unavailableLabel: "平台商品维护服务不可用",
    description: "管理上架后平台商品的逐店扫描与批量维护。",
    workspaces: [] as ReadonlyArray<{ label: string; href: string }>,
  },
  {
    key: "logistics-service",
    title: "采购物流服务",
    availableLabel: "采购物流服务可用",
    unavailableLabel: "采购物流服务不可用",
    description: "读取妙手物流清单，生成建单 Excel 并一键导入 ShopMell 建立入库单。",
    workspaces: [
      { label: "采购物流", href: "/logistics" },
    ],
  },
] as const;

export function ServiceOverview({
  collection,
  selection = { status: "unavailable", reason: "选品服务暂未配置。" },
  publishing,
  store = { status: "unavailable", reason: "店铺服务暂未配置。" },
  settlement = { status: "unavailable", reason: "结算服务暂未配置。" },
  maintenance = { status: "unavailable", reason: "平台商品维护服务暂未配置。" },
  logistics = { status: "unavailable", reason: "采购物流服务暂未配置。" },
}: ServiceOverviewProps) {
  const statuses = {
    "collection-service": collection,
    "selection-service": selection,
    "publishing-service": publishing,
    "store-service": store,
    "settlement-service": settlement,
    "maintenance-service": maintenance,
    "logistics-service": logistics,
  } as const;

  const availableCount = Object.values(statuses).filter((item) => item.status === "available").length;

  return (
    <section aria-labelledby="service-overview-title">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-2 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <p className="text-xs font-semibold text-[var(--text-muted)]">服务状态</p>
          <h2
            id="service-overview-title"
            className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]"
          >
            七个服务，彼此独立
          </h2>
        </div>
        <div className="flex items-center gap-3 text-[13px] text-[var(--text-secondary)]">
          <span>
            在线 <strong className="font-mono text-[var(--text-primary)] tabular-nums">{availableCount}</strong> / 7
          </span>
          <span className="hidden sm:inline">· 服务离线时只暂停对应工作区，其余工作区仍可继续使用</span>
        </div>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        {serviceDefinitions.map((definition) => {
          const status = statuses[definition.key];
          const available = status.status === "available";

          return (
            <Card
              key={definition.key}
              data-service={definition.key}
              data-availability={status.status}
              className="flex flex-col justify-between p-3"
            >
              <div className="flex items-start justify-between gap-4">
                <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                  {definition.title}
                </h3>
                <Badge variant={available ? "available" : "unavailable"}>
                  <span
                    aria-hidden="true"
                    className={`size-1.5 rounded-full ${
                      available ? "bg-emerald-600" : "bg-red-600"
                    }`}
                  />
                  {available
                    ? definition.availableLabel
                    : definition.unavailableLabel}
                </Badge>
              </div>
              <p title={definition.description} className="mt-1 truncate text-[13px] text-[var(--text-secondary)]">
                {definition.description}
              </p>

              {!available ? (
                <p className="mt-2 rounded-md border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-2.5 py-1.5 text-[13px] text-[var(--status-danger-text)]">
                  {status.reason}
                </p>
              ) : null}

              {definition.workspaces.length > 0 ? (
                <div className="mt-2 grid gap-1.5 border-t border-[var(--border-default)] pt-2 sm:grid-cols-2">
                  {definition.workspaces.map((workspace) => available ? (
                    <Link
                      key={workspace.href}
                      href={workspace.href}
                      className="inline-flex min-h-8.5 items-center justify-between rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-sm font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)] hover:bg-[var(--bg-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)] focus-visible:ring-offset-2"
                    >
                      <span className="truncate">{workspace.label}</span>
                      <span aria-hidden="true" className="text-[var(--text-subtle)]">→</span>
                    </Link>
                  ) : (
                    <Button
                      key={workspace.href}
                      variant="outline"
                      size="sm"
                      disabled
                      aria-disabled="true"
                      className="min-h-8.5 justify-start px-2.5 text-sm"
                    >
                      {workspace.label}
                    </Button>
                  ))}
                </div>
              ) : (
                <p className="mt-2 flex min-h-10.5 items-center border-t border-[var(--border-default)] pt-2 text-xs text-[var(--text-muted)]">
                  后台维护服务（无独立前端入口）
                </p>
              )}
            </Card>
          );
        })}
      </div>
    </section>
  );
}
