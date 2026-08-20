import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { ServiceAvailability } from "@/lib/service-statuses";

interface ServiceOverviewProps {
  collection: ServiceAvailability;
  publishing: ServiceAvailability;
}

const serviceDefinitions = [
  {
    key: "collection-service",
    title: "采集服务",
    availableLabel: "采集服务可用",
    unavailableLabel: "采集服务不可用",
    description: "管理授权来源、采集任务和共享商品池。",
    workspaces: ["采集任务", "共享商品池"],
  },
  {
    key: "publishing-service",
    title: "发布服务",
    availableLabel: "发布服务可用",
    unavailableLabel: "发布服务不可用",
    description: "管理商品认领、店铺草稿和审核状态。",
    workspaces: ["导入与认领", "店铺草稿箱", "审核商品"],
  },
] as const;

export function ServiceOverview({
  collection,
  publishing,
}: ServiceOverviewProps) {
  const statuses = {
    "collection-service": collection,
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
          两个服务，彼此独立
        </h2>
        <p className="mt-2 text-sm leading-6 text-stone-600">
          服务离线时只暂停对应工作区，另一侧仍可继续使用。
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-[1.08fr_0.92fr]">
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
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h3 className="text-lg font-semibold text-stone-950">
                    {definition.title}
                  </h3>
                  <p className="mt-1 max-w-md text-sm leading-6 text-stone-600">
                    {definition.description}
                  </p>
                </div>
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

              {!available ? (
                <p className="mt-5 rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-800">
                  {status.reason}
                </p>
              ) : null}

              <div className="mt-6 grid gap-2 sm:grid-cols-2">
                {definition.workspaces.map((workspace) => (
                  <Button
                    key={workspace}
                    variant="outline"
                    disabled={!available}
                    aria-disabled={!available}
                    className="justify-start"
                  >
                    {workspace}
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
