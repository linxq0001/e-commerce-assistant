import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { ServiceAvailability } from "@/lib/service-statuses";

interface ServiceOverviewProps {
  collection: ServiceAvailability;
  selection?: ServiceAvailability;
  publishing: ServiceAvailability;
}

const serviceDefinitions = [
  {
    key: "selection-service",
    title: "选品服务",
    availableLabel: "选品服务可用",
    unavailableLabel: "选品服务不可用",
    description: "管理商品评估、货号检索和选品记录。",
    workspaces: [
      { label: "选品评估", href: "/selection" },
      { label: "已入选商品", href: "/selections" },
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
      { label: "共享商品池", href: "/collection#shared-product-pool" },
    ],
  },
  {
    key: "publishing-service",
    title: "发布服务",
    availableLabel: "发布服务可用",
    unavailableLabel: "发布服务不可用",
    description: "管理商品认领、店铺草稿和审核状态。",
    workspaces: [
      { label: "导入与认领", href: "/publishing#claims" },
      { label: "店铺草稿箱", href: "/publishing#drafts" },
      { label: "审核商品", href: "/publishing#review-products" },
    ],
  },
] as const;

export function ServiceOverview({
  collection,
  selection = { status: "unavailable", reason: "选品服务暂未配置。" },
  publishing,
}: ServiceOverviewProps) {
  const statuses = {
    "collection-service": collection,
    "selection-service": selection,
    "publishing-service": publishing,
  } as const;

  return (
    <section aria-labelledby="service-overview-title">
      <div className="mb-7 max-w-2xl">
        <p className="mb-2 text-sm font-medium text-amber-700">
          服务状态
        </p>
        <h2
          id="service-overview-title"
          className="text-2xl font-semibold tracking-tight text-stone-950"
        >
          三个服务，彼此独立
        </h2>
        <p className="mt-2 text-sm leading-6 text-stone-600">
          服务离线时只暂停对应工作区，另一侧仍可继续使用。
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        {serviceDefinitions.map((definition) => {
          const status = statuses[definition.key];
          const available = status.status === "available";

          return (
            <Card
              key={definition.key}
              data-service={definition.key}
              data-availability={status.status}
              className="p-6"
            >
              <div className="flex items-start justify-between gap-4">
                <h3 className="text-lg font-semibold text-stone-950">
                  {definition.title}
                </h3>
                <Badge variant={available ? "available" : "unavailable"}>
                  <span
                    aria-hidden="true"
                    className={`size-1.5 rounded-full ${
                      available ? "bg-emerald-600" : "bg-rose-600"
                    }`}
                  />
                  {available
                    ? definition.availableLabel
                    : definition.unavailableLabel}
                </Badge>
              </div>
              <p className="mt-1 max-w-md text-sm leading-6 text-stone-600">
                {definition.description}
              </p>

              {!available ? (
                <p className="mt-5 rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-800">
                  {status.reason}
                </p>
              ) : null}

              <div className="mt-6 grid gap-2 sm:grid-cols-2">
                {definition.workspaces.map((workspace) => available ? (
                  <Link
                    key={workspace.href}
                    href={workspace.href}
                    className="inline-flex min-h-10 items-center justify-start rounded-lg border border-[#cbaeb5] bg-transparent px-4 text-sm font-medium text-[#351b35] transition-colors hover:border-[#c24b61] hover:bg-[#fff0e7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffc8b4] focus-visible:ring-offset-2"
                  >
                    {workspace.label}
                  </Link>
                ) : (
                  <Button
                    key={workspace.href}
                    variant="outline"
                    disabled
                    aria-disabled="true"
                    className="justify-start"
                  >
                    {workspace.label}
                  </Button>
                ))}
              </div>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
